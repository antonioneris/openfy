import { albumOf } from '../../utils/albums';
import { buildRadio } from '../../utils/recommendations';
import { Radio } from 'lucide-react';
import { useRef, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMediaLibrary } from '../../context/MediaLibraryContext';
import { MetadataEditorModal } from './MetadataEditorModal';
import {
  Disc, MoreHorizontal, Music, ListPlus, PlaySquare, Heart, User,
  Pencil, Trash2, ChevronRight
} from 'lucide-react';

const accordionQuery = '(max-width: 768px), (any-pointer: coarse)';

interface TrackMenuButtonProps {
  trackId: string;
  className?: string;
  title?: string;
  onRemove?: () => void;
  /** Keeps the space, for a song the library does not have. */
  hidden?: boolean;
}

export function TrackMenuButton({ trackId, className = 'add-to-playlist-btn', title = 'Opções', onRemove, hidden }: TrackMenuButtonProps) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  return (
    <>
      <button
        className={className}
        style={hidden ? { visibility: 'hidden' } : undefined}
        title={title}
        aria-label={title === 'Opções' ? title : 'Abrir opções da música atual'}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        onClick={event => {
          event.stopPropagation();
          setAnchor(event.currentTarget);
        }}
      >
        <MoreHorizontal size={16} />
      </button>
      {anchor && <TrackMenuDropdown trackId={trackId} anchor={anchor} onRemove={onRemove} onClose={() => setAnchor(null)} />}
    </>
  );
}

