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
  /** Who the album belongs to; absent for a loose song. */
  albumArtist?: string;
  coverUrl: string;
  /** Seconds. */
  duration: number | null;
}

export type DownloadErrorCode = NativeErrorCode | 'SAVE_FAILED';

export interface DownloadFailure {
  code: DownloadErrorCode;
  data?: NativeErrorData;
}

/** A download the app has not yet put in the library. */
export type DownloadState = { title: string; artist: string; coverUrl: string } & (
  /** retryAt (epoch ms) is set while waiting to try again by itself. */
  | { status: 'queued'; attempts: number; retryAt: number | null }
  | { status: 'downloading'; bytes: number; totalBytes: number | null }
  | { status: 'saving' }
  | { status: 'failed'; error: DownloadFailure }
);

/** 0 to 100, or null while the size is unknown. */
export const downloadPercent = (state: DownloadState): number | null =>
  state.status === 'downloading' && state.totalBytes
    ? Math.min(100, Math.floor((state.bytes / state.totalBytes) * 100))
    : null;

export function downloadLabel(state: DownloadState): string {
  if (state.status === 'queued') return state.retryAt ? 'Aguardando nova tentativa' : 'Na fila';
  if (state.status === 'saving') return 'Salvando';
  if (state.status === 'failed') return 'Falhou';
  const percent = downloadPercent(state);
  return percent === null ? 'Baixando' : `Baixando ${percent}%`;
}
