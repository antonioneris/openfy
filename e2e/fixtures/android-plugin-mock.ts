import fs from 'fs';
import path from 'path';
import type { Page } from '@playwright/test';

/**
 * Simulates the app's WebView with the OpenFyOnline plugin: the Capacitor bridge,
 * a persistent download queue and audio folder (kept in localStorage, so they
 * survive a reload), the folder picker and the /_capacitor_file_/ server with
 * Range support. It proves the web side only: not extraction, the real file
 * server, the notification or anything else Android does.
 */

export const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36';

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
  type: 'ALBUM', albumId: 'MPREb_album', playlistId: 'OLAK_album', name: 'Álbum Escondido',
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

export interface NativeControls {
  /** Running downloads stay half done until release(). */
  hold: boolean;
  /** Failure of the next download to run, then cleared. */
  fail: { code: string; data?: Record<string, unknown> } | null;
  searchFail: { code: string } | null;
  searchFailed: string[];
  noArtists: boolean;
  lyrics: { synced: string | null; plain: string | null } | null;
  cancelPicker: boolean;
  holdRead: boolean;
  release: () => void;
  releaseRead: () => void;
  /** The download service finishes the queue without telling the page, as when the app is closed. */
  finishSilently: () => void;
}

export interface NativeState {
  calls: [string, Record<string, unknown>][];
  files: string[];
  jobs: { request: Record<string, string>; state: string }[];
  acknowledged: string[];
}

export type NativeWindow = Window & { __native: NativeControls; __players: HTMLAudioElement[] };

