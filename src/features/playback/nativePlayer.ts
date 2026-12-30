import { OpenFyOnline, type NativePlayerOptions, type NativePlayerState, type NativeQueueItem } from '../../services/online/nativePlugin';
import type { Track } from '../../shared/types';
import { getUpNext } from '../../utils/recommendations';
import { restoreOrder, shuffledQueue, shuffleRemaining } from '../queue/shuffle';

type Entry = { itemId: string; track: Track };
type Snapshot = NativePlayerState & { items: NativeQueueItem[] };
type Command = Parameters<typeof OpenFyOnline.playerCommand>[0];

export function positionAt(state: NativePlayerState, now: number) {
  const position = state.position + (state.playing ? Math.max(0, now - state.at) / 1000 : 0);
  return state.duration > 0 ? Math.min(position, state.duration) : position;
}

function entry(track: Track): Entry {
  return { itemId: crypto.randomUUID(), track };
}

/** Known only to the native queue, like a song chosen in the car and still downloading. */
export const isOutsideLibrary = (track: Track) => !track.filePath;

const isDownloading = (track: Track) => !track.audioFile && !!track.videoId && isOutsideLibrary(track);

const text = (value: string | undefined) => String(value ?? '').slice(0, 1000);

function toItem({ itemId, track }: Entry): NativeQueueItem[] {
  if (!track.audioFile && !isDownloading(track)) return [];
  return [{
    itemId, trackId: track.id, audioFile: track.audioFile ?? '',
    ...(!track.audioFile && { videoId: track.videoId }),
    // Validated natively, where one bad row refuses the whole queue.
    title: text(track.title), artist: text(track.artist), album: text(track.album),
    duration: Number.isFinite(track.duration) ? Math.min(86_400, Math.max(0, track.duration)) : 0,
  }];
}

export function trackFor(item: NativeQueueItem, tracks: Map<string, Track>): Track {
  return tracks.get(item.trackId) ?? {
    id: item.trackId, title: item.title, artist: item.artist, album: item.album,
    duration: item.duration, audioFile: item.audioFile, videoId: item.videoId, fileName: '', filePath: '',
    lastModified: 0, hasLrcFile: false,
  };
}

interface PlayerAccess {
  tracks(): Track[];
  autoplay(): boolean;
  publish(snapshot: Snapshot): void;
  next(id: string | undefined): void;
  copy(id: string): Promise<void>;
  missing(track: Track): void;
  failed(error: unknown): void;
  /** A song was chosen and the native side refused to play it. */
  refused(error: unknown): void;
}

