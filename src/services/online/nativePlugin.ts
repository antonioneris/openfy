/**
 * Contract between the web app and the native plugin "OpenFyOnline", written in
 * Kotlin for Android (android/app/src/main/java/com/openfy/player/online) and in
 * Swift for the iPhone (ios/OpenFyCore). Keep the three in step.
 *
 * Every value sent from here is validated again on the native side. The web side never
 * sends stream URLs, paths or file names it made up.
 */
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { PluginHost, PluginLink, PluginList } from '../../plugins/types';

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
  | 'NO_PLUGIN' // no plugin is on, or it does not do this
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
  /** albumId is empty when only the name is known. */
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
  year: number | null;
  /** In the original order, each song once. */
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
  /** Who the album belongs to, when known. */
  albumArtist?: string;
  /** https cover, or empty. */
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
  /** Who the album belongs to, when known. */
  albumArtist?: string;
  duration?: number;
  lyrics?: string;
  missing?: boolean;
}

export interface LibraryBackup {
  version: 1;
  tracks: BackupTrack[];
  playlists: {
    id: string; name: string; trackIds: string[]; ytPlaylistId?: string;
    sourceTracks?: import('../../shared/types').SourceTrack[];
  }[];
}

export interface BackupRead {
  backupError?: boolean;
  revision: string;
  backup: LibraryBackup | null;
}

/** One entry of the native queue. Everything is validated again in Kotlin. */
export interface NativeQueueItem {
  /** Unique in the queue, also when the same song is in it twice. */
  itemId: string;
  trackId: string;
  /**
   * Opaque audio name, resolved to a file only when it is about to play. Empty
   * only for a song chosen in the car that is still downloading: see videoId.
   */
  audioFile: string;
  /** The song being downloaded; required when audioFile is empty. */
  videoId?: string;
  title: string;
  artist: string;
  album: string;
  /** Seconds; 0 when unknown. */
  duration: number;
}

export type NativeRepeat = 'none' | 'all' | 'one';

/**
 * The native player owns the queue, so it goes on with the WebView asleep or
 * closed. The web side sends intentions and shows the state it gets back.
 */
export interface NativePlayerState {
  /** Grows whenever the order or the content of the queue changes, on either side. */
  revision: number;
  /** -1 when the queue is empty. */
  index: number;
  itemId: string | null;
  trackId: string | null;
  playing: boolean;
  /** Seconds, at the moment `at` (epoch milliseconds); the page extrapolates while playing. */
  position: number;
  at: number;
  duration: number;
  repeat: NativeRepeat;
  shuffle: boolean;
  /** Epoch milliseconds, 'end' of the song, or null. */
  sleep: number | 'end' | null;
  /** iPhone only: see NativePlayerOptions. */
  verse?: boolean;
  /** The guitar mode. Off, there is no loop and pitch is 0. */
  guitar: boolean;
  /** Semitones the song is played above or below its own key. */
  pitch: number;
  /** Lost when the song changes. */
  loop: NativeLoop | null;
}

export const MAX_PITCH = 12;
/** Shortest loop, in seconds. */
export const MIN_LOOP = 0.5;

/** The part of the song that repeats, in seconds; `b` is null until it is marked. */
export interface NativeLoop {
  a: number;
  b: number | null;
}

export interface NativePlayerOptions {
  /** 0 to 1. */
  volume?: number;
  repeat?: NativeRepeat;
  /** Only changes what happens when the queue starts over: a new order is drawn. */
  shuffle?: boolean;
  /** Eight gains in dB, -12 to 12, for EQUALIZER_BANDS. */
  equalizer?: number[];
  sleep?: number | 'end' | null;
  /**
   * iPhone only: the verse being sung takes the artist's place on the lock screen
   * and in the car. On Android a button in the car does it.
   */
  verse?: boolean;
  /** Turns on the loop and the pitch. Kept, like the pitch, when the app closes. */
  guitar?: boolean;
  /** Semitones, -MAX_PITCH to MAX_PITCH, at the same speed. */
  pitch?: number;
}

export interface NativePlayerError {
  itemId: string;
  trackId: string;
  code: NativeErrorCode;
}

/** Listening measured by the player; kept on disk until acknowledged. */
export interface NativeListening {
  entryId: string;
  trackId: string;
  /** 1 once the song passed 10 seconds, otherwise 0. */
  plays: number;
  seconds: number;
  /** Epoch milliseconds. */
  at: number;
}

/** What Android Auto needs to show and play the library with the page closed. */
export interface CarTrack {
  trackId: string;
  audioFile: string;
  videoId?: string;
  title: string;
  artist: string;
  album: string;
  /** Who the album belongs to, when known. */
  albumArtist?: string;
  /** Seconds; 0 when unknown. */
  duration: number;
  trackNumber?: number;
  favorite: boolean;
  playCount: number;
  /** Epoch milliseconds; 0 when never played. */
  lastPlayed: number;
  /** SHA-1 (hex) of the cover's data URL or address, shared by a whole album; empty without cover. */
  coverKey: string;
  /** SHA-1 (hex) of the synced lyrics, when there are any. */
  lyricsKey?: string;
}

