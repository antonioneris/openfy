import type { Track } from '../../shared/types';

export function recentSearches(previous: string[], input: string) {
  const query = input.trim();
  if (!query || query.length > 120 || /https?:|www\.|\.com\//i.test(query)) return previous;
  const rest = previous.filter(item => item.toLowerCase() !== query.toLowerCase());
  return [query, ...rest].slice(0, 10);
}

export function matchesTrack(track: Track, input: string) {
  const query = input.trim().toLowerCase();
  return [track.title, track.artist, track.album, track.genre].some(value => value?.toLowerCase().includes(query));
}

export function libraryGenres(tracks: Track[]) {
  const names = new Map<string, string>();
  for (const track of tracks) {
    for (const part of track.genre?.split(',') ?? []) {
      const name = part.trim();
      if (name && !/desconhecid[oa]/i.test(name)) names.set(name.toLowerCase(), name);
    }
  }
  return [...names.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}
