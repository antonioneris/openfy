import type { Track } from '../../shared/types';
import { getOnlineServices, type NativeSong } from '../../services/online';
import { getDiscoveryQueries } from '../../utils/recommendations';

const key = 'openfy.home.discovery';
const limit = 3;

interface DiscoveryCache {
  day: string;
  requests: number;
  songs: NativeSong[];
}

let cache: DiscoveryCache | undefined;
let pending: Promise<NativeSong[]> | undefined;

function isSong(song: NativeSong) {
  return typeof song?.videoId === 'string' && !!song.videoId.trim()
    && typeof song.name === 'string' && !!song.name.trim()
    && (song.artist?.name == null || typeof song.artist.name === 'string')
    && (song.thumbnails == null || Array.isArray(song.thumbnails));
}

function readCache(day: string): DiscoveryCache {
  if (cache?.day === day) return cache;
  try {
    const stored = JSON.parse(localStorage.getItem(key) || 'null');
    if (stored?.day === day && Number.isInteger(stored.requests) && stored.requests > 0
      && stored.requests <= limit && Array.isArray(stored.songs) && stored.songs.every(isSong)) {
      return stored;
    }
  } catch {
    // Storage can be disabled in the WebView.
  }
  return { day, requests: 0, songs: [] };
}

function saveCache(value: DiscoveryCache) {
  cache = value;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Keep the daily limit in memory.
  }
}

export async function discover(tracks: Track[], refresh: boolean): Promise<NativeSong[]> {
  const { capabilities, search } = getOnlineServices();
  if (!navigator.onLine || !capabilities.search.songs || !search || !tracks.length) return [];
  if (pending) return pending;

  const now = new Date();
  const today = readCache(now.toDateString());
  const remaining = limit - today.requests;
  if (today.requests && !refresh) return today.songs;
  if (remaining <= 0) {
    const songs = [...today.songs.slice(1), ...today.songs.slice(0, 1)];
    saveCache({ ...today, songs });
    return songs;
  }

  if (!tracks.some(track => track.isFavorite || track.playCount || track.lastPlayed)) return [];
  // Leave one request for a manual refresh.
  const artists = getDiscoveryQueries(tracks, { now: now.getTime(), seed: 0 }, limit);
  const queries = refresh ? artists.slice(-remaining) : artists.slice(0, limit - 1);
  if (!queries.length) return today.songs;

  // Reserve the requests before starting so remounts and failures cannot restart the batch.
  const next = { ...today, requests: today.requests + queries.length, songs: [] };
  saveCache(next);
  pending = Promise.all(queries.map(async artist => {
    const result = await search(artist);
    if (result?.failed?.includes('songs') || !Array.isArray(result?.songs)) throw new Error();
    return (result.songs as NativeSong[]).filter(isSong).slice(0, 12);
  })).then(groups => {
    const songs = new Map<string, NativeSong>();
    for (const group of groups) {
      for (const song of group) songs.set(song.videoId, song);
    }
    const results = [...songs.values()];
    saveCache({ ...next, songs: results });
    return results;
  }).catch(() => []).finally(() => {
    pending = undefined;
  });
  return pending;
}

interface RecommendedPlaylist {
  playlistId: string;
  name: string;
  artist?: { name: string };
  thumbnails?: { url: string }[];
}

function pickTop(scores: Map<string, number>, count: number) {
  const top = [...scores].sort((a, b) => b[1] - a[1]).slice(0, count);
  return top[Math.floor(Math.random() * top.length)]?.[0];
}

export async function discoverDesktop(tracks: Track[]) {
  const { search } = getOnlineServices();
  const artists = new Map<string, number>();
  const genres = new Map<string, number>();
  for (const track of tracks) {
    const plays = track.playCount || 0;
    const artist = track.artist.trim();
    if (artist && artist !== 'Artista Desconhecido') {
      artists.set(artist, (artists.get(artist) || 0) + plays * 3 + (track.isFavorite ? 10 : 0) + 1);
    }
    for (const part of (track.genre || '').split(',')) {
      const genre = part.trim();
      if (!genre || ['gênero desconhecido', 'unknown'].includes(genre.toLowerCase())) continue;
      genres.set(genre, (genres.get(genre) || 0) + plays * 2 + (track.isFavorite ? 5 : 0) + 1);
    }
  }
  const artist = pickTop(artists, 5);
  const genre = pickTop(genres, 3);
  const query = genre ? `${genre} Spotify Playlist` : 'Spotify Playlist Hits';
  const [music, lists] = await Promise.allSettled([
    artist && search?.(artist),
    search?.(query),
  ]);
  const songs: NativeSong[] = music.status === 'fulfilled' && Array.isArray(music.value?.songs)
    ? music.value.songs.filter(isSong) : [];
  const playlists: RecommendedPlaylist[] = lists.status === 'fulfilled' && Array.isArray(lists.value?.playlists)
    ? lists.value.playlists.filter((item: RecommendedPlaylist) => item?.playlistId && item.name).slice(0, 5) : [];
  return { songs, playlists, artist, genre };
}
