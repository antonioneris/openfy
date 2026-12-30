import type { Playlist, Track } from '../../shared/types';
import { switchLibrary } from '../switchLibrary';

const song = (filePath: string, extra: Partial<Track> = {}): Track => ({
  id: filePath, filePath, fileName: filePath.split('/').pop()!, title: 'Canção', artist: 'Artista', album: 'Disco',
  duration: 180, lastModified: 1, hasLrcFile: false, ...extra,
});
const list = (...trackIds: string[]): Playlist => ({ id: 'p', name: 'Viagem', trackIds } as Playlist);

test('a song found in the new folder keeps its likes, plays and playlists', () => {
  const old = song('/a/x.mp3', { isFavorite: true, playCount: 7, lastPlayed: 50 });
  const gone = song('/a/outra.mp3', { title: 'Outra' });
  const result = switchLibrary([old, gone], [song('/b/y.mp3', { duration: 180.6 })], [list('/a/x.mp3', '/a/outra.mp3')]);
  expect(result.tracks).toEqual([expect.objectContaining({ id: '/b/y.mp3', isFavorite: true, playCount: 7, lastPlayed: 50 })]);
  expect(result.playlists[0].trackIds).toEqual(['/b/y.mp3']);
  expect([...result.moved]).toEqual([['/a/x.mp3', '/b/y.mp3']]);
});

test('different recordings and unnamed files are not taken for the same song', () => {
  const live = song('/a/live.mp3', { isFavorite: true, duration: 300 });
  const unnamed = song('/a/01.mp3', { title: 'Sem nome', duration: 0, isFavorite: true });
  const { tracks, moved } = switchLibrary([live, unnamed],
    [song('/b/studio.mp3'), song('/b/02.mp3', { title: 'Sem nome', duration: 0 })], []);
  expect(moved.size).toBe(0);
  expect(tracks.some(track => track.isFavorite)).toBe(false);
});

test('two old copies become one playlist entry, preferring the same album', () => {
  const { tracks, playlists } = switchLibrary([song('/a/x.mp3', { playCount: 2 }), song('/c/x.mp3', { playCount: 5 })],
    [song('/b/coletanea.mp3', { album: 'Coletânea' }), song('/b/x.mp3')], [list('/a/x.mp3', '/c/x.mp3')]);
  expect(playlists[0].trackIds).toEqual(['/b/x.mp3']);
  expect(tracks.map(track => track.playCount ?? 0)).toEqual([0, 5]);
});

test('a song still at the same place is untouched', () => {
  const same = song('/a/x.mp3', { isFavorite: true });
  const result = switchLibrary([same], [same], [list('/a/x.mp3')]);
  expect(result.tracks).toEqual([same]);
  expect(result.playlists[0].trackIds).toEqual(['/a/x.mp3']);
});
