import { createNativePlayer, positionAt, trackFor } from '../nativePlayer';
import { OpenFyOnline, type NativePlayerState, type NativeQueueItem } from '../../../services/online/nativePlugin';
import type { Track } from '../../../shared/types';

jest.mock('../../../services/online/nativePlugin', () => ({
  OpenFyOnline: {
    getPlayerState: jest.fn(), setQueue: jest.fn(), setUpNext: jest.fn(), setPlayerOptions: jest.fn(),
    playerCommand: jest.fn(),
  },
}));

const track = (id: string): Track => ({
  id, title: id, artist: 'Grupo', album: 'Disco', audioFile: id + '.mp3',
  fileName: id + '.mp3', filePath: 'Importado/' + id, duration: 70, lastModified: 1, hasLrcFile: false,
});
const empty: NativePlayerState & { items: NativeQueueItem[] } = {
  items: [], revision: 1, index: -1, itemId: null, trackId: null, position: 0, at: 1000,
  duration: 0, repeat: 'none', shuffle: false, sleep: null, playing: false,
  guitar: false, pitch: 0, loop: null,
};
const queue = jest.mocked(OpenFyOnline.setQueue);
const read = jest.mocked(OpenFyOnline.getPlayerState);
const upNext = jest.mocked(OpenFyOnline.setUpNext);

function setup() {
  const tracks = ['a', 'b', 'c'].map(track);
  const publish = jest.fn();
  const failed = jest.fn();
  const copy = jest.fn(async () => undefined);
  let state = empty;
  read.mockImplementation(async () => state);
  queue.mockImplementation(async ({ items, index, play }) => {
    const item = items[index];
    const same = item?.itemId === state.itemId;
    state = {
      ...state, items, index, revision: state.revision + 1, at: state.at + 10,
      itemId: item?.itemId ?? null, trackId: item?.trackId ?? null, duration: item?.duration ?? 0,
      playing: same ? state.playing : play, position: same ? state.position : 0,
    };
    return state;
  });
  const player = createNativePlayer({
    tracks: () => tracks, autoplay: () => true, publish, failed, refused: jest.fn(), copy, missing: jest.fn(), next: jest.fn(),
  });
  return { player, publish, tracks, failed, copy };
}

beforeEach(() => jest.resetAllMocks());

it('extrapolates only while playing and clamps to the duration', () => {
  const state = { ...empty, position: 5, duration: 10, playing: true };
  expect(positionAt(state, 2500)).toBe(6.5);
  expect(positionAt(state, 900)).toBe(5);
  expect(positionAt(state, 7000)).toBe(10);
  expect(positionAt({ ...state, playing: false }, 7000)).toBe(5);
});

it('restores a running queue with a missing library row and rejects older events', async () => {
  const { player, publish } = setup();
  const item = { itemId: 'one', trackId: 'gone', title: 'Faixa', artist: 'Grupo', album: '', audioFile: 'abc', duration: 70 };
  const state = { ...empty, items: [item], index: 0, itemId: item.itemId, trackId: item.trackId, playing: true };
  read.mockResolvedValueOnce(state);
  await player.refresh();
  expect(trackFor(player.state!.items[0], new Map())).toMatchObject({ id: 'gone', title: 'Faixa' });
  expect(queue).not.toHaveBeenCalled();
  player.changed({ ...state, at: 1200, position: 20 });
  player.changed({ ...state, at: 1100, playing: false });
  player.changed({ ...state, at: 3000, revision: 0, playing: false });
  expect(publish).toHaveBeenCalledTimes(2);
  expect(player.state).toMatchObject({ playing: true, position: 20 });
});

it('fetches an unknown revision and never rolls back when a read finishes late', async () => {
  const { player } = setup();
  await player.refresh();
  const incoming = { ...empty, revision: 2, at: 2000 };
  read.mockResolvedValueOnce(incoming);
  player.changed(incoming);
  await player.refresh();
  expect(read).toHaveBeenCalledTimes(2);
  expect(player.state?.revision).toBe(2);
  read.mockResolvedValueOnce({ ...incoming, at: 2100 });
  const pending = player.refresh();
  player.changed({ ...incoming, at: 2300, position: 6 });
  await pending;
  expect(player.state?.position).toBe(6);
});

