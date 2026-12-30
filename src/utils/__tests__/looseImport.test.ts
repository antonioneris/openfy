import { get, set, del } from 'idb-keyval';
import { importLooseFiles } from '../looseImport';
import { isTrackInFolder, removeDirectoryHandle } from '../libraryEngine';

const mockStore = new Map<string, unknown>();
jest.mock('idb-keyval', () => ({
  get: jest.fn(async (key: string) => mockStore.get(key)),
  set: jest.fn(async (key: string, value: unknown) => { mockStore.set(key, value); }),
  del: jest.fn(async (key: string) => { mockStore.delete(key); }),
}));
// Test files are "ID3<content>"; a "|seconds" suffix sets the duration.
jest.mock('music-metadata-browser', () => ({
  parseBlob: jest.fn(async (blob: Blob) => {
    const text = await new Promise<string>(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.readAsText(blob);
    });
    return { common: { track: {} }, format: { duration: Number(text.split('|')[1]) || 0 } };
  }),
}));
jest.mock('../sqliteDatabase', () => ({
  ...jest.requireActual('../sqliteDatabase'),
  getDatabase: jest.fn(async () => null),
  saveTracksToSQLite: jest.fn(),
  loadTracksFromSQLite: jest.fn(async () => ({ tracks: [], folders: [] })),
  exportSQLiteDatabase: jest.fn(async () => null),
}));

const audio = (name: string, content: string, lastModified = 1) =>
  new File([`ID3${content}`], name, { type: 'audio/mpeg', lastModified });
const blobKeys = () => [...mockStore.keys()].filter(key => key.startsWith('spotify_local_blob_')).sort();
const run = (files: File[], tracks = [] as Awaited<ReturnType<typeof importLooseFiles>>['tracks'], persist = true) =>
  importLooseFiles(files, tracks, { persist });

beforeEach(() => mockStore.clear());

describe('importLooseFiles', () => {
  it('puts tracks inside Importado and adds to earlier imports', async () => {
    const first = await run([audio('a.mp3', 'a')]);
    const second = await run([audio('b.mp3', 'b')], first.tracks);
    expect(second.tracks.map(t => t.filePath)).toEqual(['Importado/a.mp3', 'Importado/b.mp3']);
    expect(second.tracks.every(t => isTrackInFolder(t.filePath, 'Importado'))).toBe(true);
    expect(blobKeys()).toHaveLength(2);
  });

  it('does not duplicate or rewrite the same file, even if its date changed', async () => {
    const first = await run([audio('a.mp3', 'a')]);
    (set as jest.Mock).mockClear();
    const second = await run([audio('a.mp3', 'a', 999)], first.tracks);
    expect(second.tracks).toHaveLength(1);
    expect(set).not.toHaveBeenCalled();
  });

  it('keeps different files that share a name, also inside one selection', async () => {
    const first = await run([audio('a.mp3', 'one'), audio('A.mp3', 'two')]);
    const second = await run([audio('a.mp3', 'three')], first.tracks);
    expect(second.tracks.map(t => t.filePath)).toEqual(['Importado/a.mp3', 'Importado/A (2).mp3', 'Importado/a (3).mp3']);
    expect(blobKeys()).toHaveLength(3);
  });

  it('repairs a track saved without audio, keeping id and statistics', async () => {
    const [saved] = (await run([audio('a.mp3', 'a|180')], [], false)).tracks;
    const legacy = { ...saved, id: 'a.mp3', fileBlob: undefined, playCount: 7, isFavorite: true };
    const repaired = await run([audio('a.mp3', 'a|180', 999)], [legacy]);
    expect(repaired.tracks).toHaveLength(1);
    expect(repaired.tracks[0]).toMatchObject({ id: 'a.mp3', playCount: 7, isFavorite: true });
    expect(blobKeys()).toEqual(['spotify_local_blob_a.mp3']);
  });

  it.each([
    ['another duration', audio('a.mp3', 'x|95', 999)],
    ['another duration but the same date', audio('a.mp3', 'x|95')],
    ['unknown duration and another date', audio('a.mp3', 'x', 999)],
  ])('adds a new track instead of replacing one without audio: %s', async (_case, other) => {
    const [saved] = (await run([audio('a.mp3', 'a|180')], [], false)).tracks;
    const result = await run([other], [{ ...saved, fileBlob: undefined }]);
    expect(result.tracks.map(t => t.filePath)).toEqual(['Importado/a.mp3', 'Importado/a (2).mp3']);
    expect(result.tracks[0].duration).toBe(180);
  });

  it('adds a new track when the tags differ and the date changed', async () => {
    const [saved] = (await run([audio('a.mp3', 'a|180')], [], false)).tracks;
    const result = await run([audio('a.mp3', 'x|180', 999)], [{ ...saved, artist: 'Outra Banda', fileBlob: undefined }]);
    expect(result.tracks).toHaveLength(2);
  });

  it('repairs a track with edited tags when duration and date match', async () => {
    const [saved] = (await run([audio('a.mp3', 'a|180')], [], false)).tracks;
    const result = await run([audio('a.mp3', 'a|180')], [{ ...saved, title: 'Editado', fileBlob: undefined }]);
    expect(result.tracks).toHaveLength(1);
    expect(result.tracks[0].title).toBe('Editado');
  });

  it('leaves out tracks that do not fit in storage', async () => {
    (set as jest.Mock).mockRejectedValueOnce(new DOMException('full', 'QuotaExceededError'));
    const result = await run([audio('a.mp3', 'a'), audio('b.mp3', 'b')]);
    expect(result.tracks.map(t => t.fileName)).toEqual(['b.mp3']);
    expect(result).toMatchObject({ failed: ['a.mp3'], outOfSpace: true, imported: 1 });
  });

  it('recognises audio without extension or type and reports other files', async () => {
    const result = await run([new File(['ID3x'], 'AUD-1'), new File(['%PDF'], 'notes.pdf')]);
    expect(result.tracks.map(t => t.fileName)).toEqual(['AUD-1']);
    expect(result.ignored).toEqual(['notes.pdf']);
  });

  it('matches lyrics by name', async () => {
    const result = await run([audio('a.mp3', 'a'), new File(['[00:01.00]oi'], 'a.lrc')]);
    expect(result.tracks[0]).toMatchObject({ hasLrcFile: true, lrcContent: '[00:01.00]oi' });
    expect(result.ignored).toEqual([]);
  });

  it('reports lyrics selected without their song', async () => {
    const alone = await run([new File(['[00:01.00]oi'], 'a.lrc')]);
    expect(alone).toMatchObject({ imported: 0, unmatchedLyrics: ['a.lrc'], tracks: [] });
    const mixed = await run([audio('b.mp3', 'b'), new File(['x'], 'B.lrc'), new File(['x'], 'c.lrc')]);
    expect(mixed.unmatchedLyrics).toEqual(['c.lrc']);
  });

  it('has its stored audio removed with the Importado folder', async () => {
    const { tracks } = await run([audio('a.mp3', 'a'), audio('b.mp3', 'b')]);
    await expect(removeDirectoryHandle('Importado', tracks)).resolves.toEqual([]);
    expect(blobKeys()).toEqual([]);
    expect(del).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenCalled();
  });
});
