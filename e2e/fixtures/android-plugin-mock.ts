import fs from 'fs';
import path from 'path';
import type { Page } from '@playwright/test';
import { PLUGIN_REGISTRY_SCRIPT } from './plugin-mock';
import type { CarLibrary, LibraryBackup, MusicFolder, NativeDownloadRequest, NativeLibraryChange, MoveItem, NativeListening, NativePlayerOptions, NativePlayerState, NativeQueueItem, OpenFyOnlinePlugin } from '../../src/services/online/nativePlugin';

/**
 * Simulates the app's WebView with the OpenFyOnline plugin: the Capacitor bridge,
 * a persistent download queue and audio folder (kept in localStorage, so they
 * survive a reload), the folder picker and the /_capacitor_file_/ server with
 * Range support. It proves the web side only: not extraction, the real file
 * server, the notification or anything else Android does.
 */

export const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36';

export const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';

const fixture = (...parts: string[]) => fs.readFileSync(path.join(process.cwd(), ...parts));
const AUDIO = fixture('e2e', 'fixtures', 'test-library', 'test-song-2.mp3');
const COVER = fixture('public', 'icon.png');
/** The cover saved with a download: a GIF, so it cannot be confused with a thumbnail. */
const SAVED_COVER = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');

const thumbnails = (id: string) => [{ url: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, width: 480, height: 360 }];

export const SONGS = ['Primeira Canção', 'Segunda Canção', 'Terceira Canção', 'Quarta Canção'].map((name, index) => ({
  type: 'SONG',
  videoId: `video00000${index + 1}`,
  name,
  artist: { artistId: null, name: `Artista ${index + 1}` },
  album: null,
  duration: 4,
  thumbnails: thumbnails(`video00000${index + 1}`),
}));

export const ARTISTS = ['Dream Theater', 'Dream Evil'].map((name, index) => ({
  type: 'ARTIST', artistId: `UCartist00000000000000000${index + 1}`, name, thumbnails: thumbnails(`artist${index}`),
}));

const ALBUM = {
  type: 'ALBUM', albumId: 'OLAK_album_0001', playlistId: 'OLAK_album_0001', name: 'Álbum Escondido',
  artist: { artistId: null, name: 'Dream Theater' }, thumbnails: thumbnails('album'),
};

/** A file of the folder the simulated picker returns. */
export interface PickedFile {
  name: string;
  folder?: string;
  body: Buffer;
  /** Reading it fails. */
  broken?: boolean;
}

export const COLLECTION_ALBUM = ALBUM;
export const PLAYLIST = {
  type: 'PLAYLIST', playlistId: 'PLminhalista0001', name: 'Minha Lista',
  artist: { artistId: null, name: 'Antonio' }, thumbnails: thumbnails('playlist'),
};

/** What getCollection returns for a list with these songs. */
export const collectionPage = (
  head: { type: string; playlistId: string; name: string; artist: unknown; thumbnails: unknown },
  count = 4,
) => ({
  type: head.type,
  playlistId: head.playlistId,
  name: head.name,
  artist: head.artist,
  thumbnails: head.thumbnails,
  tracks: Array.from({ length: count }, (_, index) => SONGS[index] ?? {
    ...SONGS[0], videoId: `video${String(index + 1).padStart(6, '0')}`, name: `Faixa ${index + 1}`,
  }),
  skipped: 0,
  truncated: false,
});

export interface NativeControls {
  /** Running downloads stay half done until release(). */
  hold: boolean;
  /** Failure of the next download to run, then cleared. */
  fail: { code: string; data?: Record<string, unknown> } | null;
  searchFail: { code: string } | null;
  searchFailed: string[];
  noArtists: boolean;
  lyrics: { synced: string | null; plain: string | null } | null;
  /** These videos fail every time they run. */
  failIds: string[];
  /** The queue finishes from its end. */
  reverse: boolean;
  collectionFail: { code: string } | null;
  cancelPicker: boolean;
  holdRead: boolean;
  release: () => void;
  releaseRead: () => void;
  /** The download service finishes the queue without telling the page, as when the app is closed. */
  finishSilently: () => void;
  progress: (count: number) => Promise<number>;
  mediaAction: (event: Parameters<OpenFyOnlinePlugin['playerCommand']>[0]) => void;
  silent: boolean;
  end: () => Promise<void>;
  listen: (entry: NativeListening) => void;
  failAck: boolean;
  copyFailure: 'NO_SPACE' | 'INTERRUPTED' | null;
  holdCopy: boolean;
  releaseCopy: () => void;
  emitState: (state: NativePlayerState) => void;
  backPressed: () => void;
  /** A change made on the car screen, announced to the open page. */
  carChange: (change: NativeLibraryChange) => void;
  /** Songs chosen for download on the car screen. */
  carDownload: (requests: NativeDownloadRequest[], collection?: { collectionId: string; videoIds: string[] } & Record<string, unknown>) => void;
  /** A queue built by the car, without sound here. */
  carQueue: (items: NativeQueueItem[], index: number) => void;
}

