import type { Playlist, Track } from '../../shared/types';
import type { BackupTrack, LibraryBackup } from './nativePlugin';

const importPrefix = 'Importado/';
const downloadPrefix = 'Baixadas/';

export function makeBackup(tracks: Track[], playlists: Playlist[]): LibraryBackup {
  const rows: BackupTrack[] = [];
  for (const track of tracks) {
    const stats = {
      id: track.id,
      favorite: !!track.isFavorite,
      playCount: track.playCount ?? 0,
      lastPlayed: track.lastPlayed ?? 0,
    };
    if (track.audioFile && track.videoId) {
      const { title, artist, album, albumArtist, duration, audioFile, videoId, lrcContent } = track;
      rows.push({
        ...stats, title, artist, album, duration, audioFile, videoId,
        ...(albumArtist && { albumArtist }),
        ...(lrcContent && lrcContent.length <= 16000 && { lyrics: lrcContent }),
      });
    } else if (track.filePath.startsWith(importPrefix)) {
      rows.push({ ...stats, path: track.filePath.slice(importPrefix.length) });
    }
  }
  return {
    version: 1,
    tracks: rows,
    playlists: playlists.map(({ id, name, trackIds, ytPlaylistId, sourceTracks }) => ({
      id, name, trackIds, ...(ytPlaylistId && { ytPlaylistId }), ...(sourceTracks?.length && { sourceTracks }),
    })),
  };
}

function downloaded(row: BackupTrack): Track | undefined {
  const { videoId, audioFile, title, artist, album, albumArtist, duration, lyrics } = row;
  if (!videoId || !/^[\w-]{1,48}$/.test(videoId) || !audioFile ||
      ![videoId + '.m4a', videoId + '.webm'].includes(audioFile)) return;
  const fileName = '[' + videoId + '].' + audioFile.split('.')[1];
  const filePath = downloadPrefix + fileName;
  return {
    id: filePath, filePath, fileName, title: title ?? '', artist: artist ?? '', album: album ?? '', albumArtist,
    duration: duration ?? 0, audioFile, videoId, lastModified: Date.now(),
    // Backups made before plugins have no cover; theirs can be told from the id.
    ...(videoId.length === 11 && { coverArt: 'https://i.ytimg.com/vi/' + videoId + '/hqdefault.jpg' }),
    lrcContent: lyrics, hasLrcFile: !!lyrics,
  };
}

export function mergeBackup(
  backup: LibraryBackup,
  tracks: Track[],
  playlists: Playlist[],
  imported: Map<string, string> = new Map(),
) {
  const next = [...tracks];
  const byId = new Map(tracks.map(track => [track.id, track]));
  const byVideo = new Map(tracks.filter(track => track.videoId).map(track => [track.videoId, track]));
  const byPath = new Map(tracks.map(track => [track.filePath.toLowerCase(), track]));
  const ids = new Map<string, string>();
  for (const row of backup.tracks) {
    const local = row.audioFile ? byVideo.get(row.videoId) : byPath.get((importPrefix + row.path).toLowerCase());
    const found = local ?? byId.get(row.id);
    if (found) {
      ids.set(row.id, found.id);
      continue;
    }
    const track = downloaded(row);
    if (!track || byId.has(track.id) || byPath.has(track.filePath.toLowerCase())) continue;
    next.push({
      ...track, isFavorite: row.favorite, playCount: row.playCount, lastPlayed: row.lastPlayed,
    });
    ids.set(row.id, track.id);
    byId.set(track.id, track);
    byPath.set(track.filePath.toLowerCase(), track);
    byVideo.set(track.videoId, track);
  }
  for (const [id, target] of imported) {
    if (byId.has(target)) ids.set(id, target);
  }
  const listIds = new Set(playlists.map(list => list.id));
  const youtube = new Set(playlists.map(list => list.ytPlaylistId));
  const lists = [...playlists];
  for (const list of backup.playlists) {
    if (listIds.has(list.id) || (list.ytPlaylistId && youtube.has(list.ytPlaylistId))) continue;
    const trackIds = [...new Set(list.trackIds.flatMap(id => ids.get(id) ?? []))];
    if (list.trackIds.length && !trackIds.length) continue;
    lists.push({ ...list, trackIds });
    listIds.add(list.id);
    youtube.add(list.ytPlaylistId);
  }
  return { tracks: next, playlists: lists, complete: ids.size === backup.tracks.length };
}
