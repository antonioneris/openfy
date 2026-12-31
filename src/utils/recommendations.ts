import type { Track } from '../shared/types/track';

export interface RecommendationOptions {
  now: number;
  seed: number;
}

export interface RecommendationSection {
  id: 'recent' | 'most-played' | 'forgotten' | 'added' | 'artist' | 'genre' | 'daily';
  title: string;
  reason: string;
  tracks: Track[];
}

export interface DiscoveryResult {
  videoId?: string;
  name: string;
  artist?: { name?: string } | null;
}

const DAY = 86_400_000;
const SECTION_SIZE = 12;
const MIN_TRACKS = 3;

export function normalize(value?: string): string {
  return (value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function label(value?: string): string {
  const key = normalize(value);
  return /^(?:(?:artista|genero) )?desconhecid[oa]$/.test(key) ? '' : key;
}

function songKey(title: string, artist: string): string {
  const name = normalize(title);
  return name && artist ? name + '\0' + artist : '';
}

function videoId(track: Track): string {
  const source = track.fileName || track.filePath || track.id || '';
  if (track.audioFile) return track.videoId?.trim() ?? '';
  return track.videoId?.trim() || source.match(/\[([a-zA-Z0-9_-]{11})\]/)?.[1] || '';
}

function identity(track: Track, artist: string): string[] {
  const keys = ['id:' + track.id];
  const video = videoId(track);
  const song = songKey(track.title, artist);
  if (video) keys.push('video:' + video);
  if (song) keys.push('song:' + song);
  return keys;
}

function validDate(value: number | undefined, now: number): number {
  return value && value > 0 && value <= now ? value : 0;
}

function plays(track: Track): number {
  return Number.isFinite(track.playCount) ? Math.max(0, Math.floor(track.playCount ?? 0)) : 0;
}

export function trackAffinity(track: Track, now: number): number {
  const last = validDate(track.lastPlayed, now);
  const age = last ? Math.floor(now / DAY) - Math.floor(last / DAY) : 90;
  const listening = Math.log1p(plays(track)) + (last ? 1 : 0);
  return (track.isFavorite ? 3 : 0) + listening * 2 ** (-age / 30);
}

function tieBreaker(id: string, seed: number): number {
  let hash = seed | 0;
  for (let i = 0; i < id.length; i++) {
    hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  }
  return hash >>> 0;
}

function genres(track: Track): string[] {
  return [...new Set((track.genre ?? '').split(',').map(label).filter(Boolean))];
}

function prepare(tracks: readonly Track[], { now, seed }: RecommendationOptions) {
  const day = Math.floor(now / DAY);
  const seen = new Map<string, Track>();
  const unique = new Set<Track>();
  for (const track of tracks) {
    const keys = identity(track, label(track.artist));
    const previous = keys.map(key => seen.get(key)).find(Boolean);
    // Keep the strongest history without counting two copies of a song twice.
    const item = previous ?? { ...track, playCount: 0, lastPlayed: 0, lastModified: 0 };
    item.playCount = Math.max(item.playCount ?? 0, plays(track));
    item.lastPlayed = Math.max(item.lastPlayed ?? 0, validDate(track.lastPlayed, now));
    item.lastModified = Math.max(item.lastModified, validDate(track.lastModified, now));
    item.isFavorite ||= track.isFavorite;
    unique.add(item);
    for (const key of keys) seen.set(key, item);
  }
  const entries = Array.from(unique, track => ({
    track,
    artist: label(track.artist),
    genres: genres(track),
    affinity: trackAffinity(track, now),
    tie: tieBreaker(track.id, seed + day),
  }));
  return { entries, seen, day };
}

type Entry = ReturnType<typeof prepare>['entries'][number];

function rank(entries: Entry[], score: (entry: Entry) => number): Entry[] {
  return entries.map(entry => ({ entry, score: score(entry) }))
    .sort((a, b) => b.score - a.score || a.entry.tie - b.entry.tie)
    .map(({ entry }) => entry);
}

function groupBy(entries: Entry[], keys: (entry: Entry) => string[]) {
  const groups = new Map<string, { members: Entry[]; affinity: number }>();
  for (const entry of entries) {
    for (const key of keys(entry)) {
      const group = groups.get(key) ?? { members: [], affinity: 0 };
      group.members.push(entry);
      group.affinity += entry.affinity;
      groups.set(key, group);
    }
  }
  return [...groups].map(([key, group]) => ({ key, ...group }))
    .sort((a, b) => b.affinity - a.affinity);
}

function rotate(entries: Entry[], offset: number): Entry[] {
  if (!entries.length) return [];
  const start = offset % entries.length;
  return entries.slice(start).concat(entries.slice(0, start));
}

function tooSimilar(left: Track[], right: Track[]): boolean {
  const shared = left.filter(track => right.includes(track)).length;
  return shared >= 0.75 * Math.min(left.length, right.length);
}

function dailyMix(familiar: Entry[], rare: Entry[], sections: RecommendationSection[]): Entry[] {
  if (!familiar.length || !rare.length) return [];
  const selected: Entry[] = [];
  const used = new Set<Track>();
  const pools = [familiar.values(), rare.values()];
  while (selected.length < SECTION_SIZE) {
    const pool = selected.length % 2;
    const next = pools[pool].next().value ?? pools[1 - pool].next().value;
    if (!next) break;
    // Leave room for other songs when the mix would repeat a short section.
    const overlaps = sections.some(({ tracks }) => tracks.includes(next.track)
      && tracks.filter(track => used.has(track)).length + 1 >= 0.75 * tracks.length);
    if (overlaps) continue;
    selected.push(next);
    used.add(next.track);
  }
  return selected.some(entry => rare.includes(entry)) && selected.some(entry => familiar.includes(entry))
    ? selected : [];
}

export function buildRecommendations(
  tracks: readonly Track[], options: RecommendationOptions,
): RecommendationSection[] {
  const { entries, day } = prepare(tracks, options);
  const sections: RecommendationSection[] = [];
  const offset = day + (options.seed >>> 0);

  function add(id: RecommendationSection['id'], title: string, reason: string, candidates: Entry[]) {
    const selected = candidates.slice(0, SECTION_SIZE).map(entry => entry.track);
    if (selected.length < MIN_TRACKS) return false;
    if (sections.some(section => tooSimilar(section.tracks, selected))) return false;
    sections.push({ id, title, reason, tracks: selected });
    return true;
  }

  const recent = (date: number) => date > 0 && day - Math.floor(date / DAY) < 30;
  add('recent', 'Tocadas recentemente', 'Você ouviu estas faixas nos últimos 30 dias.',
    rank(entries.filter(e => recent(e.track.lastPlayed ?? 0)), e => e.track.lastPlayed ?? 0));
  add('most-played', 'Mais ouvidas', 'As faixas com mais reproduções na sua biblioteca.',
    rank(entries.filter(e => plays(e.track) > 0), e => plays(e.track)));
  add('forgotten', 'Esquecidas', 'Favoritas ou muito ouvidas que você não toca há pelo menos 60 dias.',
    rank(entries.filter(({ track }) => track.lastPlayed && day - Math.floor(track.lastPlayed / DAY) >= 60
      && (track.isFavorite || plays(track) >= 5)), e => e.affinity));
  add('added', 'Adicionadas há pouco', 'Arquivos modificados ou baixados nos últimos 30 dias.',
    rank(entries.filter(e => recent(e.track.lastModified)), e => e.track.lastModified));

  const artists = groupBy(entries, e => e.artist ? [e.artist] : []);
  const styles = groupBy(entries, e => e.genres);
  for (const { members } of artists) {
    if (members.length < MIN_TRACKS) continue;
    const name = members[0].track.artist.trim();
    if (add('artist', 'Mix por artista', 'Faixas de ' + name + ' na sua biblioteca.',
      rotate(rank(members, e => e.affinity), offset))) break;
  }
  for (const { key, members } of styles) {
    if (members.length < MIN_TRACKS) continue;
    const name = members[0].track.genre?.split(',').find(value => label(value) === key)?.trim();
    if (add('genre', 'Mix por gênero', 'Faixas de ' + name + ' na sua biblioteca.',
      rotate(rank(members, e => e.affinity), offset))) break;
  }

  const artistScores = new Map(artists.map(group => [group.key, group.affinity]));
  const genreScores = new Map(styles.map(group => [group.key, group.affinity]));
  const familiar = rank(entries.filter(e => e.track.isFavorite || plays(e.track) >= 2), e => e.affinity);
  const rare = rank(entries.filter(e => !e.track.isFavorite && plays(e.track) < 2), entry => {
    const artistScore = artistScores.get(entry.artist) ?? 0;
    const genreScore = entry.genres.reduce((best, key) => Math.max(best, genreScores.get(key) ?? 0), 0);
    return entry.affinity + artistScore + genreScore;
  });
  // Rotate within the strongest candidates before using the rest as fallbacks.
  const rotateTop = (pool: Entry[]) =>
    rotate(pool.slice(0, SECTION_SIZE), offset).concat(pool.slice(SECTION_SIZE));
  add('daily', 'Mix do dia', 'Favoritas ou repetidas junto com faixas que você ouviu no máximo uma vez.',
    dailyMix(rotateTop(familiar), rotateTop(rare), sections));
  return sections;
}

/** Recent tracks are ordered oldest to newest, before the current track. */
export function getUpNext(
  tracks: readonly Track[], current: Track, recent: readonly Track[],
  options: RecommendationOptions, limit = 10,
): Track[] {
  const { entries, seen } = prepare(tracks, options);
  const excluded = new Set<Track>();
  for (const track of [...recent, current]) {
    for (const key of identity(track, label(track.artist))) {
      const match = seen.get(key);
      if (match) excluded.add(match);
    }
  }
  const artist = label(current.artist);
  const styles = new Set(genres(current));
  const candidates = rank(entries.filter(e => !excluded.has(e.track)), entry => {
    const sameArtist = artist && artist === entry.artist;
    const sameGenre = entry.genres.some(style => styles.has(style));
    return (sameArtist ? 2 : 0) + (sameGenre ? 1 : 0) + entry.affinity / (1 + entry.affinity);
  });

  const queue: Track[] = [];
  let last = artist;
  let streak = label(recent.at(-1)?.artist) === artist ? 2 : 1;
  while (candidates.length && queue.length < Math.floor(limit)) {
    let index = 0;
    if (last && streak >= 2 && candidates[0].artist === last) {
      const alternative = candidates.findIndex(e => e.artist !== last);
      if (alternative !== -1) index = alternative;
    }
    const [next] = candidates.splice(index, 1);
    streak = next.artist === last ? streak + 1 : 1;
    last = next.artist;
    queue.push(next.track);
  }
  return queue;
}

export function getDiscoveryQueries(
  tracks: readonly Track[], options: RecommendationOptions, limit: number,
): string[] {
  const { entries } = prepare(tracks, options);
  return groupBy(entries, e => e.artist ? [e.artist] : [])
    .filter(group => group.affinity > 0)
    .slice(0, Math.max(0, limit))
    .map(group => group.members[0].track.artist.trim());
}

export function filterDiscoveryResults<T extends DiscoveryResult>(
  tracks: readonly Track[], results: readonly T[],
): T[] {
  const videos = new Set(tracks.map(videoId).filter(Boolean));
  const songs = new Set(tracks.map(t => songKey(t.title, label(t.artist))).filter(Boolean));
  return results.filter(result => !videos.has(result.videoId?.trim() ?? '')
    && !songs.has(songKey(result.name, label(result.artist?.name))));
}

export function buildRadio(tracks: Track[], seed: Track, artistRadio = false) {
  const options = { now: Date.now(), seed: 0 };
  const first = artistRadio ? getUpNext(tracks, seed, [], options, 1)[0] ?? seed : seed;
  return [first, ...getUpNext(tracks, first, [], options, 29)];
}

export function playlistSuggestions(tracks: Track[], playlist: Track[]) {
  const options = { now: Date.now(), seed: 0 };
  const { entries, seen } = prepare(tracks, options);
  const excluded = new Set(playlist.map(track => seen.get('id:' + track.id)));
  const artists = new Set(playlist.map(track => label(track.artist)).filter(Boolean));
  const styles = new Set(playlist.flatMap(genres));
  return rank(entries.filter(entry => !excluded.has(entry.track)), entry =>
    (artists.has(entry.artist) ? 2 : 0) + (entry.genres.some(style => styles.has(style)) ? 1 : 0)
    + entry.affinity / (1 + entry.affinity)).slice(0, 30).map(entry => entry.track);
}
