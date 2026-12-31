import { Cover } from '../../../components/ui/Cover';
import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, RotateCcw, X } from 'lucide-react';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import {
  downloadLabel, downloadPercent, errorDetails, ONLINE_ERROR_MESSAGES, useOnlineServices,
  type DownloadState, type NativeCollection,
} from '../../../services/online';
import { getYouTubeIdFromTrack } from '../../../utils/libraryEngine';
import { useAppDownloads } from './useAppDownloads';
import styles from '../styles/Downloads.module.css';

const PAGE_SIZE = 20;

/** Running first, then what needs attention, then the queue. */
const rank = (state: DownloadState) => (state.status === 'downloading' ? 0
  : state.status === 'saving' ? 1
  : state.status === 'failed' ? 2
  : 3);

/** Counts down while the queue waits to try a song again. */
const RetryWait: React.FC<{ retryAt: number; attempts: number }> = ({ retryAt, attempts }) => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.ceil((retryAt - now) / 1000));
  return (
    <span className={styles.sub} role="status">
      {seconds > 0 ? `Nova tentativa em ${seconds} s` : 'Tentando novamente…'} ({attempts} já {attempts === 1 ? 'feita' : 'feitas'})
    </span>
  );
};

// Memoised: a state object only changes when its own song does.
const Item = React.memo(function Item({ videoId, item }: { videoId: string; item: DownloadState }) {
  const { app, capabilities } = useOnlineServices();
  const waiting = item.status === 'queued' && !capabilities.download.single;
  const percent = downloadPercent(item);
  const failure = item.status === 'failed' ? item.error : null;
  // A file that only failed to be saved is kept, so there is nothing to cancel.
  const canCancel = item.status === 'queued' || item.status === 'downloading'
    || (failure !== null && failure.code !== 'SAVE_FAILED');
  return (
    <li className={styles.item} aria-label={item.title}>
      <Cover src={item.coverUrl} className={styles.cover} />
      <div className={styles.details}>
        <span className={styles.title}>{item.title}</span>
        <span className={styles.sub}>{item.artist}</span>
        {waiting ? <span className={styles.sub} role="status">Esperando um plugin</span>
          : item.status === 'queued' && item.retryAt
          ? <RetryWait retryAt={item.retryAt} attempts={item.attempts} />
          : <span className={failure ? styles.failed : styles.sub} role="status">{downloadLabel(item)}</span>}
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
});

/** A list that draws only the first songs, however long the queue is. */
const Items: React.FC<{ entries: [string, DownloadState][] }> = ({ entries }) => {
  const [shown, setShown] = useState(PAGE_SIZE);
  const sorted = [...entries].sort((a, b) => rank(a[1]) - rank(b[1]));
  return (
    <>
      <ul className={styles.list}>
        {sorted.slice(0, shown).map(([videoId, item]) => <Item key={videoId} videoId={videoId} item={item} />)}
      </ul>
      {sorted.length > shown && (
        <button type="button" className={styles.secondary} onClick={() => setShown(n => n + PAGE_SIZE)}>
          Mostrar mais ({sorted.length - shown})
        </button>
      )}
    </>
  );
};

/** The download queue of the phone app, by album or playlist. */
export const DownloadsView: React.FC = () => {
  const { goBack, tracks, showConfirm, setView } = useMediaLibrary();
  const { app, states, collections } = useAppDownloads();
  const canDownload = useOnlineServices().capabilities.download.single;
  const inLibrary = useMemo(() => new Set(tracks.map(getYouTubeIdFromTrack)), [tracks]);

  const grouped = new Set(collections.flatMap(c => c.videoIds));
  const loose = Object.entries(states).filter(([videoId]) => !grouped.has(videoId));

  const cancelAll = async (collection: NativeCollection) => {
    if (await showConfirm('Cancelar tudo', `Cancelar o que falta de "${collection.name}"? As músicas já baixadas ficam.`)) {
      await app?.cancelCollection(collection.collectionId);
    }
  };

  return (
    <div>
      <button type="button" className={styles.back} onClick={goBack}>
        <ArrowLeft size={18} />
        Voltar
      </button>
      <h1 className="section-title">Downloads</h1>

      {!canDownload && Object.values(states).some(state => state.status === 'queued') && (
        <div className={styles.group}>
          <p className={styles.sub} role="note">Os downloads continuam quando um plugin for ligado.</p>
          <button type="button" className={styles.secondary} onClick={() => setView('settings', { id: 'plugins' })}>
            Abrir Plugins
          </button>
        </div>
      )}

      {collections.length === 0 && loose.length === 0 && (
        <p className={styles.empty}>Nenhum download em andamento. As músicas prontas estão na sua biblioteca.</p>
      )}

      {collections.map(collection => {
        const entries = collection.videoIds.flatMap(videoId => (
          states[videoId] ? [[videoId, states[videoId]] as [string, DownloadState]] : []));
        const failed = entries.filter(([, state]) => state.status === 'failed').length;
        const active = entries.length - failed;
        const done = collection.videoIds.filter(videoId => inLibrary.has(videoId) && !states[videoId]).length;
        return (
          <section key={collection.collectionId} className={styles.group} aria-label={collection.name}>
            <h2 className={styles.groupTitle}>{collection.name}</h2>
            <p className={styles.sub} role="status">
              {done} de {collection.videoIds.length}{failed > 0 && ` · ${failed} com erro`}
            </p>
            <div className={styles.groupActions}>
              {failed > 0 && (
                <>
                  <button type="button" className={styles.secondary} onClick={() => app?.retryCollection(collection.collectionId)}>
                    Tentar falhas novamente
                  </button>
                  <button type="button" className={styles.secondary} onClick={() => void app?.dismissCollection(collection.collectionId)}>
                    Dispensar falhas
                  </button>
                </>
              )}
              {active > 0 && (
                <button type="button" className={styles.secondary} onClick={() => void cancelAll(collection)}>
                  Cancelar tudo
                </button>
              )}
            </div>
            <Items entries={entries} />
          </section>
        );
      })}

      {loose.length > 0 && (
        <section className={styles.group} aria-label="Músicas avulsas">
          {collections.length > 0 && <h2 className={styles.groupTitle}>Músicas avulsas</h2>}
          <Items entries={loose} />
        </section>
      )}
    </div>
  );
};
