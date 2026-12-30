/**
 * Contract between the web app and the native Android plugin "OpenFyOnline"
 * (android/app/src/main/java/com/openfy/player/online). Keep both in step.
 *
 * Every value sent from here is validated again in Kotlin. The web side never
 * sends stream URLs, paths or file names it made up.
 */
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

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
  /** Opaque audio name; this is what gets stored. */
  audioFile: string;
  /** file:// or content:// URI for Capacitor.convertFileSrc. Resolve it when playing, never store it. */
  uri: string;
  mimeType: string;
  sizeBytes: number;
}

export interface NativeArtist {
  type: 'ARTIST';
  artistId: string;
  name: string;
  thumbnails: NativeThumbnail[];
}

/** Albums and playlists open from their playlistId; for albums, albumId equals playlistId. */
export interface NativeAlbum {
  type: 'ALBUM';
  albumId: string;
  playlistId: string;
  name: string;
  artist: { artistId: string | null; name: string };
  thumbnails: NativeThumbnail[];
}

export interface NativePlaylist {
  type: 'PLAYLIST';
  playlistId: string;
  name: string;
  artist: { artistId: string | null; name: string };
  thumbnails: NativeThumbnail[];
}

export interface NativeSearchResult {
  songs: NativeSong[];
  artists: NativeArtist[];
  albums: NativeAlbum[];
  playlists: NativePlaylist[];
  /** Sections that failed while others worked. If all fail the call rejects. */
  failed: ('songs' | 'artists' | 'albums' | 'playlists')[];
}

export interface NativeArtistPage {
  artistId: string;
  name: string;
  thumbnails: NativeThumbnail[];
  songs: NativeSong[];
  albums: NativeAlbum[];
}

/** An album or playlist with every track, all pages read. */
export interface NativeCollectionPage {
  type: 'ALBUM' | 'PLAYLIST';
  playlistId: string;
  name: string;
  artist: { artistId: string | null; name: string };
  thumbnails: NativeThumbnail[];
  /** In the original order, each video once. */
  tracks: NativeSong[];
  /** Entries left out: removed, private or repeated. */
  skipped: number;
  /** True if reading stopped at the size limit. */
  truncated: boolean;
}

/**
 * An album or playlist being downloaded. Kept on disk with the queue, so its
 * order survives the app closing, until acknowledgeCollections.
 */
export interface NativeCollection {
  /** The playlistId. */
  collectionId: string;
  type: 'ALBUM' | 'PLAYLIST';
  name: string;
  artist: string;
  coverUrl: string;
  /** Every wanted track in order, including those already in the library. */
  videoIds: string[];
}

/** What the library row needs; echoed back by the job, so it survives the app closing. */
export interface NativeDownloadRequest {
  videoId: string;
  title: string;
  artist: string;
  album: string;
  /** https cover on a Google image host, or empty. */
  coverUrl: string;
  /** Seconds. */
  duration: number | null;
  /** Whether this WebView plays Opus in WebM; without it only M4A/AAC is used. */
  allowWebm: boolean;
}

export interface NativeDownloadResult extends NativeAudioFile {
  itag: number;
  /** Seconds, from the extractor. */
  duration: number | null;
  /** file:// URI of the cover, or null. Read it before acknowledging. */
  coverUri: string | null;
  /** From lrclib.net; null when not found. Never fails the download. */
  lyrics: { synced: string | null; plain: string | null } | null;
}

export type NativeJobState = 'queued' | 'running' | 'done' | 'failed';

/**
 * The native side owns the queue and keeps it on disk. A finished job stays
 * listed until the web side has saved it in the library and acknowledges it.
 */
export interface NativeJob {
  request: NativeDownloadRequest;
  state: NativeJobState;
  /** Automatic attempts already made. */
  attempts: number;
  /** While queued after a failure: when it runs again, in epoch milliseconds. */
  retryAt: number | null;
  bytes: number;
  /** null until known. */
  totalBytes: number | null;
  /** Only when done. */
  result: NativeDownloadResult | null;
  /** Only when failed. */
  error: { code: NativeErrorCode; data?: NativeErrorData } | null;
}

export interface NativePickedFile {
  /** Opaque; valid until releaseFolder. */
  fileId: string;
  /** File name only. */
  name: string;
  /** Folder relative to the picked one, "" at its root, "/" separated. */
  folder: string;
  sizeBytes: number;
  lastModified: number;
}

export interface MusicFolder {
  name: string;
  available: boolean;
}

