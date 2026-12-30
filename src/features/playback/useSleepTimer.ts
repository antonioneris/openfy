import { useEffect, useRef, useState, type RefObject } from 'react';

export type SleepTimer = number | 'end' | null;

export function remainingSeconds(timer: SleepTimer, now: number, duration: number, position: number) {
  if (timer === null) return null;
  if (timer === 'end') return Number.isFinite(duration) && duration > 0 ? Math.max(0, duration - position) : null;
  return Math.max(0, (timer - now) / 1000);
}

export function useSleepTimer(audioRef: RefObject<HTMLAudioElement | null>, volume: number) {
  const [timer, setTimer] = useState<SleepTimer>(null);
  const [remaining, setRemaining] = useState<number | null>(null);
  const active = useRef<SleepTimer>(null);

  function start(value: SleepTimer) {
    active.current = value;
    setTimer(value);
    setRemaining(null);
    if (audioRef.current) audioRef.current.volume = volume;
  }

  function stop() {
    audioRef.current?.pause();
    start(null);
  }

  function onEnded() {
    if (active.current !== 'end' && !(typeof active.current === 'number' && active.current <= Date.now())) return false;
    stop();
    return true;
  }

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || timer === null) return;
    const tick = () => {
      if (active.current !== timer) return;
      const seconds = remainingSeconds(timer, Date.now(), audio.duration, audio.currentTime);
      setRemaining(seconds === null ? null : Math.ceil(seconds));
      if (seconds === 0 && timer !== 'end') {
        audio.pause();
        audio.volume = volume;
        active.current = null;
        setTimer(null);
      } else {
        audio.volume = volume * Math.min(1, (seconds ?? 5) / 5);
      }
    };
    tick();
    const interval = window.setInterval(tick, 100);
    document.addEventListener('visibilitychange', tick);
    audio.addEventListener('timeupdate', tick);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', tick);
      audio.removeEventListener('timeupdate', tick);
    };
  }, [audioRef, timer, volume]);

  return { timer, remaining, start, onEnded };
}
