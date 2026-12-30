import type { Track } from '../../shared/types/track';
import {
  buildRecommendations,
  filterDiscoveryResults,
  getDiscoveryQueries,
  getUpNext,
  trackAffinity,
} from '../recommendations';

const day = 86_400_000;
const now = Date.UTC(2026, 5, 1, 12);
const options = { now, seed: 42 };

function makeTrack(id: string, overrides: Partial<Track> = {}): Track {
  return {
    id,
    title: 'Song ' + id,
    artist: 'Artist ' + id,
    album: 'Album',
    duration: 180,
    filePath: '/music/' + id + '.mp3',
    fileName: id + '.mp3',
    lastModified: 0,
    hasLrcFile: false,
    ...overrides,
  };
}

function series(prefix: string, count: number, overrides: Partial<Track> = {}): Track[] {
  return Array.from({ length: count }, (_, index) => makeTrack(prefix + index, overrides));
}

describe('trackAffinity', () => {
  it('decays with time and rewards repeat plays and favorites', () => {
    const track = makeTrack('a', { playCount: 5, lastPlayed: now });
    const score = trackAffinity(track, now);
    expect(trackAffinity(track, now + 30 * day)).toBeCloseTo(score / 2);
    expect(trackAffinity({ ...track, playCount: 6 }, now)).toBeGreaterThan(score);
    expect(trackAffinity({ ...track, isFavorite: true }, now)).toBeGreaterThan(score);
  });

  it('ignores invalid counts and dates without creating history', () => {
    for (const value of [NaN, -1, Infinity]) {
      expect(trackAffinity(makeTrack('a', { playCount: value, lastPlayed: value }), now)).toBe(0);
    }
    expect(trackAffinity(makeTrack('a', { lastPlayed: now + 1 }), now)).toBe(0);
  });
});

describe('buildRecommendations', () => {
  it('returns all seven distinct sections with reasons and the expected tracks', () => {
    const recent = series('r', 3, { playCount: 1, lastPlayed: now - day });
    recent[2].lastPlayed = now;
    const popular = series('p', 10, { playCount: 8, lastPlayed: now - 40 * day });
    popular[1].playCount = 15;
    const forgotten = series('f', 3, { isFavorite: true, lastPlayed: now - 60 * day });
    forgotten[2].isFavorite = false;
    forgotten[2].playCount = 5;
    const added = series('n', 3, { lastModified: now - day });
    added[1].lastModified = now;
    const artist = series('a', 4, { artist: 'Björk' });
    artist[0].artist = ' BJORK ';
    const genre = series('g', 4, { genre: 'Pop, Jazz' });
    genre[0].genre = 'Soul, jazz';
    const tracks = [...recent, ...popular, ...forgotten, ...added, ...artist, ...genre,
      makeTrack('never', { isFavorite: true }),
      makeTrack('old', { playCount: 4, lastPlayed: now - 90 * day }),
      makeTrack('soon', { lastPlayed: now + 1, lastModified: now + 1 }),
      makeTrack('invalid', { lastPlayed: NaN, lastModified: NaN, playCount: NaN })];

    const sections = buildRecommendations(tracks, options);
    expect(sections.map(section => section.title)).toEqual([
      'Tocadas recentemente', 'Mais ouvidas', 'Esquecidas', 'Adicionadas há pouco',
      'Mix por artista', 'Mix por gênero', 'Mix do dia',
    ]);
    const byId = new Map(sections.map(section => [section.id, section]));
    expect(byId.size).toBe(7);
    for (const section of sections) {
      expect(section.reason.trim()).not.toBe('');
      expect(section.tracks.length).toBeGreaterThanOrEqual(3);
      expect(section.tracks.length).toBeLessThanOrEqual(12);
      expect(new Set(section.tracks.map(t => t.id)).size).toBe(section.tracks.length);
    }
    const ids = (id: string) => sections.find(s => s.id === id)!.tracks.map(t => t.id);
    expect(ids('recent')[0]).toBe('r2');
    expect(ids('recent').sort()).toEqual(['r0', 'r1', 'r2']);
    expect(ids('most-played')[0]).toBe('p1');
    expect(ids('forgotten').sort()).toEqual(['f0', 'f1', 'f2']);
    expect(ids('added')[0]).toBe('n1');
    expect(ids('added').sort()).toEqual(['n0', 'n1', 'n2']);
    expect(ids('artist').sort()).toEqual(['a0', 'a1', 'a2', 'a3']);
    expect(ids('genre').sort()).toEqual(['g0', 'g1', 'g2', 'g3']);
    expect(byId.get('genre')!.reason).toContain('jazz');
    const daily = byId.get('daily')!.tracks;
    expect(daily.some(t => t.isFavorite || (t.playCount ?? 0) >= 2)).toBe(true);
    expect(daily.some(t => !t.isFavorite && (t.playCount ?? 0) <= 1)).toBe(true);
  });

  it('omits empty, undersized and unknown groups', () => {
    expect(buildRecommendations([], options)).toEqual([]);
    expect(buildRecommendations(series('a', 2, { artist: 'A', playCount: 5 }), options)).toEqual([]);
    const tracks = series('x', 4, { artist: 'Artista Desconhecido', genre: 'Desconhecido' });
    tracks[0].artist = '';
    tracks[0].genre = undefined;
    expect(buildRecommendations(tracks, options)).toEqual([]);
  });

  it('uses available metadata without inventing listening history', () => {
    const tracks = series('a', 4, { artist: 'A', genre: 'Rock' });
    expect(buildRecommendations(tracks, options).map(s => s.id)).toEqual(['artist']);
    expect(getDiscoveryQueries(tracks, options, 3)).toEqual([]);
  });

  it('suppresses sections sharing three quarters of the smaller selection', () => {
    const tracks = series('a', 4, { lastPlayed: now, playCount: 3 });
    tracks[3].playCount = 0;
    tracks.push(makeTrack('b', { playCount: 3 }));
    const sections = buildRecommendations(tracks, options);
    expect(sections.map(s => s.id)).toEqual(['recent', 'daily']);
    expect(sections[1].tracks).toHaveLength(3);
    expect(sections[1].tracks.some(t => t.id === 'b')).toBe(true);
  });

  it('merges duplicate history by id, video and normalized song without mutating inputs', () => {
    const tracks = [
      makeTrack('a', { artist: 'Björk', title: 'Água!', videoId: 'abc' }),
      makeTrack('a', { playCount: 4 }),
      makeTrack('b', { videoId: 'abc', playCount: 5 }),
      makeTrack('c', { artist: ' bjork ', title: 'agua', playCount: 3, isFavorite: true }),
      ...series('d', 2, { playCount: 2 }),
    ];
    const snapshot = tracks.map(track => ({ ...track }));
    tracks.forEach(Object.freeze);
    const [section] = buildRecommendations(Object.freeze(tracks), options);
    expect(section.tracks.map(t => t.id).sort()).toEqual(['a', 'd0', 'd1']);
    expect(section.tracks[0]).toMatchObject({ playCount: 5, isFavorite: true });
    expect(tracks).toEqual(snapshot);
  });

  it('keeps the same mix within a day and rotates the selection with the day and seed', () => {
    const tracks = [...series('a', 20, { playCount: 3 }), ...series('b', 20)];
    const mix = (time: number, seed: number) =>
      buildRecommendations(tracks, { now: time, seed }).find(s => s.id === 'daily')!.tracks;
    const first = mix(now, 42);
    expect(mix(now + 1000, 42)).toEqual(first);
    expect(mix(now + day, 42)).not.toEqual(first);
    expect(mix(now, 43)).not.toEqual(first);
  });
});

