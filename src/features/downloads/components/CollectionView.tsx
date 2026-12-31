import { Cover } from '../../../components/ui/Cover';
import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Check, Download, Loader2, RotateCcw, X } from 'lucide-react';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import {
  downloadLabel,
  errorMessage,
  getOnlineServices,
  useOnlineServices,
  ONLINE_ERROR_MESSAGES,
  toFailure,
  type DownloadRequest,
  type DownloadState,
  type NativeCollectionPage,
  type NativeSong,
} from '../../../services/online';
import { getYouTubeIdFromTrack } from '../../../utils/libraryEngine';
import type { Track } from '../../../shared/types';
import { rememberSource, toSourceTracks } from '../../playlists/sourceTracks';
import { useAppDownloads } from './useAppDownloads';
import styles from '../styles/Downloads.module.css';

const PAGE_SIZE = 100;
const CONFIRM_ABOVE = 100;

const lastThumbnail = (item: { thumbnails: { url: string }[] }) => item.thumbnails.at(-1)?.url ?? '';

function loadFailure(error: unknown): string {
  const { code } = toFailure(error);
  if (code === 'UNAVAILABLE') {
    return 'Não foi possível abrir: a lista pode ser privada ou ter sido removida.';
  }
  if (code === 'INVALID_INPUT') {
    return 'Esta lista não pode ser baixada: ela pode não ter fim ou exigir uma conta.';
  }
  return ONLINE_ERROR_MESSAGES[code];
}

function toRequest(page: NativeCollectionPage, song: NativeSong): DownloadRequest {
  const album = page.type === 'ALBUM';
  return {
    videoId: song.videoId,
    name: song.name,
    artist: song.artist.name || page.artist.name || 'Artista Desconhecido',
    album: album ? page.name : song.album?.name || 'Singles',
    ...(album && { albumArtist: page.artist.name || song.artist.name }),
    coverUrl: album ? lastThumbnail(page) || lastThumbnail(song) : lastThumbnail(song) || lastThumbnail(page),
    duration: song.duration,
  };
}

