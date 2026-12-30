import fs from 'fs';
import path from 'path';
import type { Page } from '@playwright/test';

/**
 * Simulates the app's WebView with the OpenFyOnline plugin: the Capacitor bridge,
 * the native audio folder (kept in localStorage, so it survives a reload) and
 * the /_capacitor_file_/ server with Range support. It proves the web side only:
 * not extraction, the real file server or anything Android does.
 */

export const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36';

const AUDIO = fs.readFileSync(path.join(process.cwd(), 'e2e', 'fixtures', 'test-library', 'test-song-2.mp3'));
const COVER = fs.readFileSync(path.join(process.cwd(), 'public', 'icon.png'));

export const SONGS = ['Primeira Canção', 'Segunda Canção', 'Terceira Canção', 'Quarta Canção'].map((name, index) => ({
  type: 'SONG',
  videoId: `video00000${index + 1}`,
  name,
  artist: { artistId: null, name: `Artista ${index + 1}` },
  album: null,
  duration: 4,
  thumbnails: [{ url: `https://i.ytimg.com/vi/video00000${index + 1}/hqdefault.jpg`, width: 480, height: 360 }],
}));

export interface NativeControls {
  /** Downloads wait for release(). */
  hold: boolean;
  /** Rejection for the next download, then cleared. */
  fail: { code: string; data?: Record<string, unknown> } | null;
  searchFail: { code: string } | null;
  release: () => void;
}

export interface NativeState {
  calls: [string, Record<string, unknown>][];
  files: string[];
}

export type NativeWindow = Window & { __native: NativeControls; __players: HTMLAudioElement[] };

export async function installPlugin(page: Page) {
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

  await page.addInitScript(({ songs, size }) => {
    const load = (): NativeState => JSON.parse(localStorage.getItem('mock-native') || '{"calls":[],"files":[]}');
    const save = (state: NativeState) => localStorage.setItem('mock-native', JSON.stringify(state));
    let waiting: (() => void)[] = [];
    const controls: NativeControls = {
      hold: false,
      fail: null,
      searchFail: null,
      release: () => { waiting.forEach(resolve => resolve()); waiting = []; },
    };
    (window as unknown as NativeWindow).__native = controls;

    const file = (audioFile: string) => ({ audioFile, uri: `file:///data/audio/${audioFile}`, mimeType: 'audio/mpeg', sizeBytes: size });
    const methods: Record<string, (options: Record<string, string>) => Promise<unknown>> = {
      async searchSongs() {
        if (controls.searchFail) throw Object.assign(new Error('search failed'), controls.searchFail);
        return { songs };
      },
      async downloadSong({ videoId }) {
        if (controls.hold) await new Promise<void>(resolve => waiting.push(resolve));
        if (controls.fail) {
          const failure = controls.fail;
          controls.fail = null;
          throw Object.assign(new Error('download failed'), failure);
        }
        const audioFile = `${videoId}.mp3`;
        const state = load();
        if (!state.files.includes(audioFile)) state.files.push(audioFile);
        save(state);
        return { ...file(audioFile), videoId, itag: 140, duration: 4 };
      },
      async getAudioFile({ audioFile }) {
        if (!load().files.includes(audioFile)) throw Object.assign(new Error('gone'), { code: 'NOT_FOUND' });
        return file(audioFile);
      },
      async deleteAudioFile({ audioFile }) {
        const state = load();
        const freedBytes = state.files.includes(audioFile) ? size : 0;
        state.files = state.files.filter(name => name !== audioFile);
        save(state);
        return { freedBytes };
      },
    };

    Object.assign(window, {
      androidBridge: { postMessage() {} },
      Capacitor: {
        PluginHeaders: [{ name: 'OpenFyOnline', methods: Object.keys(methods).map(name => ({ name, rtype: 'promise' })) }],
        nativePromise(_plugin: string, method: string, options: Record<string, string>) {
          const state = load();
          state.calls.push([method, options]);
          save(state);
          return methods[method](options);
        },
        convertFileSrc: (uri: string) => uri.replace('file://', '/_capacitor_file_'),
      },
    });

    const NativeAudio = window.Audio;
    const players: HTMLAudioElement[] = [];
    (window as unknown as NativeWindow).__players = players;
    window.Audio = function () {
      const player = new NativeAudio();
      players.push(player);
      return player;
    } as unknown as typeof Audio;
  }, { songs: SONGS, size: AUDIO.length });

  return { ranges };
}

export const nativeState = (page: Page) => page.evaluate(
  () => JSON.parse(localStorage.getItem('mock-native') || '{"calls":[],"files":[]}') as NativeState,
);