describe('getUpNext', () => {
  it('prioritizes artist, shared genre and affinity in that order', () => {
    const current = makeTrack('a', { artist: 'Björk', genre: 'Pop, Jazz' });
    const tracks = [
      makeTrack('other', { isFavorite: true }),
      makeTrack('genre', { genre: 'Jazz' }),
      makeTrack('artist', { artist: 'bjork' }),
      makeTrack('favorite', { genre: ' Jazz ', isFavorite: true }),
      current,
    ];
    expect(getUpNext(tracks, current, [], options).map(t => t.id))
      .toEqual(['artist', 'favorite', 'genre', 'other']);
    expect(getUpNext(tracks, current, [], options, 1)).toHaveLength(1);
    expect(getUpNext([], current, [], options)).toEqual([]);
  });

  it('excludes current and recent copies and breaks artist streaks when possible', () => {
    const current = makeTrack('now', { artist: 'A' });
    const recent = makeTrack('recent', { artist: 'A', videoId: 'v' });
    const tracks = [
      ...series('a', 5, { artist: 'A' }),
      ...series('b', 2, { artist: 'B' }),
      { ...current, id: 'copy' },
      makeTrack('download', { videoId: 'v' }),
    ];
    const queue = getUpNext(tracks, current, [recent], options);
    expect(queue.map(t => t.artist)).toEqual(['B', 'A', 'A', 'B', 'A', 'A', 'A']);
  });

  it('does not treat unknown artists or genres as a match', () => {
    const unknown = { artist: 'Desconhecido', genre: 'Desconhecido' };
    const tracks = [makeTrack('x', unknown), makeTrack('y', { isFavorite: true })];
    expect(getUpNext(tracks, makeTrack('now', unknown), [], options)[0].id).toBe('y');
  });
});

describe('online discovery', () => {
  it('returns only distinct artist names ranked by combined affinity up to the limit', () => {
    const tracks = [
      makeTrack('private', { artist: 'A', playCount: 2, lastPlayed: now }),
      makeTrack('other', { artist: ' a ', playCount: 2, lastPlayed: now }),
      makeTrack('b', { artist: 'B', isFavorite: true }),
      makeTrack('c', { artist: 'C', playCount: 10, lastPlayed: now - 120 * day }),
      makeTrack('x', { artist: 'Artista Desconhecido', isFavorite: true }),
      makeTrack('y', { artist: '', isFavorite: true }),
    ];
    expect(getDiscoveryQueries(tracks, options, 2)).toEqual(['A', 'B']);
    expect(getDiscoveryQueries(tracks, options, 10)).toEqual(['A', 'B', 'C']);
    expect(getDiscoveryQueries(tracks, options, 0)).toEqual([]);
    expect(getDiscoveryQueries(tracks, options, -1)).toEqual([]);
  });

  it('removes local videos and normalized title-artist pairs while preserving other results', () => {
    const tracks = [
      makeTrack('a', { title: 'Água – Viva!', artist: 'Björk', videoId: 'abc' }),
      makeTrack('b', { fileName: 'Song [abc123defgh].mp3' }),
      makeTrack('c', { artist: 'Desconhecido', title: 'Song' }),
    ];
    const results = [
      { name: 'Different', videoId: 'abc' },
      { name: 'Different', videoId: 'abc123defgh' },
      { name: '  AGUA  viva ', artist: { name: 'bjork' }, videoId: 'new' },
      { name: 'Agua Viva', artist: { name: 'Other' } },
      { name: 'Song' },
      { name: 'Song', artist: { name: 'Desconhecido' } },
    ];
    expect(filterDiscoveryResults(tracks, results)).toEqual(results.slice(3));
    expect(filterDiscoveryResults([], results)).toEqual(results);
  });
});
