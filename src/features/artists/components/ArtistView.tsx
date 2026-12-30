import { buildRadio } from '../../../utils/recommendations';
import { Radio } from 'lucide-react';
import { Cover } from '../../../components/ui/Cover';
import React, { useEffect } from 'react';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import { Play, Pause, Clock, ArrowLeft } from 'lucide-react';
import { getDominantColor } from '../../../utils/colorExtractor';
import type { Track } from '../../../shared/types';
import { TrackMenuButton } from '../../../components/ui/TrackMenuDropdown';
import styles from '../styles/ArtistView.module.css';

export const ArtistView: React.FC = () => {
  const { 
    tracks, 
    viewParams, 
    currentTrack, 
    isPlaying, 
    playTrack, 
    togglePlay,
    goBack
  } = useMediaLibrary();


  const artistName = viewParams.name || '';
  const artistTracks = tracks
    .filter(t => t.artist.toLowerCase() === artistName.toLowerCase())
    .sort((a, b) => a.title.localeCompare(b.title));

  const firstTrack = artistTracks[0];

  useEffect(() => {
    if (firstTrack && firstTrack.coverArt) {
      getDominantColor(firstTrack.coverArt).then(color => {
        document.documentElement.style.setProperty('--theme-color', color);
      });
    } else {
      document.documentElement.style.setProperty('--theme-color', 'rgb(83, 83, 83)');
    }
    
    return () => {
      document.documentElement.style.setProperty('--theme-color', 'rgb(83, 83, 83)');
    };
  }, [artistName, firstTrack]);

  const formatDuration = (secs: number) => {
    const minutes = Math.floor(secs / 60);
    const seconds = Math.floor(secs % 60);
    return `${minutes}:${seconds < 10 ? '0' : ''}${seconds}`;
  };

  const handleRowClick = (track: Track) => {
    if (currentTrack && currentTrack.id === track.id) {
      togglePlay();
    } else {
      playTrack(track, artistTracks);
    }
  };

  const handlePlayArtistClick = () => {
    if (artistTracks.length === 0) return;
    
    const isPlayingFromThisArtist = currentTrack && artistTracks.some(t => t.id === currentTrack.id);
    if (isPlayingFromThisArtist) {
      togglePlay();
    } else {
      playTrack(artistTracks[0], artistTracks);
    }
  };

  const isCurrentArtistPlaying = isPlaying && currentTrack && artistTracks.some(t => t.id === currentTrack.id);

  return (
    <div>
      {/* Back button */}
      <button 
        onClick={goBack} 
        style={{ 
          display: 'flex', 
          alignItems: 'center', 
          gap: '8px', 
          background: 'none', 
          border: 'none', 
          color: 'var(--text-subdued)', 
          cursor: 'pointer', 
          fontSize: '14px', 
          fontWeight: 600,
          marginBottom: '20px',
          padding: '4px 0'
        }}
        onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--text-base)')}
        onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--text-subdued)')}
      >
        <ArrowLeft size={16} />
        Voltar
      </button>

      {/* Artist Info Header */}
      <div className={styles.albumHeaderContainer}>
        <Cover src={firstTrack?.coverArt} kind="artist" className={styles.albumCoverLg} />

        <div className={styles.albumInfoContainer}>
          <span className={styles.albumTag}>Artista</span>
          <h1 className={styles.albumTitleLg}>{artistName}</h1>
          <div className={styles.albumMeta}>
            <span className={styles.albumMetaSub}>{artistTracks.length} {artistTracks.length === 1 ? 'música local' : 'músicas locais'}</span>
          </div>
        </div>
      </div>

      {/* Play control */}
      <div className={styles.actionControls}>
        <button 
          className={styles.playCircleLg} 
          onClick={handlePlayArtistClick}
          title={isCurrentArtistPlaying ? 'Pausar' : 'Tocar músicas'}
          disabled={artistTracks.length === 0}
        >
          {isCurrentArtistPlaying ? <Pause size={24} fill="currentColor" /> : <Play size={24} fill="currentColor" style={{ marginLeft: '4px' }} />}
        </button>
        <button className={styles.radio} disabled={!firstTrack} onClick={() => {
          const radio = buildRadio(tracks, firstTrack, true);
          void playTrack(radio[0], radio);
        }}>
          <Radio size={18} /> Rádio do artista
        </button>
      </div>

      {/* Tracks Table */}
      <table className={`track-list ${styles.tracksTable}`}>
        <thead>
          <tr>
            <th className={`track-number ${styles.trackRowNum}`}>#</th>
            <th>Título</th>
            <th className={`track-album ${styles.trackColumnAlbum}`}>Álbum</th>
            <th className={`track-duration ${styles.trackRowDuration}`}><Clock size={16} /></th>
            <th style={{ width: '50px' }}></th>
          </tr>
        </thead>
        <tbody>
          {artistTracks.map((track, idx) => {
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
                      <span className="spinner" style={{ width: '12px', height: '12px', borderWidth: '2px' }}></span>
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
                  <div style={{ position: 'relative', display: 'flex', justifyContent: 'center' }}>
                    <TrackMenuButton trackId={track.id} />
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
