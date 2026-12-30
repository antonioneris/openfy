import { webcrypto } from 'node:crypto';
import { TextEncoder } from 'node:util';
import { setImmediate } from 'node:timers';
import { buildCarLibrary, createCarSync } from '../carLibrary';
import { OpenFyOnline, type NativeLibraryChange } from '../nativePlugin';
import { getAppSetting, saveCarFavorites } from '../../../utils/libraryEngine';
import { appDownloads } from '../appDownloads';
import { thumbnail } from '../useMediaControls';
import type { Track } from '../../../shared/types';

jest.mock('../nativePlugin', () => ({
  OpenFyOnline: {
    saveCarLibrary: jest.fn(), saveCarCover: jest.fn(), saveCarLyrics: jest.fn(), listLibraryChanges: jest.fn(), acknowledgeLibraryChanges: jest.fn(),
  },
}));
jest.mock('../../../utils/libraryEngine', () => ({
  getAppSetting: jest.fn(), saveCarFavorites: jest.fn(), getYouTubeIdFromTrack: (track: Track) => track.videoId,
}));
jest.mock('../appDownloads', () => ({ appDownloads: { settled: jest.fn() } }));
jest.mock('../useMediaControls', () => ({ thumbnail: jest.fn() }));

Object.defineProperty(globalThis, 'crypto', { value: webcrypto });
Object.assign(globalThis, { TextEncoder });

const track = (id: string, more: Partial<Track> = {}): Track => ({
  id, filePath: 'Importado/' + id, fileName: id, title: id, artist: 'Grupo', album: 'Disco',
  audioFile: id + '.mp3', duration: 30, lastModified: 1, hasLrcFile: false, ...more,
});
const save = jest.mocked(OpenFyOnline.saveCarLibrary);
const list = jest.mocked(OpenFyOnline.listLibraryChanges);
const acknowledge = jest.mocked(OpenFyOnline.acknowledgeLibraryChanges);
const favorites = jest.mocked(saveCarFavorites);
const like = (entryId: string, trackId: string, favorite: boolean, at: number): NativeLibraryChange =>
  ({ entryId, type: 'favorite', trackId, favorite, at });

let tracks: Track[];
function sync() {
  const library = {
    getTracks: () => tracks, getFolders: () => [], getPlaylists: () => [], commitPlaylists: jest.fn(), save: jest.fn(),
    commit: (next: Track[]) => { tracks = next; },
  };
  return createCarSync(() => ({ library, autoplay: true }));
}
const settle = () => jest.advanceTimersByTimeAsync(10);

beforeEach(() => {
  jest.resetAllMocks();
  jest.useFakeTimers();
  tracks = [track('a'), track('b')];
  save.mockResolvedValue({ missingCovers: [], missingLyrics: [] });
  favorites.mockResolvedValue(true);
  jest.mocked(getAppSetting).mockResolvedValue([]);
});
afterEach(() => { jest.useRealTimers(); });

/** SHA-1 runs outside the fake clock. */
const calls = async (mock: jest.Mock, count: number) => {
  for (let i = 0; i < 200 && mock.mock.calls.length < count; i++) {
    await new Promise(resolve => setImmediate(resolve));
    await settle();
  }
  expect(mock).toHaveBeenCalledTimes(count);
};

it('sends only songs with a file, playlists with sent ids and one cover key per image', async () => {
  const { library, covers } = await buildCarLibrary(
    [track('a', { coverArt: 'abc', isFavorite: true }), track('b', { coverArt: 'abc' }), track('c', { audioFile: undefined })],
    [{ id: 'p', name: 'Lista', trackIds: ['c', 'b', 'gone', 'a'] }], false, new Map());
  expect(library.tracks.map(t => t.trackId)).toEqual(['a', 'b']);
  expect(library.tracks[0]).toMatchObject({ favorite: true, playCount: 0, lastPlayed: 0 });
  expect(library.playlists).toEqual([{ id: 'p', name: 'Lista', trackIds: ['b', 'a'] }]);
  const sha = 'a9993e364706816aba3e25717850c26c9cd0d89d';
  expect(library.tracks.map(t => t.coverKey)).toEqual([sha, sha]);
  expect([...covers]).toEqual([[sha, 'abc']]);
});

