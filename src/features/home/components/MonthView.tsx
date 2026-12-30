import { ArrowLeft, Play } from 'lucide-react';
import { Cover } from '../../../components/ui/Cover';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import { monthKey, summarizeMonth } from '../monthly';
import styles from '../styles/HomeView.module.css';

export function MonthView() {
  const { listeningHistory, tracks, playTrack, goBack, viewParams } = useMediaLibrary();
  const month = viewParams.id ?? monthKey();
  const summary = summarizeMonth(listeningHistory[month] ?? [], tracks);
  const queue = summary.top.map(item => item.track);

  return (
    <section className={styles.month}>
      <button className={styles.shelfAction} onClick={goBack}><ArrowLeft size={18} /> Voltar</button>
      <div className={styles.monthCard}>
        <h1>Seu mês em música</h1>
        <p>{new Date(month + '-01T12:00:00').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })}</p>
        <strong>{summary.minutes.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} min</strong>
        <p>{summary.plays} reproduções</p>
      </div>
      <div className={styles.monthStats}>
        <div>Artista do mês<strong>{summary.artist}</strong></div>
        <div>Gênero do mês<strong>{summary.genre}</strong></div>
      </div>
      {queue.length > 0 && (
        <>
          <h2>Suas músicas mais ouvidas</h2>
          <button className={styles.playTop} onClick={() => playTrack(queue[0], queue)}>
            <Play size={18} fill="currentColor" /> Tocar minhas mais ouvidas
          </button>
          {summary.top.map(({ track, plays }) => (
            <button key={track.id} className={styles.topSong} onClick={() => playTrack(track, queue)}>
              <Cover src={track.coverArt} className={styles.trackRowArt} />
              <span className={styles.trackRowDetails}>
                <strong className={styles.trackRowTitle}>{track.title}</strong>
                <span className={styles.trackRowArtist}>{track.artist}</span>
              </span>
              <span>{plays}×</span>
            </button>
          ))}
        </>
      )}
    </section>
  );
}
