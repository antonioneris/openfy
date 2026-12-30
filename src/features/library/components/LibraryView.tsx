import React, { useState, useRef, useEffect } from 'react';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import { 
  Plus, Search, X, Music, User, Grid2X2, List
} from 'lucide-react';
import { canImportFolder } from '../../../utils/folderImport';
import styles from '../styles/LibraryView.module.css';

import { LibraryItems, type FilterType } from './LibraryItems';

export const LibraryView: React.FC = () => {
  const {
    playlists,
    createPlaylist,
    pickSongs,
    libraryPreferences, updateLibraryPreferences,
    showPrompt
  } = useMediaLibrary();

  const plusDropdownRef = useRef<HTMLDivElement>(null);

  const [activeFilter, setActiveFilter] = useState<FilterType>('all');
  const [sort, setSort] = useState('name');
  const [searchQuery, setSearchQuery] = useState('');
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [isSearching, setIsSearching] = useState(false);

  // Close plus dropdown on click outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (plusDropdownRef.current && !plusDropdownRef.current.contains(event.target as Node)) {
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
    <div className={styles.mobileLibraryView}>
      {/* Header */}
      <div className={styles.mobileLibraryHeader}>
        <div className={styles.libraryHeaderLeft}>
          <div className={styles.libraryProfileAvatar}>
            <User size={18} />
          </div>
          <h1>Sua Biblioteca</h1>
        </div>
        
        <div className={styles.libraryHeaderRight} ref={plusDropdownRef}>
          <button 
            className={styles.libraryHeaderBtn} 
            onClick={() => {
              setIsSearching(!isSearching);
              setSearchQuery('');
            }}
            title="Buscar"
          >
            <Search size={22} />
          </button>
          
          <button 
            className={styles.libraryHeaderBtn} 
            onClick={() => setIsDropdownOpen(!isDropdownOpen)}
            title="Adicionar"
          >
            <Plus size={24} />
          </button>

          {/* Plus Dropdown Menu */}
          {isDropdownOpen && (
            <div className={styles.libraryPlusDropdown}>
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

      {/* Search Input Bar (Conditional) */}
      {isSearching && (
        <div className={styles.libraryMobileSearchBar}>
          <Search size={16} className="search-icon" />
          <input 
            type="text" 
            placeholder="Buscar na biblioteca"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            autoFocus
          />
          <button className="clear-btn" aria-label="Limpar busca" onClick={() => {
            setSearchQuery('');
            setIsSearching(false);
          }}>
            <X size={16} />
          </button>
        </div>
      )}

      {/* Filter Pills */}
      <div className={styles.mobileLibraryFilters}>
        <button 
          className={`${styles.filterPill} ${activeFilter === 'all' ? styles.active : ''}`}
          onClick={() => setActiveFilter('all')}
        >
          Tudo
        </button>
        <button 
          className={`${styles.filterPill} ${activeFilter === 'playlist' ? styles.active : ''}`}
          onClick={() => setActiveFilter('playlist')}
        >
          Playlists
        </button>
        <button 
          className={`${styles.filterPill} ${activeFilter === 'album' ? styles.active : ''}`}
          onClick={() => setActiveFilter('album')}
        >
          Álbuns
        </button>
        <button 
          className={`${styles.filterPill} ${activeFilter === 'artist' ? styles.active : ''}`}
          onClick={() => setActiveFilter('artist')}
        >
          Artistas
        </button>
      </div>

      <div className={styles.toolbar}>
        <select className={styles.sort} aria-label="Ordenar biblioteca" value={sort} onChange={event => setSort(event.target.value)}>
          <option value="name">Nome</option>
          <option value="recent">Recentes</option>
          <option value="artist">Artista</option>
        </select>
        <button className={styles.libraryHeaderBtn} aria-label={libraryPreferences.grid ? 'Mostrar lista' : 'Mostrar grade'}
          onClick={() => updateLibraryPreferences(previous => ({ ...previous, grid: !previous.grid }))}>
          {libraryPreferences.grid ? <List size={20} /> : <Grid2X2 size={20} />}
        </button>
      </div>
      <LibraryItems activeFilter={activeFilter} searchQuery={searchQuery} sort={sort} />
    </div>
  );
};
