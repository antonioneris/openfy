import { useLayoutEffect, useRef } from 'react';
import { ChevronDown } from 'lucide-react';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import { formatTime } from '../playerUtils';
import { PlayButton, Progress } from './PlaybackControls';
import styles from '../styles/NowPlaying.module.css';

export function LyricsPanel({ active, onClose }: { active: number; onClose: () => void }) {
  const { currentTrack, lyrics, seek } = useMediaLibrary();
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const resume = useRef<number | undefined>(undefined);

  useLayoutEffect(() => {
    const panel = dialog.current!;
    panel.showModal();
    return () => {
      window.clearTimeout(resume.current);
      panel.close();
    };
  }, []);

  function centerLine() {
    const container = list.current!;
    const line = container.querySelector<HTMLElement>('[aria-current="true"]');
    if (!line) return;
    const top = line.offsetTop - (container.clientHeight - line.offsetHeight) / 2;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    container.scrollTo({ top, behavior: reduced ? 'instant' : 'smooth' });
  }

  useLayoutEffect(() => {
    if (resume.current === undefined) centerLine();
  }, [active]);

  function pauseScroll() {
    window.clearTimeout(resume.current);
    resume.current = window.setTimeout(() => {
      resume.current = undefined;
      centerLine();
    }, 4000);
  }

  return (
    <dialog className={styles.lyricsPanel} ref={dialog} aria-label="Letra da música"
      onCancel={event => { event.preventDefault(); onClose(); }}>
      <header>
        <button aria-label="Fechar letra" onClick={onClose}><ChevronDown size={28} /></button>
        <div className={styles.metadata}>
          <b>{currentTrack?.title}</b><span>{currentTrack?.artist}</span>
        </div>
      </header>
      <div className={styles.lines} ref={list} onTouchMove={pauseScroll} onWheel={pauseScroll}
        onKeyDown={pauseScroll} onPointerDown={pauseScroll}>
        {lyrics.length === 0 && <p>Letra indisponível para esta música.</p>}
        {lyrics.map((line, index) => Number.isFinite(line.time) ? (
          <button key={index} aria-current={active === index} title={'Pular para ' + formatTime(line.time)}
            onClick={() => {
              window.clearTimeout(resume.current);
              resume.current = undefined;
              seek(line.time);
            }}>{line.text || '•••'}</button>
        ) : <p key={index}>{line.text}</p>)}
      </div>
      <footer><Progress /><PlayButton /></footer>
    </dialog>
  );
}
