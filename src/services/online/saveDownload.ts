/** Turns a finished app download into a library track. */
import type { Track } from '../../shared/types';
import type { NativeDownload } from './nativePlugin';
import type { DownloadRequest } from './types';

/** Virtual folder of the songs downloaded inside the app. */
export const DOWNLOADS_FOLDER = 'Baixadas';

const MAX_COVER_BYTES = 1024 * 1024;

/** The cover as a data URL, for offline use; the remote URL if it cannot be read. */
export async function loadCover(url: string): Promise<string | undefined> {
  if (!url) return undefined;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 8000);
  try {
    const response = await fetch(url, { signal: abort.signal, credentials: 'omit' });
    if (!response.ok) return url;
    const blob = await response.blob();
    if (!blob.type.startsWith('image/') || blob.size > MAX_COVER_BYTES) return url;
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  } catch {
    return url;
  } finally {
    clearTimeout(timer);
  }
}

export interface LibraryAccess {
  /** Must reflect every earlier commit at once, not on the next render. */
  getTracks: () => Track[];
  getFolders: () => string[];
  commit: (tracks: Track[], folders: string[]) => void;
  save: (tracks: Track[], folders: string[]) => Promise<boolean>;
  deleteAudioFile: (audioFile: string) => Promise<void>;
}

/**
 * Adds the download to the library, or points an existing downloaded track
 * (same video) at the new file, keeping its id, stats and playlists. If the
 * library cannot be saved, the change is undone and the file deleted.
 */
export async function saveDownloadedTrack(
  library: LibraryAccess,
  download: NativeDownload,
  request: DownloadRequest,
): Promise<void> {
  const find = () => library.getTracks().find(t => t.audioFile !== undefined && t.videoId === request.videoId);
  const known = find();
  const cover = known?.coverArt ?? await loadCover(request.coverUrl);
  // Read the library again: it may have changed while the cover was loading.
  const existing = find();
  const extension = /\.[a-z0-9]+$/i.exec(download.audioFile)?.[0] ?? '.m4a';
  const path = `${DOWNLOADS_FOLDER}/[${request.videoId}]${extension}`;
  const track: Track = existing
    ? { ...existing, audioFile: download.audioFile, duration: download.duration ?? existing.duration, lastModified: Date.now() }
    : {
      id: path,
      filePath: path,
      fileName: `[${request.videoId}]${extension}`,
      title: request.name,
      artist: request.artist,
      album: request.album,
      duration: download.duration ?? request.duration ?? 0,
      coverArt: cover,
      lastModified: Date.now(),
      hasLrcFile: false,
      playCount: 0,
      lastPlayed: 0,
      isFavorite: false,
      videoId: request.videoId,
      audioFile: download.audioFile,
    };

  const folders = library.getFolders();
  const nextFolders = folders.includes(DOWNLOADS_FOLDER) ? folders : [...folders, DOWNLOADS_FOLDER];
  const tracks = library.getTracks();
  const nextTracks = existing ? tracks.map(t => (t.id === track.id ? track : t)) : [...tracks, track];
  library.commit(nextTracks, nextFolders);

  if (await library.save(nextTracks, nextFolders)) return;

  const restored = library.getTracks().flatMap(t => (t.id !== track.id ? [t] : existing ? [existing] : []));
  library.commit(restored, folders);
  await library.save(restored, folders);
  if (existing?.audioFile !== download.audioFile) {
    await library.deleteAudioFile(download.audioFile).catch(err => console.error('Failed to delete audio:', err));
  }
  throw { code: 'SAVE_FAILED' };
}