type Player = NativePlayerState & {
  items: NativeQueueItem[];
  upNext: NativeQueueItem[];
  options: NativePlayerOptions;
  starts: number;
};

export interface NativeState {
  player?: Player;
  listening?: NativeListening[];
  sizes?: Record<string, number>;
  calls: [string, Record<string, unknown>][];
  files: string[];
  musicFolder?: MusicFolder;
  downloadLimit?: number;
  paths?: Record<string, string>;
  backup?: LibraryBackup;
  revision?: string;
  jobs: { request: Record<string, string>; state: string }[];
  acknowledged: string[];
  collections: { collectionId: string; videoIds: string[] }[];
  forgottenCollections: string[];
  carLibrary?: CarLibrary;
  carCovers?: string[];
  carLyrics?: Record<string, string>;
  libraryChanges?: NativeLibraryChange[];
}

export type NativeWindow = Window & { __native: NativeControls; __players: HTMLAudioElement[] };

export async function installPlugin(page: Page, {
  folder = [] as PickedFile[],
  askForFolder = false,
  keepPlaying = false,
  /** The iPhone app's bridge instead of Android's; use it with IPHONE_UA. */
  ios = false,
  pages = [collectionPage(PLAYLIST), collectionPage(ALBUM)] as ReturnType<typeof collectionPage>[],
} = {}) {
  const ranges: string[] = [];
  await page.route('https://i.ytimg.com/**', route => route.fulfill({
    body: COVER, contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*' },
  }));
  const serveAudio = (route: import('@playwright/test').Route) => {
    const range = route.request().headers().range;
    if (!range) return route.fulfill({ body: AUDIO, contentType: 'audio/mpeg', headers: { 'Accept-Ranges': 'bytes' } });
    ranges.push(range);
    const [, from, to] = /bytes=(\d+)-(\d*)/.exec(range)!;
    const start = Number(from);
    const end = to ? Number(to) : AUDIO.length - 1;
    return route.fulfill({
      status: 206,
      body: AUDIO.subarray(start, end + 1),
      contentType: 'audio/mpeg',
      headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${AUDIO.length}` },
    });
  };
  await page.route('**/_capacitor_file_/**', serveAudio);
  await page.route('**/_capacitor_content_/**', serveAudio);
  await page.route('**/_capacitor_file_/data/covers/**', route => route.fulfill({ body: SAVED_COVER, contentType: 'image/gif' }));
  await page.route('**/_capacitor_file_/pick/**', route => {
    const file = folder[Number(route.request().url().split('/').pop())];
    return file.broken ? route.fulfill({ status: 500 }) : route.fulfill({ body: file.body, contentType: 'application/octet-stream' });
  });

  const picked = folder.map((file, index) => ({
    fileId: String(index), name: file.name, folder: file.folder ?? '', sizeBytes: file.body.length, lastModified: 1_700_000_000_000 + index,
  }));

  await page.addInitScript(PLUGIN_REGISTRY_SCRIPT);
  await page.addInitScript(({ songs, artists, album, playlist, pages, size, picked, askForFolder, keepPlaying, ios }) => {
    if (!askForFolder) localStorage.setItem('openfy.musicFolder.asked', '1');
    type Job = {
      request: Record<string, string>; state: string; bytes: number; totalBytes: number | null;
      result: Record<string, unknown> | null; error: unknown; attempts: number; retryAt: number | null;
    };
    type Collection = { collectionId: string; videoIds: string[] };
    type State = {
      player?: Player; listening: NativeListening[]; sizes: Record<string, number>;
      calls: unknown[]; files: string[]; jobs: Job[]; acknowledged: string[];
      musicFolder?: MusicFolder; downloadLimit?: number; paths: Record<string, string>; backup?: LibraryBackup; revision: string;
      collections: Collection[]; forgottenCollections: string[];
      carLibrary?: CarLibrary; carCovers: string[]; carLyrics: Record<string, string>; libraryChanges: NativeLibraryChange[];
    };
    const load = (): State => ({
      listening: [], sizes: {}, calls: [], files: [], jobs: [], acknowledged: [], collections: [], forgottenCollections: [], paths: {}, revision: '', carCovers: [], carLyrics: {}, libraryChanges: [],
      ...JSON.parse(localStorage.getItem('mock-native') || '{}'),
    });
    const update = <T>(change: (state: State) => T): T => {
      const state = load();
      const result = change(state);
      localStorage.setItem('mock-native', JSON.stringify(state));
      return result;
    };

    const callbacks = new Map<string, { name: string; callback: (data: unknown) => void }>();
    let callbackId = 0;
    const dispatch = (name: string, data: unknown) => {
      callbacks.forEach(listener => {
        if (listener.name === name) listener.callback(JSON.parse(JSON.stringify(data)));
      });
    };
    const emit = (job: Job) => dispatch('downloadChanged', job);
    let waiting: (() => void)[] = [];
    let waitingRead: (() => void)[] = [];

    const file = (audioFile: string) => ({
      audioFile, mimeType: 'audio/mpeg', sizeBytes: load().sizes[audioFile] ?? size,
      uri: load().paths[audioFile] ? `content://mock/audio/${audioFile}` : `file:///data/audio/${audioFile}`,
    });
    const move = (state: State, item: MoveItem) => {
      if (!state.musicFolder?.available || state.paths[item.audioFile] || !state.files.includes(item.audioFile)) return;
      const name = [item.artist, item.album || 'Álbum desconhecido', item.title].join('/');
      let path = name + '.m4a';
      let copy = 2;
      while (Object.values(state.paths).includes(path)) path = name + ' (' + copy++ + ').m4a';
      state.paths[item.audioFile] = path;
    };
    const setJob = (videoId: string, change: Partial<Job>) => {
      const job = update(state => {
        const found = state.jobs.find(j => j.request.videoId === videoId);
        return found && Object.assign(found, change);
      });
      if (job) emit(job);
    };
    const finish = (videoId: string) => {
      const audioFile = videoId + (load().musicFolder ? '.m4a' : '.mp3');
      update(state => {
        if (!state.files.includes(audioFile)) state.files.push(audioFile);
        const request = state.jobs.find(job => job.request.videoId === videoId)?.request;
        if (request) move(state, { audioFile, title: request.title, artist: request.artist, album: request.album });
      });
      return {
        state: 'done',
        bytes: size,
        totalBytes: size,
        result: {
          ...file(audioFile), itag: 140, duration: 4,
          coverUri: `file:///data/covers/${videoId}.gif`,
          lyrics: controls.lyrics,
        },
      };
    };

    let working = false;
    const work = async () => {
      if (working) return;
      working = true;
      for (;;) {
        await new Promise(resolve => setTimeout(resolve, 20));
        // Without a plugin that downloads, the songs stay queued.
        if (!registry.listPlugins().plugins.some(p => p.enabled && p.capabilities.includes('audio'))) break;
        const pending = load().jobs.filter(j => j.state === 'queued' || j.state === 'running');
        const next = controls.reverse ? pending[pending.length - 1] : pending[0];
        if (!next) break;
        const { videoId } = next.request;
        setJob(videoId, { state: 'running', bytes: Math.ceil(size / 2), totalBytes: size });
        if (controls.hold) await new Promise<void>(resolve => waiting.push(resolve));
        if (!load().jobs.some(j => j.request.videoId === videoId && j.state === 'running')) continue;
        if (controls.failIds.includes(videoId)) {
          setJob(videoId, { state: 'failed', attempts: 3, error: { code: 'UNAVAILABLE' } });
        } else if (controls.fail) {
          setJob(videoId, { state: 'failed', error: controls.fail });
          controls.fail = null;
        } else {
          setJob(videoId, finish(videoId));
        }
      }
      working = false;
    };

    const controls: NativeControls = {
      mediaAction: event => { void command(event); },
      silent: false,
      end: () => advance(true),
      listen: entry => update(state => { state.listening.push(entry); }),
      failAck: false,
      copyFailure: null,
      holdCopy: false,
      releaseCopy: () => { controls.holdCopy = false; releaseCopy?.(); },
      emitState: state => dispatch('playerChanged', state),
      backPressed: () => dispatch('backPressed', {}),
      carChange: change => {
        update(state => { state.libraryChanges.push(change); });
        dispatch('libraryChanged', {});
      },
      carDownload: (requests, collection) => { void methods.enqueueDownloads({ requests, collection } as unknown as Options); },
      carQueue: (items, index) => {
        source++;
        audio?.pause();
        audio = undefined;
        Object.assign(player, {
          items, index, itemId: items[index].itemId, trackId: items[index].trackId,
          duration: items[index].duration, playing: false, revision: player.revision + 1,
        });
        publish();
      },
      hold: false,
      fail: null,
      searchFail: null,
      searchFailed: [],
      noArtists: false,
      lyrics: { synced: '[00:00.20]primeiro verso\n[00:02.00]segundo verso', plain: null },
      failIds: [],
      reverse: false,
      collectionFail: null,
      cancelPicker: false,
      holdRead: false,
      release: () => { controls.hold = false; waiting.forEach(resolve => resolve()); waiting = []; },
      // Progress events of the running song, one per frame; resolves with the time taken.
      progress: async (count: number) => {
        const running = load().jobs.find(j => j.state === 'running')!;
        const start = performance.now();
        for (let i = 1; i <= count; i++) {
          emit({ ...running, bytes: Math.ceil((running.totalBytes! * i) / (count + 1)) });
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
        return performance.now() - start;
      },
      releaseRead: () => { controls.holdRead = false; waitingRead.forEach(resolve => resolve()); waitingRead = []; },
      finishSilently: () => {
        for (const { request, state } of load().jobs) {
          if (state !== 'queued' && state !== 'running') continue;
          const done = finish(request.videoId);
          update(current => { Object.assign(current.jobs.find(j => j.request.videoId === request.videoId)!, done); });
        }
      },
    };
    (window as unknown as NativeWindow).__native = controls;

    type Options = Record<string, unknown> & {
      videoIds: string[]; audioFile: string; fileId: string; artistId: string; playlistId: string;
      collectionIds: string[]; collection?: Collection;
    };
    const saved = load().player;
    const player: Player = keepPlaying && saved ? saved : {
      revision: 0, index: -1, itemId: null, trackId: null, playing: false, position: 0, at: Date.now(),
      duration: 0, repeat: 'none', shuffle: false, sleep: null, items: [], upNext: [], options: {}, starts: 0,
      guitar: false, pitch: 0, loop: null,
    };
    let audio: HTMLAudioElement | undefined;
    let releaseCopy: (() => void) | undefined;
    let copying: { trackId: string; sizeBytes: number; bytes: Uint8Array<ArrayBuffer>; offset: number } | undefined;
    let timer = 0;
    let elapsed = 0;
    let counted = false;
    let last = 0;
    let source = 0;

    function snapshot(): NativePlayerState {
      const { revision, index, itemId, trackId, playing, position, at, duration, repeat, shuffle, sleep, options, loop } = player;
      const guitar = !!options.guitar;
      return { revision, index, itemId, trackId, playing, position, at, duration, repeat, shuffle, sleep,
        guitar, pitch: guitar ? options.pitch ?? 0 : 0, loop: guitar ? loop : null, ...(ios && { verse: !!player.options.verse }) };
    }

    function publish() {
      player.at = Math.max(player.at + 1, Date.now());
      player.position = audio?.currentTime ?? 0;
      update(state => { state.player = player; });
      if (!controls.silent) dispatch('playerChanged', snapshot());
      return snapshot();
    }

    function sample() {
      if (!audio || !player.trackId) return;
      const position = audio.currentTime;
      if (!audio.seeking && player.playing) elapsed += Math.max(0, position - last);
      last = position;
      const plays = Number(!counted && elapsed >= 10);
      if (plays) counted = true;
      if (elapsed > 0 && (plays || !player.playing || audio.ended || elapsed >= 30)) {
        controls.listen({ entryId: crypto.randomUUID(), trackId: player.trackId, at: Date.now(), plays, seconds: elapsed });
        elapsed = 0;
      }
    }

    function applyTimer() {
      window.clearInterval(timer);
      const tick = () => {
        const left = player.sleep === 'end' ? player.duration - (audio?.currentTime ?? 0)
          : typeof player.sleep === 'number' ? (player.sleep - Date.now()) / 1000 : 5;
        if (audio) audio.volume = (player.options.volume ?? 1) * Math.max(0, Math.min(1, left / 5));
        if (left <= 0 && player.sleep !== 'end') {
          player.sleep = null;
          audio?.pause();
          player.playing = false;
          applyTimer();
          publish();
        }
      };
      if (player.sleep !== null) timer = window.setInterval(tick, 100);
      tick();
    }

    async function start(position: number, play: boolean) {
      const token = ++source;
      audio?.pause();
      audio = undefined;
      const item = player.items[player.index];
      player.itemId = item?.itemId ?? null;
      player.trackId = item?.trackId ?? null;
      player.loop = null;
      player.duration = item?.duration ?? 0;
      player.playing = false;
      counted = false;
      elapsed = 0;
      last = position;
      if (!item) return publish();
      if (!load().files.includes(item.audioFile)) {
        publish();
        dispatch('playerError', { itemId: item.itemId, trackId: item.trackId, code: 'NOT_FOUND' });
        return snapshot();
      }
      const element = audio = new Audio();
      const uri = file(item.audioFile).uri;
      element.src = uri.replace('file://', '/_capacitor_file_').replace('content://', '/_capacitor_content_/');
      element.currentTime = position;
      player.starts++;
      applyTimer();
      element.onloadedmetadata = () => {
        if (token !== source) return;
        player.duration = element.duration;
        publish();
      };
      element.ontimeupdate = () => { if (source === token) sample(); };
      element.onseeked = () => {
        if (source === token) {
          last = element.currentTime;
          publish();
        }
      };
      element.onpause = () => {
        if (source !== token || element.ended || !player.playing) return;
        player.playing = false;
        sample();
        publish();
      };
      element.onended = () => { if (source === token) void advance(true); };
      if (play) {
        await element.play();
        if (source === token) player.playing = true;
      }
      return publish();
    }

    async function advance(ended: boolean) {
      if (ended && player.sleep === 'end') {
        player.sleep = null;
        audio?.pause();
        player.playing = false;
        applyTimer();
        publish();
        return;
      }
      if (!ended || player.repeat !== 'one') player.index++;
      if (player.index >= player.items.length) {
        if (player.repeat === 'all') {
          player.index = 0;
          if (player.shuffle) {
            const items = [...player.items];
            const lastItem = items.pop()!;
            for (let i = items.length - 1; i > 0; i--) {
              const j = Math.floor(Math.random() * (i + 1));
              [items[i], items[j]] = [items[j], items[i]];
            }
            player.items = [...items, lastItem];
            player.revision++;
          }
        } else if (ended && !player.shuffle && player.repeat === 'none' && player.upNext.length) {
          player.items = player.upNext;
          player.upNext = [];
          player.index = 0;
          player.revision++;
        } else {
          player.index--;
          if (ended) {
            audio?.pause();
            player.playing = false;
          }
          publish();
          return;
        }
      }
      await start(0, true);
    }

    async function command(value: Parameters<OpenFyOnlinePlugin['playerCommand']>[0]) {
      if (!audio) return snapshot();
      switch (value.action) {
        case 'play':
          await audio.play();
          player.playing = true;
          break;
        case 'pause':
          audio.pause();
          player.playing = false;
          sample();
          break;
        case 'seek':
          audio.currentTime = value.position;
          last = audio.currentTime;
          break;
        case 'markLoop':
          if (!player.options.guitar) break;
          if (!player.loop) player.loop = { a: audio.currentTime, b: null };
          else player.loop = player.loop.b === null ? { a: player.loop.a, b: audio.currentTime } : null;
          break;
        case 'setLoop':
          player.loop = { a: value.a, b: value.b };
          break;
        case 'clearLoop':
          player.loop = null;
          break;
        case 'previous':
          if (audio.currentTime > 3) audio.currentTime = 0;
          else {
            player.index = player.index > 0 ? player.index - 1 : player.repeat === 'all' ? player.items.length - 1 : 0;
            return start(0, true);
          }
          break;
        case 'next':
          await advance(false);
          return snapshot();
        case 'select':
          player.index = player.items.findIndex(item => item.itemId === value.itemId);
          return start(0, true);
      }
      return publish();
    }

    const playerMethods = {
      async getPlayerState() {
        return { ...snapshot(), position: audio?.currentTime ?? player.position, at: Date.now(), items: player.items };
      },
      async setQueue({ items, index, position, play }: Parameters<OpenFyOnlinePlugin['setQueue']>[0]) {
        const same = player.itemId && player.itemId === items[index]?.itemId && audio;
        player.items = items;
        player.index = index;
        player.revision++;
        player.upNext = [];
        return same ? publish() : start(position, play);
      },
      async setUpNext({ items }: { items: NativeQueueItem[] }) {
        player.upNext = items;
        update(state => { state.player = player; });
      },
      playerCommand: command,
      async setPlayerOptions(options: NativePlayerOptions) {
        Object.assign(player.options, options);
        if (options.sleep !== undefined) player.sleep = options.sleep;
        if (options.shuffle !== undefined) player.shuffle = options.shuffle;
        if (options.repeat !== undefined) player.repeat = options.repeat;
        applyTimer();
        publish();
      },
      async stopPlayback() {
        player.items = [];
        player.upNext = [];
        player.index = -1;
        player.revision++;
        await start(0, false);
      },
      async setTrackCover() {},
      async listListening() { return { entries: load().listening }; },
      async acknowledgeListening({ entryIds }: { entryIds: string[] }) {
        if (controls.failAck) throw new Error('Confirmação interrompida');
        update(state => { state.listening = state.listening.filter(entry => !entryIds.includes(entry.entryId)); });
      },
      async beginAudioCopy({ trackId, sizeBytes }: Parameters<OpenFyOnlinePlugin['beginAudioCopy']>[0]) {
        copying = { trackId, sizeBytes, bytes: new Uint8Array(sizeBytes), offset: 0 };
      },
      async appendAudioCopy({ trackId, offset, data }: Parameters<OpenFyOnlinePlugin['appendAudioCopy']>[0]) {
        if (controls.holdCopy) await new Promise<void>(resolve => { releaseCopy = resolve; });
        const failure = controls.copyFailure ?? sessionStorage.getItem('mock-copy-failure');
        if (failure) throw Object.assign(new Error('Cópia interrompida'), { code: failure });
        const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
        if (!copying || copying.trackId !== trackId || offset !== copying.offset || bytes.length > 512 * 1024) {
          throw new Error('Bloco inválido');
        }
        copying.bytes.set(bytes, offset);
        copying.offset += bytes.length;
      },
      async finishAudioCopy({ trackId, sha256 }: Parameters<OpenFyOnlinePlugin['finishAudioCopy']>[0]) {
        if (!copying || copying.trackId !== trackId || copying.sizeBytes !== copying.offset) throw new Error('Cópia incompleta');
        const { bytes, sizeBytes } = copying;
        const hash = await crypto.subtle.digest('SHA-256', bytes);
        const hex = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
        if (hex !== sha256) throw new Error('SHA-256 inválido');
        const name = 'import-' + hex + '.mp3';
        update(state => {
          if (!state.files.includes(name)) state.files.push(name);
          state.sizes[name] = sizeBytes;
        });
        copying = undefined;
        return file(name);
      },
    };

    type Registry = Record<string, (options?: unknown) => { plugins: { enabled: boolean; capabilities: string[] }[] }>;
    const registry = (window as unknown as { __pluginRegistry: (emit: (list: unknown) => void) => Registry })
      .__pluginRegistry(list => { dispatch('pluginsChanged', list); void work(); });
    const pluginMethods = Object.fromEntries(Object.keys(registry)
      .map(name => [name, async (options: Options) => registry[name](options)]));

    const methods: Record<string, (options: Options) => Promise<unknown>> = {
      ...pluginMethods,
      async suggest() { return { suggestions: [], artists: [] }; },
      async resolveLink({ url }) {
        const list = /[?&]list=([\w-]+)/.exec(url as string)?.[1];
        if (list === 'LM') return { link: { kind: 'unsupported', message: 'Listas privadas exigem uma conta.' } };
        return { link: list ? { kind: 'collection', id: list } : null };
      },
      async search() {
        if (controls.searchFail) throw Object.assign(new Error('search failed'), controls.searchFail);
        const failed = controls.searchFailed;
        return {
          songs: failed.includes('songs') ? [] : songs,
          artists: failed.includes('artists') || controls.noArtists ? [] : artists,
          albums: failed.includes('albums') ? [] : [album],
          playlists: failed.includes('playlists') ? [] : [playlist],
          failed,
        };
      },
      async getArtist({ artistId }) {
        const artist = artists.find(a => a.artistId === artistId)!;
        return { artistId, name: artist.name, thumbnails: artist.thumbnails, songs: songs.slice(0, 2), albums: [album] };
      },
      async getCollection({ playlistId }) {
        if (controls.collectionFail) throw Object.assign(new Error('collection failed'), controls.collectionFail);
        const page = pages.find(p => p.playlistId === playlistId);
        if (!page) throw Object.assign(new Error('gone'), { code: 'UNAVAILABLE' });
        return page;
      },
      async enqueueDownloads({ requests, collection }) {
        if (collection) {
          update(state => {
            state.collections = [...state.collections.filter(c => c.collectionId !== collection.collectionId), collection];
          });
        }
        for (const request of requests as Record<string, string>[]) {
          const job = update(state => {
            const found = state.jobs.find(j => j.request.videoId === request.videoId);
            if (found && found.state !== 'failed') return null;
            const fresh: Job = {
              request, state: 'queued', bytes: 0, totalBytes: null, result: null, error: null, attempts: 0, retryAt: null,
            };
            if (found) return Object.assign(found, fresh);
            state.jobs.push(fresh);
            return fresh;
          });
          if (job) emit(job);
        }
        void work();
      },
      async listDownloads() {
        const { jobs, collections } = load();
        return { jobs, collections };
      },
      async acknowledgeCollections({ collectionIds }) {
        update(state => {
          state.collections = state.collections.filter(c => !collectionIds.includes(c.collectionId));
          state.forgottenCollections.push(...collectionIds);
        });
      },
      async cancelDownloads({ videoIds }) {
        update(state => { state.jobs = state.jobs.filter(j => j.state === 'done' || !videoIds.includes(j.request.videoId)); });
        // The cancelled transfer stops waiting.
        waiting.forEach(resolve => resolve());
        waiting = [];
      },
      async acknowledgeDownloads({ videoIds }) {
        update(state => {
          state.jobs = state.jobs.filter(j => j.state !== 'done' || !videoIds.includes(j.request.videoId));
          state.acknowledged.push(...videoIds);
        });
      },
      async getAudioFile({ audioFile }) {
        if (!load().files.includes(audioFile)) throw Object.assign(new Error('gone'), { code: 'NOT_FOUND' });
        return file(audioFile);
      },
      async deleteAudioFile({ audioFile }) {
        const freedBytes = update(state => {
          const had = state.files.includes(audioFile);
          delete state.paths[audioFile];
          state.files = state.files.filter(name => name !== audioFile);
          return had ? size : 0;
        });
        return { freedBytes };
      },
      async getMusicFolder() {
        return { folder: load().musicFolder ?? null };
      },
      async moveDownloads({ items }) {
        update(state => (items as MoveItem[]).forEach(item => move(state, item)));
      },
      async readBackup() {
        const state = load();
        return { backup: state.backup ?? null, revision: state.revision };
      },
      async writeBackup({ backup, revision }) {
        return update(state => {
          if (revision !== state.revision) throw new Error('revisão antiga');
          const data = backup as LibraryBackup;
          const tracks = data.tracks.filter(track => !track.audioFile || state.paths[track.audioFile])
            .map(track => track.audioFile ? { ...track, path: state.paths[track.audioFile] } : track);
          if (!tracks.length && state.backup?.tracks.length) throw new Error('cópia vazia');
          state.backup = { ...data, tracks };
          state.revision = String(Number(state.revision) + 1);
          return { revision: state.revision };
        });
      },
      async pickFolder() {
        if (controls.cancelPicker) return { folder: null };
        return update(state => {
          state.musicFolder = { name: 'Minhas Músicas', available: true };
          for (const row of state.backup?.tracks ?? []) {
            if (row.audioFile && row.path && state.files.includes(row.audioFile)) state.paths[row.audioFile] = row.path;
          }
          const files = picked.filter(item => !Object.values(state.paths).includes(
            item.folder ? item.folder + '/' + item.name : item.name,
          ));
          return { folder: { name: state.musicFolder.name, files }, backup: state.backup ?? null, revision: state.revision };
        });
      },
      async getDownloadLimit() { return { limit: load().downloadLimit ?? 4 }; },
      async setDownloadLimit({ limit }) {
        update(state => { state.downloadLimit = limit as number; });
        return { limit };
      },
      async minimizeApp() {},
      async removeListener({ callbackId }) { callbacks.delete(String(callbackId)); },
      async readPickedFile({ fileId }) {
        if (controls.holdRead) await new Promise<void>(resolve => waitingRead.push(resolve));
        return { uri: `file:///pick/${fileId}`, mimeType: '' };
      },
      async releaseFolder() {},
      async saveCarLibrary({ library }) {
        const { tracks } = library as CarLibrary;
        return update(state => {
          state.carLibrary = library as CarLibrary;
          const keys = new Set(tracks.map(track => track.coverKey).filter(Boolean));
          const words = new Set(tracks.flatMap(track => track.lyricsKey ?? []));
          return {
            missingCovers: [...keys].filter(key => !state.carCovers.includes(key)),
            missingLyrics: [...words].filter(key => !(key in state.carLyrics)),
          };
        });
      },
      async saveCarCover({ coverKey }) {
        update(state => { state.carCovers.push(coverKey as string); });
      },
      async saveCarLyrics({ lyrics }) {
        update(state => {
          for (const { lyricsKey, text } of lyrics as { lyricsKey: string; text: string }[]) state.carLyrics[lyricsKey] = text;
        });
      },
      async listLibraryChanges() { return { changes: load().libraryChanges }; },
      async acknowledgeLibraryChanges({ entryIds }) {
        if (controls.failAck) throw new Error('Confirmação interrompida');
        update(state => {
          state.libraryChanges = state.libraryChanges.filter(c => !(entryIds as string[]).includes(c.entryId));
        });
      },
    };

    const allMethods = { ...methods, ...playerMethods };
    Object.assign(window, {
      ...(ios ? { webkit: { messageHandlers: { bridge: { postMessage() {} } } } } : { androidBridge: { postMessage() {} } }),
      Capacitor: {
        PluginHeaders: [{
          name: 'OpenFyOnline',
          methods: [
            ...Object.keys(allMethods).map(name => ({ name, rtype: 'promise' })),
            { name: 'addListener', rtype: 'callback' },
            { name: 'removeListener', rtype: 'callback' },
          ],
        }],
        nativePromise(_plugin: string, method: string, options: Options) {
          update(state => { state.calls.push([method, options ?? {}]); });
          return Reflect.apply(allMethods[method as keyof typeof allMethods], null, [options]);
        },
        nativeCallback(_plugin: string, method: string, options: { eventName: string }, callback: (data: unknown) => void) {
          update(state => { state.calls.push([method, options]); });
          const id = String(++callbackId);
          if (method === 'addListener') callbacks.set(id, { name: options.eventName, callback });
          return id;
        },
        convertFileSrc: (uri: string) => uri.replace('file://', '/_capacitor_file_').replace('content://', '/_capacitor_content_/'),
      },
    });

    // A saved cover is deleted when its job is acknowledged.
    const nativeFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const id = /\/data\/covers\/(\w+)\./.exec(String(input))?.[1];
      return id && load().acknowledged.includes(id) ? Promise.reject(new Error('gone')) : nativeFetch(input, init);
    };

    const NativeAudio = window.Audio;
    const players: HTMLAudioElement[] = [];
    (window as unknown as NativeWindow).__players = players;
    window.Audio = function () {
      const player = new NativeAudio();
      players.push(player);
      return player;
    } as unknown as typeof Audio;

    if (keepPlaying) {
      window.addEventListener('pagehide', () => {
        publish();
        // Leaving the page pauses its audio; the real player does not notice.
        source++;
      });
      if (player.itemId) {
        const starts = player.starts;
        void start(player.position, player.playing);
        player.starts = starts;
      }
    }
    if (load().jobs.some(j => j.state === 'queued' || j.state === 'running')) void work();
  }, { songs: SONGS, artists: ARTISTS, album: ALBUM, playlist: PLAYLIST, pages, size: AUDIO.length, picked, askForFolder, keepPlaying, ios });

  return { ranges };
}

export const nativeState = (page: Page) => page.evaluate(
  () => ({
    calls: [], files: [], jobs: [], acknowledged: [], collections: [], forgottenCollections: [],
    ...JSON.parse(localStorage.getItem('mock-native') || '{}'),
  }) as NativeState,
);
