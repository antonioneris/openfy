import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { ChevronDown, ListMusic, Mic2, Repeat, Shuffle, SkipBack, SkipForward } from 'lucide-react';
import { Cover } from '../../../components/ui/Cover';
import { TrackMenuButton } from '../../../components/ui/TrackMenuDropdown';
import { isOutsideLibrary } from '../../playback/nativePlayer';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import type { Track } from '../../../shared/types';
import { GuitarControls } from '../../playback/components/Guitar';
import { SleepButton } from '../../playback/components/SleepButton';
import { lyricWindow } from '../playerUtils';
import { usePlayerGestures } from '../usePlayerGestures';
import { useCoverBackground } from '../usePlayerLayout';
import { LyricsPanel } from './LyricsPanel';
import { FavoriteButton, PlayButton, Progress } from './PlaybackControls';
import { PlayerCards } from './PlayerCards';
import styles from '../styles/NowPlaying.module.css';

function Title({ title }: { title: string }) {
  const text = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(0);
  useLayoutEffect(() => {
    const element = text.current!;
    const measure = () => setOverflow(Math.max(0, element.offsetWidth - element.parentElement!.clientWidth));
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(element.parentElement!);
    return () => observer.disconnect();
  }, [title]);

  return (
    <h1 className={styles.title}>
      <span ref={text} className={overflow ? styles.marquee : undefined}
        style={{ '--distance': -overflow + 'px', animationDuration: Math.max(6, overflow / 24) + 's' } as CSSProperties}>
        {title}
      </span>
    </h1>
  );
}

export function NowPlaying() {
  const { currentTrack, goBack } = useMediaLibrary();
  const closing = useRef(false);
  useEffect(() => {
    if (!currentTrack && !closing.current) {
      closing.current = true;
      goBack();
    }
  }, [currentTrack, goBack]);
  return currentTrack ? <Player track={currentTrack} /> : null;
}

function Player({ track }: { track: Track }) {
  const {
    goBack, setView, currentTime, lyrics, playNext, playPrev,
    toggleShuffle, toggleRepeatMode, isShuffle, repeatMode,
  } = useMediaLibrary();
  const color = useCoverBackground(track.coverArt);
  const [showLyrics, setShowLyrics] = useState(false);
  const [compact, setCompact] = useState(false);
  const page = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  usePlayerGestures(page);
  const { active, start, preview } = lyricWindow(lyrics, currentTime);
  const openLyrics = () => setShowLyrics(true);
  const openArtist = () => setView('artist', { name: track.artist });

  useEffect(() => {
    const element = controls.current!;
    const observer = new IntersectionObserver(([entry]) => {
      setCompact(entry.boundingClientRect.bottom <= (entry.rootBounds?.top ?? 0));
    }, { root: page.current });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div className={styles.player} role="region" aria-label="Player"
      style={{ '--cover-color': color } as CSSProperties}>
      <div className={styles.page} ref={page}>
        <div className={styles.screen}>
          <header>
            <button aria-label="Fechar player" onClick={goBack}><ChevronDown size={28} /></button>
            <div className={styles.album}>
              <span>TOCANDO DO ÁLBUM</span>
              <b>{track.album || 'Álbum desconhecido'}</b>
            </div>
            <TrackMenuButton key={track.id} trackId={track.id} title="Opções da música atual" className={styles.menu}
              hidden={isOutsideLibrary(track)} />
          </header>
          <div className={styles.body}>
            <div className={styles.cover} data-player-cover>
              <Cover src={track.coverArt} alt={track.title} className={styles.art} />
            </div>
            <div className={styles.details}>
              {lyrics.some(line => Number.isFinite(line.time)) && (
                <button className={styles.currentLine} aria-label="Abrir letra" onClick={openLyrics}>
                  <span>{active >= 0 && (lyrics[active].text || '•••')}</span>
                </button>
              )}
              <div className={styles.info}>
                <div>
                  <Title key={track.id} title={track.title} />
                  <button className={styles.artist} onClick={openArtist}>{track.artist}</button>
                </div>
                <FavoriteButton />
              </div>
              <Progress />
              <div className={styles.controls} ref={controls}>
                <button aria-label="Alternar ordem aleatória" aria-pressed={isShuffle} onClick={toggleShuffle}>
                  <Shuffle size={23} />
                </button>
                <button aria-label="Faixa anterior" onClick={playPrev}><SkipBack size={32} fill="currentColor" /></button>
                <PlayButton large />
                <button aria-label="Próxima faixa" onClick={playNext}><SkipForward size={32} fill="currentColor" /></button>
                <button aria-label={repeatMode === 'one' ? 'Repetir uma faixa' : repeatMode === 'all' ? 'Repetir todas as faixas' : 'Ativar repetição'}
                  aria-pressed={repeatMode !== 'none'} onClick={toggleRepeatMode}>
                  <Repeat size={23} />{repeatMode === 'one' && <small>1</small>}
                </button>
              </div>
              <GuitarControls />
              <div className={styles.secondary}>
                <SleepButton className={styles.sleep} />
                <button aria-label="Mostrar letras da música" onClick={openLyrics}><Mic2 size={21} /></button>
                <button aria-label="Mostrar fila de reprodução" onClick={() => setView('queue')}><ListMusic size={23} /></button>
              </div>
            </div>
          </div>
        </div>
        <PlayerCards track={track} active={active} start={start} preview={preview}
          openLyrics={openLyrics} openArtist={openArtist} />
      </div>
      {compact && (
        <header className={styles.compact}>
          <button className={styles.metadata} aria-label="Voltar ao topo" onClick={() => page.current?.scrollTo({ top: 0 })}>
            <b>{track.title}</b><span>{track.artist}</span>
          </button>
          <FavoriteButton />
          <PlayButton />
          <Progress compact />
        </header>
      )}
      {showLyrics && <LyricsPanel key={track.id} active={active} onClose={() => setShowLyrics(false)} />}
    </div>
  );
}
