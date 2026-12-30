import { useMemo, useState } from 'react';
import { Check, Plus } from 'lucide-react';
import { Cover } from '../../../components/ui/Cover';
import { Sheet } from '../../../components/ui/Sheet';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import type { Track, Playlist } from '../../../shared/types';
import { playlistSuggestions } from '../../../utils/recommendations';
import { matchesTrack } from '../../search/localSearch';
import styles from '../styles/PlaylistView.module.css';

export function AddSongsSheet({ playlist, songs, onClose }: {
  playlist: Playlist;
  songs: Track[];
  onClose: () => void;
}) {
  const { tracks, addTrackToPlaylist, setView, notice } = useMediaLibrary();
  const [query, setQuery] = useState('');
  const [duplicate, setDuplicate] = useState<Track | null>(null);
  const suggestions = useMemo(() => playlistSuggestions(tracks, songs), [tracks, songs]);
  const existing = new Set(playlist.trackIds);
  const results = query.trim() ? tracks.filter(track => matchesTrack(track, query)) : suggestions;

  return (
    <Sheet title="Adicionar músicas" onClose={onClose}>
      {notice && (
        <div className={styles.sheetNotice} role="status">
          <span>{notice.message}</span>
          {notice.undo && <button onClick={notice.undo}>Desfazer</button>}
        </div>
      )}
      {duplicate ? (
        <>
          <p>“{duplicate.title}” já está na playlist. Adicionar mesmo assim?</p>
          <button onClick={() => {
            void addTrackToPlaylist(playlist.id, duplicate.id, true);
            setDuplicate(null);
          }}>Adicionar mesmo assim</button>
          <button onClick={() => setDuplicate(null)}>Cancelar</button>
        </>
      ) : (
        <>
          <input className={styles.playlistInput} placeholder="Buscar na biblioteca" value={query}
            onChange={event => setQuery(event.target.value)} />
          {!query.trim() && <p>Sugestões para esta playlist</p>}
          {results.map(track => (
            <button className={styles.addSong} key={track.id} aria-label={`Adicionar ${track.title}`}
              onClick={() => {
                if (existing.has(track.id)) setDuplicate(track);
                else void addTrackToPlaylist(playlist.id, track.id);
              }}>
              <Cover src={track.coverArt} className={styles.trackRowArt} />
              <span className={styles.trackRowDetails}>
                <span className={styles.trackRowTitle}>{track.title}</span>
                <span className={styles.trackRowArtist}>{track.artist}</span>
              </span>
              {existing.has(track.id) ? <Check size={20} color="var(--spotify-green)" /> : <Plus size={20} />}
            </button>
          ))}
          {!results.length && <p>{query.trim() ? 'Nenhuma música encontrada.' : 'Busque uma música para adicionar.'}</p>}
          {!tracks.length && <button onClick={() => { onClose(); setView('settings'); }}>Importar músicas</button>}
        </>
      )}
    </Sheet>
  );
}
