import { handleBack } from '../androidBack';
import { makeBackup, mergeBackup } from '../backup';
import type { Track } from '../../../shared/types';

const song: Track = {
  id: 'Baixadas/[video000001].m4a', filePath: 'Baixadas/[video000001].m4a', fileName: '[video000001].m4a',
  videoId: 'video000001', audioFile: 'video000001.m4a', title: 'Faixa', artist: 'Grupo', album: 'Disco',
  duration: 20, lastModified: 10, isFavorite: true, playCount: 9, lastPlayed: 50,
  coverArt: 'data:image/png;base64,ABC', hasLrcFile: true, lrcContent: 'letra',
};

describe('Android library backup', () => {
  it('keeps metadata, relative paths and stats without covers or oversized lyrics', () => {
    const local = { ...song, id: 'local', audioFile: undefined, filePath: 'Importado/Disco/faixa.mp3' };
    const backup = makeBackup([{ ...song, lrcContent: 'x'.repeat(16001) }, local],
      [{ id: 'list', name: 'Lista', coverUrl: song.coverArt, trackIds: [song.id, local.id] }]);
    expect(JSON.stringify(backup)).not.toContain('base64');
    expect(backup.tracks[0]).toMatchObject({ audioFile: song.audioFile, favorite: true, playCount: 9 });
    expect(backup.tracks[0].lyrics).toBeUndefined();
    expect(backup.tracks[1].path).toBe('Disco/faixa.mp3');
  });

  it('restores once and preserves an existing song and playlist', () => {
    const backup = makeBackup([song], [{ id: 'list', name: 'Lista', trackIds: [song.id] }]);
    const first = mergeBackup(backup, [], []);
    expect(first.tracks[0]).toMatchObject({
      videoId: song.videoId, playCount: 9, isFavorite: true, lrcContent: 'letra',
      coverArt: 'https://i.ytimg.com/vi/video000001/hqdefault.jpg',
    });
    const edited = { ...song, title: 'Outro nome', isFavorite: false, playCount: 12 };
    const list = { id: 'list', name: 'Minha lista', trackIds: [] };
    const again = mergeBackup(backup, [edited], [list]);
    expect(again.tracks).toEqual([edited]);
    expect(again.playlists).toEqual([list]);
  });

  it('remaps imported ids and restores a missing download so it can be downloaded again', () => {
    const local = { ...song, audioFile: undefined, videoId: undefined, id: 'original', filePath: 'Importado/a.mp3' };
    const backup = makeBackup([song, local], [{ id: 'list', name: 'Lista', trackIds: [local.id, song.id] }]);
    backup.tracks[0].missing = true;
    const merged = mergeBackup(backup, [{ ...local, id: 'new' }], [], new Map([['original', 'new']]));
    expect(merged.complete).toBe(true);
    expect(merged.playlists[0].trackIds).toEqual(['new', merged.tracks[1].id]);
  });
});

it('closes an overlay before navigating and minimizes only at home', () => {
  const close = jest.fn().mockReturnValueOnce(true).mockReturnValue(false);
  const back = jest.fn();
  const minimize = jest.fn();
  handleBack('home', close, back, minimize);
  expect(minimize).not.toHaveBeenCalled();
  for (const view of ['lyrics', 'fullscreen', 'queue', 'search'] as const) handleBack(view, close, back, minimize);
  expect(back).toHaveBeenCalledTimes(4);
  handleBack('home', close, back, minimize);
  expect(minimize).toHaveBeenCalledTimes(1);
});