export function createNativePlayer(access: PlayerAccess) {
  let state: Snapshot | undefined;
  let plan: Entry[] = [];
  let original: Entry[] = [];
  let start = 0;
  let selected: string | null = null;
  let shuffle = false;
  let repeat: NativePlayerState['repeat'] = 'none';
  let recent: Track[] = [];
  let chain = Promise.resolve();
  let writes = 0;
  let selection = 0;
  let reading = false;
  let requested: NativePlayerState | undefined;
  let upNext: NativeQueueItem[] = [];
  let dirtyLibrary = false;
  let nextKey = '';

  function send(task: () => Promise<void>) {
    const result = chain.then(task).catch(error => {
      access.failed(error);
      if (writes === 0 && !reading) void refresh();
    });
    chain = result;
    return result;
  }

  function suggestions() {
    const current = state?.items[state.index];
    const enabled = access.autoplay() && current && !state?.shuffle && state?.repeat === 'none';
    const tracks = access.tracks();
    const next = enabled ? getUpNext(tracks, trackFor(current, new Map(tracks.map(t => [t.id, t]))),
      recent, { now: Date.now(), seed: 0 }).filter(track => track.audioFile) : [];
    const key = JSON.stringify([state?.revision, current?.itemId, next.map(t => [t.id, t.audioFile, t.title, t.artist, t.album, t.duration])]);
    if (nextKey === key) return;
    nextKey = key;
    upNext = next.flatMap(track => toItem(entry(track)));
    const items = upNext;
    access.next(items[0]?.trackId);
    void send(async () => {
      if (items === upNext) await OpenFyOnline.setUpNext({ items });
    });
  }

  function accept(next: NativePlayerState, items: NativeQueueItem[], fromWrite = false) {
    if (state && (next.revision < state.revision || (next.revision === state.revision && next.at < state.at))) return;
    const previous = state?.items[state.index];
    if (previous && previous.trackId !== next.trackId) {
      const track = access.tracks().find(t => t.id === previous.trackId);
      if (track) recent = [...recent.filter(t => t.id !== track.id).slice(-9), track];
    }
    const changed = state?.revision !== next.revision;
    const modeChanged = state?.shuffle !== next.shuffle || state?.repeat !== next.repeat;
    state = { ...next, items };
    if (!writes) {
      selected = next.itemId;
      shuffle = next.shuffle;
      repeat = next.repeat;
      if (changed && !fromWrite) {
        const tracks = new Map(access.tracks().map(t => [t.id, t]));
        plan = items.map(item => ({ itemId: item.itemId, track: trackFor(item, tracks) }));
        original = plan;
        start = next.index;
      }
    }
    if (writes) return;
    access.publish(state);
    if (changed || modeChanged || previous?.itemId !== next.itemId || nextKey === '') suggestions();
  }

  function refresh() {
    const read = async () => {
      const snapshot = await OpenFyOnline.getPlayerState();
      accept(snapshot, snapshot.items);
    };
    if (reading) return chain;
    reading = true;
    return send(async () => {
      try {
        await read();
        if (requested && (!state || requested.revision > state.revision)) await read();
        if (requested && requested.revision === state?.revision && requested.at > state.at) accept(requested, state.items);
      } catch (error) {
        access.failed(error);
      } finally {
        requested = undefined;
        reading = false;
      }
    });
  }

  function changed(event: NativePlayerState) {
    if (state && (event.revision < state.revision || (event.revision === state.revision && event.at < state.at))) return;
    if (event.revision === state?.revision && event.at === state.at) {
      if (event.itemId !== state.itemId || event.playing !== state.playing || event.position !== state.position ||
          event.sleep !== state.sleep || event.repeat !== state.repeat || event.shuffle !== state.shuffle ||
          event.guitar !== state.guitar || event.pitch !== state.pitch ||
          event.loop?.a !== state.loop?.a || event.loop?.b !== state.loop?.b) void refresh();
      return;
    }
    if (event.revision === state?.revision && !writes) {
      accept(event, state.items);
    } else {
      if (!requested || event.revision > requested.revision ||
          (event.revision === requested.revision && event.at > requested.at)) requested = event;
      void refresh();
    }
  }

  function options(value: NativePlayerOptions) {
    return send(async () => { await OpenFyOnline.setPlayerOptions(value); });
  }

  function command(value: Command) {
    return send(async () => {
      const result = await OpenFyOnline.playerCommand(value);
      if (state?.revision === result.revision) accept(result, state.items);
      else changed(result);
    });
  }

  function itemsFor(entries: Entry[]) {
    const tracks = new Map(access.tracks().map(t => [t.id, t]));
    return entries.flatMap(item => toItem({ ...item, track: tracks.get(item.track.id) ?? item.track }));
  }

  function replace(entries: Entry[], target: string | null, play = false) {
    plan = entries;
    selected = target;
    const items = itemsFor(entries);
    const index = items.findIndex(item => item.itemId === target);
    if (target && index < 0) return;
    writes++;
    return send(async () => {
      const previousId = state?.itemId;
      let result: NativePlayerState;
      try {
        result = await OpenFyOnline.setQueue({ items, index, position: 0, play });
      } catch (error) {
        if (play) access.refused(error);
        throw error;
      } finally {
        writes--;
      }
      nextKey = '';
      accept(result, items, true);
      if (dirtyLibrary && !writes) libraryChanged();
      if (play && !result.playing && result.itemId === target && previousId === target) {
        const resumed = await OpenFyOnline.playerCommand({ action: 'play' });
        if (resumed.revision === result.revision) accept(resumed, items);
      }
    });
  }

  async function select(track: Track, list: Track[], index?: number, keep = false) {
    const request = ++selection;
    if (!track.audioFile && !isDownloading(track) && !access.tracks().find(t => t.id === track.id)?.audioFile) {
      await access.copy(track.id);
      if (request !== selection) return;
      const fresh = access.tracks().find(t => t.id === track.id);
      if (!fresh?.audioFile) {
        if (fresh) access.missing(fresh);
        return;
      }
    }
    if (state?.sleep === 'end') void options({ sleep: null });
    if (keep || (index !== undefined && list.length === state?.items.length &&
        list.every((item, i) => item.id === state?.items[i].trackId))) {
      const target = keep ? selected : state?.items[index!]?.itemId;
      if (target && plan.some(item => item.itemId === target && item.track.id === track.id)) {
        await replace(plan, target, true);
        return;
      }
    }
    const position = index !== undefined && list[index]?.id === track.id ? index : list.findIndex(item => item.id === track.id);
    original = (position < 0 ? [track, ...list] : list).map(entry);
    start = Math.max(0, position);
    const target = original[start];
    const entries = shuffle ? shuffledQueue(original, start, true) : original;
    if (shuffle) start = 0;
    await replace(entries, target.itemId, true);
  }

  function edit(change: (entries: Entry[], index: number) => void) {
    const entries = [...plan];
    const index = entries.findIndex(item => item.itemId === selected);
    change(entries, index);
    const current = entries.find(item => item.itemId === selected);
    const playable = (item: Entry) => toItem(item).length > 0;
    const target = current ?? entries.slice(index).find(playable) ?? entries.find(playable);
    if (!target) return replace([], null);
    return replace(entries, target.itemId, !current && !!state?.playing);
  }

  function libraryChanged() {
    if (!state) return;
    dirtyLibrary = writes > 0;
    if (dirtyLibrary) return;
    const items = itemsFor(plan);
    const previous = state.items;
    if (items.length !== previous.length || items.some((item, index) => item.audioFile !== previous[index].audioFile)) {
      void replace(plan, selected);
    } else suggestions();
  }

  return {
    changed, refresh, options, command, select, libraryChanged,
    get state() { return state; },
    toggle() { return command({ action: state?.playing ? 'pause' : 'play' }); },
    toggleRepeat() {
      repeat = repeat === 'none' ? 'all' : repeat === 'all' ? 'one' : 'none';
      return options({ repeat });
    },
    toggleShuffle() {
      shuffle = !shuffle;
      void options({ shuffle });
      const index = plan.findIndex(item => item.itemId === selected);
      if (index < 0) return;
      if (shuffle) original = plan;
      const entries = shuffle ? shuffleRemaining(plan, index, Math.min(start, index)) : restoreOrder(plan, index, original);
      start = 0;
      return replace(entries, selected);
    },
    insert(track: Track, next: boolean) {
      const item = entry(track);
      if (!selected) void select(track, [track]);
      else void edit((entries, index) => entries.splice(next ? index + 1 : entries.length, 0, item));
      return () => {
        const index = plan.findIndex(t => t.itemId === item.itemId);
        if (index > plan.findIndex(t => t.itemId === selected)) void edit(entries => entries.splice(index, 1));
      };
    },
    remove(index: number) {
      const id = state?.items[index]?.itemId;
      if (id) return edit(entries => {
        const position = entries.findIndex(item => item.itemId === id);
        if (position >= 0) entries.splice(position, 1);
      });
    },
    clear() {
      return replace(plan.filter(item => item.itemId === selected), selected);
    },
    reorder(from: number, to: number) {
      const first = state?.items[from]?.itemId;
      const last = state?.items[to]?.itemId;
      if (!first || !last || first === last) return;
      return edit(entries => {
        const source = entries.findIndex(item => item.itemId === first);
        const destination = entries.findIndex(item => item.itemId === last);
        if (source < 0 || destination < 0) return;
        const [item] = entries.splice(source, 1);
        entries.splice(destination, 0, item);
      });
    },
    removeTracks(ids: Set<string>) {
      selection++;
      if (!plan.some(item => ids.has(item.track.id))) return;
      return edit(entries => {
        for (let i = entries.length - 1; i >= 0; i--) {
          if (ids.has(entries[i].track.id)) entries.splice(i, 1);
        }
      });
    },
  };
}
