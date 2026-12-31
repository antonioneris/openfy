// Modelo de plugin do OpenFy. O guia está em docs/plugins/README.md.
const SITE = 'https://archive.org';
// Identificadores só podem ter letras, números, "_" e "-".
const ITEM = /^[A-Za-z0-9_-]{1,44}$/;

/** Uma resposta em JSON, ou um erro que o app sabe explicar. */
async function json(fetch, url) {
  const { status, text } = await fetch(url);
  if (status === 429) throw openfy.error('RATE_LIMITED', 'archive.org 429');
  if (status >= 500) throw openfy.error('INTERRUPTED', `archive.org ${status}`);
  if (status !== 200) throw openfy.error('UNAVAILABLE', `archive.org ${status}`);
  return JSON.parse(text);
}

const first = value => (Array.isArray(value) ? value[0] : value) || '';
const cover = item => [{ url: `${SITE}/services/img/${item}`, width: 180, height: 180 }];

/** "3:07" ou "187.3" em segundos. */
const seconds = value => String(value || '').split(':').reduce((total, part) => total * 60 + Number(part), 0) || null;

/** Os MP3 de um álbum, na ordem das faixas. */
async function songs(fetch, item) {
  const page = await json(fetch, `${SITE}/metadata/${item}`);
  if (!page.metadata) throw openfy.error('UNAVAILABLE', 'no item');
  const files = (page.files || []).filter(file => /\.mp3$/i.test(file.name) && file.private !== 'true');
  // O mesmo som costuma existir em mais de uma qualidade: fica o original.
  const byTrack = new Map();
  files.forEach(file => {
    const key = file.source === 'original' ? file.name : file.original || file.name;
    if (!byTrack.has(key) || file.source === 'original') byTrack.set(key, file);
  });
  return { about: page.metadata, files: Array.from(byTrack.values()) };
}

openfy.plugin({
  async search({ query }, { fetch }) {
    const words = query.replace(/[^\p{L}\p{N} ]+/gu, ' ').trim();
    if (!words) return { albums: [] };
    const search = encodeURIComponent(`collection:netlabels AND mediatype:audio AND (title:(${words}) OR creator:(${words}))`);
    const page = await json(fetch, `${SITE}/advancedsearch.php?q=${search}&fl[]=identifier&fl[]=title&fl[]=creator&rows=30&output=json`);
    return {
      albums: page.response.docs.filter(row => ITEM.test(row.identifier)).map(row => ({
        id: row.identifier, name: first(row.title), artist: { name: first(row.creator) }, images: cover(row.identifier),
      })),
    };
  },

  async collection({ id }, { fetch }) {
    if (!ITEM.test(id)) throw openfy.error('UNAVAILABLE', 'bad id');
    const { about, files } = await songs(fetch, id);
    const artist = { name: first(about.creator) };
    return {
      type: 'album', name: first(about.title), artist, images: cover(id), year: Number(String(first(about.date)).slice(0, 4)) || null,
      tracks: files.map((file, index) => ({
        id: `${id}-${index}`, title: file.title || file.name.replace(/\.mp3$/i, ''), artist: { name: first(file.artist || file.creator) || artist.name },
        album: first(about.title), duration: seconds(file.length), images: cover(id),
      })),
    };
  },

  link({ url }) {
    const found = /^https:\/\/(?:www\.)?archive\.org\/details\/([^/?#]+)/.exec(url);
    if (!found) return null;
    return ITEM.test(found[1]) ? { type: 'album', id: found[1] } : { message: 'O nome deste item não é aceito pelo OpenFy.' };
  },

  async audio({ id }, { fetch }) {
    const [, item, index] = /^(.+)-(\d{1,3})$/.exec(id) || [];
    if (!item) throw openfy.error('UNAVAILABLE', 'bad id');
    const { files } = await songs(fetch, item);
    const file = files[Number(index)];
    if (!file) throw openfy.error('UNAVAILABLE', 'no track');
    const path = file.name.split('/').map(encodeURIComponent).join('/');
    return { url: `${SITE}/download/${item}/${path}`, format: 'mp3', size: Number(file.size) || null, duration: seconds(file.length) };
  },
});
