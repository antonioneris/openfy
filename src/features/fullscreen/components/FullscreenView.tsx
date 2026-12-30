import { GuitarButton } from '../../playback/components/Guitar';
import { SleepButton } from '../../playback/components/SleepButton';
import { Cover } from '../../../components/ui/Cover';
import React, { useEffect, useState, useRef } from 'react';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import { 
  X, Play, Pause, SkipForward, SkipBack,
  Shuffle, Repeat, Volume2, VolumeX, Heart, Mic2, ListMusic
} from 'lucide-react';
import { getDominantColor } from '../../../utils/colorExtractor';
import { TrackMenuButton } from '../../../components/ui/TrackMenuDropdown';
import { isOutsideLibrary } from '../../playback/nativePlayer';
import { isElectron } from '../../../services/platformService';
import styles from '../styles/FullscreenView.module.css';
import { NowPlaying } from '../../nowplaying/components/NowPlaying';
import { nowPlayingQuery, useMediaQuery } from '../../nowplaying/usePlayerLayout';

export const FullscreenView: React.FC = () => {
  const mobile = useMediaQuery(nowPlayingQuery);
  const requestedFullscreenRef = useRef(false);
  useEffect(() => () => {
    // Exiting between layouts would also trigger the app's fullscreenchange navigation.
    if (requestedFullscreenRef.current && document.fullscreenElement) {
      document.exitFullscreen().catch(console.error);
    }
  }, []);
  return mobile ? <NowPlaying /> : <DesktopFullscreen requestedFullscreenRef={requestedFullscreenRef} />;
};

