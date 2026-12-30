import { useRef } from 'react';
import { useAppSetting } from '../../hooks/useAppSetting';
import { monthKey, moveListening, recordListening, type History } from './monthly';

export function useListeningHistory() {
  const [history, update] = useAppSetting<History>('listening.months', {});
  const session = useRef({ position: 0, seconds: 0, id: '', month: '' });

  function flush() {
    const current = session.current;
    if (!current.month || !current.seconds) return;
    const { id, month, seconds } = current;
    current.seconds = 0;
    update(previous => recordListening(previous, month, { id, plays: 0, seconds }));
  }

  function reset() {
    flush();
    session.current = { position: 0, seconds: 0, id: '', month: '' };
  }

  function sample(audio: HTMLAudioElement, id: string, counted: boolean) {
    const current = session.current;
    const elapsed = audio.currentTime - current.position;
    current.position = audio.currentTime;
    if (!audio.seeking && elapsed > 0 && Number.isFinite(elapsed)) current.seconds += elapsed;
    if (counted) {
      current.id = id;
      current.month = monthKey();
      const { month, seconds } = current;
      current.seconds = 0;
      update(previous => recordListening(previous, month, { id, plays: 1, seconds }));
    } else if (current.seconds >= 30) flush();
  }

  function seek(position: number) {
    session.current.position = position;
  }

  function move(moved: Map<string, string>) {
    reset();
    update(previous => moveListening(previous, moved));
  }

  return { history, flush, reset, sample, seek, move, restore: (saved: History) => update(() => saved, false) };
}
