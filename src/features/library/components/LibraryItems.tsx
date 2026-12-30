import { useMemo, useState } from 'react';
import { Heart, MoreHorizontal, Pin, PinOff, Trash2 } from 'lucide-react';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import { Cover } from '../../../components/ui/Cover';
import { Sheet } from '../../../components/ui/Sheet';
import styles from '../styles/LibraryView.module.css';

export type FilterType = 'all' | 'playlist' | 'album' | 'artist';

interface LibraryItem {
  type: Exclude<FilterType, 'all'>;
  id: string;
  name: string;
  subtext: string;
  artist?: string;
  recent: number;
  coverArt?: string;
}

function pinKey(item: LibraryItem) {
  return item.type + ':' + item.id;
}

export function LibraryItems({ activeFilter, searchQuery, sort = 'name', sidebar = false }: {
  activeFilter: FilterType;
  searchQuery: string;
  sort?: string;
  sidebar?: boolean;
}) {
  const { tracks, playlists, currentView, viewParams, setView, deletePlaylist, showConfirm,
    libraryPreferences: preferences, updateLibraryPreferences, isLoading } = useMediaLibrary();
  const [menu, setMenu] = useState<LibraryItem | null>(null);
  const favorites = useMemo(() => tracks.filter(track => track.isFavorite).length, [tracks]);

  const allItems = useMemo(() => {
    const items: LibraryItem[] = [];
    const byId = new Map(tracks.map(track => [track.id, track]));
    const recent = (track: typeof tracks[number]) => track.lastPlayed || track.lastModified || 0;

    // 1. Playlists
    playlists.forEach(playlist => {
      let coverArt = playlist.coverUrl;
      let artist: string | undefined;
      let latest = 0;
      for (const id of playlist.trackIds) {
        const track = byId.get(id);
        if (!track) continue;
        coverArt ||= track.coverArt;
        artist ||= track.artist;
        latest = Math.max(latest, recent(track));
      }
      items.push({
        type: 'playlist',
        id: playlist.id,
        name: playlist.name,
        subtext: `Playlist • ${playlist.trackIds.length} ${playlist.trackIds.length === 1 ? 'música' : 'músicas'}`,
        coverArt,
        artist,
        recent: latest
      });
    });

    // Albums (group tracks)
    const albumMap = new Map<string, { name: string; artist: string; recent: number; coverArt?: string }>();
    tracks.forEach(track => {
      const key = track.album.toLowerCase();
      if (!albumMap.has(key)) {
        albumMap.set(key, {
          name: track.album,
          artist: track.artist,
          recent: recent(track),
          coverArt: track.coverArt
        });
      } else {
        const group = albumMap.get(key)!;
        group.coverArt ||= track.coverArt;
        group.recent = Math.max(group.recent, recent(track));
      }
    });
    albumMap.forEach((album, key) => {
      items.push({
        type: 'album',
        id: `album_${key}`,
        name: album.name,
        subtext: `Álbum • ${album.artist}`,
        artist: album.artist,
        recent: album.recent,
        coverArt: album.coverArt
      });
    });

    // Artists (group tracks)
    const artistMap = new Map<string, { name: string; recent: number; coverArt?: string }>();
    tracks.forEach(track => {
      const key = track.artist.toLowerCase();
      if (!artistMap.has(key)) {
        artistMap.set(key, {
          name: track.artist,
          recent: recent(track),
          coverArt: track.coverArt
        });
      } else {
        const group = artistMap.get(key)!;
        group.coverArt ||= track.coverArt;
        group.recent = Math.max(group.recent, recent(track));
      }
    });
    artistMap.forEach((artist, key) => {
      items.push({
        type: 'artist',
        id: `artist_${key}`,
        name: artist.name,
        subtext: 'Artista',
        artist: artist.name,
        recent: artist.recent,
        coverArt: artist.coverArt
      });
    });

    return items;
  }, [tracks, playlists]);

  // Filter items
  const filteredItems = useMemo(() => allItems.filter(item => {
    if (activeFilter !== 'all' && item.type !== activeFilter) {
      return false;
    }
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      return (
        item.name.toLowerCase().includes(q) ||
        item.subtext.toLowerCase().includes(q)
      );
    }
    return true;
  }).sort((a, b) => {
    const aPin = preferences.pins.indexOf(pinKey(a));
    const bPin = preferences.pins.indexOf(pinKey(b));
    if (aPin !== bPin) return aPin < 0 ? 1 : bPin < 0 ? -1 : aPin - bPin;
    if (sort === 'recent' && a.recent !== b.recent) return b.recent - a.recent;
    if (sort === 'artist') {
      const order = (a.artist || '').localeCompare(b.artist || '', 'pt-BR');
      if (order) return order;
    }
    return a.name.localeCompare(b.name, 'pt-BR');
  }), [allItems, activeFilter, searchQuery, sort, preferences]);

  const showLiked = activeFilter === 'all' && !searchQuery.trim();
  const grid = !sidebar && preferences.grid;
  const pinned = menu && preferences.pins.includes(pinKey(menu));
  const availablePins = preferences.pins.filter(key => allItems.some(item => pinKey(item) === key));
  const limitReached = !pinned && availablePins.length >= 6;

  return (
    <div className={`${styles.mobileLibraryList} ${grid ? styles.grid : ''} ${sidebar ? styles.sidebarList : ''}`}>
      {showLiked && (
        <button className={`${styles.mobileLibraryItem} ${styles.liked}`} onClick={() => setView('liked')}>
          <span className={styles.likedArt}><Heart fill="currentColor" size={22} /></span>
          <span className={styles.itemMeta}>
            <span className={styles.itemName}>Músicas curtidas</span>
            <span className={styles.itemSubtext}>{favorites} {favorites === 1 ? 'música' : 'músicas'}</span>
          </span>
        </button>
      )}
      {filteredItems.map(item => {
        const active = currentView === item.type && (item.type === 'playlist'
          ? viewParams.id === item.id : viewParams.name === item.name);
        return (
          <div key={pinKey(item)} className={`${styles.mobileLibraryItem} ${active ? styles.active : ''}`}>
            <button className={styles.itemLink} onClick={() => setView(item.type, { id: item.id, name: item.name })}>
              <Cover kind={item.type} src={item.coverArt} className={`${styles.libraryAvatar} ${item.type === "artist" ? styles.artist : ""}`} />
              <span className={styles.itemMeta}>
                <span className={styles.itemName} title={item.name}>{item.name}</span>
                <span className={styles.itemSubtext}>
                  {preferences.pins.includes(pinKey(item)) && <Pin size={14} fill="currentColor" aria-label="Fixado" />}
                  {item.subtext}
                </span>
              </span>
            </button>
            <button className={styles.more} aria-label={`Opções de ${item.name}`} onClick={() => setMenu(item)}>
              <MoreHorizontal size={20} />
            </button>
          </div>
        );
      })}
      {!filteredItems.length && (
        <div className={styles.libraryEmptyMessage}>
          {isLoading ? 'Carregando biblioteca…' : searchQuery ? 'Nenhum item encontrado.' :
            activeFilter === 'playlist' ? 'Crie sua primeira playlist com o botão +.' : 'Adicione músicas para preencher sua biblioteca.'}
          {!isLoading && !searchQuery && activeFilter !== 'playlist' && (
            <button onClick={() => setView('settings')}>Abrir configurações</button>
          )}
        </div>
      )}
      {menu && (
        <Sheet title={menu.name} onClose={() => setMenu(null)}>
          <button disabled={limitReached} onClick={() => {
            const key = pinKey(menu);
            updateLibraryPreferences(previous => ({
              ...previous,
              pins: pinned ? previous.pins.filter(id => id !== key) : [...availablePins, key].slice(0, 6)
            }));
            setMenu(null);
          }}>
            {pinned ? <PinOff size={18} /> : <Pin size={18} />}
            {pinned ? 'Desafixar' : 'Fixar na biblioteca'}
          </button>
          {limitReached && <p>Você já fixou 6 itens. Desafixe um para fixar outro.</p>}
          {menu.type === 'playlist' && (
            <button title="Excluir playlist" onClick={async () => {
              setMenu(null);
              if (await showConfirm('Excluir playlist', `Excluir a playlist “${menu.name}”?`)) {
                await deletePlaylist(menu.id);
              }
            }}><Trash2 size={18} /> Excluir playlist</button>
          )}
        </Sheet>
      )}
    </div>
  );
}