it('orders rapid edits, retains duplicate identities and restores the current entry', async () => {
  const { player, tracks, failed } = setup();
  await player.select(tracks[0], [tracks[0], tracks[1], tracks[0], tracks[2]]);
  const original = player.state!.items;
  expect(new Set(original.map(item => item.itemId)).size).toBe(4);
  const undo = player.insert(tracks[2], true);
  const move = player.reorder(2, 1);
  undo();
  await move;
  await player.removeTracks(new Set(['b']));
  expect(failed).not.toHaveBeenCalled();
  expect(queue.mock.calls.map(([q]) => q.items.map(t => t.trackId))).toEqual([
    ['a', 'b', 'a', 'c'], ['a', 'c', 'b', 'a', 'c'], ['a', 'c', 'a', 'b', 'c'], ['a', 'a', 'b', 'c'], ['a', 'a', 'c'],
  ]);
  expect(player.state!.items).toEqual([original[0], original[2], original[3]]);
  await player.toggleShuffle();
  await player.clear();
  expect(player.state!.items).toEqual([original[0]]);
  expect(player.state!.playing).toBe(true);
});

it('inserts copied audio into the correct slot without interrupting the selected item', async () => {
  const { player, tracks } = setup();
  tracks[1].audioFile = undefined;
  await player.select(tracks[2], tracks);
  const current = player.state!.itemId;
  expect(player.state!.items.map(item => item.trackId)).toEqual(['a', 'c']);
  tracks[1] = track('b');
  player.libraryChanged();
  await player.refresh();
  expect(queue.mock.calls.at(-1)?.[0]).toMatchObject({ index: 2, play: false });
  expect(player.state!.items.map(item => item.trackId)).toEqual(['a', 'b', 'c']);
  expect(player.state!.itemId).toBe(current);
  expect(upNext.mock.calls.at(-1)?.[0].items.every(item => !!item.audioFile)).toBe(true);
});

it('does not let a slow copy take over a later selection', async () => {
  const { player, tracks, copy } = setup();
  tracks[0].audioFile = undefined;
  let finish!: () => void;
  copy.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  const slow = player.select(tracks[0], tracks);
  await player.select(tracks[1], tracks);
  tracks[0].audioFile = 'copied.mp3';
  finish();
  await slow;
  expect(player.state?.trackId).toBe('b');
  expect(queue).toHaveBeenCalledTimes(1);
});

it('keeps a song still downloading in the car and swaps to the library track', async () => {
  const { player, tracks } = setup();
  const item = {
    itemId: 'one', trackId: 'car', videoId: 'video000001', audioFile: '', title: 'Do carro', artist: 'Grupo', album: '', duration: 70,
  };
  read.mockResolvedValue({ ...empty, items: [item], index: 0, itemId: 'one', trackId: 'car' });
  await player.refresh();
  expect(trackFor(item, new Map())).toMatchObject({ title: 'Do carro', artist: 'Grupo', filePath: '' });
  await player.select(trackFor(item, new Map()), [trackFor(item, new Map())], 0);
  expect(queue.mock.lastCall![0].items).toEqual([item]);
  await player.insert(tracks[0], true);
  await new Promise(resolve => setTimeout(resolve));
  expect(queue.mock.lastCall![0].items[0]).toEqual(item);
  const done = { ...item, trackId: 'a', audioFile: 'a.mp3', videoId: undefined };
  read.mockResolvedValue({ ...empty, revision: 9, items: [done], index: 0, itemId: 'one', trackId: 'a' });
  await player.refresh();
  await player.clear();
  expect(queue.mock.lastCall![0].items).toMatchObject([{ itemId: 'one', trackId: 'a', audioFile: 'a.mp3' }]);
});