function TrackMenuDropdown({ trackId, anchor, onRemove, onClose }: TrackMenuButtonProps & {
  anchor: HTMLButtonElement;
  onClose: () => void;
}) {
  const {
    tracks,
    playlists,
    addTrackToPlaylist,
    addToQueue,
    addToQueueNext,
    toggleTrackFavorite,
    updateTrackMetadata,
    setView,
    playTrack,
    showConfirm,
    deleteTrack
  } = useMediaLibrary();

  const dialogRef = useRef<HTMLDialogElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const playlistButton = useRef<HTMLButtonElement>(null);
  const [accordion, setAccordion] = useState(() => window.matchMedia(accordionQuery).matches);
  const [isEditing, setIsEditing] = useState(false);
  const [showSubmenu, setShowSubmenu] = useState(false);
  const track = tracks.find(t => t.id === trackId);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, [isEditing, track?.id]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const position = () => {
      if (window.matchMedia('(max-width: 768px)').matches) {
        dialog.style.removeProperty('left');
        dialog.style.removeProperty('top');
        return;
      }
      const bounds = anchor.getBoundingClientRect();
      const { width, height } = dialog.getBoundingClientRect();
      const viewport = window.visualViewport;
      const start = viewport?.offsetTop ?? 0;
      const end = start + (viewport?.height ?? innerHeight);
      const top = bounds.top >= start + height + 8 ? bounds.top - height : bounds.bottom;
      dialog.style.left = Math.max(8, Math.min(bounds.right - width, innerWidth - width - 8)) + 'px';
      dialog.style.top = Math.max(start + 8, Math.min(top, end - height - 8)) + 'px';
    };
    position();
    window.addEventListener('resize', position);
    window.visualViewport?.addEventListener('resize', position);
    window.visualViewport?.addEventListener('scroll', position);
    const observer = new ResizeObserver(position);
    observer.observe(dialog);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
      window.visualViewport?.removeEventListener('resize', position);
      window.visualViewport?.removeEventListener('scroll', position);
    };
  }, [anchor, isEditing, track?.id, showSubmenu]);

  useLayoutEffect(() => {
    const media = window.matchMedia(accordionQuery);
    const resize = () => {
      setAccordion(media.matches);
      setShowSubmenu(false);
    };
    window.addEventListener('resize', resize);
    media.addEventListener('change', resize);
    return () => {
      window.removeEventListener('resize', resize);
      media.removeEventListener('change', resize);
    };
  }, []);

  useLayoutEffect(() => {
    const panel = submenuRef.current;
    if (!panel || !playlistButton.current) return;
    if (accordion) {
      panel.scrollIntoView({ block: 'nearest' });
    } else {
      const menu = dialogRef.current!.getBoundingClientRect();
      const button = playlistButton.current.getBoundingClientRect();
      const { width, height } = panel.getBoundingClientRect();
      const left = menu.left >= width + 8 ? menu.left - width : menu.right;
      panel.style.left = Math.max(8, Math.min(left, innerWidth - width - 8)) + 'px';
      panel.style.top = Math.max(8, Math.min(button.top, innerHeight - height - 8)) + 'px';
    }
    panel.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
  }, [showSubmenu, accordion]);

  if (!track) return null;

  const handlePlayNext = () => {
    addToQueueNext(track);
    onClose();
  };

  const handleAddToQueue = () => {
    addToQueue(track);
    onClose();
  };

  const handlePlaylistSelect = async (playlistId: string, repeated: boolean) => {
    onClose();
    if (repeated && !await showConfirm('Música repetida', 'Esta música já está na playlist. Adicionar mesmo assim?')) return;
    await addTrackToPlaylist(playlistId, trackId, repeated);
  };

  const handleToggleFavorite = async () => {
    onClose();
    await toggleTrackFavorite(track.id);
  };

  const handleViewArtist = () => {
    setView('artist', { name: track.artist });
    onClose();
  };

  const handleEditMetadata = () => {
    setIsEditing(true);
  };

  const handleSaveMetadata = async (metadata: Partial<typeof track>, coverDataUrl?: string | null) => {
    if (window.electronAPI?.updateTrackMetadata && track.filePath) {
      const { success: fileSuccess, error } = await window.electronAPI.updateTrackMetadata({
        filePath: track.filePath,
        metadata: {
          title: metadata.title,
          artist: metadata.artist,
          album: metadata.album,
          year: metadata.year ?? null,
          trackNumber: metadata.trackNumber ?? null,
          genre: metadata.genre ?? null
        },
        coverArt: coverDataUrl
      });
      if (!fileSuccess) {
        throw new Error(error || 'Não foi possível gravar os metadados no arquivo físico.');
      }
    }

    const success = await updateTrackMetadata(trackId, metadata);
    return success;
  };

  if (isEditing) {
    return (
      <MetadataEditorModal
        type="track"
        item={track}
        isOpen={isEditing}
        onClose={() => {
          setIsEditing(false);
          onClose();
        }}
        onSave={async (metadata, coverDataUrl) => {
          const success = await handleSaveMetadata(metadata, coverDataUrl);
          if (success) {
            setIsEditing(false);
            onClose();
          }
          return success;
        }}
      />
    );
  }

  const submenu = showSubmenu && (
    <div className="add-playlist-submenu" ref={submenuRef}>
      {playlists.length === 0 ? (
        <div className="add-playlist-empty">Nenhuma playlist criada.</div>
      ) : playlists.map(playlist => {
        const added = playlist.trackIds.includes(trackId);
        return (
          <button
            key={playlist.id}
            className="add-playlist-item"
            onClick={() => handlePlaylistSelect(playlist.id, added)}
            title={added ? 'Já adicionada' : 'Adicionar a ' + playlist.name}
          >
            <Music size={14} className="icon" />
            <span className="name">{playlist.name}</span>
            {added && <span className="badge">Adicionada</span>}
          </button>
        );
      })}
    </div>
  );

  return createPortal(
    <dialog
      className="add-playlist-dropdown track-menu-dropdown"
      aria-label="Opções da música"
      ref={dialogRef}
      onClick={event => {
        event.stopPropagation();
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={event => {
        if (event.key === 'ArrowRight' && event.target === playlistButton.current) {
          event.preventDefault();
          setShowSubmenu(true);
        } else if (event.key === 'ArrowLeft' && showSubmenu) {
          event.preventDefault();
          setShowSubmenu(false);
          playlistButton.current?.focus();
        }
      }}
      onCancel={event => {
        event.preventDefault();
        if (showSubmenu) {
          setShowSubmenu(false);
          playlistButton.current?.focus();
        } else onClose();
      }}
    >
      <div className="track-menu-content">
        <div className="mobile-track-menu-header">
          <div className="mobile-track-menu-info">
            <h3 className="mobile-track-menu-title">{track.title}</h3>
            <p className="mobile-track-menu-artist">{track.artist}</p>
          </div>
        </div>

        <div className="track-menu-section">
          <button className="add-playlist-item" onClick={handleToggleFavorite} aria-pressed={!!track.isFavorite}>
            <Heart size={16} className={`icon ${track.isFavorite ? 'favorite-active' : ''}`} fill={track.isFavorite ? 'var(--spotify-green)' : 'none'} />
            <span className="name">{track.isFavorite ? 'Curtida' : 'Curtir'}</span>
          </button>

          <button className="add-playlist-item" onClick={() => {
            const radio = buildRadio(tracks, track);
            void playTrack(radio[0], radio);
            onClose();
          }}>
            <Radio size={16} className="icon" />
            <span className="name">Ir para a rádio da música</span>
          </button>

          <button className="add-playlist-item" onClick={handleViewArtist}>
            <User size={16} className="icon" />
            <span className="name">Ver artista</span>
          </button>

          {track.album && (
            <button className="add-playlist-item" onClick={() => {
              setView('album', { id: albumOf(tracks, track)?.key, name: track.album });
              onClose();
            }}>
              <Disc size={16} className="icon" />
              <span className="name">Ver álbum</span>
            </button>
          )}

          <button className="add-playlist-item" onClick={handleEditMetadata}>
            <Pencil size={16} className="icon" />
            <span className="name">Editar metadados</span>
          </button>

          <button className="add-playlist-item" onClick={handlePlayNext}>
            <PlaySquare size={16} className="icon" />
            <span className="name">Tocar a seguir</span>
          </button>

          <button className="add-playlist-item" onClick={handleAddToQueue}>
            <ListPlus size={16} className="icon" />
            <span className="name">Adicionar à fila</span>
          </button>

          <button
            className="add-playlist-item"
            ref={playlistButton}
            aria-expanded={showSubmenu}
            onClick={() => setShowSubmenu(open => !open)}
          >
            <ListPlus size={16} className="icon" />
            <span className="name">Adicionar à playlist</span>
            <ChevronRight size={16} className="icon submenu-chevron" />
          </button>
          {accordion && submenu}
          {onRemove && (
            <button className="add-playlist-item" onClick={() => {
              onRemove();
              onClose();
            }}>
              <Trash2 size={16} className="icon" />
              <span className="name">Remover desta playlist</span>
            </button>
          )}
          <button
            className="add-playlist-item"
            onClick={async () => {
              onClose();
              await deleteTrack(track.id);
            }}
            style={{ color: '#ff5b67' }}
          >
            <Trash2 size={16} className="icon" />
            <span className="name">Excluir música</span>
          </button>
        </div>

        <button className="mobile-track-menu-close-btn" onClick={onClose}>
          Fechar
        </button>
      </div>
      {!accordion && submenu}
    </dialog>,
    document.body
  );
}
