import { adoptSongs, missingSongs, rememberSource, rememberedSource } from '../sourceTracks';
import { makeBackup, mergeBackup } from '../../../services/online/backup';
import type { Playlist, SourceTrack, Track } from '../../../shared/types';

const source = (id: string, name: string, artist = 'Grupo'): SourceTrack => ({ id, name, artist, duration: 1, coverUrl: '' });
const track = (id: string, title: string, extra: Partial<Track> = {}): Track => ({
  id, title, artist: 'Grupo', album: 'Disco', duration: 1, fileName: id, filePath: id, lastModified: 1, hasLrcFile: false, ...extra,
});

const playlist: Playlist = {
  id: 'p', name: 'Lista', ytPlaylistId: 'PL1', trackIds: ['Importado/b.mp3'],
  sourceTracks: [source('a', 'Alfa'), source('b', 'Bê (Ao Vivo)'), source('c', 'Gama'), source('d', 'Delta')],
};
// One is found by title and artist, the other only by its id.
const tracks = [
  track('Importado/b.mp3', 'be ao vivo'),
  track('Importado/x [d].mp3', 'Outro título'),
  track('Importado/other.mp3', 'Alfa', { artist: 'Outro grupo' }),
];

it('lists what is not in the library where it belongs', () => {
  expect(missingSongs(playlist, tracks).map(item => [item.source.id, item.position, item.after])).toEqual([
    ['a', 0, null], ['c', 2, 'Importado/b.mp3'],
  ]);
});

it('puts a song that arrived into its place, once', () => {
  const ids = adoptSongs(playlist, tracks);
  expect(ids).toEqual(['Importado/b.mp3', 'Importado/x [d].mp3']);
  expect(adoptSongs({ ...playlist, trackIds: ids! }, tracks)).toBeNull();
  expect(adoptSongs({ ...playlist, sourceTracks: undefined }, tracks)).toBeNull();
});

it('keeps the list of a collection until its playlist exists', () => {
  rememberSource('PL1', playlist.sourceTracks!);
  expect(rememberedSource('PL1')).toEqual(playlist.sourceTracks);
  expect(rememberedSource('PL2')).toBeUndefined();
});

it('carries the list in the backup', () => {
  const backup = makeBackup([], [playlist]);
  expect(backup.playlists[0].sourceTracks).toEqual(playlist.sourceTracks);
  expect(mergeBackup({ ...backup, playlists: [{ ...backup.playlists[0], trackIds: [] }] }, [], []).playlists[0].sourceTracks)
    .toEqual(playlist.sourceTracks);
});
