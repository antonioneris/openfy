import { useMemo } from 'react';
import { Cover } from '../../../components/ui/Cover';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import type { Track } from '../../../shared/types';
import type { LyricLine } from '../../../utils/lrcParser';
import styles from '../styles/NowPlaying.module.css';

interface CardProps {
  track: Track;
  active: number;
  start: number;
  preview: LyricLine[];
  openLyrics: () => void;
  openArtist: () => void;
}

function TrackRows({ tracks, onPlay }: { tracks: Track[]; onPlay: (track: Track, index: number) => void }) {
  return tracks.map((track, index) => (
    <button className={styles.trackRow} key={index} onClick={() => onPlay(track, index)}>
      <Cover src={track.coverArt} className={styles.thumbnail} />
      <span className={styles.metadata}><b>{track.title}</b><span>{track.artist}</span></span>
    </button>
  ));
}

export function PlayerCards({ track, active, start, preview, openLyrics, openArtist }: CardProps) {
  const { tracks, queue, queueIndex, playTrack, setView } = useMediaLibrary();
  const upcoming = queueIndex < 0 ? [] : queue.slice(queueIndex + 1, queueIndex + 4);
  const artistTracks = useMemo(() => tracks.filter(item =>
    item.artist.toLowerCase() === track.artist.toLowerCase()), [tracks, track.artist]);
  const more = artistTracks.filter(item => item.id !== track.id).slice(0, 5);
  const art = artistTracks.find(item => item.coverArt)?.coverArt;

  return (
    <div className={styles.cards}>
      {preview.length > 0 && (
        <section className={styles.preview}>
          <h2>Prévia da letra</h2>
          {preview.map((line, index) => (
            <p key={index} aria-current={start + index === active}>{line.text || '•••'}</p>
          ))}
          <button className={styles.pill} onClick={openLyrics}>Mostrar letra</button>
        </section>
      )}
      {upcoming.length > 0 && (
        <section>
          <h2>A seguir</h2>
          <TrackRows tracks={upcoming} onPlay={(item, index) => playTrack(item, queue, false, queueIndex + index + 1)} />
          <button className={styles.pill} onClick={() => setView('queue')}>Abrir fila</button>
        </section>
      )}
      {track.artist && artistTracks.length > 0 && (
        <section className={styles.artistCard}>
          <Cover src={art} className={styles.artistImage} kind="artist" />
          <h2>Sobre o artista</h2>
          <b>{track.artist}</b>
          <p>{artistTracks.length} {artistTracks.length === 1 ? 'música' : 'músicas'} na biblioteca</p>
          <button className={styles.pill} onClick={openArtist}>Ver artista</button>
        </section>
      )}
      {track.artist && more.length > 0 && (
        <section>
          <h2>Mais de {track.artist}</h2>
          <TrackRows tracks={more} onPlay={item => playTrack(item, more)} />
        </section>
      )}
    </div>
  );
}
