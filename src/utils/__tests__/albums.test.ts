import { albumOf, findAlbum, groupAlbums } from '../albums';
import type { Track } from '../../shared/types';

const track = (id: string, artist: string, album: string, extra: Partial<Track> = {}): Track => ({
  id, title: id, artist, album, duration: 1, fileName: id, filePath: id, lastModified: 1, hasLrcFile: false, ...extra,
});
const download = (id: string, artist: string, album: string, albumArtist?: string) =>
  track(id, artist, album, { audioFile: `${id}.m4a`, videoId: id, albumArtist });
const ids = (tracks: Track[]) => groupAlbums(tracks).map(album => album.tracks.map(item => item.id));

it('keeps albums of the same name from different bands apart', () => {
  const tracks = [
    download('a', 'Linkin Park', 'Hybrid Theory', 'Linkin Park'),
    download('b', 'DiiSTORTiiON', 'Hybrid Theory', 'DiiSTORTiiON'),
    download('c', 'X-ecutioners', 'hybrid theory', 'Linkin Park'),
  ];
  expect(ids(tracks)).toEqual([['a', 'c'], ['b']]);
  expect(albumOf(tracks, tracks[2])!.artist).toBe('Linkin Park');
  const other = albumOf(tracks, tracks[1])!;
  expect(findAlbum(tracks, 'Hybrid Theory', other.key)!.tracks).toEqual([tracks[1]]);
});

it('does not mix loose songs of different bands downloaded as singles', () => {
  expect(ids([download('a', 'Linkin Park', 'Singles'), download('b', 'Outra', 'Singles')])).toEqual([['a'], ['b']]);
});

it('keeps an imported compilation in one album, apart from a download of the same name', () => {
  const tracks = [track('a', 'Ana', 'Festa'), track('b', 'Bia', 'Festa'), download('c', 'Caio', 'Festa')];
  expect(ids(tracks)).toEqual([['a', 'b'], ['c']]);
  expect(findAlbum(tracks, 'festa')!.tracks).toHaveLength(2);
});

it('joins a download to the imported album of the same artist', () => {
  expect(ids([track('a', 'Ana', 'Disco'), download('b', 'Ana', 'Disco', 'Ana')])).toEqual([['a', 'b']]);
});