const formatDuration = (seconds: number | null) => (seconds
  ? `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
  : '--:--');

interface RowProps {
  position: number;
  song: NativeSong;
  isLocal: boolean;
  isCurrent: boolean;
  state: DownloadState | undefined;
  onOpen: (song: NativeSong) => void;
  onDownload: (song: NativeSong) => void;
}

// Memoised: a long playlist must not redraw every row on each progress event.
const SongRow = React.memo(function SongRow({ position, song, isLocal, isCurrent, state, onOpen, onDownload }: RowProps) {
  const { app, capabilities } = useOnlineServices();
  const pending = !!state && state.status !== 'failed';
  const failed = !isLocal && state?.status === 'failed';
  return (
    <li className={styles.song} aria-label={song.name}>
      <button type="button" className={styles.songMain} onClick={() => onOpen(song)}>
        <span className={styles.position}>{position}</span>
        <span className={styles.details}>
          <span className={isCurrent ? styles.current : styles.title}>{song.name}</span>
          <span className={styles.sub}>{song.artist.name} · {formatDuration(song.duration)}</span>
          {pending && <span className={styles.progress} role="status">{downloadLabel(state)}</span>}
          {failed && <span className={styles.failed} role="alert">{ONLINE_ERROR_MESSAGES[state.error.code]}</span>}
        </span>
      </button>
      {pending && state.status !== 'saving' ? (
        <button type="button" className={styles.action} onClick={() => void app?.cancel(song.videoId)}
          title="Cancelar download" aria-label={`Cancelar download de ${song.name}`}>
          <X size={18} />
        </button>
      ) : pending ? (
        <span className={styles.action}><Loader2 size={16} className={styles.spin} /></span>
      ) : isLocal ? (
        <span className={styles.action} title="No aparelho" role="img" aria-label="No aparelho">
          <Check size={18} color="var(--spotify-green)" />
        </span>
      ) : !capabilities.download.single ? null : (
        <button type="button" className={styles.action} onClick={() => onDownload(song)}
          title={failed ? 'Tentar baixar novamente' : 'Baixar música'}
          aria-label={`${failed ? 'Tentar baixar novamente' : 'Baixar'} ${song.name}`}>
          {failed ? <RotateCcw size={18} color="#ff6b6b" /> : <Download size={18} />}
        </button>
      )}
    </li>
  );
});

/** An online album or playlist in the phone app: every track, one or all to download. */
export const CollectionView: React.FC = () => {
  const {
    viewParams, tracks, playlists, currentTrack, playTrack, togglePlay, goBack, showConfirm, showAlert,
  } = useMediaLibrary();
  const { app, states, collections } = useAppDownloads();
  const { getCollection, capabilities } = useOnlineServices();
  const playlistId = viewParams.id || '';
  const [page, setPage] = useState<NativeCollectionPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [shown, setShown] = useState(PAGE_SIZE);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    // The router remounts this for another list, so there is nothing to reset here.
    let current = true;
    const read = getOnlineServices().getCollection;
    (read ? read(playlistId) : Promise.reject({ code: 'NO_PLUGIN' })).then(
      result => { if (current) { setPage(result); setError(null); } },
      err => {
        console.error('Failed to open collection:', err);
        if (current) setError(loadFailure(err));
      },
    );
    return () => { current = false; };
  }, [playlistId, attempt, getCollection]);

  const library = useMemo(() => {
    const byVideo = new Map<string, Track>();
    for (const track of tracks) {
      const videoId = getYouTubeIdFromTrack(track);
      if (videoId) byVideo.set(videoId, track);
    }
    return byVideo;
  }, [tracks]);

  // Rows are memoised, so their handlers must not change; they read this instead.
  const latest = React.useRef({ library, page, states, currentTrack });
  React.useLayoutEffect(() => { latest.current = { library, page, states, currentTrack }; });

  const download = React.useCallback(async (song: NativeSong) => {
    const { page } = latest.current;
    if (page && getOnlineServices().capabilities.download.single) await app?.download(toRequest(page, song));
  }, [app]);

  const open = React.useCallback((song: NativeSong) => {
    const { library, page, states, currentTrack } = latest.current;
    const track = library.get(song.videoId);
    if (!track) {
      if (!states[song.videoId] || states[song.videoId].status === 'failed') void download(song);
    } else if (currentTrack?.id === track.id) {
      togglePlay();
    } else {
      playTrack(track, page!.tracks.flatMap(t => library.get(t.videoId) ?? []));
    }
  }, [download, playTrack, togglePlay]);

  const back = (
    <button type="button" className={styles.back} onClick={goBack}>
      <ArrowLeft size={18} />
      Voltar
    </button>
  );

  if (error) {
    return (
      <div>
        {back}
        <p className={styles.empty} role="alert">{error}</p>
        <button type="button" className={styles.secondary} onClick={() => { setError(null); setAttempt(n => n + 1); }}>Tentar novamente</button>
      </div>
    );
  }
  if (!page) {
    return (
      <div>
        {back}
        <p className={styles.empty} role="status">Carregando todas as músicas…</p>
      </div>
    );
  }

  const isAlbum = page.type === 'ALBUM';
  const present = page.tracks.filter(song => library.has(song.videoId)).length;
  const pending = page.tracks.filter(song => states[song.videoId] && states[song.videoId].status !== 'failed').length;
  const missing = page.tracks.filter(song => !library.has(song.videoId)
    && (!states[song.videoId] || states[song.videoId].status === 'failed'));
  const followed = collections.some(c => c.collectionId === page.playlistId);
  const saved = playlists.some(p => p.ytPlaylistId === page.playlistId);
  const cover = lastThumbnail(page);

  const action = missing.length > 0 ? `Baixar tudo (${missing.length})`
    : followed ? 'Baixando…'
    : pending > 0 ? 'Baixar tudo'
    : isAlbum || present === 0 ? 'Tudo no aparelho'
    : saved ? 'Atualizar playlist na biblioteca' : 'Adicionar playlist à biblioteca';

  const downloadAll = async () => {
    if (!app) return;
    if (missing.length > CONFIRM_ABOVE && !await showConfirm(
      'Baixar tudo',
      `Serão baixadas ${missing.length} músicas. Use o Wi-Fi e confira o espaço livre. Continuar?`,
    )) return;
    setStarting(true);
    if (!isAlbum) rememberSource(page.playlistId, toSourceTracks(page.tracks, cover));
    try {
      await app.downloadCollection(
        {
          collectionId: page.playlistId,
          type: page.type,
          name: page.name,
          artist: page.artist.name,
          coverUrl: cover,
          videoIds: page.tracks.map(song => song.videoId),
        },
        // Those already queued are included, so the native side keeps the collection.
        page.tracks
          .filter(song => !library.has(song.videoId) && states[song.videoId]?.status !== 'saving')
          .map(song => toRequest(page, song)),
      );
    } catch (err) {
      console.error('Failed to download collection:', err);
      void showAlert('Erro no Download', errorMessage(err));
    } finally {
      setStarting(false);
    }
  };

  return (
    <div>
      {back}
      <header className={styles.header}>
        <Cover src={cover} className={styles.headerCover} kind={isAlbum ? "album" : "playlist"} />
        <div className={styles.details}>
          <span className={styles.sub}>{isAlbum ? 'Álbum' : 'Playlist'} · {page.artist.name}</span>
          <h1 className={styles.headerTitle}>{page.name}</h1>
          <span className={styles.sub}>
            {page.tracks.length} {page.tracks.length === 1 ? 'música' : 'músicas'}
            {present > 0 && ` · ${present} já no aparelho`}
          </span>
        </div>
      </header>

      {capabilities.download.collection && (
        <button
          type="button"
          className={styles.primary}
          onClick={() => void downloadAll()}
          disabled={starting || (missing.length === 0 && (followed || (pending === 0 && (isAlbum || present === 0))))}
        >
          <Download size={18} />
          {action}
        </button>
      )}

      {!isAlbum && (
        <p className={styles.empty} role="note">
          Playlist criada por {page.artist.name || 'outra pessoa'}: pode ter músicas de vários artistas. Para baixar só o
          disco original, escolha o resultado em Álbuns.
        </p>
      )}
      {page.skipped > 0 && (
        <p className={styles.empty} role="note">
          {page.skipped} {page.skipped === 1 ? 'item ficou de fora' : 'itens ficaram de fora'} (removido, privado ou repetido).
        </p>
      )}
      {page.truncated && (
        <p className={styles.empty} role="note">A lista é grande demais: só as primeiras {page.tracks.length} músicas foram lidas.</p>
      )}

      {page.tracks.length === 0 ? (
        <p className={styles.empty}>Nenhuma música disponível nesta lista.</p>
      ) : (
        <ol className={styles.list}>
          {page.tracks.slice(0, shown).map((song, index) => (
            <SongRow
              key={song.videoId}
              position={index + 1}
              song={song}
              isLocal={library.has(song.videoId)}
              isCurrent={!!currentTrack && library.get(song.videoId)?.id === currentTrack.id}
              state={states[song.videoId]}
              onOpen={open}
              onDownload={download}
            />
          ))}
        </ol>
      )}
      {page.tracks.length > shown && (
        <button type="button" className={styles.secondary} onClick={() => setShown(n => n + PAGE_SIZE)}>
          Mostrar mais ({page.tracks.length - shown})
        </button>
      )}
    </div>
  );
};
