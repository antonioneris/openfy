import { useEffect, useRef, type ReactNode } from 'react';
import { Play } from 'lucide-react';
import type { RecommendationSection } from '../../../utils/recommendations';
import type { Track } from '../../../shared/types';
import styles from '../styles/HomeView.module.css';

import { Cover as Artwork } from '../../../components/ui/Cover';

export function Cover({ src, kind }: { src?: string; kind?: 'track' | 'playlist' }) {
  return <Artwork src={src} kind={kind} className={styles.cover} />;
}

export function HomeShelf({ title, reason, action, children }: {
  title: string;
  reason: string;
  action: ReactNode;
  children: ReactNode;
}) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = row.current!;
    const scroll = (event: WheelEvent) => {
      if (event.ctrlKey || event.deltaX || !event.deltaY) return;
      const before = element.scrollLeft;
      element.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : 1);
      if (before !== element.scrollLeft) event.preventDefault();
    };
    element.addEventListener('wheel', scroll, { passive: false });
    return () => element.removeEventListener('wheel', scroll);
  }, []);

  return (
    <section className={styles.homeSection}>
      <div className={styles.shelfHeader}>
        <div>
          <h2>{title}</h2>
          <p>{reason}</p>
        </div>
        {action}
      </div>
      <div ref={row} className={styles.shelf} role="region" aria-label={title} tabIndex={0}
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          event.stopPropagation();
          const element = event.currentTarget;
          const step = (element.firstElementChild?.clientWidth ?? 0) + 12;
          element.scrollLeft += event.key === 'ArrowRight' ? step : -step;
        }}>
        {children}
      </div>
    </section>
  );
}

export function RecommendationShelf({ section, playTrack }: {
  section: RecommendationSection;
  playTrack: (track: Track, queue: Track[]) => void;
}) {
  const { title, reason, tracks } = section;
  return (
    <HomeShelf title={title} reason={reason} action={
      <button className={styles.shelfAction} aria-label={`Tocar tudo em ${title}`}
        onClick={() => playTrack(tracks[0], tracks)}>
        <Play size={16} fill="currentColor" /> Tocar tudo
      </button>
    }>
      {tracks.map(track => (
        <button className={styles.song} key={track.id} onClick={() => playTrack(track, tracks)}
          aria-label={`Tocar ${track.title} de ${track.artist}`}>
          <Cover src={track.coverArt} />
          <strong>{track.title}</strong>
          <span>{track.artist}</span>
        </button>
      ))}
    </HomeShelf>
  );
}
