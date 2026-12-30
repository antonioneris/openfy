/** What a pasted text points at. Phones share links with words around them. */
export type SharedLink =
  | { kind: 'collection'; playlistId: string }
  | { kind: 'unsupported'; message: string };

const URL_IN_TEXT = /(?:https?:\/\/|spotify:|(?<![\w.])(?:(?:www|m|music)\.)?(?:youtube\.com|youtu\.be)\/|(?<![\w.])open\.spotify\.com\/)\S*/i;
const YOUTUBE_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'];

const unsupported = (message: string): SharedLink => ({ kind: 'unsupported', message });
const SPOTIFY = 'Links do Spotify funcionam só no computador. Aqui, use o link de uma playlist ou álbum do YouTube Music.';
const UNKNOWN = 'Link não reconhecido. Cole o link de uma playlist ou álbum do YouTube Music.';

/** null when the text has no link, so it is an ordinary search. */
export function parseSharedLink(text: string): SharedLink | null {
  const found = URL_IN_TEXT.exec(text)?.[0].replace(/[.,;:!?)\]>"'”’]+$/, '');
  if (!found) return null;
  if (/^spotify:/i.test(found)) return unsupported(SPOTIFY);

  let url: URL;
  try {
    url = new URL(/^https?:/i.test(found) ? found : `https://${found}`);
  } catch {
    return unsupported(UNKNOWN);
  }
  const host = url.hostname.toLowerCase();
  if (host === 'spotify.com' || host.endsWith('.spotify.com') || host === 'spotify.link') return unsupported(SPOTIFY);
  if (!YOUTUBE_HOSTS.includes(host)) return unsupported(UNKNOWN);

  const list = url.searchParams.get('list')?.replace(/^VL/, '');
  if (list) {
    if (['LM', 'LL', 'WL'].includes(list)) {
      return unsupported('"Músicas curtidas" e "Assistir mais tarde" exigem uma conta, que o OpenFy não usa. Copie as músicas para uma playlist não listada e cole o link dela.');
    }
    // Mixes, and the lists edited by YouTube Music (RDCLAK), which the Android extractor cannot read.
    if (list.startsWith('RD')) {
      return unsupported('Mixes e listas criadas pelo YouTube Music não podem ser baixados. Copie as músicas para uma playlist não listada e cole o link dela.');
    }
    return /^[\w-]{10,128}$/.test(list) ? { kind: 'collection', playlistId: list } : unsupported(UNKNOWN);
  }
  const isSong = url.searchParams.has('v')
    || (host === 'youtu.be' && url.pathname.length > 1)
    || /^\/(shorts|live)\//.test(url.pathname);
  return unsupported(isSong
    ? 'Este é o link de uma música só. Busque pelo nome dela para baixar, ou compartilhe o link da playlist ou do álbum.'
    : UNKNOWN);
}
