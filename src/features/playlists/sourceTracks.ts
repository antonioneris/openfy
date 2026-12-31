/**
 * A playlist saved from a plugin keeps the songs of the online list, so it can
 * show what is missing from the library.
 */
import type { Playlist, SourceTrack, Track } from '../../shared/types';
import type { NativeSong } from '../../services/online/nativePlugin';
import { getYouTubeIdFromTrack } from '../../utils/libraryEngine';
import { normalize } from '../../utils/recommendations';

export const toSourceTracks = (songs: NativeSong[], cover = ''): SourceTrack[] => songs.map(song => ({
  id: song.videoId,
  name: song.name,
  artist: song.artist?.name || 'Artista Desconhecido',
  ...(song.album?.name && { album: song.album.name }),
  duration: song.duration ?? null,
  coverUrl: song.thumbnails?.at(-1)?.url || cover,
}));

const songKey = (title: string, artist: string) => `${normalize(title)}\0${normalize(artist)}`;

/** Finds the library song of an online one: by id, else by title and artist. */
export function libraryIndex(tracks: Track[]) {
  const byId = new Map<string, Track>();
  const bySong = new Map<string, Track>();
  for (const track of tracks) {
    const id = getYouTubeIdFromTrack(track);
    if (id && !byId.has(id)) byId.set(id, track);
    const key = songKey(track.title, track.artist);
    if (!bySong.has(key)) bySong.set(key, track);
  }
  return (source: { id: string; name: string; artist: string }): Track | undefined => byId.get(source.id)
    // A title that is only punctuation says nothing about which song it is.
    ?? (normalize(source.name) ? bySong.get(songKey(source.name, source.artist)) : undefined);
}

export interface MissingSong {
  source: SourceTrack;
  /** Position in the online list. */
  position: number;
  /** Library track after which it belongs, or null for the start. */
  after: string | null;
}

export function missingSongs(playlist: Playlist, tracks: Track[]): MissingSong[] {
  const find = libraryIndex(tracks);
  const inList = new Set(playlist.trackIds);
  const missing: MissingSong[] = [];
  let after: string | null = null;
  (playlist.sourceTracks ?? []).forEach((source, position) => {
    const track = find(source);
    if (!track) missing.push({ source, position, after });
    else if (inList.has(track.id)) after = track.id;
  });
  return missing;
}

/** Songs of the online list that are now in the library go into their place; null if none. */
export function adoptSongs(playlist: Playlist, tracks: Track[]): string[] | null {
  if (!playlist.sourceTracks?.length) return null;
  const find = libraryIndex(tracks);
  const ids = [...playlist.trackIds];
  let at = 0;
  let changed = false;
  for (const source of playlist.sourceTracks) {
    const track = find(source);
    if (!track) continue;
    const found = ids.indexOf(track.id);
    if (found >= 0) at = found + 1;
    else {
      ids.splice(at++, 0, track.id);
      changed = true;
    }
  }
  return changed ? ids : null;
}

/** Keeps the list of a collection being downloaded until its playlist is created. */
const key = (collectionId: string) => `openfy.sourceTracks.${collectionId}`;

export function rememberSource(collectionId: string, sources: SourceTrack[]) {
  try {
    localStorage.setItem(key(collectionId), JSON.stringify(sources));
  } catch {
    // Without it the playlist only lacks the missing songs until it is synced.
  }
}

export function rememberedSource(collectionId: string): SourceTrack[] | undefined {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(key(collectionId)) || 'null');
    return Array.isArray(list) ? list : undefined;
  } catch {
    return undefined;
  }
}
