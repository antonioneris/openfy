import { Heart, Pause, Play } from 'lucide-react';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import { formatTime } from '../playerUtils';
import { loopSpan } from '../../playback/guitar';
import { isOutsideLibrary } from '../../playback/nativePlayer';
import styles from '../styles/NowPlaying.module.css';

export function FavoriteButton() {
  const { currentTrack, tracks, toggleTrackFavorite } = useMediaLibrary();
  if (!currentTrack) return null;
  const liked = !!tracks.find(track => track.id === currentTrack.id)?.isFavorite;
  return (
    <button aria-label={liked ? 'Remover dos favoritos' : 'Adicionar aos favoritos'}
      aria-pressed={liked} onClick={() => toggleTrackFavorite(currentTrack.id)}
      style={isOutsideLibrary(currentTrack) ? { visibility: 'hidden' } : undefined}>
      <Heart size={25} fill={liked ? 'currentColor' : 'none'} />
    </button>
  );
}

export function PlayButton({ large = false }: { large?: boolean }) {
  const { isPlaying, togglePlay } = useMediaLibrary();
  const Icon = isPlaying ? Pause : Play;
  return (
    <button className={large ? styles.play : undefined} aria-label={isPlaying ? 'Pausar' : 'Tocar'} onClick={togglePlay}>
      <Icon size={large ? 32 : 24} fill="currentColor" />
    </button>
  );
}

export function Progress({ compact = false }: { compact?: boolean }) {
  const { currentTime, duration, seek, guitar } = useMediaLibrary();
  const total = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const progress = total ? Math.min(100, currentTime / total * 100) : 0;
  const span = loopSpan(guitar?.loop, total);
  if (compact) return <div className={styles.progressLine} style={{ width: progress + '%' }} />;
  return (
    <div className={styles.timeline}>
      {span && <i className={styles.loop} data-loop style={{ left: span.left + '%', width: span.width + '%' }} />}
      <input type="range" aria-label="Posição da música" min={0} max={total} step="any"
        disabled={!total} value={currentTime} onChange={event => seek(Number(event.target.value))}
        aria-valuetext={formatTime(currentTime) + ' de ' + formatTime(total)}
        style={{ backgroundSize: progress + '% 4px, 100% 4px' }} />
      <div><span>{formatTime(currentTime)}</span><span>{formatTime(total)}</span></div>
    </div>
  );
}
