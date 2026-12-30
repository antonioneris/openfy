/**
 * Contract between the web app and the native Android plugin "OpenFyOnline"
 * (android/app/src/main/java/com/openfy/player/online). Keep both in step.
 *
 * Every value sent from here is validated again in Kotlin. The web side never
 * sends stream URLs, paths or file names it made up.
 */
import { registerPlugin } from '@capacitor/core';

export const NATIVE_PLUGIN_NAME = 'OpenFyOnline';

export type NativeErrorCode =
  | 'OFFLINE'
  | 'NO_SPACE'
  | 'UNAVAILABLE' // removed, private, members only, paid, age or region restricted
  | 'RATE_LIMITED' // HTTP 429 or a "confirm you're not a bot" check; never worked around
  | 'EXTRACTOR_OUTDATED' // parsing failure or a persistent HTTP 403 on the audio
  | 'INTERRUPTED'
  | 'CANCELLED'
  | 'INVALID_INPUT'
  | 'UNSUPPORTED_FORMAT'
  | 'NOT_FOUND' // the audio file is not on the device
  | 'UNKNOWN';

/** Facts about a failed download, without URLs, so a failure can be reported. */
export interface NativeErrorData {
  detail?: string;
  httpStatus?: number;
  itag?: number;
  bytes?: number;
  totalBytes?: number;
  attempts?: number;
}

/** Shape of a rejected plugin call. */
export interface NativeError {
  code?: NativeErrorCode;
  message: string;
  data?: NativeErrorData;
}

export interface NativeThumbnail {
  url: string;
  width: number;
  height: number;
}

/** Same fields the desktop search returns, so screens read both alike. */
export interface NativeSong {
  type: 'SONG';
  videoId: string;
  name: string;
  artist: { artistId: string | null; name: string };
  /** The extractor does not report the album in song searches. */
  album: { albumId: string; name: string } | null;
  /** Seconds. */
  duration: number | null;
  /** Smallest first. */
  thumbnails: NativeThumbnail[];
}

export interface NativeAudioFile {
  /** Opaque name inside the app's private audio folder; this is what gets stored. */
  audioFile: string;
  /** file:// URI for Capacitor.convertFileSrc. Resolve it when playing, never store it. */
  uri: string;
  mimeType: string;
  sizeBytes: number;
}

export interface NativeDownload extends NativeAudioFile {
  videoId: string;
  itag: number;
  /** Seconds, from the extractor. */
  duration: number | null;
}

/** Stage 1. Progress, queue, collections, cover and lyrics are added in stages 2 and 3. */
export interface OpenFyOnlinePlugin {
  searchSongs(options: { query: string }): Promise<{ songs: NativeSong[] }>;

  /**
   * Downloads one song and resolves when the file is complete and renamed.
   * Returns the existing file if it is already there. A second call for the
   * same video while one is running joins it. `allowWebm` says whether this
   * WebView can play Opus in WebM; without it only M4A/AAC is used.
   */
  downloadSong(options: { videoId: string; allowWebm: boolean }): Promise<NativeDownload>;

  /** Rejects with NOT_FOUND if the file is gone. */
  getAudioFile(options: { audioFile: string }): Promise<NativeAudioFile>;

  /** Idempotent: a missing file frees 0 bytes. */
  deleteAudioFile(options: { audioFile: string }): Promise<{ freedBytes: number }>;
}

export const OpenFyOnline = registerPlugin<OpenFyOnlinePlugin>(NATIVE_PLUGIN_NAME);
