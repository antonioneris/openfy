import { useRef } from 'react';
import type { Track } from '../../shared/types';
import { useQueue } from './context/QueueContext';
import { restoreOrder, restartShuffle, shuffledQueue, shuffleRemaining } from './shuffle';

export function useQueueOrder() {
  const { queue, queueIndex, isShuffle, setQueue, setQueueIndex, setIsShuffle } = useQueue();
  const original = useRef<Track[]>([]);
  const start = useRef(0);
  const previousRound = useRef<Track[] | null>(null);

  function select(track: Track, list: Track[], position?: number) {
    if (list === queue && position !== undefined) {
      setQueueIndex(position);
      return;
    }
    const index = position ?? list.findIndex(item => item.id === track.id);
    const source = index < 0 ? [track, ...list] : list;
    original.current = source;
    previousRound.current = null;
    start.current = isShuffle ? 0 : Math.max(index, 0);
    setQueue(isShuffle ? shuffledQueue(source, Math.max(index, 0), true) : source);
    setQueueIndex(start.current);
  }

  function toggle() {
    if (queueIndex >= 0 && queue[queueIndex]) {
      if (isShuffle) {
        setQueue(restoreOrder(queue, queueIndex, original.current));
      } else {
        original.current = queue;
        const first = Math.min(start.current, queueIndex);
        setQueue(shuffleRemaining(queue, queueIndex, first));
        setQueueIndex(queueIndex - first);
      }
      start.current = 0;
      previousRound.current = null;
    }
    setIsShuffle(!isShuffle);
  }

  function restart(list: Track[]) {
    start.current = 0;
    previousRound.current = list;
    const next = restartShuffle(list);
    setQueue(next);
    return next[0];
  }

  function rewind() {
    const previous = previousRound.current;
    if (!previous) return;
    previousRound.current = null;
    setQueue(previous);
    setQueueIndex(previous.length - 1);
    return previous.at(-1);
  }

  return { select, toggle, restart, rewind };
}
