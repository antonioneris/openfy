import type { Track } from '../../shared/types';

export function shuffledQueue(queue: Track[], index: number, fresh: boolean): Track[] {
  const history = fresh ? [] : queue.slice(0, index);
  const upcoming = fresh ? queue.filter((_, position) => position !== index) : queue.slice(index + 1);
  for (let i = upcoming.length - 1; i > 0; i--) {
    const other = Math.floor(Math.random() * (i + 1));
    [upcoming[i], upcoming[other]] = [upcoming[other], upcoming[i]];
  }
  return [...history, queue[index], ...upcoming];
}

export function restartShuffle(queue: Track[]): Track[] {
  if (queue.length < 2) return queue;
  const next = shuffledQueue(queue, queue.length - 1, true);
  next.push(next.shift()!);
  return next;
}

export function shuffleRemaining(queue: Track[], index: number, start: number) {
  const history = queue.slice(start, index + 1);
  const rest = [...queue.slice(index + 1), ...queue.slice(0, start)];
  return shuffledQueue([...history, ...rest], history.length - 1, false);
}

export function restoreOrder(queue: Track[], index: number, original: Track[]) {
  const order = new Map(original.map((track, position) => [track, position]));
  const upcoming = queue.slice(index + 1).sort((a, b) =>
    (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity));
  return [...queue.slice(0, index + 1), ...upcoming];
}
