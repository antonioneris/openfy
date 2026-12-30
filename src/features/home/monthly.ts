import type { Track } from '../../shared/types';

export interface Listening {
  id: string;
  plays: number;
  seconds: number;
}

export type History = Record<string, Listening[]>;

export function monthKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export function recordListening(history: History, month: string, change: Listening): History {
  const entries = history[month] ?? [];
  const previous = entries.find(entry => entry.id === change.id);
  const next = {
    id: change.id,
    plays: (previous?.plays ?? 0) + change.plays,
    seconds: (previous?.seconds ?? 0) + change.seconds,
  };
  const updated = { ...history, [month]: [...entries.filter(entry => entry.id !== change.id), next] };
  return Object.fromEntries(Object.entries(updated).sort(([a], [b]) => a.localeCompare(b)).slice(-12));
}

/** Songs that changed place in the library keep their history. */
export function moveListening(history: History, moved: Map<string, string>): History {
  if (!Object.values(history).some(entries => entries.some(entry => moved.has(entry.id)))) return history;
  let next: History = {};
  for (const [month, entries] of Object.entries(history)) {
    for (const entry of entries) next = recordListening(next, month, { ...entry, id: moved.get(entry.id) ?? entry.id });
  }
  return next;
}

export function summarizeMonth(entries: Listening[], tracks: Track[]) {
  const byId = new Map(tracks.map(track => [track.id, track]));
  const artists = new Map<string, number>();
  const genres = new Map<string, number>();
  const top = [...entries].sort((a, b) => b.plays - a.plays || b.seconds - a.seconds)
    .flatMap(entry => {
      const track = byId.get(entry.id);
      if (!track) return [];
      const artist = track.artist.trim();
      if (artist) artists.set(artist, (artists.get(artist) ?? 0) + entry.plays);
      for (const genre of new Set(track.genre?.split(',').map(value => value.trim()))) {
        if (genre) genres.set(genre, (genres.get(genre) ?? 0) + entry.plays);
      }
      return [{ track, plays: entry.plays }];
    }).slice(0, 5);
  const winner = (counts: Map<string, number>) =>
    [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'Sem dados';
  return {
    plays: entries.reduce((total, item) => total + item.plays, 0),
    minutes: entries.reduce((total, item) => total + item.seconds, 0) / 60,
    artist: winner(artists),
    genre: winner(genres),
    top,
  };
}
