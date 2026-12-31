import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Download, Loader2, RotateCw } from 'lucide-react';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import { downloadLabel, pluginChanged, useOnlineServices, type DownloadState, type NativeSong } from '../../../services/online';
import { filterDiscoveryResults } from '../../../utils/recommendations';
import { getYouTubeIdFromTrack, loadCachedLibrary } from '../../../utils/libraryEngine';
import { discover, type discoverDesktop } from '../discovery';
import { isElectron } from '../../../services/platformService';
import { Cover, HomeShelf } from './HomeShelf';
import styles from '../styles/HomeView.module.css';

const empty: Readonly<Record<string, DownloadState>> = {};
const noStates = () => empty;
const noSubscription = () => () => {};

export function DiscoveryShelf({ day, recommendations, onRefresh }: {
  day: string;
  recommendations?: Awaited<ReturnType<typeof discoverDesktop>>;
  onRefresh: () => Promise<void>;
}) {
  const { tracks, folders, setView, playTrack, checkPermissionsAndReload, showAlert, showConfirm, addTracksToDownloadQueue } = useMediaLibrary();
  const online = useOnlineServices();
  const searchable = !!online.search;
  const states = useSyncExternalStore(online.app?.subscribe ?? noSubscription, online.app?.getStates ?? noStates);
  const desktop = isElectron();
  const [nativeSongs, setNativeSongs] = useState<NativeSong[]>([]);
  const [connected, setConnected] = useState(navigator.onLine);
  const [refreshing, setRefreshing] = useState(false);
  const [downloading, setDownloading] = useState<Record<string, boolean>>({});
  const songs = desktop ? recommendations?.songs : nativeSongs;
  const results = useMemo(() => songs?.length
    ? filterDiscoveryResults(tracks, songs).slice(0, desktop ? 6 : 12)
    : [], [tracks, songs, desktop]);

  useEffect(() => {
    const update = () => setConnected(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  useEffect(() => {
    if (!connected || desktop) return;
    let active = true;
    discover(tracks, false).then(items => {
      if (active) setNativeSongs(items);
    }).catch(() => {
      if (active) setNativeSongs([]);
    });
    return () => { active = false; };
  }, [tracks, connected, day, desktop, searchable]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      if (desktop) await onRefresh();
      else setNativeSongs(await discover(tracks, true));
    } catch {
      setNativeSongs([]);
    } finally {
      setRefreshing(false);
    }
  };

  const download = async (song: NativeSong, playAfter: boolean) => {
    const { videoId, name } = song;
    const local = tracks.find(track => getYouTubeIdFromTrack(track) === videoId);
    if (local) {
      playTrack(local, [local]);
      return;
    }
    if (playAfter && !await showConfirm('Baixar e ouvir', `Quer baixar “${name}” e ouvir agora?`)) return;
    const request = {
      artist: song.artist?.name || 'Artista Desconhecido',
      album: song.album?.name || 'Singles',
      coverUrl: song.thumbnails?.at(-1)?.url || '',
      duration: song.duration || null,
    };
    setDownloading(previous => ({ ...previous, [videoId]: true }));
    try {
      if (online.app) {
        const outcome = await online.app.download({ videoId, name, ...request });
        if (!outcome.ok) return;
      } else {
        const downloadDir = folders[0];
        if (!downloadDir?.trim()) {
          showAlert('Pasta de biblioteca necessária', 'Adicione uma pasta da biblioteca em Configurações para baixar músicas.');
          return;
        }
        const response = await online.downloadToFolder!({ id: videoId, title: name, ...request, downloadDir });
        if (response?.status !== 'success') throw new Error();
        await checkPermissionsAndReload();
        if (playAfter) await new Promise(resolve => setTimeout(resolve, 1200));
      }
      if (playAfter) {
        const saved = (await loadCachedLibrary()).find(track => getYouTubeIdFromTrack(track) === videoId);
        if (saved) playTrack(saved, [saved]);
      }
    } catch (err) {
      // The plugin was swapped or updated: the song starts over in the queue.
      if (pluginChanged(err)) addTracksToDownloadQueue([{ videoId, name, ...request }], { requeue: true });
      else showAlert('Erro no download', 'Não foi possível baixar a música. Verifique sua conexão e tente novamente.');
    } finally {
      setDownloading(previous => ({ ...previous, [videoId]: false }));
    }
  };

  if (!connected || !searchable) return null;
  const playlists = recommendations?.playlists ?? [];
  const hasSongs = results.length > 0 && online.capabilities.download.single && (online.app || online.downloadToFolder);
  const update = (
    <button className={styles.shelfAction} disabled={refreshing} onClick={refresh}
      title="Atualizar recomendações" aria-label={desktop ? "Atualizar recomendações" : "Atualizar sugestões para descobrir"}>
      <RotateCw size={16} /> Atualizar
    </button>
  );
  return (
    <>
      {playlists.length > 0 && (
        <HomeShelf title="Playlists recomendadas para você"
          reason={recommendations?.genre || 'Hits do momento'} action={!hasSongs && update}>
          {playlists.map(playlist => {
            const artist = playlist.artist?.name || online.pluginName || '';
            const coverUrl = playlist.thumbnails?.at(-1)?.url || '';
            return (
              <button key={playlist.playlistId} className={styles.song}
                onClick={() => setView('playlist', {
                  id: playlist.playlistId, name: playlist.name, artist, coverUrl, source: 'online',
                })}>
                <Cover src={coverUrl} kind="playlist" />
                <strong>{playlist.name}</strong>
                <span>{artist}</span>
              </button>
            );
          })}
        </HomeShelf>
      )}
      {hasSongs && (
        <HomeShelf title="Para descobrir" action={update}
          reason={recommendations?.artist ? `Sugestões de ${recommendations.artist}.` : 'Sugestões de artistas que você ouve.'}>
          {results.map(song => {
            const state = states[song.videoId];
            const busy = downloading[song.videoId] || (state && state.status !== 'failed');
            return (
              <div key={song.videoId} className={styles.discovery}>
                <button className={styles.song} disabled={busy} onClick={() => void download(song, true)}
                  aria-label={`Baixar e ouvir ${song.name}`}>
                  <Cover src={song.thumbnails?.at(-1)?.url} />
                  <strong>{song.name}</strong>
                  <span>{song.artist?.name}</span>
                </button>
                <button className={styles.shelfAction} disabled={busy} onClick={() => void download(song, false)}
                  title="Baixar recomendação"
                  aria-label={`Baixar ${song.name}`}>
                  {busy ? <Loader2 className={styles.loadingSpinner} size={16} /> : <Download size={16} />}
                  {state ? downloadLabel(state) : busy ? 'Baixando' : 'Baixar'}
                </button>
              </div>
            );
          })}
        </HomeShelf>
      )}
      {desktop && !hasSongs && !playlists.length && online.search && update}
    </>
  );
}
