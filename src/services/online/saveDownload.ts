/** Turns a finished app download into a library track. */
import type { Playlist, Track } from '../../shared/types';
import { getYouTubeIdFromTrack } from '../../utils/libraryEngine';
import { rememberedSource } from '../../features/playlists/sourceTracks';
import type { NativeCollection } from './nativePlugin';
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
  getPlaylists: () => Playlist[];
  commit: (tracks: Track[], folders: string[]) => void;
  commitPlaylists: (playlists: Playlist[]) => void;
  save: (tracks: Track[], folders: string[], playlists: Playlist[]) => Promise<boolean>;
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

/** Loads the covers a few at a time. */
async function loadCovers(jobs: FinishedJob[]): Promise<Map<string, string | undefined>> {
  const covers = new Map<string, string | undefined>();
  const waiting = [...jobs];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let job = waiting.pop(); job; job = waiting.pop()) {
      covers.set(job.request.videoId, await jobCover(job));
    }
  }));
  return covers;
}

/** Album and position of each song of the albums being downloaded. */
function albumPositions(collections: NativeCollection[]): Map<string, { album: string; artist: string; number: number }> {
  return new Map(collections.filter(c => c.type === 'ALBUM').flatMap(c =>
    c.videoIds.map((videoId, index) => [videoId, { album: c.name, artist: c.artist, number: index + 1 }] as const)));
}

