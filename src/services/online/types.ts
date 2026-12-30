/**
 * Online features as the screens see them. Screens check capabilities, never the
 * platform: each feature exists only where it actually works.
 */
import type { NativeErrorCode, NativeErrorData } from './nativePlugin';

export interface OnlineCapabilities {
  search: {
    songs: boolean;
    artists: boolean;
    albums: boolean;
    playlists: boolean;
    autocomplete: boolean;
  };
  download: {
    single: boolean;
    /** Albums and playlists, through the staged batch pipeline. */
    collection: boolean;
    /** Where files go: a library folder chosen by the user, or app-private storage. */
    target: 'library-folder' | 'app-storage';
  };
  spotify: boolean;
  cast: boolean;
}

export interface DownloadRequest {
  videoId: string;
  name: string;
  artist: string;
  album: string;
  coverUrl: string;
  /** Seconds. */
  duration: number | null;
}

export type DownloadErrorCode = NativeErrorCode | 'SAVE_FAILED';

export interface DownloadFailure {
  code: DownloadErrorCode;
  data?: NativeErrorData;
}

export type DownloadState =
  | { status: 'downloading' }
  | { status: 'done' }
  | { status: 'failed'; error: DownloadFailure };
