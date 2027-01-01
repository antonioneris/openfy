const { buildQuery, clean, findMatch, resolvePlaylistVideosMetadata } = require('../songCover.cjs');

const SMALL = 'https://yt3.googleusercontent.com/c=w120-h120-l90-rj';
const LARGE = 'https://yt3.googleusercontent.com/c=w544-h544-l90-rj';
const FRAME = 'https://i.ytimg.com/vi/x/hqdefault.jpg';

const result = (name, artist, url = SMALL) => ({
  videoId: `${name}|${artist}`, name, artist: { name: artist }, album: null,
  thumbnails: [{ url, width: 120, height: 120 }],
});

describe('song cover', () => {
  it.each([
    ['Blinding Lights (Official Video)', 'The Weeknd',
      [result('I Feel It Coming (feat. Daft Punk)', 'The Weeknd'), result('Blinding Lights', 'The Weeknd')], 1],
    ['The Weeknd - Save Your Tears (Official Music Video)', 'TheWeekndVEVO', [result('Save Your Tears', 'The Weeknd')], 0],
    ['The Hills (Official Video)', 'The Weeknd',
      [result('The Hills (Originally Performed by The Weeknd)', 'Remix Radio DJ'), result('Valerie', 'The Weeknd')], -1],
    ['Song (Live)', 'Band', [result('Song', 'Band')], -1],
    ['Você Vai Entender', '1Kilo', [result('Voce vai entender', '1KILO')], 0],
    ['Song (Official Video)', 'Band', [result('Song', 'Band', FRAME)], -1],
    ['Song', '', [result('Song', 'Band')], -1],
    ['Hello (Official Live Video)', 'Adele', [result('Hello', 'Adele')], -1],
    ['Despacito ft. Justin Bieber (Remix)', 'Luis Fonsi', [result('Despacito', 'Luis Fonsi')], -1],
    ['Song (feat. X Remix)', 'Band', [result('Song', 'Band')], -1],
    ['Umbrella ft JAY-Z', 'Rihanna', [result('Umbrella (feat. JAY-Z)', 'Rihanna')], 0],
    ['Umbrella ft.JAY-Z', 'Rihanna', [result('Umbrella', 'Rihanna')], 0],
    ['Yellow', 'Coldplay', [result('Yellow', 'Coldplay Tribute Band')], -1],
    ['Angel', 'Sia', [result('Angel', 'Anastasia')], -1],
    ['Blinding Lights (Remix)', 'The Weeknd', [result('Blinding Lights (Remix)', 'The Weeknd & ROSALÍA')], 0],
  ])('%s / %s', (title, artist, results, expected) => {
    expect(findMatch(title, artist, results)).toBe(results[expected]);
  });

  it('cleans only what does not change the recording', () => {
    expect(clean('Música [Vídeo Oficial] (Áudio) ft. Alguém')).toBe('Música');
    expect(clean('Song (Remix) (Acoustic) (Ao Vivo)')).toBe('Song (Remix) (Acoustic) (Ao Vivo)');
    expect(buildQuery('The Weeknd - Save Your Tears (Official Music Video)', 'TheWeekndVEVO')).toBe('The Weeknd Save Your Tears');
    expect(buildQuery('Blinding Lights (Official Video)', 'The Weeknd - Topic')).toBe('Blinding Lights The Weeknd');
  });

  const video = (url) => ({
    videoId: 'clip', name: 'Song (Official Video)', artist: { name: 'Band', artistId: null },
    thumbnails: [{ url, width: 400, height: 225 }],
  });
  const client = (searchSongs) => ({ searchSongs, getAlbum: jest.fn() });
  const resolve = async (song, searchSongs, createClient = async () => client(searchSongs)) =>
    (await resolvePlaylistVideosMetadata(
      [song], client(searchSongs), (title, artist) => ({ title, artist }), createClient))[0];

  it('puts the large cover in place of a video picture', async () => {
    const search = jest.fn().mockResolvedValue([result('Song', 'Band')]);
    const song = await resolve(video(FRAME), search);
    expect(search).toHaveBeenCalledWith('Song Band');
    expect(song.videoId).toBe('clip');
    expect(song.thumbnails).toEqual([{ url: LARGE, width: 544, height: 544 }]);
  });

  it('keeps a picture that is not from a video', async () => {
    const original = video('https://lh3.googleusercontent.com/a');
    const song = await resolve(original, async () => [result('Song', 'Band')]);
    expect(song.thumbnails).toEqual(original.thumbnails);
  });

  it('asks a new client when nothing matches', async () => {
    const first = jest.fn().mockResolvedValue([]);
    const second = jest.fn().mockResolvedValue([result('Song', 'Band')]);
    const song = await resolve(video(FRAME), first, async () => client(second));
    expect(song.thumbnails[0].url).toBe(LARGE);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('stops after three searches and keeps the original', async () => {
    const original = video(FRAME);
    const search = jest.fn().mockResolvedValue([result('Other', 'Band')]);
    const create = jest.fn(async () => client(search));
    expect(await resolve(original, search, create)).toEqual({ ...original, album: null, year: null });
    expect(search).toHaveBeenCalledTimes(3);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('does not insist after an error', async () => {
    const original = video(FRAME);
    const search = jest.fn().mockRejectedValue(new Error('offline'));
    const create = jest.fn();
    expect(await resolve(original, search, create)).toEqual({ ...original, album: null, year: null });
    expect(search).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();

    const empty = jest.fn().mockResolvedValue([]);
    const failing = jest.fn().mockRejectedValue(new Error('no client'));
    expect(await resolve(original, empty, failing)).toEqual({ ...original, album: null, year: null });
    expect(empty).toHaveBeenCalledTimes(1);
  });

  it('searches again only for the songs that did not match', async () => {
    const other = { ...video(FRAME), videoId: 'other', name: 'Other' };
    const first = jest.fn(async () => [result('Song', 'Band')]);
    const second = jest.fn(async () => [result('Other', 'Band')]);
    const create = jest.fn(async () => client(second));
    const songs = await resolvePlaylistVideosMetadata(
      [video(FRAME), other], client(first), (title, artist) => ({ title, artist }), create);
    expect(songs.map((song) => song.thumbnails[0].url)).toEqual([LARGE, LARGE]);
    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
  });
});
