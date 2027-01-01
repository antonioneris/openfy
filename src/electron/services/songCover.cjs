// A playlist often holds video clips, whose picture is a frame of the video. These find the song's album cover.
const NOISE = 'official|oficial|video|vídeo|audio|áudio|lyrics|lyric|letra|legendado|clipe|clip|visualizer|visualiser|hd|hq|4k|mv|m/v';
// Words of another recording: a part that has one of them stays.
const KEEP = '(?<![\\p{L}\\p{N}])(?:live|ao vivo|remix|cover|version|acoustic|acústico|slowed|sped|speed|instrumental|karaoke)(?![\\p{L}\\p{N}])';
const OPEN = `[(\\[](?![^()\\[\\]]*${KEEP})`;
const FEAT_WORD = '(?:feat|ft)(?:\\.\\s*|\\s+)';
const BRACKET_NOISE = new RegExp(`${OPEN}[^()\\[\\]]*(?<![\\p{L}\\p{N}])(?:${NOISE})(?![\\p{L}\\p{N}])[^()\\[\\]]*[)\\]]`, 'giu');
const BRACKET_FEAT = new RegExp(`${OPEN}\\s*${FEAT_WORD}[^()\\[\\]]*[)\\]]`, 'giu');
// Stops at the "A - B" separator, so that the song is not lost with the guest, and at a bracket.
const FEAT = new RegExp(`(?<![\\p{L}\\p{N}])${FEAT_WORD}(?:(?!${KEEP}).)*?(?=\\s[-–—]\\s|\\s*[(\\[]|$)`, 'giu');
const ARTISTS = /\s*[,&]\s*|\s+(?:e|and|x)\s+|\s+(?:feat|ft)(?:\.\s*|\s+)/i;
const SEPARATOR = /\s[-–—]\s/;
const ARTIST_SUFFIX = /(?:\s*-\s*Topic|\s*VEVO|\s*Official)+$/i;

function isVideoImage(url) {
  try {
    const host = new URL(url).hostname;
    return host === 'ytimg.com' || host.endsWith('.ytimg.com');
  } catch {
    return false;
  }
}

function clean(text) {
  return String(text || '')
    .replace(BRACKET_NOISE, ' ')
    .replace(BRACKET_FEAT, ' ')
    .replace(FEAT, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const norm = (text) => String(text || '').normalize('NFD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const stripArtist = (artist) => String(artist || '').trim().replace(ARTIST_SUFFIX, '').trim();

function splitTitle(title) {
  const cleaned = clean(title);
  const separator = SEPARATOR.exec(cleaned);
  return {
    whole: cleaned,
    a: separator ? cleaned.slice(0, separator.index) : '',
    b: separator ? cleaned.slice(separator.index + separator[0].length) : ''
  };
}

function buildQuery(title, artist) {
  const { whole, a, b } = splitTitle(title);
  return (b ? `${a} ${b}` : `${whole} ${stripArtist(artist)}`).trim();
}

const artistNames = (artist) => [artist, ...String(artist || '').split(ARTISTS)].map(norm).filter(Boolean);
// The whole name or one of its parts; "contains" would take a tribute band for the artist.
const sameArtist = (x, y) => artistNames(x).some((name) => artistNames(y).includes(name));
const lastThumbnail = (result) => result.thumbnails?.at(-1)?.url || '';

/** The first result that is surely the same song and has a cover, or undefined. */
function findMatch(title, artist, results) {
  const { whole, a, b } = splitTitle(title);
  const asked = stripArtist(artist);
  return results.find((result) => {
    const name = norm(clean(result.name));
    const by = result.artist?.name;
    const url = lastThumbnail(result);
    if (!name || !url || isVideoImage(url)) return false;
    return (name === norm(whole) && sameArtist(by, asked)) ||
      (name === norm(b) && (sameArtist(by, asked) || sameArtist(by, a)));
  });
}

const large = (url) => url.replace(/=w\d+-h\d+/, '=w544-h544');

// `parse` comes from ytdlpService, which needs Electron. The search of one client can miss a song
// that another one finds, so what did not match is searched again with a new client.
async function resolvePlaylistVideosMetadata(videos, ytmusic, parse, createClient) {
  if (!videos || videos.length === 0) return [];

  const resolved = videos.map(song => ({ ...song, album: null, year: null }));
  const chunkSize = 15;
  const albumCache = new Map();
  let client = ytmusic;
  let pending = videos.map((_, index) => index);

  for (let pass = 0; pass < 3 && pending.length > 0; pass++) {
    if (pass > 0) {
      try {
        client = await createClient();
      } catch (err) {
        break;
      }
    }
    const unmatched = [];
    for (let i = 0; i < pending.length; i += chunkSize) {
      await Promise.all(pending.slice(i, i + chunkSize).map(async (index) => {
        const song = videos[index];
        try {
          const results = await client.searchSongs(buildQuery(song.name, song.artist?.name));
          const match = results.find(item => item.videoId === song.videoId) ||
            findMatch(song.name, song.artist?.name, results);
          if (!match) {
            unmatched.push(index);
            return;
          }
          let albumYear = null;
          if (match.album && match.album.albumId) {
            try {
              if (albumCache.has(match.album.albumId)) {
                albumYear = albumCache.get(match.album.albumId);
              } else {
                const albumData = await client.getAlbum(match.album.albumId);
                albumYear = albumData?.year || null;
                albumCache.set(match.album.albumId, albumYear);
              }
            } catch (albumErr) {
              // Ignore
            }
          }
          const parsed = parse(match.name || song.name, match.artist?.name || song.artist?.name);
          const original = lastThumbnail(song);
          const cover = lastThumbnail(match);
          const replace = (!original || isVideoImage(original)) && cover && !isVideoImage(cover);
          resolved[index] = {
            ...song,
            name: parsed.title,
            artist: {
              name: parsed.artist,
              artistId: match.artist?.artistId || song.artist.artistId
            },
            album: match.album ? { name: match.album.name, albumId: match.album.albumId } : null,
            thumbnails: replace ? [{ url: large(cover), width: 544, height: 544 }] : song.thumbnails,
            year: albumYear
          };
        } catch (err) {
          // A failed search is not repeated; the original stays.
        }
      }));
    }
    pending = unmatched;
  }

  return resolved;
}

module.exports = { isVideoImage, clean, norm, buildQuery, findMatch, large, resolvePlaylistVideosMetadata };
