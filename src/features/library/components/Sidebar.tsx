import { useOnlineServices } from '../../../services/online';
import React, { useRef, useState, useEffect } from 'react';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import {
  Home, Search, Library, Plus,
  Music, X, Loader2, Check, Settings
} from 'lucide-react';
import { canImportFolder } from '../../../utils/folderImport';
import styles from '../styles/Sidebar.module.css';

import { LibraryItems, type FilterType } from './LibraryItems';

export const Sidebar: React.FC = () => {
  const { 
    playlists,
    currentView, 
    setView, 
    pickSongs,
    createPlaylist,
    showPrompt,
    downloadQueue,
    clearDownloadQueue,
    isLoading,
    libraryStatus,
    cancelLibraryScan
  } = useMediaLibrary();

  const canDownload = useOnlineServices().capabilities.download.single;
  const activeDownloadsCount = downloadQueue.filter(item => 
    item.status === 'downloading' || item.status === 'resolving' || item.status === 'packaging'
  ).length;
  const resolvingCount = downloadQueue.filter(item => item.status === 'resolving').length;
  const downloadingCount = downloadQueue.filter(item => item.status === 'downloading').length;
  const packagingCount = downloadQueue.filter(item => item.status === 'packaging').length;
  const pendingCount = downloadQueue.filter(item => item.status === 'pending').length;
  const completedCount = downloadQueue.filter(item => item.status === 'completed').length;
  const errorCount = downloadQueue.filter(item => item.status === 'error').length;
  const totalCount = downloadQueue.length;
  // Without a plugin nothing moves, whatever each song was doing.
  const waitingCount = canDownload ? 0 : totalCount - completedCount - errorCount;
  const percent = totalCount > 0 ? Math.round(((completedCount + errorCount) / totalCount) * 100) : 0;
  const activeScanStatus = libraryStatus.phase === 'refreshing' || libraryStatus.phase === 'scanning'
    ? libraryStatus
    : null;


  const dropdownRef = useRef<HTMLDivElement>(null);

  const [activeFilter, setActiveFilter] = useState<FilterType>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);

  // Close dropdown on click outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsDropdownOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  const handleCreatePlaylistClick = async () => {
    setIsDropdownOpen(false);
    const name = await showPrompt('Criar Playlist', 'Nome da playlist:', `Minha Playlist #${playlists.length + 1}`);
    if (name && name.trim()) {
      await createPlaylist(name.trim());
    }
  };

  return (
    <aside className={styles.sidebar}>
      {/* Navigation Links */}
      <div className={`${styles.sidebarSection} ${styles.sidebarNav}`}>
        <button 
          className={`${styles.navItem} ${['home', 'month'].includes(currentView) ? styles.active : ''}`}
          aria-label="Início"
          onClick={() => setView('home')}
        >
          <Home size={22} />
          <span>Início</span>
        </button>
        <button
          className={`${styles.navItem} ${currentView === 'search' ? styles.active : ''}`}
          aria-label="Buscar"
          onClick={() => setView('search')}
        >
          <Search size={22} />
          <span>Buscar</span>
        </button>
        <button
          className={`${styles.navItem} ${currentView === 'settings' ? styles.active : ''}`}
          onClick={() => setView('settings')}
          aria-label="Configurações"
          title="Configurações"
        >
          <Settings size={22} />
          <span>Configurações</span>
        </button>
      </div>

      {/* Library Section */}
      <div className={`${styles.sidebarSection} ${styles.librarySection}`} style={{ position: 'relative' }}>
        
        {/* Library Header */}
        <div className={styles.libraryHeader}>
          <button className={styles.libraryTitle} aria-label="Sua biblioteca" title="Sua biblioteca" onClick={() => setView('library')}>
            <Library size={22} />
            <span>Sua Biblioteca</span>
          </button>
          
          <div style={{ position: 'relative' }} ref={dropdownRef}>
            <button 
              className={styles.createBtn}
              onClick={() => setIsDropdownOpen(!isDropdownOpen)}
              title="Criar playlist ou importar músicas"
            >
              <Plus size={20} color="var(--text-subdued)" />
            </button>

            {/* Create Dropdown Menu */}
            {isDropdownOpen && (
              <div className={styles.createDropdown}>
                <button onClick={handleCreatePlaylistClick}>
                  <Music size={14} />
                  Criar Playlist
                </button>
                <button onClick={() => { setIsDropdownOpen(false); void pickSongs(); }}>
                  <Music size={14} />
                  {canImportFolder() ? 'Escolher músicas' : 'Importar músicas'}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Filter Pills */}
        <div className={styles.filterPillsContainer}>
          <button 
            className={`${styles.filterPill} ${activeFilter === 'all' ? styles.active : ''}`}
            onClick={() => setActiveFilter('all')}
          >
            <span>Tudo</span>
          </button>
          <button 
            className={`${styles.filterPill} ${activeFilter === 'playlist' ? styles.active : ''}`}
            onClick={() => setActiveFilter('playlist')}
          >
            <span>Playlists</span>
          </button>
          <button 
            className={`${styles.filterPill} ${activeFilter === 'album' ? styles.active : ''}`}
            onClick={() => setActiveFilter('album')}
          >
            <span>Álbuns</span>
          </button>
          <button 
            className={`${styles.filterPill} ${activeFilter === 'artist' ? styles.active : ''}`}
            onClick={() => setActiveFilter('artist')}
          >
            <span>Artistas</span>
          </button>
        </div>

        {/* Library Search Bar */}
        <div className={styles.librarySearchContainer}>
          <Search size={14} className={styles.librarySearchIcon} />
          <input 
            type="text" 
            placeholder="Buscar na biblioteca"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className={styles.librarySearchInput}
          />
          {searchQuery && (
            <button className={styles.librarySearchClear} onClick={() => setSearchQuery('')}>
              <X size={12} />
            </button>
          )}
        </div>

        {/* Library Items List */}
        <div className={styles.libraryContent}>
          <LibraryItems activeFilter={activeFilter} searchQuery={searchQuery} sidebar />
        </div>

        {/* Download Queue Panel */}
        {waitingCount > 0 && (
          <button type="button" className="download-queue-panel" onClick={() => setView('settings', { id: 'plugins' })}
            style={{ margin: '12px 8px 4px 8px', padding: '10px 12px', backgroundColor: '#181818', borderRadius: '8px', border: '1px solid #282828', flexShrink: 0, textAlign: 'left', cursor: 'pointer', color: 'var(--text-base)', fontSize: '12px', fontWeight: 600 }}>
            Esperando um plugin
            <span style={{ display: 'block', marginTop: '2px', fontSize: '11px', fontWeight: 'normal', color: 'var(--text-subdued)' }}>
              {waitingCount} {waitingCount === 1 ? 'música' : 'músicas'} · Abrir Plugins
            </span>
          </button>
        )}
        {waitingCount === 0 && downloadQueue && downloadQueue.length > 0 && (
          <div className="download-queue-panel" style={{
            margin: '12px 8px 4px 8px',
            padding: '10px 12px',
            backgroundColor: '#181818',
            borderRadius: '8px',
            border: '1px solid #282828',
            flexShrink: 0
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
              <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-base)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                {activeDownloadsCount > 0 ? (
                  <Loader2 size={13} style={{ animation: 'spin 1s infinite linear', color: 'var(--spotify-green)', flexShrink: 0 }} />
                ) : (
                  <Check size={13} color="var(--spotify-green)" style={{ flexShrink: 0 }} />
                )}
                {activeDownloadsCount > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', lineHeight: 1.2 }}>
                    <span>Baixando {completedCount}/{totalCount}</span>
                    <span style={{ fontSize: '10px', color: 'var(--text-subdued)', fontWeight: 'normal' }}>
                      {[
                        resolvingCount > 0 && `Resolvendo: ${resolvingCount}`,
                        downloadingCount > 0 && `Baixando: ${downloadingCount}`,
                        packagingCount > 0 && `Empacotando: ${packagingCount}`,
                        pendingCount > 0 && `Na fila: ${pendingCount}`
                      ].filter(Boolean).join(' | ')}
                    </span>
                  </div>
                ) : (
                  `Concluído ${completedCount}/{totalCount}`
                )}
              </span>
              {activeDownloadsCount === 0 && (
                <button 
                  onClick={clearDownloadQueue}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: 'var(--text-subdued)',
                    fontSize: '14px',
                    cursor: 'pointer',
                    fontWeight: 700,
                    padding: '0 4px',
                    lineHeight: 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center'
                  }}
                  title="Fechar painel"
                  onMouseEnter={(e) => e.currentTarget.style.color = 'var(--text-base)'}
                  onMouseLeave={(e) => e.currentTarget.style.color = 'var(--text-subdued)'}
                >
                  <X size={14} />
                </button>
              )}
            </div>
            
            {/* Progress bar */}
            <div style={{
              width: '100%',
              height: '4px',
              backgroundColor: '#3e3e3e',
              borderRadius: '2px',
              overflow: 'hidden'
            }}>
              <div style={{
                width: `${percent}%`,
                height: '100%',
                backgroundColor: 'var(--spotify-green)',
                transition: 'width 0.3s ease'
              }} />
            </div>
          </div>
        )}

        {/* Library Update Loading Panel */}
        {libraryStatus.phase === 'permission-required' && (
          <div className="library-loading-panel" role="alert" style={{ margin: '12px 8px 4px', padding: '10px 12px', backgroundColor: '#2a2114', borderRadius: '8px', border: '1px solid #6e5428' }}>
            <div style={{ fontSize: '12px', fontWeight: 600, marginBottom: '8px' }}>A biblioteca precisa de permissão</div>
            <button type="button" onClick={() => setView('settings')} style={{ width: '100%', border: 0, borderRadius: '14px', padding: '6px 10px', fontWeight: 700, cursor: 'pointer' }}>
              Abrir configurações
            </button>
          </div>
        )}

        {isLoading && libraryStatus.phase !== 'permission-required' && (
          <div className="library-loading-panel" role="status" aria-live="polite" style={{
            margin: '12px 8px 4px 8px',
            padding: '10px 12px',
            backgroundColor: '#181818',
            borderRadius: '8px',
            border: '1px solid #282828',
            flexShrink: 0
          }}>
            <div style={{ display: 'flex', alignItems: 'center', marginBottom: '8px' }}>
              <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-base)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Loader2 size={13} style={{ animation: 'spin 1s infinite linear', color: 'var(--spotify-green)', flexShrink: 0 }} />
                {libraryStatus.phase === 'initializing'
                  ? 'Carregando biblioteca...'
                  : libraryStatus.phase === 'selecting'
                    ? 'Aguardando seleção…'
                    : activeScanStatus?.total
                      ? `${activeScanStatus.processed || 0} de ${activeScanStatus.total} arquivos`
                      : 'Localizando arquivos...'}
              </span>
              {activeScanStatus && (
                <button
                  type="button"
                  onClick={cancelLibraryScan}
                  aria-label="Cancelar varredura da biblioteca"
                  title="Cancelar varredura"
                  style={{ marginLeft: 'auto', border: 0, background: 'transparent', color: 'var(--text-subdued)', cursor: 'pointer', padding: '2px' }}
                >
                  <X size={14} />
                </button>
              )}
            </div>
            
            {/* Progress bar */}
            <div style={{
              width: '100%',
              height: '4px',
              backgroundColor: '#3e3e3e',
              borderRadius: '2px',
              overflow: 'hidden',
              position: 'relative'
            }}>
              {activeScanStatus?.total ? (
                <div
                  role="progressbar"
                  aria-label="Progresso da varredura da biblioteca"
                  aria-valuemin={0}
                  aria-valuemax={activeScanStatus.total}
                  aria-valuenow={activeScanStatus.processed || 0}
                  style={{ width: `${Math.round(((activeScanStatus.processed || 0) / activeScanStatus.total) * 100)}%`, height: '100%', backgroundColor: 'var(--spotify-green)', transition: 'width 0.2s ease' }}
                />
              ) : (
                <div className={styles.indeterminateProgressBar} />
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
