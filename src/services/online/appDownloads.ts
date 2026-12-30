/**
 * Downloads into app storage. The state lives here, not in a screen, because a
 * download goes on after the user leaves. Stage 2 replaces the inside of this
 * with the native queue (list and acknowledge) behind the same interface.
 */
import { OpenFyOnline, type NativeAudioFile, type NativeDownload } from './nativePlugin';
import { toFailure } from './errors';
import type { DownloadFailure, DownloadRequest, DownloadState } from './types';

/** Adds a finished file to the library; throws { code } if it cannot. */
export type SaveDownload = (download: NativeDownload, request: DownloadRequest) => Promise<void>;

export type DownloadOutcome = { ok: true } | { ok: false; error: DownloadFailure };

let states: Readonly<Record<string, DownloadState>> = {};
const listeners = new Set<() => void>();
const running = new Map<string, Promise<DownloadOutcome>>();
let saveDownload: SaveDownload | null = null;

function setState(videoId: string, state: DownloadState) {
  states = { ...states, [videoId]: state };
  listeners.forEach(listener => listener());
}

/** Whether this WebView plays Opus in WebM, the fallback when there is no M4A. */
const canPlayWebm = () => document.createElement('audio').canPlayType('audio/webm; codecs="opus"') !== '';

async function run(request: DownloadRequest): Promise<DownloadOutcome> {
  try {
    const download = await OpenFyOnline.downloadSong({ videoId: request.videoId, allowWebm: canPlayWebm() });
    if (!saveDownload) throw { code: 'SAVE_FAILED' };
    await saveDownload(download, request);
    setState(request.videoId, { status: 'done' });
    return { ok: true };
  } catch (err) {
    console.error('Download failed:', err);
    const error = toFailure(err);
    setState(request.videoId, { status: 'failed', error });
    return { ok: false, error };
  } finally {
    running.delete(request.videoId);
  }
}

export const appDownloads = {
  getStates: () => states,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  setSaveHandler(handler: SaveDownload | null) {
    saveDownload = handler;
  },
  /** A second request for a running download joins it. */
  download(request: DownloadRequest): Promise<DownloadOutcome> {
    const current = running.get(request.videoId);
    if (current) return current;
    setState(request.videoId, { status: 'downloading' });
    const promise = run(request);
    running.set(request.videoId, promise);
    return promise;
  },
  getAudioFile: (audioFile: string): Promise<NativeAudioFile> => OpenFyOnline.getAudioFile({ audioFile }),
  async deleteAudioFile(audioFile: string): Promise<void> {
    await OpenFyOnline.deleteAudioFile({ audioFile });
  },
};

export type AppDownloads = typeof appDownloads;