it('waits, sends once for a burst and not again while nothing changes', async () => {
  const car = sync();
  car.schedule();
  car.schedule();
  await jest.advanceTimersByTimeAsync(1900);
  expect(save).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(200);
  await calls(save as jest.Mock, 1);
  car.schedule();
  await jest.advanceTimersByTimeAsync(2100);
  expect(save).toHaveBeenCalledTimes(1);
  tracks = [track('a')];
  car.schedule();
  car.flush();
  await calls(save as jest.Mock, 2);
});

it('tries a cover that failed only once', async () => {
  tracks = [track('a', { coverArt: 'abc' })];
  save.mockImplementation(async ({ library }) => ({ missingCovers: [library.tracks[0].coverKey], missingLyrics: [] }));
  jest.mocked(thumbnail).mockRejectedValue(new Error('broken'));
  const car = sync();
  car.schedule();
  car.flush();
  await calls(thumbnail as jest.Mock, 1);
  tracks = [track('a', { coverArt: 'abc', title: 'novo' })];
  car.schedule();
  car.flush();
  await calls(save as jest.Mock, 2);
  await settle();
  expect(thumbnail).toHaveBeenCalledTimes(1);
});

it('applies likes in order, saves before confirming and sends the new state', async () => {
  list.mockResolvedValue({ changes: [like('2', 'a', false, 20), like('1', 'a', true, 10), like('3', 'b', true, 5), like('4', 'x', true, 6)] });
  const order: string[] = [];
  favorites.mockImplementation(async () => { order.push('saved'); return true; });
  acknowledge.mockImplementation(async () => { order.push('confirmed'); });
  const car = sync();
  car.applyChanges();
  car.flush();
  await calls(acknowledge as jest.Mock, 1);
  expect(order).toEqual(['saved', 'confirmed']);
  expect(appDownloads.settled).toHaveBeenCalled();
  expect([...favorites.mock.calls[0][0]]).toEqual([['b', true], ['a', false]]);
  expect(acknowledge).toHaveBeenCalledWith({ entryIds: ['2', '1', '3', '4'] });
  car.flush();
  await calls(save as jest.Mock, 1);
  expect(save.mock.calls[0][0].library.tracks.map(t => t.favorite)).toEqual([false, true]);
});

it('does not apply again a change saved before the page died', async () => {
  tracks = [track('a', { isFavorite: false })];
  jest.mocked(getAppSetting).mockResolvedValue(['1']);
  list.mockResolvedValue({ changes: [like('1', 'a', true, 10)] });
  sync().applyChanges();
  await calls(acknowledge as jest.Mock, 1);
  expect(favorites.mock.calls[0][0].size).toBe(0);
  expect(tracks[0].isFavorite).toBe(false);
});

it('does not confirm what could not be saved', async () => {
  favorites.mockResolvedValue(false);
  list.mockResolvedValue({ changes: [like('1', 'a', true, 10)] });
  sync().applyChanges();
  await calls(favorites as jest.Mock, 1);
  await settle();
  expect(acknowledge).not.toHaveBeenCalled();
});

it('sends synced lyrics in batches, only the ones asked for', async () => {
  tracks = [
    ...Array.from({ length: 41 }, (_, i) => track(`s${i}`, { lrcContent: `[00:0${i % 10}.00] Verso ${i}` })),
    track('plain', { lrcContent: 'Letra sem tempos' }),
    track('huge', { lrcContent: '[00:01.00] ' + 'a'.repeat(60_001) }),
  ];
  save.mockImplementation(async ({ library }) => ({
    missingCovers: [], missingLyrics: library.tracks.flatMap(item => item.lyricsKey ?? []),
  }));
  const send = jest.mocked(OpenFyOnline.saveCarLyrics);
  const car = sync();
  car.schedule();
  car.flush();
  await calls(send as unknown as jest.Mock, 2);
  const sent = send.mock.calls.flatMap(([{ lyrics }]) => lyrics);
  expect(send.mock.calls[0][0].lyrics).toHaveLength(40);
  expect(sent.map(item => item.text)).toEqual(tracks.slice(0, 41).map(item => item.lrcContent));
  expect(sent.every(item => /^[0-9a-f]{40}$/.test(item.lyricsKey))).toBe(true);
});
