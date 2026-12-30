import type { Track } from '../shared/types';

export interface Album {
  /** Album name and owner; what the album page is opened with. */
  key: string;
  name: string;
  artist: string;
  tracks: Track[];
}

const lower = (text: string | undefined) => (text ?? '').trim().toLowerCase();

/** Same rule as CarTree.kt: a download belongs to who made the record, never to a record of the same name. */
function owners(tracks: Track[]) {
  const singers = new Map<string, Set<string>>();
  const isLocal = (track: Track) => !track.albumArtist && !(track.audioFile && track.videoId);
  for (const track of tracks) {
    if (!isLocal(track)) continue;
    const name = lower(track.album);
    singers.set(name, (singers.get(name) ?? new Set()).add(lower(track.artist)));
  }
  return (track: Track) => {
    if (track.albumArtist) return lower(track.albumArtist);
    if (!isLocal(track)) return lower(track.artist);
    // Imported files do not say who owns the album: several singers are one compilation.
    const names = singers.get(lower(track.album))!;
    return names.size === 1 ? lower(track.artist) : '';
  };
}

export function groupAlbums(tracks: Track[]): Album[] {
  const ownerOf = owners(tracks);
  const albums = new Map<string, Album>();
  for (const track of tracks) {
    const key = JSON.stringify([lower(track.album), ownerOf(track)]);
    const album = albums.get(key);
    if (album) album.tracks.push(track);
    else albums.set(key, { key, name: track.album, artist: track.albumArtist || track.artist, tracks: [track] });
  }
  return [...albums.values()];
}

export const albumOf = (tracks: Track[], track: Track) =>
  groupAlbums(tracks).find(album => album.tracks.some(item => item.id === track.id));

/** Without a key, as in a link made before keys existed, the first album of that name. */
export function findAlbum(tracks: Track[], name: string, key?: string) {
  return groupAlbums(tracks).find(album => (key ? album.key === key : lower(album.name) === lower(name)));
}