export async function installPlugin(page: Page, { folder = [] as PickedFile[] } = {}) {
  const ranges: string[] = [];
  await page.route('https://i.ytimg.com/**', route => route.fulfill({
    body: COVER, contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*' },
  }));
  await page.route('**/_capacitor_file_/**', route => {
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
  });
  await page.route('**/_capacitor_file_/data/covers/**', route => route.fulfill({ body: SAVED_COVER, contentType: 'image/gif' }));
  await page.route('**/_capacitor_file_/pick/**', route => {
    const file = folder[Number(route.request().url().split('/').pop())];
    return file.broken ? route.fulfill({ status: 500 }) : route.fulfill({ body: file.body, contentType: 'application/octet-stream' });
  });

  const picked = folder.map((file, index) => ({
    fileId: String(index), name: file.name, folder: file.folder ?? '', sizeBytes: file.body.length, lastModified: 1_700_000_000_000 + index,
  }));

  await page.addInitScript(({ songs, artists, album, size, picked }) => {
    type Job = {
      request: Record<string, string>; state: string; bytes: number; totalBytes: number | null;
      result: Record<string, unknown> | null; error: unknown;
    };
    type State = { calls: unknown[]; files: string[]; jobs: Job[]; acknowledged: string[] };
    const load = (): State => ({
      calls: [], files: [], jobs: [], acknowledged: [],
      ...JSON.parse(localStorage.getItem('mock-native') || '{}'),
    });
    const update = <T>(change: (state: State) => T): T => {
      const state = load();
      const result = change(state);
      localStorage.setItem('mock-native', JSON.stringify(state));
      return result;
    };

    const callbacks: ((job: Job) => void)[] = [];
    const emit = (job: Job) => callbacks.forEach(callback => callback(JSON.parse(JSON.stringify(job))));
    let waiting: (() => void)[] = [];
    let waitingRead: (() => void)[] = [];

    const file = (audioFile: string) => ({ audioFile, uri: `file:///data/audio/${audioFile}`, mimeType: 'audio/mpeg', sizeBytes: size });
    const setJob = (videoId: string, change: Partial<Job>) => {
      const job = update(state => {
        const found = state.jobs.find(j => j.request.videoId === videoId);
        return found && Object.assign(found, change);
      });
      if (job) emit(job);
    };
    const finish = (videoId: string) => {
      const audioFile = `${videoId}.mp3`;
      update(state => { if (!state.files.includes(audioFile)) state.files.push(audioFile); });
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
        const next = load().jobs.find(j => j.state === 'queued' || j.state === 'running');
        if (!next) break;
        const { videoId } = next.request;
        setJob(videoId, { state: 'running', bytes: Math.ceil(size / 2), totalBytes: size });
        if (controls.hold) await new Promise<void>(resolve => waiting.push(resolve));
        if (!load().jobs.some(j => j.request.videoId === videoId && j.state === 'running')) continue;
        if (controls.fail) {
          setJob(videoId, { state: 'failed', error: controls.fail });
          controls.fail = null;
        } else {
          setJob(videoId, finish(videoId));
        }
      }
      working = false;
    };

    const controls: NativeControls = {
      hold: false,
      fail: null,
      searchFail: null,
      searchFailed: [],
      noArtists: false,
      lyrics: { synced: '[00:00.20]primeiro verso\n[00:02.00]segundo verso', plain: null },
      cancelPicker: false,
      holdRead: false,
      release: () => { controls.hold = false; waiting.forEach(resolve => resolve()); waiting = []; },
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

    type Options = Record<string, unknown> & { videoIds: string[]; audioFile: string; fileId: string; artistId: string };
    const methods: Record<string, (options: Options) => Promise<unknown>> = {
      async search() {
        if (controls.searchFail) throw Object.assign(new Error('search failed'), controls.searchFail);
        const failed = controls.searchFailed;
        return {
          songs: failed.includes('songs') ? [] : songs,
          artists: failed.includes('artists') || controls.noArtists ? [] : artists,
          albums: [album],
          playlists: [],
          failed,
        };
      },
      async getArtist({ artistId }) {
        const artist = artists.find(a => a.artistId === artistId)!;
        return { artistId, name: artist.name, thumbnails: artist.thumbnails, songs: songs.slice(0, 2), albums: [album] };
      },
      async enqueueDownloads({ requests }) {
        for (const request of requests as Record<string, string>[]) {
          const job = update(state => {
            const found = state.jobs.find(j => j.request.videoId === request.videoId);
            if (found && found.state !== 'failed') return null;
            const fresh: Job = { request, state: 'queued', bytes: 0, totalBytes: null, result: null, error: null };
            if (found) return Object.assign(found, fresh);
            state.jobs.push(fresh);
            return fresh;
          });
          if (job) emit(job);
        }
        void work();
      },
      async listDownloads() {
        return { jobs: load().jobs };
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
          state.files = state.files.filter(name => name !== audioFile);
          return had ? size : 0;
        });
        return { freedBytes };
      },
      async pickFolder() {
        return { folder: controls.cancelPicker ? null : { name: 'Minhas Músicas', files: picked } };
      },
      async readPickedFile({ fileId }) {
        if (controls.holdRead) await new Promise<void>(resolve => waitingRead.push(resolve));
        return { uri: `file:///pick/${fileId}`, mimeType: '' };
      },
      async releaseFolder() {},
    };

    Object.assign(window, {
      androidBridge: { postMessage() {} },
      Capacitor: {
        PluginHeaders: [{
          name: 'OpenFyOnline',
          methods: [
            ...Object.keys(methods).map(name => ({ name, rtype: 'promise' })),
            { name: 'addListener', rtype: 'callback' },
            { name: 'removeListener', rtype: 'callback' },
          ],
        }],
        nativePromise(_plugin: string, method: string, options: Options) {
          update(state => { state.calls.push([method, options ?? {}]); });
          return methods[method](options);
        },
        nativeCallback(_plugin: string, method: string, options: { eventName: string }, callback: (job: Job) => void) {
          update(state => { state.calls.push([method, options]); });
          if (method === 'addListener') callbacks.push(callback);
          return String(callbacks.length);
        },
        convertFileSrc: (uri: string) => uri.replace('file://', '/_capacitor_file_'),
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

    if (load().jobs.some(j => j.state === 'queued' || j.state === 'running')) void work();
  }, { songs: SONGS, artists: ARTISTS, album: ALBUM, size: AUDIO.length, picked });

  return { ranges };
}

export const nativeState = (page: Page) => page.evaluate(
  () => ({ calls: [], files: [], jobs: [], acknowledged: [], ...JSON.parse(localStorage.getItem('mock-native') || '{}') }) as NativeState,
);