/** The downloaded track of a job: a new one, or the existing one pointing at the new file. */
function toTrack(
  { request, result }: FinishedJob,
  existing: Track | undefined,
  cover: string | undefined,
  trackNumber: number | undefined,
): Track {
  const extension = /\.[a-z0-9]+$/i.exec(result.audioFile)?.[0] ?? '.m4a';
  const path = `${DOWNLOADS_FOLDER}/[${request.videoId}]${extension}`;
  const synced = result.lyrics?.synced || undefined;
  const lyrics = synced ?? (result.lyrics?.plain || undefined);
  if (existing) {
    return {
      ...existing,
      audioFile: result.audioFile,
      albumArtist: existing.albumArtist ?? (existing.album === request.album ? request.albumArtist : undefined),
      duration: result.duration ?? existing.duration,
      coverArt: existing.coverArt ?? cover,
      lrcContent: existing.lrcContent || lyrics,
      hasLrcFile: existing.hasLrcFile || !!synced,
      lastModified: existing.audioFile === result.audioFile ? existing.lastModified : Date.now(),
    };
  }
  return {
    id: path,
    filePath: path,
    fileName: `[${request.videoId}]${extension}`,
    title: request.title,
    artist: request.artist,
    album: request.album,
    albumArtist: request.albumArtist,
    duration: result.duration ?? request.duration ?? 0,
    trackNumber,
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
}

const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((id, index) => id === b[index]);

/**
 * The playlists with the downloading ones brought up to date: the songs of the
 * collection that are in the library, in its order, then whatever else the user
 * put there. Name and cover of an existing playlist are the user's.
 */
function syncPlaylists(
  playlists: Playlist[],
  tracks: Track[],
  collections: NativeCollection[],
  covers: Map<string, string | undefined>,
): Playlist[] {
  const byVideo = new Map<string, string>();
  for (const track of tracks) {
    const videoId = getYouTubeIdFromTrack(track);
    if (videoId && !byVideo.has(videoId)) byVideo.set(videoId, track.id);
  }
  let next = playlists;
  for (const collection of collections) {
    if (collection.type !== 'PLAYLIST') continue;
    const wanted = collection.videoIds.flatMap(videoId => byVideo.get(videoId) ?? []);
    if (wanted.length === 0) continue;
    const existing = next.find(p => p.ytPlaylistId === collection.collectionId);
    if (!existing) {
      next = [...next, {
        id: `playlist-yt-${collection.collectionId}`,
        name: collection.name,
        trackIds: wanted,
        ytPlaylistId: collection.collectionId,
        coverUrl: covers.get(collection.collectionId),
        sourceTracks: rememberedSource(collection.collectionId),
      }];
      continue;
    }
    const sourceTracks = existing.sourceTracks ?? rememberedSource(collection.collectionId);
    const included = new Set(wanted);
    const trackIds = [...wanted, ...existing.trackIds.filter(id => !included.has(id))];
    if (!sameIds(trackIds, existing.trackIds) || sourceTracks !== existing.sourceTracks) {
      next = next.map(p => (p === existing ? { ...p, trackIds, ...(sourceTracks && { sourceTracks }) } : p));
    }
  }
  return next;
}

/** Covers of the playlists about to be created; only kept if they can be stored for offline use. */
async function playlistCovers(playlists: Playlist[], collections: NativeCollection[]) {
  const known = new Set(playlists.map(p => p.ytPlaylistId));
  const covers = new Map<string, string | undefined>();
  for (const collection of collections) {
    if (collection.type !== 'PLAYLIST' || known.has(collection.collectionId)) continue;
    const cover = await loadCover(collection.coverUrl);
    covers.set(collection.collectionId, cover?.startsWith('data:') ? cover : undefined);
  }
  return covers;
}

/**
 * Adds the downloads to the library (or points the existing track of the same
 * video at the new file, keeping its id, stats and playlists) and updates the
 * playlists of the collections, in one write. Running it again changes nothing.
 * If it cannot be saved, the change is undone; the files stay, to be saved again.
 */
export async function saveDownloads(
  library: LibraryAccess,
  jobs: FinishedJob[],
  collections: NativeCollection[],
): Promise<void> {
  const index = () => new Map(library.getTracks()
    .filter(t => t.audioFile !== undefined && t.videoId)
    .map(t => [t.videoId!, t]));
  const before = index();
  const covers = await loadCovers(jobs.filter(job => !before.get(job.request.videoId)?.coverArt));
  const newCovers = await playlistCovers(library.getPlaylists(), collections);

  // Read the library again: it may have changed while the covers were loading.
  const existing = index();
  const positions = albumPositions(collections);
  const changed = new Map<string, Track>();
  for (const job of jobs) {
    const { videoId, album } = job.request;
    const position = positions.get(videoId);
    const track = toTrack(job, existing.get(videoId), covers.get(videoId),
      position?.album === album ? position.number : undefined);
    changed.set(track.id, track);
  }
  // A song first downloaded alone joins the album once the whole album is downloaded.
  for (const old of [...existing.values(), ...changed.values()]) {
    const track = changed.get(old.id) ?? old;
    const position = positions.get(track.videoId!);
    if (position && track.album === 'Singles') {
      changed.set(track.id, {
        ...track,
        album: position.album, albumArtist: position.artist || track.artist, trackNumber: position.number,
      });
    }
  }

  const oldTracks = library.getTracks();
  const oldFolders = library.getFolders();
  const oldPlaylists = library.getPlaylists();
  const originals = new Map(oldTracks.map(t => [t.id, t]));
  const added = [...changed.values()].filter(t => !originals.has(t.id));
  const tracks = [...oldTracks.map(t => changed.get(t.id) ?? t), ...added];
  const folders = changed.size === 0 || oldFolders.includes(DOWNLOADS_FOLDER)
    ? oldFolders
    : [...oldFolders, DOWNLOADS_FOLDER];
  const playlists = syncPlaylists(oldPlaylists, tracks, collections, newCovers);
  if (changed.size === 0 && playlists === oldPlaylists) return;

  if (changed.size > 0) library.commit(tracks, folders);
  if (playlists !== oldPlaylists) library.commitPlaylists(playlists);
  if (await library.save(tracks, folders, playlists)) return;

  // Undo only what this touched: other things may have changed since. Tracks are
  // matched by id, as the library keeps copies of what is committed to it.
  const restoredTracks = library.getTracks().flatMap(t => {
    if (!changed.has(t.id)) return [t];
    const original = originals.get(t.id);
    return original ? [original] : [];
  });
  const restoredPlaylists = library.getPlaylists().flatMap(p => {
    if (!playlists.includes(p) || oldPlaylists.includes(p)) return [p];
    const original = oldPlaylists.find(old => old.id === p.id);
    return original ? [original] : [];
  });
  library.commit(restoredTracks, oldFolders);
  library.commitPlaylists(restoredPlaylists);
  await library.save(restoredTracks, oldFolders, restoredPlaylists);
  throw { code: 'SAVE_FAILED' };
}
