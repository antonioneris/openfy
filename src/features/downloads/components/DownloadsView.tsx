import React from 'react';
import { ArrowLeft, Disc, RotateCcw, X } from 'lucide-react';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import { downloadLabel, downloadPercent, errorDetails, ONLINE_ERROR_MESSAGES } from '../../../services/online';
import { useAppDownloads } from './useAppDownloads';
import styles from '../styles/Downloads.module.css';

/** The download queue of the phone app, in the order it will run. */
export const DownloadsView: React.FC = () => {
  const { goBack } = useMediaLibrary();
  const { app, states } = useAppDownloads();
  const items = Object.entries(states);

  return (
    <div>
      <button type="button" className={styles.back} onClick={goBack}>
        <ArrowLeft size={18} />
        Voltar
      </button>
      <h1 className="section-title">Downloads</h1>

      {items.length === 0 ? (
        <p className={styles.empty}>Nenhum download em andamento. As músicas prontas estão na sua biblioteca.</p>
      ) : (
        <ul className={styles.list}>
          {items.map(([videoId, item]) => {
            const percent = downloadPercent(item);
            const failure = item.status === 'failed' ? item.error : null;
            // A file that only failed to be saved is kept, so there is nothing to cancel.
            const canCancel = item.status === 'queued' || item.status === 'downloading'
              || (failure !== null && failure.code !== 'SAVE_FAILED');
            return (
              <li key={videoId} className={styles.item} aria-label={item.title}>
                {item.coverUrl
                  ? <img src={item.coverUrl} alt="" className={styles.cover} />
                  : <div className={styles.cover}><Disc size={18} color="#727272" /></div>}
                <div className={styles.details}>
                  <span className={styles.title}>{item.title}</span>
                  <span className={styles.sub}>{item.artist}</span>
                  <span className={failure ? styles.failed : styles.sub} role="status">{downloadLabel(item)}</span>
                  {item.status === 'downloading' && (
                    <div
                      className={styles.track}
                      role="progressbar"
                      aria-label={`Progresso de ${item.title}`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={percent ?? undefined}
                    >
                      <div className={styles.fill} style={{ width: `${percent ?? 0}%` }} />
                    </div>
                  )}
                  {failure && (
                    <div className={styles.failure}>
                      <span role="alert">{ONLINE_ERROR_MESSAGES[failure.code]}</span>
                      <details>
                        <summary>detalhes</summary>
                        {errorDetails(failure).map(line => <div key={line}>{line}</div>)}
                      </details>
                    </div>
                  )}
                </div>
                {failure && (
                  <button type="button" className={styles.action} onClick={() => app?.retry(videoId)}
                    title="Tentar baixar novamente" aria-label={`Tentar baixar novamente ${item.title}`}>
                    <RotateCcw size={18} />
                  </button>
                )}
                {canCancel && (
                  <button type="button" className={styles.action} onClick={() => void app?.cancel(videoId)}
                    title="Cancelar download" aria-label={`Cancelar download de ${item.title}`}>
                    <X size={18} />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
