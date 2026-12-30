import type { Playlist, Track } from '../shared/types';

const songKey = (track: Track) => `${track.title}\n${track.artist}`.trim().toLowerCase();

function isSameSong(a: Track, b: Track): boolean {
  if (songKey(a) !== songKey(b)) return false;
  // Without a known length, the title may be just a file name like "Faixa 01".
  if (!a.duration || !b.duration) return a.fileName.toLowerCase() === b.fileName.toLowerCase();
  return Math.abs(a.duration - b.duration) < 2;
}

/**
 * Takes songs out of the library. A song that is also among the ones that stay,
 * in another place, hands over its likes, play counts and playlist entries.
 */
export function switchLibrary(leaving: Track[], staying: Track[], playlists: Playlist[]) {
  const tracks = new Map(staying.map(track => [track.id, track]));
  const bySong = new Map<string, Track[]>();
  for (const track of staying) {
    const key = songKey(track);
    bySong.set(key, [...(bySong.get(key) ?? []), track]);
  }

  /** Old id to new id, for songs that only changed place. */
  const moved = new Map<string, string>();
  for (const old of leaving) {
    if (tracks.has(old.id)) continue;
    const matches = (bySong.get(songKey(old)) ?? []).filter(track => isSameSong(old, track));
    const target = matches.find(track => track.album.toLowerCase() === old.album.toLowerCase()) ?? matches[0];
    if (!target) continue;
    const current = tracks.get(target.id)!;
    moved.set(old.id, target.id);
    tracks.set(target.id, {
      ...current,
      isFavorite: !!current.isFavorite || !!old.isFavorite,
      playCount: Math.max(current.playCount ?? 0, old.playCount ?? 0),
      lastPlayed: Math.max(current.lastPlayed ?? 0, old.lastPlayed ?? 0),
    });
  }

  return {
    tracks: [...tracks.values()],
    moved,
    playlists: playlists.map(playlist => ({
      ...playlist,
      trackIds: [...new Set(playlist.trackIds.map(id => moved.get(id) ?? id).filter(id => tracks.has(id)))],
    })),
  };
}
