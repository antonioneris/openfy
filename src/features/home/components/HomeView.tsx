import { monthKey } from '../monthly';
import { ArrowLeft } from 'lucide-react';
import { Cover as Artwork } from '../../../components/ui/Cover';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import { FolderPlus, Play, Settings, Heart, Clock, Loader2, ListMusic } from 'lucide-react';
import type { Track } from '../../../shared/types';
import { groupAlbums } from '../../../utils/albums';
import { buildRecommendations } from '../../../utils/recommendations';
import { Cover, RecommendationShelf } from './HomeShelf';
import { DiscoveryShelf } from './DiscoveryShelf';
import { discoverDesktop } from '../discovery';
import { MixtapeShelf } from './MixtapeShelf';
import { isPhone, isElectron } from '../../../services/platformService';
import { canImportFolder } from '../../../utils/folderImport';
import { useOnlineServices } from '../../../services/online';
import styles from '../styles/HomeView.module.css';

export const HomeView: React.FC = () => {
  const { 
    tracks,
    listeningHistory, currentView, goBack,
    playlists,
    currentTrack,
    isPlaying,
    setView, 
    playTrack, 
    scanLocalFolder, missingFolders, folders, pickSongs,
    toggleTrackFavorite,
    checkPermissionsAndReload,
    libraryStatus,
    reauthorizeLibraryFolder,
    cancelLibraryScan
  } = useMediaLibrary();

  const month = monthKey();
  const plays = listeningHistory[month]?.reduce((sum, entry) => sum + entry.plays, 0) ?? 0;
  const categories = [
    "Tudo", "Playlists", "Álbuns", "Artistas", "Gêneros", "Mais tocadas", "Favoritas", "Recentes"
  ];

  const [activeCategory, setActiveCategory] = useState<string>("Tudo");
  const [visibleCount, setVisibleCount] = useState(60);
  const [now, setNow] = useState(Date.now);
  const [refresh, setRefresh] = useState(0);
  const desktopRequest = useRef<ReturnType<typeof discoverDesktop> | null>(null);
  const search = useOnlineServices().search;
  const searchedWith = useRef(search);
  const [recommendations, setRecommendations] = useState<Awaited<ReturnType<typeof discoverDesktop>>>();

  useEffect(() => {
    // Another plugin, or none: what was found before is no longer offered.
    if (searchedWith.current !== search) {
      searchedWith.current = search;
      desktopRequest.current = null;
      setRecommendations(undefined);
    }
    if (currentView === 'liked' || !isElectron() || !search || !tracks.length || !navigator.onLine) return;
    // Reuse the initial search when switching categories or replaying effects in Strict Mode.
    desktopRequest.current ??= discoverDesktop(tracks);
    const request = desktopRequest.current;
    void request.then(result => {
      if (desktopRequest.current === request) setRecommendations(result);
    });
  }, [tracks, currentView, search]);

  const refreshDesktop = async () => {
    setRefresh(value => value + 1);
    desktopRequest.current = discoverDesktop(tracks);
    setRecommendations(await desktopRequest.current);
  };

  useEffect(() => {
    const timer = setTimeout(() => setNow(Date.now()), 3600000 - now % 3600000);
    return () => clearTimeout(timer);
  }, [now]);
  const hour = new Date(now).getHours();
  const greeting = hour < 5 || hour >= 18 ? 'Boa noite' : hour < 12 ? 'Bom dia' : 'Boa tarde';
  const sections = useMemo(() => buildRecommendations(tracks, {
    now: Math.max(now, new Date().getTime()),
    seed: 0,
  }), [tracks, now]);
  const byId = useMemo(() => new Map(tracks.map(track => [track.id, track])), [tracks]);
  const { favoritesTracks, mostPlayedTracks, recentlyPlayedTracks, recentlyAdded } = useMemo(() => ({
    favoritesTracks: tracks.filter(track => track.isFavorite),
    mostPlayedTracks: tracks.filter(track => (track.playCount || 0) > 0)
      .sort((a, b) => (b.playCount || 0) - (a.playCount || 0)),
    recentlyPlayedTracks: tracks.filter(track => (track.lastPlayed || 0) > 0)
      .sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0)),
    recentlyAdded: [...tracks].sort((a, b) => b.lastModified - a.lastModified).slice(0, 20),
  }), [tracks]);
  const listenAgain = recentlyPlayedTracks.length ? recentlyPlayedTracks : recentlyAdded;
  const playlistCards = useMemo(() => playlists.map(playlist => {
    const songs = playlist.trackIds.map(id => byId.get(id)).filter((track): track is Track => !!track);
    const lastPlayed = songs.reduce((last, track) => Math.max(last, track.lastPlayed || 0), 0);
    return { playlist, songs, lastPlayed, cover: playlist.coverUrl || songs.find(track => track.coverArt)?.coverArt };
  }).reverse().sort((a, b) => b.lastPlayed - a.lastPlayed), [playlists, byId]);

  const albums = useMemo(() => {
    return groupAlbums(tracks).map(({ key, name, artist, tracks }) => ({
      key, title: name, artist, tracks, coverArt: tracks.find(track => track.coverArt)?.coverArt,
    }));
  }, [tracks]);

  const artists = useMemo(() => {
    const artistMap: Record<string, { name: string; coverArt?: string; count: number; tracks: Track[] }> = Object.create(null);
    tracks.forEach(track => {
      const key = track.artist.toLowerCase();
      if (!artistMap[key]) {
        artistMap[key] = {
          name: track.artist,
          coverArt: track.coverArt,
          count: 0,
          tracks: []
        };
      }
      if (track.coverArt && !artistMap[key].coverArt) {
        artistMap[key].coverArt = track.coverArt;
      }
      artistMap[key].count++;
      artistMap[key].tracks.push(track);
    });
    return Object.values(artistMap).sort((a, b) => b.count - a.count);
  }, [tracks]);

  const genres = useMemo(() => {
    const genreMap: Record<string, { name: string; count: number; tracks: Track[] }> = Object.create(null);
    tracks.forEach(track => {
      const genreStr = track.genre || 'Gênero Desconhecido';
      const genresList = genreStr.split(',').map(g => g.trim());
      genresList.forEach(g => {
        if (!g) return;
        const key = g.toLowerCase();
        if (!genreMap[key]) {
          genreMap[key] = {
            name: g,
            count: 0,
            tracks: []
          };
        }
        genreMap[key].count++;
        genreMap[key].tracks.push(track);
      });
    });
    return Object.values(genreMap).sort((a, b) => b.count - a.count);
  }, [tracks]);


  const handlePlayCollection = (e: React.MouseEvent, collectionTracks: Track[]) => {
    e.stopPropagation();
    if (collectionTracks.length > 0) {
      playTrack(collectionTracks[0], collectionTracks);
    }
  };

  const formatDuration = (secs: number) => {
    const minutes = Math.floor(secs / 60);
    const seconds = Math.floor(secs % 60);
    return `${minutes}:${seconds < 10 ? '0' : ''}${seconds}`;
  };

  const activeScanStatus = libraryStatus.phase === 'refreshing' || libraryStatus.phase === 'scanning'
    ? libraryStatus
    : null;

  if (currentView !== 'liked' && tracks.length === 0 && ['initializing', 'refreshing', 'selecting', 'scanning'].includes(libraryStatus.phase)) {
    const progress = activeScanStatus?.total
      ? Math.round((activeScanStatus.processed || 0) / activeScanStatus.total * 100)
      : null;
    const loadingMessage = libraryStatus.phase === 'selecting'
      ? 'Aguardando a seleção da pasta…'
      : libraryStatus.phase === 'refreshing' || libraryStatus.phase === 'scanning'
        ? 'Verificando os arquivos da sua biblioteca…'
        : 'Recuperando suas músicas e configurações salvas…';
    return (
      <div className={styles.emptyStateContainer} role="status" aria-live="polite">
        <Loader2 size={48} className={styles.loadingSpinner} />
        <h1 className={styles.emptyStateTitle}>Carregando sua biblioteca</h1>
        <p className={styles.emptyStateDesc}>{loadingMessage}</p>
        {progress !== null && (
          <div className={styles.scanProgress}>
            <div
              className={styles.scanProgressTrack}
              role="progressbar"
              aria-label="Progresso da varredura da biblioteca"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress}
            >
              <div style={{ width: `${progress}%` }} />
            </div>
            <span>{activeScanStatus?.processed || 0} de {activeScanStatus?.total} arquivos ({progress}%)</span>
          </div>
        )}
        {activeScanStatus && (
          <button className={`${styles.actionBtn} ${styles.cancelActionBtn}`} onClick={cancelLibraryScan}>
            Cancelar varredura
          </button>
        )}
      </div>
    );
  }

  if (currentView !== 'liked' && tracks.length === 0 && libraryStatus.phase === 'permission-required') {
    return (
      <div className={styles.emptyStateContainer} role="alert">
        <FolderPlus size={64} className={styles.folderIcon} />
        <h1 className={styles.emptyStateTitle}>Confirme o acesso à sua biblioteca</h1>
        <p className={styles.emptyStateDesc}>{libraryStatus.folder}</p>
        <button className={styles.actionBtn} onClick={() => void reauthorizeLibraryFolder()}>
          Reautorizar pasta
        </button>
      </div>
    );
  }

  if (currentView !== 'liked' && tracks.length === 0 && libraryStatus.phase === 'error') {
    return (
      <div className={styles.emptyStateContainer} role="alert">
        <FolderPlus size={64} className={styles.folderIcon} />
        <h1 className={styles.emptyStateTitle}>Não foi possível carregar a biblioteca</h1>
        <p className={styles.emptyStateDesc}>{libraryStatus.message}</p>
        <button className={styles.actionBtn} onClick={() => void checkPermissionsAndReload()}>
          Tentar novamente
        </button>
      </div>
    );
  }

  if (tracks.length === 0 && currentView !== 'liked') {
    return (
      <div>
        <div className={styles.homeHeaderContainer}>
          <h1 className={styles.profileSectionTitle}>{greeting}</h1>
          <button className={styles.settingsGearBtn} onClick={() => setView('settings')} aria-label="Abrir configurações da biblioteca" title="Configurações da biblioteca">
            <Settings size={22} />
          </button>
        </div>
        <div className={styles.emptyStateContainer}>
          <FolderPlus size={64} className={styles.folderIcon} />
          <h1 className={styles.emptyStateTitle}>Sua biblioteca está vazia</h1>
          <p className={styles.emptyStateDesc}>
            {isPhone()
              ? 'Para começar a ouvir suas músicas, importe arquivos de áudio do seu celular.'
              : 'Escolha uma pasta com músicas do seu computador para começar a ouvir.'}
          </p>
          <button className={styles.actionBtn} onClick={() => void scanLocalFolder()} style={{ marginTop: '12px' }}>
            {canImportFolder() ? 'Importar pasta' : isPhone() ? 'Importar músicas' : 'Adicionar pasta de música'}
          </button>
          {canImportFolder() && (
            <button className={styles.actionBtn} onClick={pickSongs} style={{ marginTop: '8px', minHeight: '44px', background: 'transparent', color: 'var(--text-base)', border: '1px solid #727272' }}>
              Escolher músicas
            </button>
          )}
        </div>
      </div>
    );
  }

  const mostPlayedList = mostPlayedTracks.length ? mostPlayedTracks : tracks.slice(0, 20);
  const showMore = (total: number) => total > visibleCount && (
    <button className={styles.shelfAction} onClick={() => setVisibleCount(visibleCount + 60)}>
      Mostrar mais
    </button>
  );

  const renderTracksTable = (title: string, list: Track[], isRanking: boolean = false) => {
    if (list.length === 0) {
      return (
        <div style={{ padding: '24px 0', color: 'var(--text-subdued)', textAlign: 'center' }}>
          <p>Nenhuma música nesta categoria.</p>
          <button className={styles.shelfAction} onClick={() => setView('search')}>Buscar músicas</button>
        </div>
      );
    }

    return (
      <div style={{ marginTop: '12px' }}>
        <h2 className={styles.homeSectionTitle} style={{ marginBottom: '16px' }}>{title}</h2>
        <table className={styles.tracksTable}>
          <thead>
            <tr>
              <th className={styles.trackRowNum}>#</th>
              <th>Título</th>
              <th>Álbum</th>
              {isRanking && <th className={styles.ranking} title="Reproduções">Vezes</th>}
              <th className={styles.trackRowDuration}><Clock size={16} /></th>
              <th style={{ width: '52px' }}></th>
            </tr>
          </thead>
          <tbody>
            {list.slice(0, visibleCount).map((track, idx) => {
              const isActive = currentTrack?.id === track.id;
              return (
                <tr 
                  key={track.id} 
                  className={`${styles.trackRow} ${isActive ? styles.active : ''}`}
                  onClick={() => playTrack(track, list)}
                >
                  <td className={styles.trackRowNum}>
                    {isActive && isPlaying ? (
                      <div className={styles.spinner} style={{ width: '12px', height: '12px', borderWidth: '2px' }} />
                    ) : (
                      idx + 1
                    )}
                  </td>
                  <td>
                    <div className={styles.trackRowTitleCol}>
                      <Artwork src={track.coverArt} className={styles.trackRowArt} />
                      <div className={styles.trackRowDetails}>
                        <span className={styles.trackRowTitle}>{track.title}</span>
                        <span className={styles.trackRowArtist} style={{ color: isActive ? 'var(--spotify-green)' : 'inherit' }}>
                          {track.artist}
                        </span>
                      </div>
                    </div>
                  </td>
                  <td>
                    <span className={styles.trackRowAlbum}>{track.album}</span>
                  </td>
                  {isRanking && (
                    <td style={{ textAlign: 'center', fontWeight: 'bold', color: 'var(--text-bright)' }}>
                      {track.playCount || 0}
                    </td>
                  )}
                  <td className={styles.trackRowDuration}>
                    {formatDuration(track.duration)}
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <button 
                      className={styles.addToPlaylistBtn} 
                      onClick={() => toggleTrackFavorite(track.id)}
                      title={track.isFavorite ? "Remover dos favoritos" : "Adicionar aos favoritos"}
                      style={{ color: track.isFavorite ? 'var(--spotify-green)' : 'var(--text-subdued)' }}
                    >
                      <Heart size={16} fill={track.isFavorite ? "currentColor" : "none"} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {showMore(list.length)}
      </div>
    );
  };

  if (currentView === 'liked') {
    return (
      <div className={styles.home}>
        <button onClick={goBack} className={styles.shelfAction}><ArrowLeft size={18} /> Voltar</button>
        {favoritesTracks.length ? renderTracksTable('Músicas curtidas', favoritesTracks) : (
          <div className={styles.emptyStateContainer}>
            <h1 className={styles.emptyStateTitle}>Músicas curtidas</h1>
            <p className={styles.emptyStateDesc}>Toque no coração de uma música para guardá-la aqui.</p>
            <button className={styles.actionBtn} onClick={() => setView('search')}>Buscar músicas</button>
          </div>
        )}
      </div>
    );
  }

  const renderPlaylists = () => playlistCards.slice(0, visibleCount).map(({ playlist, songs, cover }) => (
    <div key={playlist.id} className={styles.card}
      onClick={() => setView('playlist', { id: playlist.id, name: playlist.name })}>
      <div className={styles.cardImgContainer}>
        <Cover kind="playlist" src={cover} />
        <button className={styles.cardPlayBtn} onClick={event => handlePlayCollection(event, songs)}
          title={`Tocar playlist ${playlist.name}`} disabled={!songs.length}>
          <Play size={20} fill="currentColor" />
        </button>
      </div>
      <div className={styles.cardTitle} title={playlist.name}>{playlist.name}</div>
      <div className={styles.cardDesc}>Playlist • {songs.length} {songs.length === 1 ? 'música' : 'músicas'}</div>
    </div>
  ));

  return (
    <div className={styles.home}>
      {libraryStatus.phase === 'permission-required' && (
        <div className={styles.permissionBanner} role="alert">
          <div>
            <strong>A biblioteca precisa de permissão</strong>
            <span>{libraryStatus.folder}</span>
          </div>
          <button onClick={() => void reauthorizeLibraryFolder()}>Reautorizar pasta</button>
        </div>
      )}
      {missingFolders.length > 0 && (
        <div className={styles.permissionBanner} role="alert">
          <div>
            <strong>Pasta de músicas não encontrada</strong>
            <span>{missingFolders[0]}</span>
          </div>
          <button onClick={() => void scanLocalFolder(folders.length === 1)}>
            {folders.length === 1 ? 'Trocar pasta' : 'Adicionar outra pasta'}
          </button>
        </div>
      )}
      <div className={styles.homeHeaderContainer}>
        <h1 className={styles.profileSectionTitle}>{greeting}</h1>
        <div className={styles.homeHeaderIcons}>
          <button className={styles.headerIconBtn} onClick={() => setView('queue')} title="Fila de reprodução">
            <ListMusic size={22} />
          </button>
          <button className={styles.headerIconBtn} onClick={() => setView('settings')} aria-label="Abrir configurações da biblioteca" title="Configurações da biblioteca">
            <Settings size={22} />
          </button>
        </div>
      </div>
      <div className={styles.categoryPillsContainer}>
        {categories.map((cat, idx) => (
          <button 
            key={idx} 
            className={`${styles.categoryPill} ${activeCategory === cat ? styles.active : ''}`}
            aria-pressed={activeCategory === cat}
            onClick={event => {
              event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'center' });
              setActiveCategory(cat);
              setVisibleCount(60);
            }}
            style={{
              backgroundColor: activeCategory === cat ? 'var(--text-bright)' : 'rgba(255, 255, 255, 0.08)',
              color: activeCategory === cat ? 'var(--bg-base)' : '#ffffff'
            }}
          >
            {cat}
          </button>
        ))}
      </div>

      {activeCategory === "Tudo" && (
        <>
          <div className={styles.shortcuts}>
            {listenAgain.slice(0, playlists.length ? 4 : 6).map(track => (
              <button key={track.id} onClick={() => playTrack(track, tracks)}
                aria-label={`Tocar ${track.title}`}>
                <Cover src={track.coverArt} />
                <strong>{track.title}</strong>
              </button>
            ))}
            {playlistCards.slice(0, 2).map(({ playlist, cover }) => (
              <button key={playlist.id} onClick={() => setView('playlist', { id: playlist.id, name: playlist.name })}
                aria-label={`Abrir playlist ${playlist.name}`}>
                <Cover kind="playlist" src={cover} />
                <strong>{playlist.name}</strong>
              </button>
            ))}
          </div>
          {plays >= 5 && (
            <button className={styles.monthCard} onClick={() => setView('month', { id: month })}>
              <strong>Seu mês em música</strong>
              <span>{plays} reproduções · Ver resumo</span>
            </button>
          )}
          {sections.map(section => (
            <RecommendationShelf key={section.id} section={section} playTrack={playTrack} />
          ))}
          <DiscoveryShelf day={new Date(now).toDateString()} recommendations={recommendations}
            onRefresh={refreshDesktop} />
          {isElectron() && <MixtapeShelf key={refresh} tracks={tracks} refresh={refresh} playTrack={playTrack} />}

          {/* Álbuns para você Section */}
          {albums.length > 0 && (
            <div className={styles.homeSection}>
              <div className={styles.homeSectionHeader}>
                <h2 className={styles.homeSectionTitle}>Álbuns para você</h2>
              </div>
              <div className={styles.gridCards}>
                {albums.slice(0, 6).map((album, idx) => (
                  <div 
                    key={idx} 
                    className={styles.card}
                    onClick={() => setView('album', { id: album.key, name: album.title })}
                  >
                    <div className={styles.cardImgContainer}>
                      <Artwork src={album.coverArt} kind="album" className={styles.cardImg} />
                      <button 
                        className={styles.cardPlayBtn}
                        onClick={(e) => handlePlayCollection(e, album.tracks)}
                        title={`Tocar álbum ${album.title}`}
                      >
                        <Play size={20} fill="currentColor" />
                      </button>
                    </div>
                    <div className={styles.cardTitle} title={album.title}>{album.title}</div>
                    <div className={styles.cardDesc}>Álbum • {album.artist}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {playlistCards.length > 0 && (
            <div className={styles.homeSection}>
              <div className={styles.homeSectionHeader}>
                <h2 className={styles.homeSectionTitle}>Da sua biblioteca</h2>
              </div>
              <div className={styles.gridCards}>
                {renderPlaylists()}
              </div>
              {showMore(playlistCards.length)}
            </div>
          )}
        </>
      )}

      {activeCategory === "Playlists" && (
        <div className={styles.homeSection}>
          <h2 className={styles.homeSectionTitle}>Suas playlists</h2>
          {playlistCards.length === 0 && (
            <button className={styles.shelfAction} onClick={() => setView('library')}>Criar playlist na biblioteca</button>
          )}
          <div className={styles.gridCards}>
            {renderPlaylists()}
          </div>
          {showMore(playlistCards.length)}
        </div>
      )}

      {activeCategory === "Álbuns" && (
        <div className={styles.homeSection} style={{ marginTop: '12px' }}>
          <h2 className={styles.homeSectionTitle}>Todos os Álbuns</h2>
          <div className={styles.gridCards}>
            {albums.slice(0, visibleCount).map((album, idx) => (
              <div 
                key={idx} 
                className={styles.card}
                onClick={() => setView('album', { id: album.key, name: album.title })}
              >
                <div className={styles.cardImgContainer}>
                  <Artwork src={album.coverArt} kind="album" className={styles.cardImg} />
                  <button 
                    className={styles.cardPlayBtn}
                    onClick={(e) => handlePlayCollection(e, album.tracks)}
                    title={`Tocar álbum ${album.title}`}
                  >
                    <Play size={20} fill="currentColor" />
                  </button>
                </div>
                <div className={styles.cardTitle} title={album.title}>{album.title}</div>
                <div className={styles.cardDesc}>Álbum • {album.artist}</div>
              </div>
            ))}
          </div>
          {showMore(albums.length)}
        </div>
      )}

      {activeCategory === "Artistas" && (
        <div className={styles.homeSection} style={{ marginTop: '12px' }}>
          <h2 className={styles.homeSectionTitle}>Todos os Artistas</h2>
          <div className={styles.gridCards}>
            {artists.slice(0, visibleCount).map((artist, idx) => (
              <div 
                key={idx} 
                className={styles.card}
                onClick={() => setView('artist', { name: artist.name })}
              >
                <div className={styles.cardImgContainer} style={{ borderRadius: '50%' }}>
                  <Artwork src={artist.coverArt} kind="artist" className={styles.cardImg} />
                  <button 
                    className={styles.cardPlayBtn}
                    onClick={(e) => handlePlayCollection(e, artist.tracks)}
                    title={`Tocar músicas de ${artist.name}`}
                  >
                    <Play size={20} fill="currentColor" />
                  </button>
                </div>
                <div className={styles.cardTitle}>{artist.name}</div>
                <div className={styles.cardDesc}>Artista • {artist.count} {artist.count === 1 ? 'música' : 'músicas'}</div>
              </div>
            ))}
          </div>
          {showMore(artists.length)}
        </div>
      )}

      {activeCategory === "Gêneros" && (
        <div className={styles.homeSection} style={{ marginTop: '12px' }}>
          <h2 className={styles.homeSectionTitle}>Todos os Gêneros</h2>
          <div className={styles.gridCards}>
            {genres.slice(0, visibleCount).map((genre, idx) => (
              <div 
                key={idx} 
                className={styles.card}
                onClick={(e) => handlePlayCollection(e, genre.tracks)}
              >
                <div className={styles.cardImgContainer}>
                  <Artwork className={styles.cardImg} kind="album" />
                  <button 
                    className={styles.cardPlayBtn}
                    title={`Tocar gênero ${genre.name}`}
                  >
                    <Play size={20} fill="currentColor" />
                  </button>
                </div>
                <div className={styles.cardTitle}>{genre.name}</div>
                <div className={styles.cardDesc}>Gênero • {genre.count} {genre.count === 1 ? 'música' : 'músicas'}</div>
              </div>
            ))}
          </div>
          {showMore(genres.length)}
        </div>
      )}

      {activeCategory === "Mais tocadas" && (
        renderTracksTable(
          mostPlayedTracks.length > 0 ? "Músicas Mais Tocadas" : "Músicas Recomendadas",
          mostPlayedList,
          mostPlayedTracks.length > 0
        )
      )}

      {activeCategory === "Favoritas" && (
        renderTracksTable("Músicas Favoritas", favoritesTracks)
      )}

      {activeCategory === "Recentes" && (
        renderTracksTable(
          recentlyPlayedTracks.length > 0 ? "Tocadas Recentemente" : "Adicionadas Recentemente",
          listenAgain
        )
      )}

    </div>
  );
};
