import { parseSharedLink } from '../youtubeLink';

const id = 'PLabcdefghij1234567890';

describe('parseSharedLink', () => {
  it.each([
    `https://music.youtube.com/playlist?list=${id}&si=abc`,
    `  https://www.youtube.com/playlist?list=${id}  `,
    `https://m.youtube.com/watch?v=dQw4w9WgXcQ&list=${id}`,
    `https://youtu.be/dQw4w9WgXcQ?list=${id}`,
    `music.youtube.com/playlist?list=VL${id}`,
    `Ouça minha playlist: https://music.youtube.com/playlist?list=${id}. Muito boa!`,
  ])('opens %s', text => {
    expect(parseSharedLink(text)).toEqual({ kind: 'collection', playlistId: id });
  });

  it('accepts album ids and the playlists made by YouTube Music', () => {
    for (const list of ['OLAK5uy_kXy123456789', 'PLabcdefghijkl']) {
      expect(parseSharedLink(`https://music.youtube.com/playlist?list=${list}`)).toEqual({ kind: 'collection', playlistId: list });
    }
  });

  it.each([
    ['https://music.youtube.com/watch?v=dQw4w9WgXcQ', /música só/],
    ['https://youtu.be/dQw4w9WgXcQ?si=1', /música só/],
    ['https://music.youtube.com/playlist?list=LM', /conta/],
    ['https://music.youtube.com/watch?v=x&list=RDAMVMdQw4w9WgXcQ', /Mixes/],
    ['https://music.youtube.com/playlist?list=RDCLAK5uy_abcdefgh', /YouTube Music/],
    ['https://open.spotify.com/playlist/37i9dQ', /só no computador/],
    ['spotify:playlist:37i9dQ', /só no computador/],
    ['https://youtube.com.evil.example/playlist?list=PLabcdefghij', /não reconhecido/],
    ['https://music.youtube.com/browse/MPREb_x', /não reconhecido/],
  ])('explains %s', (text, message) => {
    expect(parseSharedLink(text)).toEqual({ kind: 'unsupported', message: expect.stringMatching(message) });
  });

  it('leaves ordinary searches alone', () => {
    for (const text of ['Dream Theater', 'youtube', 'AC/DC list=1', 'st.youtu be']) expect(parseSharedLink(text)).toBeNull();
  });
});