export interface CarLibrary {
  tracks: CarTrack[];
  playlists: { id: string; name: string; trackIds: string[] }[];
  autoplay: boolean;
}

/** Something changed in the car; kept on disk until acknowledged. */
export interface NativeLibraryChange {
  entryId: string;
  type: 'favorite';
  trackId: string;
  favorite: boolean;
  /** Epoch milliseconds. */
  at: number;
}

export interface OpenFyOnlinePlugin extends PluginHost {
  addListener(event: 'pluginsChanged', listener: (list: PluginList) => void): Promise<PluginListenerHandle>;
  /** null when the plugin does not know the address. */
  resolveLink(options: { url: string }): Promise<{ link: PluginLink | null }>;
  suggest(options: { query: string }): Promise<{ suggestions: string[]; artists: NativeArtist[] }>;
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
  /** How many songs download at once, 1 to 8; kept on the native side. */
  getDownloadLimit(): Promise<{ limit: number }>;
  setDownloadLimit(options: { limit: number }): Promise<{ limit: number }>;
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

  /**
   * Replaces the queue. If the current itemId is also the item at `index`, the
   * sound is not interrupted and `position` and `play` are ignored.
   */
  setQueue(options: {
    items: NativeQueueItem[];
    index: number;
    /** Seconds. */
    position: number;
    play: boolean;
  }): Promise<NativePlayerState>;
  /**
   * What takes the place of the queue when it ends with repeat 'none' and
   * shuffle off (autoplay). Empty turns it off. Cleared by setQueue.
   */
  setUpNext(options: { items: NativeQueueItem[] }): Promise<void>;
  playerCommand(options:
    | { action: 'play' | 'pause' | 'next' | 'previous' }
    | { action: 'seek'; position: number }
    | { action: 'select'; itemId: string }
    /** Marks A, then B, then turns the loop off. Nothing outside the guitar mode. */
    | { action: 'markLoop' }
    | { action: 'setLoop'; a: number; b: number | null }
    | { action: 'clearLoop' }): Promise<NativePlayerState>;
  setPlayerOptions(options: NativePlayerOptions): Promise<void>;
  /** With the whole queue, to show a player that went on while the page was closed. */
  getPlayerState(): Promise<NativePlayerState & { items: NativeQueueItem[] }>;
  /** JPEG in base64, up to 320x320, for the notification. Empty removes it. */
  setTrackCover(options: { trackId: string; cover: string }): Promise<void>;
  /** Stops, empties the queue and removes the notification. */
  stopPlayback(): Promise<void>;
  addListener(event: 'playerChanged', listener: (state: NativePlayerState) => void): Promise<PluginListenerHandle>;
  addListener(event: 'playerError', listener: (error: NativePlayerError) => void): Promise<PluginListenerHandle>;
  /** Oldest first. */
  listListening(): Promise<{ entries: NativeListening[] }>;
  acknowledgeListening(options: { entryIds: string[] }): Promise<void>;

  /**
   * Replaces the native copy of the library, in one atomic write. Unacknowledged
   * changes made in the car and finished downloads not yet in it still show on
   * top. Answers with the covers the native side does not have; covers no longer
   * used are deleted.
   */
  saveCarLibrary(options: { library: CarLibrary }): Promise<{ missingCovers: string[]; missingLyrics: string[] }>;
  /** JPEG in base64, up to 320x320, for every song with this coverKey. */
  saveCarCover(options: { coverKey: string; cover: string }): Promise<void>;
  /** Synced lyrics (LRC), up to 100 songs of 60,000 characters at a time. */
  saveCarLyrics(options: { lyrics: { lyricsKey: string; text: string }[] }): Promise<void>;
  /** Oldest first. */
  listLibraryChanges(): Promise<{ changes: NativeLibraryChange[] }>;
  acknowledgeLibraryChanges(options: { entryIds: string[] }): Promise<void>;
  /** A change was made in the car while the page is open. */
  addListener(event: 'libraryChanged', listener: () => void): Promise<PluginListenerHandle>;

  /**
   * Moves an imported song from the WebView's storage to a file. Starting again
   * drops an unfinished copy with the same trackId. Chunks go in order, at most
   * 512 KiB before base64. finishAudioCopy checks size and SHA-256 (hex) before
   * the file gets its final name; the page deletes its own copy only after that
   * name is saved in the library. The same content finished twice is one file.
   */
  beginAudioCopy(options: { trackId: string; fileName: string; sizeBytes: number }): Promise<void>;
  appendAudioCopy(options: { trackId: string; offset: number; data: string }): Promise<void>;
  finishAudioCopy(options: { trackId: string; sha256: string }): Promise<NativeAudioFile>;
  minimizeApp(): Promise<void>;
  addListener(event: 'backPressed', listener: () => void): Promise<PluginListenerHandle>;
  /** Copies one picked file to the cache; the previous copy is deleted. */
  readPickedFile(options: { fileId: string }): Promise<{ uri: string; mimeType: string }>;
  /** Drops temporary copies and file ids. The persisted grant stays. */
  releaseFolder(): Promise<void>;
}

export const OpenFyOnline = registerPlugin<OpenFyOnlinePlugin>(NATIVE_PLUGIN_NAME);
