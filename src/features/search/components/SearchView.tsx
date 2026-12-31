import { useAppSetting } from '../../../hooks/useAppSetting';
import { recentSearches, matchesTrack, libraryGenres } from '../localSearch';
import { Cover } from '../../../components/ui/Cover';
import React, { useState, useEffect, useRef, useSyncExternalStore } from 'react';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import { Search, Clock, Download, Loader2, Check, AlertCircle, Play, Heart, X } from 'lucide-react';
import type { Track } from '../../../shared/types';
import { getYouTubeIdFromTrack, loadCachedLibrary } from '../../../utils/libraryEngine';
import { TrackMenuButton } from '../../../components/ui/TrackMenuDropdown';
import { getOnlineServices, useOnlineServices, downloadLabel, errorDetails, errorMessage, pluginChanged, ONLINE_ERROR_MESSAGES } from '../../../services/online';
import type { DownloadState } from '../../../services/online';
import { findLink } from '../../../utils/youtubeLink';
import styles from '../styles/SearchView.module.css';

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('SEARCH_TIMEOUT')), timeoutMs);
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

const SECTION_NAMES: Record<string, string> = {
  songs: 'as músicas', artists: 'os artistas', albums: 'os álbuns', playlists: 'as playlists',
};

const NO_DOWNLOAD_STATES: Readonly<Record<string, DownloadState>> = {};
const noDownloadStates = () => NO_DOWNLOAD_STATES;
const subscribeToNothing = () => () => {};

function toAutocompleteLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const label = value.replace(/\s+/g, ' ').trim();
  return label.length >= 2 && /[\p{L}]/u.test(label) ? label : null;
}

export function normalizeAutocompleteData(data: unknown): { suggestions: string[]; artists: any[] } {
  const source = data && typeof data === 'object' ? data as { suggestions?: unknown; artists?: unknown } : {};
  const suggestions = Array.isArray(source.suggestions)
    ? Array.from(new Set(source.suggestions.map(toAutocompleteLabel).filter((label): label is string => !!label))).slice(0, 5)
    : [];
  const artists = Array.isArray(source.artists)
    ? source.artists.flatMap((artist: any) => {
      const name = toAutocompleteLabel(artist?.name);
      return name ? [{
        name,
        artistId: typeof artist.artistId === 'string' ? artist.artistId : null,
        thumbnails: Array.isArray(artist.thumbnails) ? artist.thumbnails : [],
      }] : [];
    }).slice(0, 5)
    : [];
  return { suggestions, artists };
}

const UNKNOWN_ADDRESS = 'Este endereço não é reconhecido pelo plugin.';

/** Makes a clickable card reachable with Tab; Enter or space clicks it. */
const PRESSABLE = {
  role: 'button',
  tabIndex: 0,
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    event.currentTarget.click();
  },
};

