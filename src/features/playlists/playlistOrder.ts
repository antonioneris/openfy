import type { Track } from '../../shared/types';
import { matchesTrack } from '../search/localSearch';

export type Additions = Record<string, { id: string; addedAt: number }[]>;

export function playlistRows(ids: string[], tracks: Track[], additions: Additions[string] = []) {
  const byId = new Map(tracks.map(track => [track.id, track]));
  const dates = new Map<string, number[]>();
  for (const entry of additions) {
    const values = dates.get(entry.id) ?? [];
    values.push(entry.addedAt);
    dates.set(entry.id, values);
  }
  const missing = new Map<string, number>();
  for (const id of ids) missing.set(id, (missing.get(id) ?? 0) + 1);
  for (const [id, values] of dates) missing.set(id, Math.max(0, (missing.get(id) ?? 0) - values.length));
  return ids.flatMap((id, index) => {
    const track = byId.get(id);
    const count = missing.get(id) ?? 0;
    const addedAt = count > 0 ? 0 : dates.get(id)?.shift() ?? 0;
    missing.set(id, count - 1);
    return track ? [{ track, index, addedAt }] : [];
  });
}

export function filterPlaylist(rows: ReturnType<typeof playlistRows>, query: string, sort: string) {
  const result = rows.filter(row => matchesTrack(row.track, query));
  if (sort === 'recent') return result.sort((a, b) => b.addedAt - a.addedAt);
  if (sort === 'title' || sort === 'artist') {
    return result.sort((a, b) => a.track[sort].localeCompare(b.track[sort], 'pt-BR'));
  }
  return result;
}

export function removeAddition(dates: Additions[string], ids: string[], position: number) {
  const trackId = ids[position];
  const before = ids.slice(0, position).filter(id => id === trackId).length;
  const missing = ids.filter(id => id === trackId).length - dates.filter(entry => entry.id === trackId).length;
  if (before < missing) return dates;
  let occurrence = 0;
  return dates.filter(entry => entry.id !== trackId || occurrence++ !== before - missing);
}