const DesktopFullscreen: React.FC<{ requestedFullscreenRef: React.RefObject<boolean> }> = ({ requestedFullscreenRef }) => {
  const { 
    currentTrack,
    tracks,
    currentTime,
    lyrics,
    seek,
    setView,
    goBack,
    toggleTrackFavorite,
    isPlaying,
    volume,
    isShuffle,
    repeatMode,
    togglePlay,
    playNext,
    playPrev,
    changeVolume,
    toggleShuffle,
    toggleRepeatMode,
    duration
  } = useMediaLibrary();

  const [coverColor, setCoverColor] = useState('rgb(18, 18, 18)');
  const bgColor = currentTrack?.coverArt ? coverColor : 'rgb(18, 18, 18)';
  const liked = tracks.find(track => track.id === currentTrack?.id)?.isFavorite;
  const [prevVolume, setPrevVolume] = useState(1);
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  // Extract cover art color and set it as background
  useEffect(() => {
    if (currentTrack && currentTrack.coverArt) {
      getDominantColor(currentTrack.coverArt).then(color => {
        setCoverColor(color);
      });
    }
  }, [currentTrack]);

  useEffect(() => {
    if (!isElectron() || document.fullscreenElement) return;
    requestedFullscreenRef.current = true;
    document.documentElement.requestFullscreen?.().catch(() => {});
  }, [requestedFullscreenRef]);

  const handleExit = () => {
    goBack();
  };

  const handleTouchStart = (event: React.TouchEvent) => {
    const touch = event.touches[0];
    const blocked = (event.target as Element).closest('button, input, dialog, .' + styles.fullscreenLyricsScroll);
    touchStart.current = blocked || event.touches.length !== 1 ? null : { x: touch.clientX, y: touch.clientY };
  };

  const handleTouchEnd = (event: React.TouchEvent) => {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start) return;
    const touch = event.changedTouches[0];
    const distance = touch.clientY - start.y;
    if (distance > 72 && distance > Math.abs(touch.clientX - start.x)) handleExit();
  };

  // Find the active lyric index based on current playback time
  let activeIndex = -1;
  const hasLyrics = lyrics && lyrics.length > 0;
  if (hasLyrics) {
    for (let i = 0; i < lyrics.length; i++) {
      if (currentTime >= lyrics[i].time) {
        activeIndex = i;
      } else {
        break;
      }
    }
  }

  // Smoothly scroll the active lyric line to the center of the viewport
  useEffect(() => {
    const activeEl = document.querySelector('.' + styles.fullscreenLyricLine + '.' + styles.active);
    if (activeEl) {
      activeEl.scrollIntoView({
        behavior: 'smooth',
        block: 'center'
      });
    }
  }, [activeIndex]);

  // Format progress timeline times
  const formatTime = (secs: number) => {
    const minutes = Math.floor(secs / 60);
    const seconds = Math.floor(secs % 60);
    return `${minutes}:${seconds < 10 ? '0' : ''}${seconds}`;
  };

  const handleProgressChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    seek(parseFloat(e.target.value));
  };

  const toggleMute = () => {
    if (volume > 0) {
      setPrevVolume(volume);
      changeVolume(0);
    } else {
      changeVolume(prevVolume);
    }
  };

  return (
    <div 
      className={`${styles.fullscreenTvContainer} ${hasLyrics ? styles.splitLayout : styles.centerLayout}`}
      style={{ backgroundColor: bgColor, '--dominant-color': bgColor } as React.CSSProperties}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onDoubleClick={event => {
        if (!(event.target as Element).closest('button, input, dialog')) handleExit();
      }}
    >
      {/* Ambient glassmorphic blobs for fluid dynamic background */}
      <div className={styles.fullscreenAmbientBg}>
        <div className={`${styles.blob} ${styles.blob1}`} />
        <div className={`${styles.blob} ${styles.blob2}`} />
        <div className={`${styles.blob} ${styles.blob3}`} />
      </div>
      <div className={styles.fullscreenTopActions}>
        {currentTrack && (
          <>
            <button
              className={styles.fullscreenIconBtn}
              onClick={() => toggleTrackFavorite(currentTrack.id)}
              style={isOutsideLibrary(currentTrack) ? { visibility: 'hidden' } : undefined}
              aria-label={liked ? 'Remover dos favoritos' : 'Adicionar aos favoritos'}
              aria-pressed={!!liked}
            >
              <Heart size={20} fill={liked ? 'currentColor' : 'none'} />
            </button>
            <button className={styles.fullscreenIconBtn} onClick={() => setView('lyrics')} aria-label="Mostrar letras da música">
              <Mic2 size={20} />
            </button>
            <button className={styles.fullscreenIconBtn} onClick={() => setView('queue')} aria-label="Mostrar fila de reprodução">
              <ListMusic size={20} />
            </button>
            <SleepButton className={styles.fullscreenIconBtn} />
            <GuitarButton className={styles.fullscreenIconBtn} />
            <TrackMenuButton key={currentTrack.id} trackId={currentTrack.id} className={styles.fullscreenIconBtn} title="Opções da música atual" hidden={isOutsideLibrary(currentTrack)} />
          </>
        )}
        <button 
          className={styles.fullscreenCloseBtn}
          onClick={handleExit} 
          aria-label="Sair da tela cheia"
          title="Sair da tela cheia (ou dê duplo clique)"
        >
          <X size={24} />
        </button>
      </div>

      <div className={styles.fullscreenContentGrid}>
        {/* Left Panel: Cover and Info */}
        <div className={styles.fullscreenLeftPanel}>
          <div className={styles.fullscreenCoverWrapper}>
            <Cover src={currentTrack?.coverArt} className={styles.fullscreenCover} />
          </div>

          <div className={styles.fullscreenTrackDetails}>
            <h1 className={styles.fullscreenTitle}>{currentTrack?.title || 'Sem título'}</h1>
            <p className={styles.fullscreenArtist}>
              {currentTrack?.album ? `${currentTrack.album} • ` : ''}
              {currentTrack?.artist || 'Artista Desconhecido'}
            </p>
          </div>
        </div>

        {/* Right Panel: Synchronized Lyrics */}
        {hasLyrics && (
          <div className={styles.fullscreenRightPanel}>
            <div className={styles.fullscreenLyricsScroll}>
              {lyrics.map((line, idx) => {
                const isActive = idx === activeIndex;
                return (
                  <div
                    key={idx}
                    className={`${styles.fullscreenLyricLine} ${isActive ? styles.active : ''}`}
                    onClick={Number.isFinite(line.time) ? () => seek(line.time) : undefined}
                    title={Number.isFinite(line.time) ? `Pular para ${Math.floor(line.time / 60)}:${Math.floor(line.time % 60).toString().padStart(2, '0')}` : undefined}
                  >
                    {line.text || '•••'}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Controls Bar (Always visible) */}
      <div 
        className={`${styles.fullscreenControlsBar} ${styles.visible}`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left: Shuffle & Repeat toggles */}
        <div className={styles.fullscreenControlsLeft}>
          <button className={styles.fullscreenIconBtn} onClick={toggleShuffle} aria-label="Alternar ordem aleatória" aria-pressed={isShuffle} title="Ordem aleatória">
            <Shuffle size={18} className={isShuffle ? styles['active-green'] : ''} />
          </button>
          <button className={styles.fullscreenIconBtn} onClick={toggleRepeatMode} aria-label="Alternar repetição" aria-pressed={repeatMode !== 'none'} title="Repetir">
            <Repeat size={18} className={repeatMode !== 'none' ? styles['active-green'] : ''} />
            {repeatMode === 'one' && <span className={styles.repeatBadgeOne}>1</span>}
          </button>
        </div>

        {/* Center: Playback controls and progress seek bar */}
        <div className={styles.fullscreenControlsCenter}>
          <div className={styles.fullscreenPlaybackButtons}>
            <button className={styles.fullscreenIconBtn} onClick={playPrev} aria-label="Faixa anterior" title="Anterior">
              <SkipBack size={22} />
            </button>
            <button className={styles.fullscreenPlayPauseBtn} onClick={togglePlay} aria-label={isPlaying ? 'Pausar' : 'Tocar'} title={isPlaying ? 'Pausar' : 'Tocar'}>
              {isPlaying ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" style={{ marginLeft: '2px' }} />}
            </button>
            <button className={styles.fullscreenIconBtn} onClick={playNext} aria-label="Próxima faixa" title="Próxima">
              <SkipForward size={22} />
            </button>
          </div>

          <div className={styles.fullscreenProgressContainer}>
            <span>{formatTime(currentTime)}</span>
            <div className="slider-wrapper">
              <input 
                type="range" 
                min={0} 
                max={duration || 100} 
                value={currentTime} 
                onChange={handleProgressChange}
                className="slider-input"
                aria-label="Posição da música"
                aria-valuetext={`${formatTime(currentTime)} de ${formatTime(duration)}`}
              />
              <div className="slider-track">
                <div className="slider-fill" style={{ width: `${(currentTime / (duration || 1)) * 100}%` }}></div>
              </div>
              <div className="slider-thumb" style={{ left: `${(currentTime / (duration || 1)) * 100}%` }}></div>
            </div>
            <span>{formatTime(duration)}</span>
          </div>
        </div>

        {/* Right: Volume slider and mute toggle */}
        <div className={styles.fullscreenControlsRight}>
          <div className={styles.fullscreenVolumeContainer}>
            <button className={styles.fullscreenIconBtn} onClick={toggleMute} aria-label={volume === 0 ? 'Ativar som' : 'Silenciar'} title={volume === 0 ? 'Ativar som' : 'Silenciar'}>
              {volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
            </button>
            <div className="slider-wrapper" style={{ width: '100px' }}>
              <input 
                type="range" 
                min={0} 
                max={1} 
                step={0.01}
                value={volume} 
                onChange={(e) => changeVolume(parseFloat(e.target.value))}
                className="slider-input"
                aria-label="Volume"
                aria-valuetext={`${Math.round(volume * 100)}%`}
              />
              <div className="slider-track">
                <div className="slider-fill" style={{ width: `${volume * 100}%` }}></div>
              </div>
              <div className="slider-thumb" style={{ left: `${volume * 100}%` }}></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
