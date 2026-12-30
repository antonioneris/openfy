/** Turns a finished app download into a library track. */
import type { Track } from '../../shared/types';
import { Capacitor } from '@capacitor/core';
import type { FinishedJob } from './appDownloads';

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
}

/** The cover saved with the download, which is gone after acknowledging; else the remote one. */
async function jobCover({ request, result }: FinishedJob): Promise<string | undefined> {
  if (result.coverUri) {
    const local = Capacitor.convertFileSrc(result.coverUri);
    const cover = await loadCover(local);
    if (cover && cover !== local) return cover;
  }
  return loadCover(request.coverUrl);
}

/**
 * Adds the download to the library, or points an existing downloaded track
 * (same video) at the new file, keeping its id, stats and playlists. Running it
 * again for the same job changes nothing. If the library cannot be saved, the
 * change is undone; the file stays, to be saved again.
 */
export async function saveDownloadedTrack(library: LibraryAccess, job: FinishedJob): Promise<void> {
  const { request, result } = job;
  const find = () => library.getTracks().find(t => t.audioFile !== undefined && t.videoId === request.videoId);
  const cover = find()?.coverArt ?? await jobCover(job);
  // Read the library again: it may have changed while the cover was loading.
  const existing = find();
  const extension = /\.[a-z0-9]+$/i.exec(result.audioFile)?.[0] ?? '.m4a';
  const path = `${DOWNLOADS_FOLDER}/[${request.videoId}]${extension}`;
  const synced = result.lyrics?.synced || undefined;
  const lyrics = synced ?? (result.lyrics?.plain || undefined);
  const track: Track = existing
    ? {
      ...existing,
      audioFile: result.audioFile,
      duration: result.duration ?? existing.duration,
      coverArt: existing.coverArt ?? cover,
      lrcContent: existing.lrcContent || lyrics,
      hasLrcFile: existing.hasLrcFile || !!synced,
      lastModified: existing.audioFile === result.audioFile ? existing.lastModified : Date.now(),
    }
    : {
      id: path,
      filePath: path,
      fileName: `[${request.videoId}]${extension}`,
      title: request.title,
      artist: request.artist,
      album: request.album,
      duration: result.duration ?? request.duration ?? 0,
      coverArt: cover,
      lrcContent: lyrics,
      lastModified: Date.now(),
      hasLrcFile: !!synced,
      playCount: 0,
      lastPlayed: 0,
      isFavorite: false,
      videoId: request.videoId,
      audioFile: result.audioFile,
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
  throw { code: 'SAVE_FAILED' };
}