export interface MoveItem {
  audioFile: string;
  title: string;
  artist: string;
  album: string;
}

export interface BackupTrack {
  id: string;
  favorite: boolean;
  playCount: number;
  lastPlayed: number;
  path?: string;
  audioFile?: string;
  videoId?: string;
  title?: string;
  artist?: string;
  album?: string;
  duration?: number;
  lyrics?: string;
  missing?: boolean;
}

export interface LibraryBackup {
  version: 1;
  tracks: BackupTrack[];
  playlists: { id: string; name: string; trackIds: string[]; ytPlaylistId?: string }[];
}

export interface BackupRead {
  backupError?: boolean;
  revision: string;
  backup: LibraryBackup | null;
}

export interface NativePlayback {
  title: string;
  artist: string;
  album: string;
  playing: boolean;
  position: number;
  duration: number;
  hasPrevious: boolean;
  hasNext: boolean;
  cover?: string;
}

export type MediaAction = { action: 'play' | 'pause' | 'next' | 'previous' | 'seek'; position?: number };

export interface OpenFyOnlinePlugin {
  search(options: { query: string }): Promise<NativeSearchResult>;
  getArtist(options: { artistId: string }): Promise<NativeArtistPage>;

  /**
   * Reads every page of an album or playlist. UNAVAILABLE when it is private or
   * gone; INVALID_INPUT for ids that need an account or never end (mixes).
   */
  getCollection(options: { playlistId: string }): Promise<NativeCollectionPage>;

  /**
   * Adds songs to the queue, in order, and resolves once they are stored; the
   * outcome comes through the jobs. A video already queued or running is left
   * alone; a failed one restarts. Asks for the notification permission the
   * first time and goes on if it is denied.
   */
  enqueueDownloads(options: {
    requests: NativeDownloadRequest[];
    /** Stored in the same write as the requests; replaces one with the same id. */
    collection?: NativeCollection;
  }): Promise<void>;
  /** Every job and collection not yet acknowledged, in queue order. */
  listDownloads(): Promise<{ jobs: NativeJob[]; collections: NativeCollection[] }>;
  /** Stops and forgets queued, running or failed jobs, deleting partial files. */
  cancelDownloads(options: { videoIds: string[] }): Promise<void>;
  /** Forgets done jobs and their cover, keeping the audio. Unknown ids are ignored. */
  acknowledgeDownloads(options: { videoIds: string[] }): Promise<void>;
  /** Forgets collections, not their jobs. Unknown ids are ignored. */
  acknowledgeCollections(options: { collectionIds: string[] }): Promise<void>;
  /** The job as it is now, at most a few times a second; removed jobs are not sent. */
  addListener(event: 'downloadChanged', listener: (job: NativeJob) => void): Promise<PluginListenerHandle>;

  /** Rejects with NOT_FOUND if the file is gone. */
  getAudioFile(options: { audioFile: string; playing?: boolean }): Promise<NativeAudioFile>;

  /** Idempotent: a missing file frees 0 bytes. */
  deleteAudioFile(options: { audioFile: string }): Promise<{ freedBytes: number }>;

  /**
   * System folder picker, subfolders included. Lists only audio and .lrc files.
   * folder is null when the user cancels.
   */
  pickFolder(): Promise<{ folder: { name: string; files: NativePickedFile[] } | null } & Partial<BackupRead>>;
  getMusicFolder(): Promise<{ folder: MusicFolder | null }>;
  moveDownloads(options: { items: MoveItem[] }): Promise<void>;
  readBackup(): Promise<BackupRead>;
  writeBackup(options: { backup: LibraryBackup; revision: string }): Promise<{ revision: string }>;
  updatePlayback(options: NativePlayback): Promise<void>;
  stopPlayback(): Promise<void>;
  minimizeApp(): Promise<void>;
  addListener(event: 'mediaAction', listener: (event: MediaAction) => void): Promise<PluginListenerHandle>;
  addListener(event: 'backPressed', listener: () => void): Promise<PluginListenerHandle>;
  /** Copies one picked file to the cache; the previous copy is deleted. */
  readPickedFile(options: { fileId: string }): Promise<{ uri: string; mimeType: string }>;
  /** Drops temporary copies and file ids. The persisted grant stays. */
  releaseFolder(): Promise<void>;
}

export const OpenFyOnline = registerPlugin<OpenFyOnlinePlugin>(NATIVE_PLUGIN_NAME);