export const SearchView: React.FC = () => {
  const { 
    tracks, 
    folders,
    currentTrack, 
    isPlaying, 
    playTrack, 
    togglePlay,
    showAlert,
    showConfirm,
    checkPermissionsAndReload,
    setView,
    downloadQueue,
    toggleTrackFavorite,

    ytSearchQuery: query,
    setYtSearchQuery: setQuery,
    ytSearchMode: chosenMode,
    setYtSearchMode: setSearchMode,
    ytSearchResults: storedResults,
    setYtSearchResults: setYtResults,
    ytSearchCategory: selectedCategory,
    setYtSearchCategory: setSelectedCategory,
    addTracksToDownloadQueue,
  } = useMediaLibrary();


  // Online search states
  const [isSearchingYt, setIsSearchingYt] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [lastSearchQuery, setLastSearchQuery] = useState('');
  const searchRequestIdRef = useRef(0);
  const [downloadStatuses, setDownloadStatuses] = useState<{ [key: string]: 'idle' | 'downloading' | 'completed' | 'error' }>({});

  const online = useOnlineServices();
  const { capabilities, pluginName } = online;
  // Without a plugin that searches there is only the library.
  const searchMode = capabilities.search.songs ? chosenMode : 'local';
  // What another plugin found is not shown.
  const ytResults = storedResults && storedResults.plugin === pluginName ? storedResults : null;
  const inAppDownloads = capabilities.download.target === 'app-storage';
  const appStates = useSyncExternalStore(
    online.app?.subscribe ?? subscribeToNothing,
    online.app?.getStates ?? noDownloadStates,
  );

  const [autocompleteData, setAutocompleteData] = useState<{
    suggestions: string[];
    artists: any[];
    playlist?: { id: string; name: string; artist: string; coverUrl: string } | null;
  } | null>(null);
  const [showAutocomplete, setShowAutocomplete] = useState(false);
  // Suggestions are for text being typed: after a search or a choice they wait for the next keystroke.
  const [suggestionsDismissed, setSuggestionsDismissed] = useState(true);
  const autocompleteRequestIdRef = useRef(0);

  // Debounced autocomplete search suggestion fetching
  useEffect(() => {
    const requestId = ++autocompleteRequestIdRef.current;
    const searchTerm = query.trim();

    const link = findLink(searchTerm);
    const { autocomplete, resolveLink, getCollection } = getOnlineServices();
    if (suggestionsDismissed || searchMode !== 'online' || searchTerm.length < 2 || !(link ? resolveLink && getCollection : autocomplete)) {
      setAutocompleteData(null);
      return;
    }

    const delayDebounceFn = setTimeout(async () => {
      try {
        if (link) {
          const found = await resolveLink!(link);
          if (found?.kind !== 'collection') return;
          const page = await getCollection!(found.id);
          if (requestId === autocompleteRequestIdRef.current) {
            setAutocompleteData({
              suggestions: [],
              artists: [],
              playlist: {
                id: found.id,
                name: page.name,
                artist: page.artist.name,
                coverUrl: page.thumbnails.at(-1)?.url ?? '',
              },
            });
          }
        } else {
          const data = await autocomplete!(searchTerm);
          if (requestId === autocompleteRequestIdRef.current) {
            setAutocompleteData(normalizeAutocompleteData(data));
          }
        }
      } catch (err) {
        console.error('Error fetching autocomplete:', err);
        if (requestId === autocompleteRequestIdRef.current) setAutocompleteData(null);
      }
    }, link ? 300 : 400);

    return () => clearTimeout(delayDebounceFn);
  }, [query, searchMode, online, suggestionsDismissed]);

  const [recent, updateRecent] = useAppSetting<string[]>('search.recent', []);
  const normalizedQuery = query.trim();
  const genres = React.useMemo(() => libraryGenres(tracks), [tracks]);
  const [genre, setGenre] = useState('');

  const remember = React.useCallback((term: string) => {
    updateRecent(previous => recentSearches(previous, term));
  }, [updateRecent]);

  useEffect(() => {
    if (!normalizedQuery || searchMode !== 'local') return;
    const timer = window.setTimeout(() => remember(normalizedQuery), 700);
    return () => window.clearTimeout(timer);
  }, [normalizedQuery, searchMode, remember]);

  const filteredTracks = React.useMemo(() => normalizedQuery ? tracks.filter(track => genre && genre === normalizedQuery
    ? track.genre?.split(',').some(name => name.trim().toLowerCase() === genre.toLowerCase())
    : matchesTrack(track, normalizedQuery)) : [], [tracks, normalizedQuery, genre]);

  const formatDuration = (secs: number) => {
    const minutes = Math.floor(secs / 60);
    const seconds = Math.floor(secs % 60);
    return `${minutes}:${seconds < 10 ? '0' : ''}${seconds}`;
  };

  const handleRowClick = (track: Track) => {
    remember(normalizedQuery);
    if (currentTrack && currentTrack.id === track.id) {
      togglePlay();
    } else {
      playTrack(track, filteredTracks);
    }
  };

  const handleYtSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    handleYtSearchDirect(query.trim());
  };

  const handleYtSearchDirect = async (searchQuery: string) => {
    setSuggestionsDismissed(true);
    if (!capabilities.search.songs) return;
    searchQuery = searchQuery.trim();
    if (!searchQuery) return;
    remember(searchQuery);

    const { search, resolveLink } = online;
    if (!search) return;

    if (navigator.onLine === false) {
      setLastSearchQuery(searchQuery);
      setSearchError('Você está sem conexão. Reconecte-se e tente novamente.');
      setIsSearchingYt(false);
      return;
    }

    // A pasted address, with any text around it, opens what it points at.
    const address = findLink(searchQuery);
    if (address && !resolveLink) {
      searchRequestIdRef.current++;
      setLastSearchQuery(searchQuery);
      setYtResults(null);
      setIsSearchingYt(false);
      setSearchError(UNKNOWN_ADDRESS);
      return;
    }
    if (address && resolveLink) {
      const requestId = ++searchRequestIdRef.current;
      setLastSearchQuery(searchQuery);
      setSearchError(null);
      setYtResults(null);
      setIsSearchingYt(true);
      try {
        const link = await resolveLink(address);
        if (requestId !== searchRequestIdRef.current) return;
        if (link?.kind === 'collection') setView('playlist', { id: link.id, source: 'online' });
        else if (link?.kind === 'artist') void handleYtSelectArtist(link.id, '');
        else setSearchError(link?.kind === 'unsupported' ? link.message : UNKNOWN_ADDRESS);
      } catch (err) {
        if (requestId !== searchRequestIdRef.current) return;
        console.error('Failed to open the address:', err);
        setSearchError(errorMessage(err));
      } finally {
        if (requestId === searchRequestIdRef.current) setIsSearchingYt(false);
      }
      return;
    }

    if (isSearchingYt && lastSearchQuery === searchQuery) return;
    const requestId = ++searchRequestIdRef.current;
    setLastSearchQuery(searchQuery);
    setSearchError(null);
    setIsSearchingYt(true);
    setSelectedCategory('all');
    try {
      const results = await withTimeout(search(searchQuery), 15000);
      if (requestId !== searchRequestIdRef.current) return;
      // Ensure we get structured object { songs, artists, albums, playlists }
      if (results && (results.songs || results.artists || results.albums || results.playlists)) {
        setYtResults({ ...results, plugin: pluginName });
      } else if (Array.isArray(results)) {
        setYtResults({
          plugin: pluginName,
          songs: results,
          artists: [],
          albums: [],
          playlists: []
        });
      } else {
        setYtResults({ plugin: pluginName, songs: [], artists: [], albums: [], playlists: [] });
      }
    } catch (err) {
      if (requestId !== searchRequestIdRef.current) return;
      console.error('Erro na busca do plugin:', err);
      setSearchError(err instanceof Error && err.message === 'SEARCH_TIMEOUT'
        ? 'A busca demorou mais que o esperado.'
        : errorMessage(err));
    } finally {
      if (requestId === searchRequestIdRef.current) setIsSearchingYt(false);
    }
  };

  const handleYtSelectArtist = async (artistId: string, artistName: string) => {
    setSuggestionsDismissed(true);
    const { getArtist } = online;
    if (!getArtist) {
      // No artist pages in this plugin: its songs are looked for by name.
      if (artistName) {
        setQuery(artistName);
        void handleYtSearchDirect(artistName);
      } else setSearchError(UNKNOWN_ADDRESS);
      return;
    }
    setIsSearchingYt(true);
    if (artistName) setQuery(artistName);
    setYtResults(null);
    setSelectedCategory('all');
    try {
      const results = await getArtist(artistId);
      if (results && results.artist) {
        setYtResults({
          plugin: pluginName,
          songs: results.songs || [],
          artists: [results.artist],
          albums: results.albums || [],
          playlists: []
        });
      } else if (artistName) {
        handleYtSearchDirect(artistName);
      }
    } catch (err) {
      console.error('Erro ao buscar detalhes do artista:', err);
      if (artistName) handleYtSearchDirect(artistName);
      else setSearchError(errorMessage(err));
    } finally {
      setIsSearchingYt(false);
    }
  };

  const openArtist = (artist: { artistId?: string | null; name: string }) => {
    if (artist.artistId) void handleYtSelectArtist(artist.artistId, artist.name);
    else {
      setQuery(artist.name);
      void handleYtSearchDirect(artist.name);
    }
  };

  const openList = (view: 'album' | 'playlist', id: string, item: { name: string; thumbnails?: { url: string }[] }, artist: string) => {
    setView(view, { id, name: item.name, artist, coverUrl: item.thumbnails?.at(-1)?.url ?? '', source: 'online' });
  };

  const handleDownload = async (item: any, autoPlay: boolean = false) => {
    // Check if it already exists in the library
    const localMatch = tracks.find(t => getYouTubeIdFromTrack(t) === item.videoId);
    if (localMatch) {
      showAlert('Música Já Baixada', `A música "${item.name}" já está na sua biblioteca.`);
      setDownloadStatuses(prev => ({ ...prev, [item.videoId]: 'completed' }));
      return;
    }

    if (!capabilities.download.single) {
      showAlert('Indisponível', ONLINE_ERROR_MESSAGES.NO_PLUGIN);
      return;
    }

    if (online.app) {
      const outcome = await online.app.download({
        videoId: item.videoId,
        name: item.name,
        artist: item.artist?.name || 'Artista Desconhecido',
        album: item.album?.name || 'Singles',
        coverUrl: item.thumbnails && item.thumbnails.length > 0 ? item.thumbnails[item.thumbnails.length - 1].url : '',
        duration: item.duration || null,
      });
      if (outcome.ok && autoPlay) {
        const saved = (await loadCachedLibrary()).find(t => getYouTubeIdFromTrack(t) === item.videoId);
        if (saved) playTrack(saved, [saved]);
      }
      return;
    }

    const downloadDir = folders[0] || '';
    if (!downloadDir || downloadDir.trim() === '') {
      showAlert(
        'Pasta de Biblioteca Necessária', 
        'Por favor, vá em Configurações e adicione pelo menos uma Pasta da Biblioteca antes de iniciar.'
      );
      return;
    }

    setDownloadStatuses(prev => ({ ...prev, [item.videoId]: 'downloading' }));

    try {
      const response = await online.downloadToFolder!({
        id: item.videoId,
        title: item.name,
        artist: item.artist?.name || 'Artista Desconhecido',
        album: item.album?.name || 'Singles',
        coverUrl: item.thumbnails && item.thumbnails.length > 0 ? item.thumbnails[item.thumbnails.length - 1].url : '',
        duration: item.duration || null,
        downloadDir: downloadDir
      });

      if (response && response.status === 'success') {
        setDownloadStatuses(prev => ({ ...prev, [item.videoId]: 'completed' }));
        // Trigger silent library scan
        await checkPermissionsAndReload();

        if (autoPlay) {
          setTimeout(async () => {
            const freshTracks = await loadCachedLibrary();
            const matchingTrack = freshTracks.find(t => getYouTubeIdFromTrack(t) === item.videoId);
            if (matchingTrack) {
              playTrack(matchingTrack, [matchingTrack]);
            }
          }, 1200);
        }
      } else {
        setDownloadStatuses(prev => ({ ...prev, [item.videoId]: 'error' }));
        showAlert('Erro no Download', 'Ocorreu um problema desconhecido durante o download.');
      }
    } catch (err: any) {
      console.error('Download error:', err);
      // The plugin was swapped or updated: the song starts over in the queue.
      if (pluginChanged(err)) {
        setDownloadStatuses(prev => ({ ...prev, [item.videoId]: 'idle' }));
        addTracksToDownloadQueue([{
          videoId: item.videoId,
          name: item.name,
          artist: item.artist?.name || 'Artista Desconhecido',
          album: item.album?.name || 'Singles',
          coverUrl: item.thumbnails?.at(-1)?.url || '',
          duration: item.duration || null,
        }], { requeue: true });
        return;
      }
      setDownloadStatuses(prev => ({ ...prev, [item.videoId]: 'error' }));
      showAlert(
        'Erro no Download',
        `Não foi possível concluir o download da música. Verifique a conexão e reabra o aplicativo para preparar os componentes do player.\n\nErro: ${err.message || err}`
      );
    }
  };

  const handleYtRowClick = async (item: any) => {
    const pending = appStates[item.videoId];
    if (pending && pending.status !== 'failed') return;
    const localMatch = tracks.find(t => getYouTubeIdFromTrack(t) === item.videoId);
    if (localMatch) {
      if (currentTrack && currentTrack.id === localMatch.id) {
        togglePlay();
      } else {
        playTrack(localMatch, [localMatch]);
      }
    } else {
      const confirmed = await showConfirm(
        'Baixar e Ouvir',
        `A música "${item.name}" não está na sua biblioteca. Deseja fazer o download e reproduzi-la agora?`
      );
      if (confirmed) {
        handleDownload(item, true);
      }
    }
  };

  const topArtist = ytResults?.artists?.[0];
  const topTracks = ytResults?.songs?.slice(0, 3) || [];
  // The first three are in the top block, which only exists next to an artist.
  // The phone shows every song when a search has no artist.
  const hasTopBlock = !!topArtist || (capabilities.search.artists && !inAppDownloads);
  const songsToShow = selectedCategory === 'all' && hasTopBlock ? (ytResults?.songs?.slice(3) || []) : (ytResults?.songs || []);
  const categories = ['all', 'artists', 'songs', 'albums', 'playlists']
    .filter(cat => cat === 'all' || capabilities.search[cat as 'artists' | 'songs' | 'albums' | 'playlists']);
  const artistsToShow = ytResults?.artists || [];
  const albumsToShow = ytResults?.albums || [];
  const playlistsToShow = ytResults?.playlists || [];
  const failedSections: string[] = ytResults?.failed || [];

  /** Progress or failure of a download in the phone app, shown under the song. */
  const renderAppDownload = (videoId: string, isDownloaded: boolean) => {
    const state = appStates[videoId];
    if (!state || (isDownloaded && state.status === 'failed')) return null;
    if (state.status !== 'failed') {
      return <span className={styles.downloadProgress} role="status">{downloadLabel(state)}</span>;
    }
    return (
      <div className={styles.downloadFailure} onClick={(e) => e.stopPropagation()}>
        <span role="alert">{ONLINE_ERROR_MESSAGES[state.error.code]}</span>
        <details>
          <summary>detalhes</summary>
          {errorDetails(state.error).map(line => <div key={line}>{line}</div>)}
        </details>
      </div>
    );
  };

  const renderCancel = (item: any) => (
    <button
      className={styles.addToPlaylistBtn}
      onClick={() => void online.app?.cancel(item.videoId)}
      title="Cancelar download"
      aria-label={`Cancelar download de ${item.name}`}
    >
      <X size={18} />
    </button>
  );

  function clearSearch() {
    setQuery('');
    setGenre('');
    setYtResults(null);
    setSearchError(null);
    setIsSearchingYt(false);
    searchRequestIdRef.current++;
  }

  const clearButton = normalizedQuery && (
    <button className={styles.clearSearch} type="button" aria-label="Limpar busca" onClick={clearSearch}>
      <X size={18} />
    </button>
  );

  return (
    <div>
      <h1 className="section-title">Buscar</h1>

      {/* Tabs */}
      {capabilities.search.songs && (
        <div style={{ display: 'flex', gap: '8px', marginBottom: '20px', flexWrap: 'wrap' }}>
          <button
            type="button"
            aria-pressed={searchMode === 'local'}
            onClick={() => {
              setSearchMode('local');
              clearSearch();
            }}
            className={`${styles.filterPill} ${searchMode === 'local' ? styles.active : ''}`}
          >
            Biblioteca
          </button>
          <button
            type="button"
            aria-pressed={searchMode === 'online'}
            onClick={() => {
              setSearchMode('online');
              clearSearch();
            }}
            className={`${styles.filterPill} ${searchMode === 'online' ? styles.active : ''}`}
          >
            {pluginName}
          </button>
        </div>
      )}

      {/* Search Input */}
      {searchMode === 'local' ? (
        <div className={styles.searchBarContainer}>
          <Search size={18} color="var(--text-subdued)" />
          <input 
            type="text" 
            placeholder="O que você quer ouvir na sua biblioteca?" 
            value={query}
            onChange={event => { setGenre(''); setQuery(event.target.value); }}
            onKeyDown={event => { if (event.key === 'Enter') remember(normalizedQuery); }}
            className={styles.searchInput}
          />
          {clearButton}
        </div>
      ) : (
        <div style={{ position: 'relative' }}>
          <form onSubmit={handleYtSearch} className={styles.searchBarContainer}>
            <Search size={18} color="var(--text-subdued)" />
            <input 
              type="text" 
              placeholder={online.resolveLink ? 'Pesquisar ou colar um endereço' : 'Pesquisar músicas'}
              value={query}
              onChange={event => { setSuggestionsDismissed(false); if (!event.target.value) clearSearch(); else setQuery(event.target.value); }}
              onFocus={() => setShowAutocomplete(true)}
              onBlur={() => setTimeout(() => setShowAutocomplete(false), 250)}
              className={styles.searchInput}
              autoFocus
            />
            {clearButton}
            <button type="submit" style={{ display: 'none' }} />
          </form>
          {isSearchingYt && (
            <div className={styles.searchStatus} role="status" aria-live="polite">
              <div className={styles.spinner} />
              <span>Buscando “{lastSearchQuery}” em {pluginName}…</span>
            </div>
          )}
          {searchError && (
            <div className={styles.searchError} role="alert">
              <span>{searchError}</span>
              <button type="button" onClick={() => void handleYtSearchDirect(lastSearchQuery)}>Tentar novamente</button>
            </div>
          )}

          {showAutocomplete && autocompleteData && ((autocompleteData.suggestions || []).length > 0 || (autocompleteData.artists || []).length > 0 || autocompleteData.playlist) && (
            <div className={styles.autocomplete}>
              {autocompleteData.playlist && (
                <div style={{ padding: '4px 0' }}>
                  <div style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    color: 'var(--text-subdued)',
                    textTransform: 'uppercase',
                    letterSpacing: '1px',
                    padding: '8px 16px 4px 16px'
                  }}>
                    Playlist Detectada
                  </div>
                  <div 
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setSuggestionsDismissed(true);
                      if (autocompleteData.playlist) {
                        setView('playlist', {
                          id: autocompleteData.playlist.id,
                          name: autocompleteData.playlist.name,
                          artist: autocompleteData.playlist.artist,
                          coverUrl: autocompleteData.playlist.coverUrl,
                          source: 'online'
                        });
                        setShowAutocomplete(false);
                      }
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '12px',
                      padding: '8px 16px',
                      cursor: 'pointer',
                      fontSize: '14px',
                      color: 'var(--text-base)',
                      transition: 'background-color 0.2s'
                    }}
                    onMouseEnter={(e) => e.currentTarget.style.backgroundColor = 'rgba(255, 255, 255, 0.08)'}
                    onMouseLeave={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                  >
                    <Cover kind="playlist" src={autocompleteData.playlist.coverUrl} className={styles.suggestionCover} />
                    <div style={{ display: 'flex', flexDirection: 'column' }}>
                      <span style={{ fontWeight: 600 }}>{autocompleteData.playlist.name}</span>
                      <span style={{ fontSize: '12px', color: 'var(--text-subdued)' }}>{autocompleteData.playlist.artist} • Clique para carregar</span>
                    </div>
                  </div>
                </div>
              )}

              {(autocompleteData.suggestions || []).length > 0 && (
                <div style={{ padding: '4px 0' }}>
                  <div style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    color: 'var(--text-subdued)',
                    textTransform: 'uppercase',
                    letterSpacing: '1px',
                    padding: '8px 16px 4px 16px'
                  }}>
                    Sugestões
                  </div>
                  {(autocompleteData.suggestions || []).map((suggestion, idx) => (
                    <div 
                      key={idx}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setQuery(suggestion);
                        handleYtSearchDirect(suggestion);
                        setShowAutocomplete(false);
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '12px',
                        padding: '8px 16px',
                        cursor: 'pointer',
                        fontSize: '14px',
                        color: 'var(--text-base)',
                        transition: 'background-color 0.2s'
                      }}
                      onMouseEnter={(e) => e.currentTarget.style.backgroundColor = 'rgba(255, 255, 255, 0.08)'}
                      onMouseLeave={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                    >
                      <Search size={16} color="var(--text-subdued)" />
                      <span>{suggestion}</span>
                    </div>
                  ))}
                </div>
              )}

              {(autocompleteData.artists || []).length > 0 && (
                <div style={{ borderTop: (autocompleteData.suggestions || []).length > 0 ? '1px solid #282828' : 'none', padding: '8px 0 4px 0' }}>
                  <div style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    color: 'var(--text-subdued)',
                    textTransform: 'uppercase',
                    letterSpacing: '1px',
                    padding: '4px 16px 8px 16px'
                  }}>
                    Artistas
                  </div>
                  {(autocompleteData.artists || []).map((artist, idx) => (
                    <div 
                      key={idx}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        if (artist.artistId) {
                          handleYtSelectArtist(artist.artistId, artist.name);
                        } else {
                          setQuery(artist.name);
                          handleYtSearchDirect(artist.name);
                        }
                        setShowAutocomplete(false);
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '12px',
                        padding: '8px 16px',
                        cursor: 'pointer',
                        fontSize: '14px',
                        color: 'var(--text-base)',
                        transition: 'background-color 0.2s'
                      }}
                      onMouseEnter={(e) => e.currentTarget.style.backgroundColor = 'rgba(255, 255, 255, 0.08)'}
                      onMouseLeave={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                    >
                      <Cover kind="artist" src={artist.thumbnails?.[0]?.url} className={styles.suggestionArtist} />
                      <span>{artist.name}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {!normalizedQuery && (
        <section className={styles.explore}>
          {!capabilities.search.songs && (
            <div role="note">
              <p>Para buscar e baixar da internet, instale um plugin.</p>
              <button type="button" className={styles.pluginsHint} onClick={() => setView('settings', { id: 'plugins' })}>Abrir Plugins</button>
            </div>
          )}
          {recent.length > 0 && (
            <>
              <div className={styles.recentHeader}>
                <h2>Buscas recentes</h2>
                <button onClick={() => updateRecent(() => [])}>Limpar tudo</button>
              </div>
              {recent.map(term => (
                <div key={term} className={styles.recentRow}>
                  <button onClick={() => {
                    setQuery(term);
                    if (searchMode === 'online') void handleYtSearchDirect(term);
                    else remember(term);
                  }}><Search size={16} /><span>{term}</span></button>
                  <button aria-label={`Apagar busca ${term}`}
                    onClick={() => updateRecent(previous => previous.filter(item => item !== term))}>
                    <X size={18} />
                  </button>
                </div>
              ))}
            </>
          )}
          <h2>Gêneros da sua biblioteca</h2>
          {genres.length > 0 ? (
            <div className={styles.genres}>
              {genres.map(name => (
                <button key={name} onClick={() => {
                  setSearchMode('local');
                  setGenre(name);
                  setQuery(name);
                }}>{name}</button>
              ))}
            </div>
          ) : (
            <p>{tracks.length ? 'Busque por música, artista ou álbum.' : 'Importe músicas para explorar sua biblioteca.'}</p>
          )}
          {!tracks.length && <button onClick={() => setView('settings')}>Abrir configurações</button>}
        </section>
      )}
      {searchMode === 'local' ? (
        // Local Library View
        !normalizedQuery ? null : filteredTracks.length === 0 ? (
          <div style={{ color: 'var(--text-subdued)', padding: '20px 0', fontSize: '14px', overflowWrap: 'anywhere' }}>
            Nenhum resultado encontrado para “{normalizedQuery}”.
            {!capabilities.search.songs && (
              <button type="button" className={styles.pluginsHint} onClick={() => setView('settings', { id: 'plugins' })}>
                Plugins podem buscar em outras fontes
              </button>
            )}
          </div>
        ) : (
          <table className={`track-list ${styles.tracksTable}`}>
            <thead>
              <tr>
                <th className={`track-number ${styles.trackRowNum}`}>#</th>
                <th>Título</th>
                <th className={`track-album ${styles.trackColumnAlbum}`}>Álbum</th>
                <th className={`track-duration ${styles.trackRowDuration}`}><Clock size={16} /></th>
                <th style={{ width: '85px' }}></th>
              </tr>
            </thead>
            <tbody>
              {filteredTracks.map((track, idx) => {
                const isActive = currentTrack?.id === track.id;
                return (
                  <tr 
                    key={track.id} 
                    className={`${styles.trackRow} ${isActive ? styles.active : ''}`}
                    onClick={() => handleRowClick(track)}
                  >
                    <td className={`track-number ${styles.trackRowNum}`} style={{ color: isActive ? 'var(--spotify-green)' : 'inherit' }}>
                      {isActive && isPlaying ? (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          <span className={styles.spinner} style={{ width: '12px', height: '12px', borderWidth: '2px' }}></span>
                        </div>
                      ) : (
                        idx + 1
                      )}
                    </td>
                    <td>
                      <div className={`track-info ${styles.trackRowTitleCol}`}>
                        <Cover src={track.coverArt} kind="track" className={`track-cover ${styles.trackRowArt}`} />
                        <div className={`track-details ${styles.trackRowDetails}`}>
                          <span className={styles.trackRowTitle}>{track.title}</span>
                          <span className={styles.trackRowArtist} style={{ color: isActive ? 'var(--spotify-green)' : 'inherit' }}>
                            {track.artist}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td className={`track-album ${styles.trackColumnAlbum}`}>
                      <span className={styles.trackRowAlbum}>{track.album}</span>
                    </td>
                    <td className={`track-duration ${styles.trackRowDuration}`}>
                      {formatDuration(track.duration)}
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <div style={{ position: 'relative', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '8px' }}>
                        <button 
                          className={`track-favorite ${styles.addToPlaylistBtn}`}
                          onClick={() => toggleTrackFavorite(track.id)}
                          title={track.isFavorite ? "Remover dos favoritos" : "Adicionar aos favoritos"}
                          style={{ color: track.isFavorite ? 'var(--spotify-green)' : 'var(--text-subdued)', padding: 0 }}
                        >
                          <Heart size={16} fill={track.isFavorite ? "currentColor" : "none"} />
                        </button>
                        <TrackMenuButton trackId={track.id} />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )
      ) : (
        // Plugin results
        <div>
          {/* Result categories */}
          {ytResults && (
            <div className={styles.ytPillsContainer} style={{ display: 'flex', gap: '8px', marginBottom: '20px' }}>
              {categories.map(cat => {
                const label = cat === 'all' ? 'Tudo' : cat === 'artists' ? 'Artistas' : cat === 'songs' ? 'Músicas' : cat === 'albums' ? 'Álbuns' : 'Playlists';
                return (
                  <button
                    key={cat}
                    onClick={() => setSelectedCategory(cat)}
                    className={`${styles.filterPill} ${selectedCategory === cat ? styles.active : ''}`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}

          {failedSections.length > 0 && (
            <p className={styles.partialNotice} role="status">
              Não foi possível carregar {failedSections.map(section => SECTION_NAMES[section]).join(' e ')} agora. Busque novamente em instantes.
            </p>
          )}

          {!ytResults && isSearchingYt ? (
            <div style={{ color: 'var(--text-subdued)', padding: '20px 0', fontSize: '14px' }}>
              Aguarde enquanto consultamos músicas, artistas, álbuns e playlists.
            </div>
          ) : !ytResults && !normalizedQuery ? null : !ytResults ? (
            <div style={{ color: 'var(--text-subdued)', padding: '20px 0', fontSize: '14px' }}>
              Digite algo acima e pressione Enter para buscar músicas.
            </div>
          ) : (ytResults.songs || []).length === 0 && (ytResults.artists || []).length === 0 && (ytResults.albums || []).length === 0 && (ytResults.playlists || []).length === 0 ? (
            <div style={{ color: 'var(--text-subdued)', padding: '20px 0', fontSize: '14px' }}>
              Nenhum resultado encontrado em {pluginName}.
            </div>
          ) : (
            <div>
              {/* Top Result + Track List split block */}
              {selectedCategory === 'all' && topArtist && (
                <div className={styles.topResultContainer}>
                  <div className={styles.topResultLeft}>
                    <h3>Resultado principal</h3>
                    <div className={styles.artistCardLarge} onClick={() => openArtist(topArtist)} style={{ cursor: 'pointer' }}>
                      <div className={styles.artistCardMain} {...PRESSABLE}>
                        <Cover src={topArtist.thumbnails?.at(-1)?.url} kind="artist" className={styles.artistArtLarge} />
                        <h2>{topArtist.name}</h2>
                        <p>Artista</p>
                      </div>
                      {!inAppDownloads && <div className={styles.artistCardActions} onClick={(e) => e.stopPropagation()}>
                        <button className={styles.playBtnGreen} onClick={() => {
                          if (topTracks.length > 0) handleYtRowClick(topTracks[0]);
                        }}>Aleatório</button>
                        <button className={styles.playBtnOutline} onClick={() => {
                          if (topTracks.length > 0) handleYtRowClick(topTracks[0]);
                        }}>Mix</button>
                      </div>}
                    </div>
                  </div>

                  <div className={styles.topResultRight}>
                    <h3>Músicas</h3>
                    <div className={inAppDownloads ? `${styles.topTracksList} ${styles.appTracks}` : styles.topTracksList}>
                      {topTracks.map((item: any) => {
                        const localMatch = tracks.find(t => getYouTubeIdFromTrack(t) === item.videoId);
                        const isDownloaded = !!localMatch;
                        const isYtActive = localMatch && currentTrack?.id === localMatch.id;
                        const queueItem = downloadQueue.find(q => q.videoId === item.videoId);
                        const appState = appStates[item.videoId];
                        const isPending = !!appState && appState.status !== 'failed';
                        const status = isPending ? 'downloading'
                          : isDownloaded ? 'completed' : (queueItem ? queueItem.status : (downloadStatuses[item.videoId] || 'idle'));
                        
                        return (
                          <div 
                            className={`${styles.topTrackItem} ${isYtActive ? styles.active : ''}`}
                            key={item.videoId}
                            onClick={() => handleYtRowClick(item)}
                          >
                            <div className={styles.topTrackLeft}>
                              <Cover src={item.thumbnails?.[0]?.url} kind="track" className={styles.topTrackArt} />
                              <div className={styles.topTrackMeta}>
                                <span className={styles.topTrackTitle} style={{ color: isYtActive ? 'var(--spotify-green)' : 'inherit' }}>
                                  {item.name}
                                </span>
                                <span className={styles.topTrackSub}>Música • {item.artist?.name || 'Artista Desconhecido'}</span>
                                {renderAppDownload(item.videoId, isDownloaded)}
                              </div>
                            </div>
                            <div className={styles.topTrackRight} onClick={(e) => e.stopPropagation()}>
                              {isPending && appState.status !== 'saving' ? renderCancel(item)
                              : status === 'downloading' || status === 'resolving' || status === 'packaging' ? (
                                <Loader2 size={16} style={{ animation: 'spin 1s infinite linear', color: 'var(--spotify-green)' }} />
                              ) : isDownloaded && localMatch ? (
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                  <button 
                                    className={styles.addToPlaylistBtn} 
                                    onClick={() => toggleTrackFavorite(localMatch.id)}
                                    title={localMatch.isFavorite ? "Remover dos favoritos" : "Adicionar aos favoritos"}
                                    style={{ color: localMatch.isFavorite ? 'var(--spotify-green)' : 'var(--text-subdued)', padding: 0 }}
                                  >
                                    <Heart size={14} fill={localMatch.isFavorite ? "currentColor" : "none"} />
                                  </button>
                                  <Check size={16} color="var(--spotify-green)" />
                                </div>
                              ) : !capabilities.download.single ? null : (
                                <button className={styles.addToPlaylistBtn} onClick={() => handleDownload(item)} title="Baixar música">
                                  <Download size={14} />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* Songs lists table */}
              {(selectedCategory === 'all' || selectedCategory === 'songs') && songsToShow.length > 0 && (
                <div style={{ marginTop: '20px' }}>
                  {selectedCategory === 'all' && <h3 style={{ marginBottom: '16px' }}>{hasTopBlock ? 'Outras Músicas' : 'Músicas'}</h3>}
                  <table className={`track-list online-results ${styles.tracksTable} ${inAppDownloads ? styles.appTable : ""}`}>
                    <thead>
                      <tr>
                        <th className={`track-number ${styles.trackRowNum}`}>#</th>
                        <th>Título</th>
                        <th className={`track-album ${styles.trackColumnAlbum}`}>Álbum</th>
                        <th className={`track-duration ${styles.trackRowDuration}`}><Clock size={16} /></th>
                        <th style={{ width: '80px', textAlign: 'center' }}>Download</th>
                      </tr>
                    </thead>
                    <tbody>
                      {songsToShow.map((item: any, idx: number) => {
                        const localMatch = tracks.find(t => getYouTubeIdFromTrack(t) === item.videoId);
                        const isDownloaded = !!localMatch;
                        const queueItem = downloadQueue.find(q => q.videoId === item.videoId);
                        const appState = appStates[item.videoId];
                        const isPending = !!appState && appState.status !== 'failed';
                        // A running download wins: a lost file is downloaded again while the track exists.
                        const status = isPending ? 'downloading'
                          : isDownloaded ? 'completed'
                          : queueItem ? queueItem.status
                          : appState ? 'error'
                          : (downloadStatuses[item.videoId] || 'idle');
                        const failed = !isDownloaded && appState?.status === 'failed';
                        const isYtActive = localMatch && currentTrack?.id === localMatch.id;

                        return (
                          <tr 
                            key={item.videoId} 
                            className={`${styles.trackRow} ${isYtActive ? styles.active : ''}`}
                            style={{ cursor: 'pointer' }}
                            onClick={() => handleYtRowClick(item)}
                          >
                            <td className={`track-number ${styles.trackRowNum}`} style={{ color: isYtActive ? 'var(--spotify-green)' : 'inherit' }}>
                              {isYtActive && isPlaying ? (
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                  <span className={styles.spinner} style={{ width: '12px', height: '12px', borderWidth: '2px' }}></span>
                                </div>
                              ) : isYtActive ? (
                                <Play size={12} fill="currentColor" />
                              ) : (
                                idx + 1
                              )}
                            </td>
                            <td>
                              <div className={`track-info ${styles.trackRowTitleCol}`}>
                                <Cover src={item.thumbnails?.[0]?.url} kind="track" className={`track-cover ${styles.trackRowArt}`} />
                                <div className={`track-details ${styles.trackRowDetails}`}>
                                  <span className={styles.trackRowTitle} style={{ color: isYtActive ? 'var(--spotify-green)' : 'inherit' }}>
                                    {item.name}
                                    {isDownloaded && (
                                      <span style={{ 
                                        fontSize: '10px', 
                                        backgroundColor: 'rgba(29, 185, 84, 0.15)', 
                                        color: 'var(--spotify-green)', 
                                        padding: '2px 6px', 
                                        borderRadius: '10px', 
                                        marginLeft: '8px', 
                                        fontWeight: 700 
                                      }}>
                                        Baixada
                                      </span>
                                    )}
                                  </span>
                                  <span className={styles.trackRowArtist} style={{ color: isYtActive ? 'var(--spotify-green)' : 'inherit' }}>
                                    {item.artist?.name || 'Artista Desconhecido'}
                                  </span>
                                  {renderAppDownload(item.videoId, isDownloaded)}
                                </div>
                              </div>
                            </td>
                            <td className={`track-album ${styles.trackColumnAlbum}`}>
                              <span className={styles.trackRowAlbum}>{item.album?.name || 'Singles'}</span>
                            </td>
                            <td className={`track-duration ${styles.trackRowDuration}`}>
                              {item.duration ? formatDuration(item.duration) : '--:--'}
                            </td>
                            <td onClick={(e) => e.stopPropagation()}>
                              <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%' }}>
                                {isPending && appState.status !== 'saving' ? renderCancel(item)
                                : status === 'downloading' || status === 'resolving' || status === 'packaging' ? (
                                  <span role="status" aria-label="Baixando" title="Baixando">
                                    <Loader2 
                                      size={16} 
                                      style={{ 
                                        animation: 'spin 1s infinite linear', 
                                        color: 'var(--spotify-green)' 
                                      }} 
                                    />
                                  </span>
                                ) : isDownloaded && localMatch ? (
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <button 
                                      className={styles.addToPlaylistBtn} 
                                      onClick={() => toggleTrackFavorite(localMatch.id)}
                                      title={localMatch.isFavorite ? "Remover dos favoritos" : "Adicionar aos favoritos"}
                                      style={{ color: localMatch.isFavorite ? 'var(--spotify-green)' : 'var(--text-subdued)', padding: 0 }}
                                    >
                                      <Heart size={14} fill={localMatch.isFavorite ? "currentColor" : "none"} />
                                    </button>
                                    <span className={styles.savedCheck} title="Música na Biblioteca (Local)"><Check size={16} color="var(--spotify-green)" /></span>
                                  </div>
                                ) : failed ? (
                                  <button
                                    className={styles.addToPlaylistBtn}
                                    onClick={() => handleDownload(item)}
                                    title="Tentar baixar novamente"
                                    aria-label="Tentar baixar novamente"
                                  >
                                    <AlertCircle size={16} color="#e91429" />
                                  </button>
                                ) : status === 'error' ? (
                                  <span title="Erro no download"><AlertCircle size={16} color="#e91429" /></span>
                                ) : !capabilities.download.single ? null : (
                                  <button 
                                    className={styles.addToPlaylistBtn}
                                    onClick={() => handleDownload(item)}
                                    title="Baixar música"
                                  >
                                    <Download size={14} />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Artists list section */}
              {selectedCategory === 'artists' && artistsToShow.length > 0 && (
                <div style={{ marginTop: '20px' }}>
                  <div className={inAppDownloads ? `${styles.gridCards} ${styles.appGrid}` : styles.gridCards}>
                    {artistsToShow.map((artist: any) => (
                      <div key={artist.artistId} className={styles.card} onClick={() => openArtist(artist)} {...PRESSABLE} style={{ cursor: 'pointer' }}>
                        <div className={styles.cardImgContainer} style={{ borderRadius: '50%' }}>
                          <Cover src={artist.thumbnails?.at(-1)?.url} alt={artist.name} kind="artist" className={styles.cardImg} />
                        </div>
                        <div className={styles.cardTitle}>{artist.name}</div>
                        <div className={styles.cardDesc}>Artista</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Albums list section */}
              {(selectedCategory === 'albums' || (selectedCategory === 'all' && albumsToShow.length > 0)) && (
                <div style={{ marginTop: '40px' }}>
                  <h3 style={{ marginBottom: '16px' }}>Álbuns</h3>
                  <div className={inAppDownloads ? `${styles.gridCards} ${styles.appGrid}` : styles.gridCards}>
                    {albumsToShow.map((album: any) => (
                      <div 
                        key={album.albumId} 
                        className={styles.card} 
                        onClick={() => openList('album', album.albumId, album, album.artist?.name || 'Artista Desconhecido')}
                        {...PRESSABLE}
                        style={{ cursor: 'pointer' }}
                      >
                        <div className={styles.cardImgContainer}>
                          <Cover src={album.thumbnails?.at(-1)?.url} kind="album" className={styles.cardImg} />
                        </div>
                        <div className={styles.cardTitle}>{album.name}</div>
                        <div className={styles.cardDesc}>{inAppDownloads ? `Álbum • ${album.artist?.name || ''}` : <>Álbum • {album.artist?.name} • {album.year || ''}</>}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Playlists list section */}
              {(selectedCategory === 'playlists' || (selectedCategory === 'all' && playlistsToShow.length > 0)) && (
                <div style={{ marginTop: '40px' }}>
                  <h3 style={{ marginBottom: '16px' }}>Playlists</h3>
                  <div className={inAppDownloads ? `${styles.gridCards} ${styles.appGrid}` : styles.gridCards}>
                    {playlistsToShow.map((playlist: any) => (
                      <div 
                        key={playlist.playlistId} 
                        className={styles.card} 
                        onClick={() => openList('playlist', playlist.playlistId, playlist, playlist.artist?.name || '')}
                        {...PRESSABLE}
                        style={{ cursor: 'pointer' }}
                      >
                        <div className={styles.cardImgContainer}>
                          <Cover src={playlist.thumbnails?.at(-1)?.url} kind="playlist" className={styles.cardImg} />
                        </div>
                        <div className={styles.cardTitle}>{playlist.name}</div>
                        <div className={styles.cardDesc}>Playlist{playlist.artist?.name && ` • ${playlist.artist.name}`}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
