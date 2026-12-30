import { Blob as NodeBlob } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { TextDecoder, TextEncoder } from 'node:util';
import { get, set, del } from 'idb-keyval';
import { OpenFyOnline } from '../../../services/online/nativePlugin';
import { getDatabase, loadTracksFromSQLite, saveTracksToSQLite } from '../../../utils/sqliteDatabase';
import { createAudioCopies } from '../audioCopies';
import { syncListening } from '../nativeListening';
import type { Track } from '../../../shared/types';

jest.mock('idb-keyval', () => ({ get: jest.fn(), set: jest.fn(), del: jest.fn() }));
jest.mock('../../../services/online/nativePlugin', () => ({
  OpenFyOnline: {
    beginAudioCopy: jest.fn(), appendAudioCopy: jest.fn(), finishAudioCopy: jest.fn(), getAudioFile: jest.fn(),
    listListening: jest.fn(), acknowledgeListening: jest.fn(),
  },
}));

const track: Track = {
  id: 'Importado/a.mp3', title: 'Faixa', album: 'Disco', artist: 'Grupo', duration: 70,
  fileName: 'a.mp3', filePath: 'Importado/a.mp3', lastModified: 1, hasLrcFile: true,
  isFavorite: true, playCount: 2, lastPlayed: 20, lrcContent: '[00:01.00]Verso',
};
const audio = new NodeBlob([new Uint8Array(512 * 1024 + 1)]) as unknown as Blob;
const file = { audioFile: 'copied.mp3', mimeType: 'audio/mpeg', sizeBytes: audio.size, uri: '' };
let saved: Uint8Array;

beforeAll(async () => {
  Object.assign(globalThis, { TextEncoder, TextDecoder });
  Object.defineProperty(crypto, 'subtle', { value: webcrypto.subtle });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { isElectron: true, getWasmBinary: () => readFileSync('node_modules/sql.js/dist/sql-wasm.wasm') },
  });
  await getDatabase();
  Reflect.deleteProperty(window, 'electronAPI');
});

beforeEach(async () => {
  jest.resetAllMocks();
  await saveTracksToSQLite([track], ['Importado'], false);
  jest.mocked(get).mockResolvedValue(audio);
  jest.mocked(set).mockImplementation(async (_, bytes) => { saved = bytes as Uint8Array; });
  jest.mocked(OpenFyOnline.finishAudioCopy).mockResolvedValue(file);
  jest.mocked(OpenFyOnline.getAudioFile).mockResolvedValue(file);
});

function setup() {
  const library = { getTracks: () => [track], update: jest.fn(), noSpace: jest.fn() };
  return { library, copies: createAudioCopies(library) };
}

it('copies in bounded chunks and only removes the Blob after the SQLite write', async () => {
  const { copies, library } = setup();
  await copies.prioritize(track.id);
  const chunks = jest.mocked(OpenFyOnline.appendAudioCopy).mock.calls;
  expect(chunks.map(([chunk]) => [chunk.offset, atob(chunk.data).length])).toEqual([[0, 524288], [524288, 1]]);
  expect(OpenFyOnline.finishAudioCopy).toHaveBeenCalledWith({ trackId: track.id, sha256: expect.stringMatching(/^[\da-f]{64}$/) });
  expect(library.update).toHaveBeenCalledWith(track.id, expect.objectContaining({ audioFile: file.audioFile }));
  expect(jest.mocked(set).mock.invocationCallOrder[0]).toBeLessThan(jest.mocked(del).mock.invocationCallOrder[0]);
  await getDatabase(saved);
  expect((await loadTracksFromSQLite()).tracks[0]).toMatchObject({ ...track, audioFile: file.audioFile });
});

it('keeps the Blob and library row on a failed SQLite write', async () => {
  const { copies, library } = setup();
  jest.mocked(set).mockRejectedValueOnce(new Error('Falha na gravação'));
  await copies.prioritize(track.id);
  expect(del).not.toHaveBeenCalled();
  expect(library.update).not.toHaveBeenCalled();
  expect((await loadTracksFromSQLite()).tracks[0].audioFile).toBeUndefined();
});

it('keeps the Blob after an incomplete copy and stops on disk full', async () => {
  const { copies, library } = setup();
  jest.mocked(OpenFyOnline.appendAudioCopy).mockResolvedValueOnce(undefined).mockRejectedValueOnce({ code: 'NO_SPACE' });
  await copies.prioritize(track.id);
  await copies.prioritize(track.id);
  expect(library.noSpace).toHaveBeenCalledTimes(1);
  expect(OpenFyOnline.appendAudioCopy).toHaveBeenCalledTimes(2);
  expect(OpenFyOnline.finishAudioCopy).not.toHaveBeenCalled();
  expect(del).not.toHaveBeenCalled();
});

it('persists both totals and the replay guard in one snapshot before acknowledging', async () => {
  const at = new Date(2024, 11, 31, 23, 59).getTime();
  const entry = { entryId: 'one', trackId: track.id, plays: 1, seconds: 12, at };
  const next = { ...entry, entryId: 'two', plays: 0, seconds: 40, at: at + 120000 };
  const update = jest.fn();
  jest.mocked(OpenFyOnline.listListening).mockResolvedValue({ entries: [entry, entry, next] });
  jest.mocked(OpenFyOnline.acknowledgeListening).mockRejectedValueOnce(new Error('Interrompido'));
  await expect(syncListening(update)).rejects.toThrow('Interrompido');
  await getDatabase(saved);
  await syncListening(update);
  expect((await loadTracksFromSQLite()).tracks[0]).toMatchObject({ playCount: 3, lastPlayed: at });
  expect(update.mock.calls[1][0].history).toEqual({
    '2024-12': [{ id: track.id, plays: 1, seconds: 12 }],
    '2025-01': [{ id: track.id, plays: 0, seconds: 40 }],
  });
  expect(OpenFyOnline.acknowledgeListening).toHaveBeenCalledWith({ entryIds: ['one', 'two'] });
});
