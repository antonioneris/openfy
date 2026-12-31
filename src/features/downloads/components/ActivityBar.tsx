import React from 'react';
import { ChevronRight, Loader2, AlertCircle } from 'lucide-react';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import { downloadPercent, useOnlineServices } from '../../../services/online';
import { canImportFolder } from '../../../utils/folderImport';
import { useAppDownloads } from './useAppDownloads';
import styles from '../styles/Downloads.module.css';

/**
 * What the phone app is doing, on whichever screen the user is: the downloads,
 * and an import with its cancel button. Nothing on the desktop.
 */
export const ActivityBar: React.FC = () => {
  const { currentView, setView, libraryStatus, cancelLibraryScan, tracks } = useMediaLibrary();
  const { states } = useAppDownloads();
  const canDownload = useOnlineServices().capabilities.download.single;
  const items = Object.values(states);
  const failed = items.filter(item => item.status === 'failed').length;
  const active = items.length - failed;
  const percent = active === 1 ? items.map(downloadPercent).find(value => value !== null) : undefined;

  // The empty home screen already shows the import and its cancel button.
  const scan = canImportFolder() && libraryStatus.phase === 'scanning' && !(currentView === 'home' && tracks.length === 0)
    ? libraryStatus
    : null;
  const showDownloads = items.length > 0 && currentView !== 'downloads';
  if (!scan && !showDownloads) return null;
  const waiting = canDownload ? 0 : active;

  return (
    <div className={styles.bar} data-activity-bar>
      {scan && (
        <div className={styles.barRow} role="status">
          <Loader2 size={16} className={styles.spin} />
          <span className={styles.barText}>
            {scan.total ? `Importando ${scan.processed || 0} de ${scan.total}` : 'Importando…'}
          </span>
          <button type="button" className={styles.barButton} onClick={cancelLibraryScan}>Cancelar</button>
        </div>
      )}
      {showDownloads && waiting > 0 && (
        <button type="button" className={`${styles.barRow} ${styles.barLink}`} onClick={() => setView('settings', { id: 'plugins' })}>
          <AlertCircle size={16} />
          <span className={styles.barText}>Esperando um plugin · {waiting} {waiting === 1 ? 'música' : 'músicas'}</span>
          <span className={styles.barOpen}>Abrir Plugins</span>
          <ChevronRight size={16} />
        </button>
      )}
      {showDownloads && waiting === 0 && (
        <button type="button" className={`${styles.barRow} ${styles.barLink}`} onClick={() => setView('downloads')}>
          {active > 0 ? <Loader2 size={16} className={styles.spin} /> : <AlertCircle size={16} color="#e91429" />}
          <span className={styles.barText}>
            {[
              active > 0 && `${active} ${active === 1 ? 'download' : 'downloads'}${percent === undefined ? '' : ` · ${percent}%`}`,
              failed > 0 && `${failed} com erro`,
            ].filter(Boolean).join(' · ')}
          </span>
          <span className={styles.barOpen}>Ver</span>
          <ChevronRight size={16} />
        </button>
      )}
    </div>
  );
};
