export interface Track {
  id: string; // Unique ID (e.g., file path or hash)
  title: string;
  artist: string;
  album: string;
  /** Who the album belongs to, when known; `artist` is who sings this track. */
  albumArtist?: string;
  duration: number; // in seconds
  trackNumber?: number;
  year?: number;
  coverArt?: string; // Data URL (Base64)
  embeddedLyrics?: string; // Embedded USLT lyrics
  fileName: string;
  filePath: string; // Relative path in the scanned directory
  lastModified: number;
  hasLrcFile: boolean;
  lrcContent?: string; // Preloaded or loaded on play
  playCount?: number;
  lastPlayed?: number;
  isFavorite?: boolean;
  genre?: string;
  /** YouTube video id of a downloaded track. */
  videoId?: string;
  /** Opaque name of the audio in the app's private storage (Android). */
  audioFile?: string;
  /** Identity of a copied import, including after the original Blob is gone. */
  audioHash?: string;
  // Persistent reference to the file
  fileHandle?: FileSystemFileHandle; // Desktop
  fileBlob?: File; // Mobile / In-memory fallback
}

export interface Playlist {
  id: string;
  name: string;
  trackIds: string[];
  coverUrl?: string;
  ytPlaylistId?: string;
  /** The songs of the online list, in its order, including those not in the library. */
  sourceTracks?: SourceTrack[];
}

export interface SourceTrack {
  id: string;
  name: string;
  artist: string;
  album?: string;
  /** Seconds. */
  duration: number | null;
  coverUrl: string;
}

export interface LibraryState {
  tracks: Track[];
  folders: string[]; // List of scanned folder names
}
