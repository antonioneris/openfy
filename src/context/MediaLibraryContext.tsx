import { switchLibrary } from '../utils/switchLibrary';
import { removeAddition, type Additions } from '../features/playlists/playlistOrder';
import { useListeningHistory } from '../features/home/useListeningHistory';
import { useToast } from '../features/ui/useToast';
import { useNativePlayer } from '../features/playback/useNativePlayer';
import { hasNativePlugin } from '../services/online/android';
import { useSleepTimer } from '../features/playback/useSleepTimer';
import { useQueueOrder } from '../features/queue/useQueueOrder';
import { useAppSetting } from '../hooks/useAppSetting';
import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Track, Playlist, ActiveView, ViewParams, QueuedDownload } from '../shared/types';
import { 
  loadCachedLibrary, 
  loadCachedFolders,
  saveLibraryToCache,
  saveLibraryAndPlaylists, 
  scanDirectoryHandle, 
  saveDirectoryHandle, 
  getSavedDirectoryHandles,
  removeDirectoryHandle,
  scanFileList,
  loadCachedPlaylists,
  savePlaylistsToCache,
  incrementPlayCount,
  toggleFavorite,
  extractEmbeddedLyrics,
  blobToDataURL,
  createScanCancelledError,
  isScanCancelledError,
  withOperationTimeout,
  isFolderManifestUnchanged,
  getYouTubeIdFromTrack,
  isTrackInFolder,
  removeTrackOfflineBlob,
  loadTrackOfflineBlob,
  LOOSE_IMPORT_FOLDER,
  getAppSetting,
  saveAppSetting
} from '../utils/libraryEngine';
import { getOnlineServices, useOnlineServices, toFailure, errorMessage, ONLINE_ERROR_MESSAGES } from '../services/online';
import { adoptSongs, libraryIndex } from '../features/playlists/sourceTracks';
import type { SourceTrack } from '../shared/types';
import { useAndroidLibrary } from '../services/online/useAndroidLibrary';
import { useCarLibrary } from '../services/online/useCarLibrary';
import { useMediaControls } from '../services/online/useMediaControls';
import { parseLRC, untimedLyrics } from '../utils/lrcParser';
import { canImportFolder, pickMusicFolder, releaseMusicFolder } from '../utils/folderImport';
import { importLooseFiles, mergeImportedTracks, type LooseSource } from '../utils/looseImport';
import { Capacitor } from '@capacitor/core';
import { pickAudioFiles } from '../utils/pickAudioFiles';
import type { LyricLine } from '../utils/lrcParser';
import * as mm from 'music-metadata-browser';
import { isIos, isPhone } from '../services/platformService';

import { useNavigation } from '../features/navigation/context/NavigationContext';
import { useUI } from '../features/ui/context/UIContext';
import { useSearch } from '../features/search/context/SearchContext';
import { useDownload } from '../features/downloads/context/DownloadContext';
import { useLibrary } from '../features/library/context/LibraryContext';
import type { LibraryStatus } from '../features/library/context/LibraryContext';
import { usePlaylist } from '../features/playlists/context/PlaylistContext';
import { useQueue } from '../features/queue/context/QueueContext';
import { usePlayback } from '../features/playback/context/PlaybackContext';

import { updateTrackMetadataInSQLite, updatePlaylistMetadataInSQLite } from '../utils/sqliteDatabase';
import { recordFirstAudioMetric, recordPerformanceMetric } from '../services/performanceMetrics';
import { getUpNext } from '../utils/recommendations';

export const EQUALIZER_BANDS = [60, 170, 310, 600, 1000, 3000, 6000, 12000];
export const EQUALIZER_PRESETS: Record<string, { label: string; gains: number[] }> = {
  flat: { label: 'Flat', gains: [0, 0, 0, 0, 0, 0, 0, 0] },
  bass: { label: 'Reforço de graves', gains: [6, 5, 4, 2, 0, 0, 1, 2] },
  rock: { label: 'Rock', gains: [4, 3, 1, -1, -2, 2, 4, 5] },
  pop: { label: 'Pop', gains: [-1, 2, 4, 3, 1, -1, -2, -2] },
  jazz: { label: 'Jazz', gains: [3, 2, 0, 2, -2, -2, 1, 3] },
  classical: { label: 'Clássica', gains: [4, 3, 2, 1, -1, -2, 2, 4] },
  vocal: { label: 'Voz', gains: [-2, -1, 1, 4, 5, 3, 0, -2] },
};

const DEFAULT_EQUALIZER_GAINS = EQUALIZER_PRESETS.flat.gains;

function normalizeEqualizerGains(value: unknown): number[] {
  if (!Array.isArray(value) || value.length !== EQUALIZER_BANDS.length) return [...DEFAULT_EQUALIZER_GAINS];
  return value.map(gain => Math.max(-12, Math.min(12, Number(gain) || 0)));
}

interface LibraryPreferences {
  pins: string[];
  grid: boolean;
}

interface MediaLibraryContextType {
  libraryPreferences: LibraryPreferences;
  updateLibraryPreferences: (change: (previous: LibraryPreferences) => LibraryPreferences) => void;
  tracks: Track[];
  folders: string[];
  playlists: Playlist[];
  currentTrack: Track | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  queue: Track[];
  queueIndex: number;
  isShuffle: boolean;
  repeatMode: 'none' | 'all' | 'one';
  autoplay: boolean;
  toggleAutoplay: () => void;
  currentView: ActiveView;
  viewParams: ViewParams;
  lyrics: LyricLine[];
  isLoading: boolean;
  libraryStatus: LibraryStatus;
  
  // Controls
  listeningHistory: ReturnType<typeof useListeningHistory>['history'];
  sleep: ReturnType<typeof useSleepTimer>;
  /** Null where there is no native player. */
  guitar: ReturnType<typeof useNativePlayer>['guitar'] | null;
  playTrack: (track: Track, newQueue?: Track[], preserveQueue?: boolean, position?: number) => Promise<void>;
  togglePlay: () => void;
  playNext: () => void;
  playPrev: () => void;
  seek: (seconds: number) => void;
  changeVolume: (vol: number) => void;
  equalizerPreset: string;
  equalizerGains: number[];
  setEqualizerPreset: (preset: string) => Promise<void>;
  setEqualizerGain: (bandIndex: number, gain: number) => Promise<void>;
  toggleShuffle: () => void;
  toggleRepeatMode: () => void;
  setView: (view: ActiveView, params?: ViewParams) => void;
  goBack: () => void;
  triggerNativeAirPlay: () => void;
  
  // Library Actions
  /** Adds a folder, or with replace, makes it the only one. */
  scanLocalFolder: (replace?: boolean) => Promise<void>;
  /** Library folders that no longer exist on this computer. */
  missingFolders: string[];
  /** Android: pick individual audio files. */
  pickSongs: () => void;
  importLocalFiles: (files: FileList | File[], shouldSaveOffline?: boolean) => Promise<void>;
  deleteFolder: (folderName: string) => Promise<void>;
  checkPermissionsAndReload: () => Promise<void>;
  reauthorizeLibraryFolder: (folder?: string) => Promise<boolean>;
  cancelLibraryScan: () => void;
  setTracks: React.Dispatch<React.SetStateAction<Track[]>>;

  // Playlist Actions
  createPlaylist: (name: string, trackIds?: string[], ytPlaylistId?: string, coverUrl?: string, sourceTracks?: SourceTrack[]) => Promise<string>;
  /** Saves the songs of the online list a playlist came from. */
  updatePlaylistSource: (playlistId: string, sourceTracks: SourceTrack[]) => Promise<void>;
  deletePlaylist: (playlistId: string) => Promise<void>;
  notice: ReturnType<typeof useToast>['notice'];
  playlistAdditions: Additions;
  addTrackToPlaylist: (playlistId: string, trackId: string, allowDuplicate?: boolean) => Promise<void>;
  updatePlaylistTrackIds: (playlistId: string, trackIds: string[]) => Promise<void>;
  removeTrackFromPlaylist: (playlistId: string, trackId: string, index?: number) => Promise<void>;
  toggleTrackFavorite: (trackId: string) => Promise<void>;
  deleteTrack: (trackId: string) => Promise<void>;
  deleteAlbum: (albumTracks: Track[]) => Promise<void>;
  updateTrackMetadata: (trackId: string, metadata: Partial<Track>) => Promise<boolean>;
  updatePlaylistMetadata: (playlistId: string, metadata: Partial<Playlist>) => Promise<boolean>;

  // Queue Actions
  addToQueue: (track: Track) => void;
  addToQueueNext: (track: Track) => void;
  removeFromQueue: (index: number) => void;
  clearQueue: () => void;
  reorderQueue: (fromIndex: number, toIndex: number) => void;

  // Custom Modal dialogs
  showAlert: (title: string, message: string) => Promise<void>;
  showConfirm: (title: string, message: string) => Promise<boolean>;
  showPrompt: (title: string, message: string, defaultValue?: string) => Promise<string | null>;
  isCasting: boolean;
  setIsCasting: (casting: boolean) => void;

  // Batch Downloads Actions/State
  downloadQueue: QueuedDownload[];
  addTracksToDownloadQueue: (tracksToAdd: {
    videoId: string;
    name: string;
    artist: string;
    album: string;
    coverUrl: string;
    duration: number | null;
    genre?: string;
    year?: number | null;
  }[], options?: { requeue?: boolean }) => void;
  clearDownloadQueue: () => void;

  // Persistent search states
  ytSearchQuery: string;
  setYtSearchQuery: React.Dispatch<React.SetStateAction<string>>;
  ytSearchMode: 'local' | 'online';
  setYtSearchMode: React.Dispatch<React.SetStateAction<'local' | 'online'>>;
  ytSearchResults: any | null;
  setYtSearchResults: React.Dispatch<React.SetStateAction<any | null>>;
  ytSearchCategory: string;
  setYtSearchCategory: React.Dispatch<React.SetStateAction<string>>;
  isMiniPlayer: boolean;
  enterMiniPlayer: () => void;
  exitMiniPlayer: () => void;
}


const MediaLibraryContext = createContext<MediaLibraryContextType | undefined>(undefined);
const AUDIO_FILE_EXTENSION = /\.(mp3|m4a|flac|ogg|wav|aac)$/i;

function getAudioMimeType(filePath: string): string {
  const extension = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();
  return ({
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.flac': 'audio/flac',
    '.ogg': 'audio/ogg',
    '.wav': 'audio/wav',
    '.aac': 'audio/aac',
  } as Record<string, string>)[extension] || 'application/octet-stream';
}

export const useMediaLibrary = () => {
  const context = useContext(MediaLibraryContext);
  if (!context) {
    throw new Error('useMediaLibrary deve ser usado dentro de um MediaLibraryProvider');
  }
  return context;
};

/** Electron only forwards the message of a file system error. */
const isFolderMissing = (error: unknown) => /FOLDER_NOT_FOUND|ENOENT/.test(String(error));

export const MediaLibraryProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { currentView, viewParams, setView, goBack } = useNavigation();
  const { 
    isMiniPlayer, enterMiniPlayer, exitMiniPlayer, 
    isCasting, setIsCasting, 
    modalConfig, setModalConfig, 
    promptInputValue, setPromptInputValue, 
    lyrics, setLyrics, 
    showAlert, showConfirm, showPrompt 
  } = useUI();
  const { 
    ytSearchQuery, setYtSearchQuery, 
    ytSearchMode, setYtSearchMode, 
    ytSearchResults, setYtSearchResults, 
    ytSearchCategory, setYtSearchCategory 
  } = useSearch();
  const { downloadQueue, setDownloadQueue } = useDownload();
  const { tracks, setTracks, tracksRef, folders, setFolders, isLoading, setIsLoading, libraryStatus, setLibraryStatus } = useLibrary();
  const [playlistAdditions, updateAdditions] = useAppSetting<Additions>('playlist.additions', {});
  const [libraryPreferences, updateLibraryPreferences] = useAppSetting<LibraryPreferences>(
    'library.preferences', { pins: [], grid: false }
  );
  const { playlists, setPlaylists: setPlaylistState } = usePlaylist();
  // Always current, like tracksRef: downloads update playlists between renders.
  const playlistsRef = useRef(playlists);
  const setPlaylists = (next: Playlist[]) => {
    playlistsRef.current = next;
    setPlaylistState(next);
  };
  const webQueue = useQueue();
  const webPlayback = usePlayback();
  const { setQueue, setQueueIndex, setRepeatMode } = webQueue;
  const { setCurrentTrack, setIsPlaying, setCurrentTime, setDuration, volume, setVolume } = webPlayback;
  const native = isPhone() && !window.electronAPI?.isElectron && hasNativePlugin();
  const [equalizerPreset, setEqualizerPresetState] = useState('flat');
  const [autoplay, setAutoplay] = useState(true);
  const recentTracksRef = useRef<Track[]>([]);
  const [equalizerGains, setEqualizerGains] = useState<number[]>(DEFAULT_EQUALIZER_GAINS);

  // Like tracksRef, always current: downloads finish while other work is running.
  const foldersRef = useRef(folders);
  useEffect(() => {
    foldersRef.current = folders;
  }, [folders]);

  const commitLibrary = (nextTracks: Track[], nextFolders: string[]) => {
    tracksRef.current = nextTracks;
    foldersRef.current = nextFolders;
    setTracks(nextTracks);
    setFolders(nextFolders);
  };

  // Songs downloaded into app storage (Android) enter the library here, so they
  // are saved even if the search screen is gone by then. Never before the saved
  // library is loaded: saving then would replace it with the download alone.
  const [isLibraryLoaded, setIsLibraryLoaded] = useState(false);
  const libraryLoadRef = useRef<Promise<[Track[], string[], Playlist[]]> | null>(null);
  const library = {
    getTracks: () => tracksRef.current,
    getFolders: () => foldersRef.current,
    getPlaylists: () => playlistsRef.current,
    commit: commitLibrary,
    commitPlaylists: setPlaylists,
    save: saveLibraryAndPlaylists,
  };
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const listening = useListeningHistory();
  const webSleep = useSleepTimer(audioRef, volume);
  const { toast, notify, notice } = useToast();
  const android = useNativePlayer({
    enabled: native, loaded: isLibraryLoaded, tracks, autoplay, getTracks: library.getTracks,
    updateCopy: (id, copy) => {
      const next = tracksRef.current.map(track => track.id === id ? { ...track, ...copy, fileBlob: undefined } : track);
      commitLibrary(next, foldersRef.current);
    },
    updateListening: ({ history, stats }) => {
      listening.restore(history);
      if (stats.size) commitLibrary(tracksRef.current.map(track => stats.has(track.id)
        ? { ...track, ...stats.get(track.id) } : track), foldersRef.current);
    },
    noSpace: () => { void showAlert('Sem espaço', errorMessage({ code: 'NO_SPACE' })); },
    missing: track => { void showAlert('Áudio não encontrado', `O áudio de "${track.title}" não está salvo neste dispositivo. Importe o arquivo novamente.`); },
    refused: error => { void showAlert('Erro de Reprodução', errorMessage(error)); },
    error: (track, error) => {
      if (error.code === 'NOT_FOUND' && track.videoId) void offerDownloadAgain(track, playRequestRef.current);
      else if (error.code === 'NOT_FOUND') void showAlert('Áudio não encontrado', `O áudio de "${track.title}" não está salvo neste dispositivo. Importe o arquivo novamente.`);
      else void showAlert('Erro de Reprodução', track.videoId
        ? 'Não foi possível tocar o áudio baixado. Exclua a música e baixe novamente.'
        : 'Não foi possível ler o arquivo de áudio. Importe o arquivo novamente.');
    },
  });
  const { queue, queueIndex, isShuffle, repeatMode } = native ? android : webQueue;
  const { currentTrack, isPlaying, currentTime, duration } = native ? android : webPlayback;
  const sleep = native ? android.sleep : webSleep;
  const chooseFolder = useRef<() => Promise<void>>(async () => undefined);
  const androidLibrary = useAndroidLibrary(
    isLibraryLoaded, tracks, playlists, currentTrack, library, showConfirm, () => chooseFolder.current(),
  );
  useCarLibrary(native && isLibraryLoaded, tracks, playlists, autoplay, library);

  const deleteAppAudio = async (removed: Track[], updateQueue = true) => {
    const app = getOnlineServices().app;
    if (!app) return;
    if (native && updateQueue) await android.player.removeTracks(new Set(removed.map(track => track.id)));
    for (const track of removed) {
      if (!track.audioFile || tracksRef.current.some(t => t.audioFile === track.audioFile)) continue;
      await app.deleteAudioFile(track.audioFile)
        .catch(err => console.error(`Erro ao apagar o áudio de ${track.title}:`, err));
    }
  };

  const isScanningRef = useRef(false);
  const pendingFolderSelectionRef = useRef(false);
  const pendingReplaceRef = useRef(false);
  const [missingFolders, setMissingState] = useState<string[]>([]);
  const missingFoldersRef = useRef(missingFolders);
  const setMissingFolders = (next: string[]) => {
    missingFoldersRef.current = next;
    setMissingState(next);
  };
  const activeScanRef = useRef<{ cancelled: boolean; id?: string } | null>(null);

  const cancelLibraryScan = () => {
    if (!activeScanRef.current) return;
    activeScanRef.current.cancelled = true;
    if (activeScanRef.current.id && window.electronAPI?.cancelDirectoryScan) {
      void window.electronAPI.cancelDirectoryScan(activeScanRef.current.id);
    }
    pendingFolderSelectionRef.current = false;
    setLibraryStatus({ phase: 'idle' });
  };

  useEffect(() => {
    if (!window.electronAPI?.onDirectoryScanProgress) return;
    return window.electronAPI.onDirectoryScanProgress(({ scanId, discovered }) => {
      if (activeScanRef.current?.id !== scanId || activeScanRef.current.cancelled) return;
      setLibraryStatus(previous => {
        if (previous.phase !== 'refreshing' && previous.phase !== 'scanning') return previous;
        return { ...previous, processed: discovered, total: undefined };
      });
    });
  }, [setLibraryStatus]);

  // Sync casting state with local audio mute
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.muted = isCasting;
    }
  }, [isCasting]);

  const queueOrder = useQueueOrder();
  const currentObjectUrlRef = useRef<string | null>(null);
  const playRequestRef = useRef(0);
  const audioContextRef = useRef<AudioContext | null>(null);
  const equalizerFiltersRef = useRef<BiquadFilterNode[]>([]);

  useEffect(() => {
    const context = audioContextRef.current;
    equalizerFiltersRef.current.forEach((filter, index) => {
      filter.gain.setTargetAtTime(equalizerGains[index] || 0, context?.currentTime || 0, 0.015);
    });
  }, [equalizerGains]);

  // State Refs to prevent stale closures and React lifecycle updates from recreating Audio
  const playbackStateRef = useRef({
    queue,
    queueIndex,
    repeatMode,
    isShuffle,
    tracks
  });

  useLayoutEffect(() => {
    playbackStateRef.current = {
      queue,
      queueIndex,
      repeatMode,
      isShuffle,
      tracks
    };
  });

  const currentTrackRef = useRef(currentTrack);
  const playTimeIncrementedRef = useRef(false);

  useLayoutEffect(() => {
    const previous = currentTrackRef.current;
    if (previous && previous.id !== currentTrack?.id) {
      const recent = recentTracksRef.current.filter(track => track.id !== previous.id);
      recentTracksRef.current = [...recent.slice(-9), previous];
    }
    currentTrackRef.current = currentTrack;
    playTimeIncrementedRef.current = false;
  }, [currentTrack]);

  // Initialize Audio ONCE on mount
  useEffect(() => {
    if (native) return;
    const audio = new Audio();
    audio.volume = volume;
    audioRef.current = audio;

    try {
      const context = new AudioContext();
      const source = context.createMediaElementSource(audio);
      const filters = EQUALIZER_BANDS.map(frequency => {
        const filter = context.createBiquadFilter();
        filter.type = 'peaking';
        filter.frequency.value = frequency;
        filter.Q.value = 1;
        filter.gain.value = 0;
        return filter;
      });
      source.connect(filters[0]);
      filters.forEach((filter, index) => {
        if (index > 0) filters[index - 1].connect(filter);
      });
      filters[filters.length - 1].connect(context.destination);
      audioContextRef.current = context;
      equalizerFiltersRef.current = filters;
    } catch (err) {
      console.warn('Equalizador não está disponível neste ambiente:', err);
    }

    const onPlay = () => {
      void audioContextRef.current?.resume().catch(() => undefined);
      setIsPlaying(true);
    };
    const onPause = () => {
      listening.flush();
      setIsPlaying(false);
    };
    window.addEventListener('pagehide', listening.flush);
    const onTimeUpdate = () => {
      setCurrentTime(audio.currentTime);
      const track = currentTrackRef.current;
      if (!track) return;
      const counted = audio.currentTime >= 10 && !playTimeIncrementedRef.current;
      listening.sample(audio, track.id, counted);
      if (counted) {
        playTimeIncrementedRef.current = true;
        incrementPlayCount(track.id).then(stats => {
          if (stats) {
            setTracks(prevTracks => prevTracks.map(t => {
              if (t.id === track.id) {
                return { ...t, playCount: stats.playCount, lastPlayed: stats.lastPlayed };
              }
              return t;
            }));
          }
        }).catch(err => {
          console.warn('Failed to increment play count in state:', err);
        });
      }
    };
    const onSeek = () => listening.seek(audio.currentTime);
    const onDurationChange = () => setDuration(audio.duration || 0);

    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('durationchange', onDurationChange);
    audio.addEventListener('seeking', onSeek);

    return () => {
      window.removeEventListener('pagehide', listening.flush);
      listening.flush();
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('durationchange', onDurationChange);
      audio.removeEventListener('seeking', onSeek);
      audio.pause();
      void audioContextRef.current?.close();
      audioContextRef.current = null;
      equalizerFiltersRef.current = [];
      if (currentObjectUrlRef.current) {
        URL.revokeObjectURL(currentObjectUrlRef.current);
      }
    };
  }, []); // Empty dependency array

  // Load Library from cache on start
  useEffect(() => {
    async function init() {
      setLibraryStatus({ phase: 'initializing' });
      try {
        // Shared by the two runs of StrictMode, so neither can bring back an older library.
        libraryLoadRef.current ??= Promise.all([loadCachedLibrary(), loadCachedFolders(), loadCachedPlaylists()]);
        const [cachedTracks, cachedFolders, cachedPlaylists] = await libraryLoadRef.current;
        setAutoplay(await getAppSetting('player.autoplay', true));
        tracksRef.current = cachedTracks;
        foldersRef.current = cachedFolders;
        setTracks(cachedTracks);
        setFolders(cachedFolders);
        setPlaylists(cachedPlaylists);
        setIsLibraryLoaded(true);

        // The iPhone's own buttons set the volume; half of it would only sound weak.
        const savedVolume = await getAppSetting('player.volume', isIos() ? 1 : 0.5);
        const safeVolume = Math.max(0, Math.min(1, Number.isFinite(savedVolume) ? savedVolume : 0.5));
        setVolume(safeVolume);
        if (audioRef.current) audioRef.current.volume = safeVolume;

        const savedEqualizer = await getAppSetting('player.equalizer', {
          preset: 'flat',
          gains: DEFAULT_EQUALIZER_GAINS,
        });
        const preset = typeof savedEqualizer?.preset === 'string' && EQUALIZER_PRESETS[savedEqualizer.preset]
          ? savedEqualizer.preset
          : 'flat';
        setEqualizerPresetState(preset);
        const gains = normalizeEqualizerGains(savedEqualizer?.gains);
        setEqualizerGains(gains);
        if (native) void android.player.options({ volume: safeVolume, equalizer: gains });

        // Paint the cached library first. Validation runs on the next task so a
        // large folder can never delay time-to-first-content on subsequent opens.
        if (cachedTracks.length > 0) {
          setLibraryStatus({ phase: 'idle' });
          setTimeout(() => { void checkPermissionsAndReload(cachedTracks); }, 0);
        } else {
          await checkPermissionsAndReload(cachedTracks);
        }
      } catch (err) {
        console.error('Erro ao inicializar biblioteca:', err);
        setLibraryStatus({ phase: 'error', message: 'Não foi possível carregar a biblioteca.' });
      } finally {
        setLibraryStatus(previous => previous.phase === 'permission-required' || previous.phase === 'error'
          ? previous
          : { phase: 'idle' });
      }
    }
    init();
  }, []);

  const skipRef = useRef({ playNext, playPrev });
  useLayoutEffect(() => {
    skipRef.current = { playNext, playPrev };
  });

  // Update Media Session Metadata when current song changes
  useEffect(() => {
    if (native && !currentTrack) setLyrics([]);
    if ((native || audioRef.current) && currentTrack) {
      if (!native && 'mediaSession' in navigator) {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: currentTrack.title,
          artist: currentTrack.artist,
          album: currentTrack.album,
          artwork: currentTrack.coverArt ? [{ src: currentTrack.coverArt }] : []
        });
      }

      // Parse lyrics
      if (currentTrack.lrcContent) {
        const lines = parseLRC(currentTrack.lrcContent);
        // A download may only come with plain text.
        setLyrics(lines.length > 0 || !(native ? currentTrack.videoId : currentTrack.audioFile) ? lines : untimedLyrics(currentTrack.lrcContent));
      } else {
        setLyrics([]);
      }
    }
  }, [currentTrack]);

  // Synchronize playback state with Cast Server in Electron (Server-Sent Events)
  const lastSyncTimeRef = useRef<number>(0);
  const lastSyncStateRef = useRef<{ trackId: string | null; isPlaying: boolean }>({ trackId: null, isPlaying: false });

  useEffect(() => {
    if (!window.electronAPI?.isElectron || !window.electronAPI.updatePlaybackState) return;

    const trackId = currentTrack?.id || null;
    const timeDiff = Math.abs(currentTime - lastSyncTimeRef.current);
    const stateChanged = lastSyncStateRef.current.trackId !== trackId || lastSyncStateRef.current.isPlaying !== isPlaying;

    // Throttle: only update if track or play/pause state changed, or if time drifted/seeked by > 1.5 seconds
    if (stateChanged || timeDiff > 1.5) {
      lastSyncTimeRef.current = currentTime;
      lastSyncStateRef.current = { trackId, isPlaying };

      if (!currentTrack) {
        window.electronAPI.updatePlaybackState({
          title: '',
          artist: '',
          album: '',
          duration: 0,
          currentTime: 0,
          isPlaying: false,
          lyrics: [],
          coverArt: '',
          filePath: '',
          hasPrev: false,
          hasNext: false,
          prevTrack: null,
          nextTrack: null
        }).catch(console.error);
      } else {
        const prevTrack = queueIndex > 0 ? queue[queueIndex - 1] : null;
        const nextTrack = queueIndex >= 0 && queueIndex < queue.length - 1 ? queue[queueIndex + 1] : null;

        window.electronAPI.updatePlaybackState({
          title: currentTrack.title,
          artist: currentTrack.artist,
          album: currentTrack.album,
          duration: duration || 0,
          currentTime: currentTime || 0,
          isPlaying: isPlaying,
          lyrics: lyrics.map(l => ({ time: l.time, text: l.text })),
          coverArt: currentTrack.coverArt || '',
          filePath: currentTrack.filePath || '',
          hasPrev: !!prevTrack,
          hasNext: !!nextTrack,
          prevTrack: prevTrack ? {
            title: prevTrack.title,
            artist: prevTrack.artist,
            album: prevTrack.album,
            coverArt: prevTrack.coverArt || '',
            filePath: prevTrack.filePath || ''
          } : null,
          nextTrack: nextTrack ? {
            title: nextTrack.title,
            artist: nextTrack.artist,
            album: nextTrack.album,
            coverArt: nextTrack.coverArt || '',
            filePath: nextTrack.filePath || ''
          } : null
        }).catch(console.error);
      }
    }
  }, [currentTrack, isPlaying, lyrics, currentTime, duration, queue, queueIndex]);

  // Verify permission and reload folder contents
  const checkPermissionsAndReload = async (seedTracks: Track[] = tracksRef.current) => {
    if (isScanningRef.current) {
      console.log('[MediaLibraryContext] Scan already in progress, skipping checkPermissionsAndReload.');
      return;
    }
    isScanningRef.current = true;
    const scanStartedAt = performance.now();
    const scan = { cancelled: false, id: `library-refresh-${Date.now()}-${Math.random().toString(36).slice(2)}` };
    activeScanRef.current = scan;

    if (window.electronAPI?.isElectron) {
      try {
        const cachedFolders = await loadCachedFolders();
        // Up to v1.3.0, removing a folder left its songs behind.
        let updatedTracks = seedTracks.filter(track => cachedFolders.some(folder => isTrackInFolder(track.filePath, folder)));
        let libraryChanged = updatedTracks.length !== seedTracks.length;
        if (cachedFolders.length === 0 && !libraryChanged) {
          setLibraryStatus({ phase: 'idle' });
          return;
        }

        setLibraryStatus({ phase: 'refreshing' });
        let permissionRequiredFolder = '';
        const missing: string[] = [];

        for (const folderPath of cachedFolders) {
          setLibraryStatus({ phase: 'refreshing', folder: folderPath });
          try {
            const files = await window.electronAPI.readDirectory(folderPath, scan.id);
            const cachedFolderTracks = updatedTracks.filter(track => isTrackInFolder(track.filePath, folderPath));
            const folderIsUnchanged = isFolderManifestUnchanged(files, cachedFolderTracks);

            if (folderIsUnchanged) {
              continue;
            }

            libraryChanged = true;
            const scannedTracks: Track[] = [];

            for (let fileIndex = 0; fileIndex < files.length; fileIndex++) {
              if (scan.cancelled) throw createScanCancelledError();
              const file = files[fileIndex];
              setLibraryStatus({ phase: 'refreshing', folder: folderPath, processed: fileIndex, total: files.length });
              const existing = updatedTracks.find(t => t.filePath === file.filePath);
              if (existing && existing.lastModified === file.lastModified) {
                scannedTracks.push(existing);
                setLibraryStatus({ phase: 'refreshing', folder: folderPath, processed: fileIndex + 1, total: files.length });
                continue;
              }

              // Load file metadata
              try {
                const buffer = await withOperationTimeout(window.electronAPI.readFile(file.filePath), 10000, 'FILE_READ_TIMEOUT');
                const blob = new Blob([buffer]);
                const metadata = await withOperationTimeout(mm.parseBlob(blob), 10000, 'METADATA_TIMEOUT');

                let coverArt: string | undefined;
                if (metadata.common.picture && metadata.common.picture.length > 0) {
                  const pic = metadata.common.picture[0];
                  const picBlob = new Blob([new Uint8Array(pic.data)], { type: pic.format });
                  coverArt = await blobToDataURL(picBlob);
                }

                const embeddedLyrics = extractEmbeddedLyrics(metadata);
                let lrcContent = embeddedLyrics;
                if (file.hasLrc) {
                  const ext = file.filePath.substring(file.filePath.lastIndexOf('.'));
                  const lrcPath = file.filePath.substring(0, file.filePath.length - ext.length) + '.lrc';
                  const text = await withOperationTimeout(window.electronAPI.readTextFile(lrcPath), 5000, 'LYRICS_READ_TIMEOUT');
                  if (text) lrcContent = text;
                }

                const genre = metadata.common.genre && metadata.common.genre.length > 0 
                  ? metadata.common.genre[0] 
                  : undefined;

                scannedTracks.push({
                  id: file.filePath,
                  title: metadata.common.title || file.fileName.replace(AUDIO_FILE_EXTENSION, ''),
                  artist: metadata.common.artist || 'Artista Desconhecido',
                  album: metadata.common.album || 'Álbum Desconhecido',
                  duration: metadata.format.duration || 0,
                  trackNumber: metadata.common.track.no || undefined,
                  year: metadata.common.year || undefined,
                  coverArt,
                  embeddedLyrics,
                  fileName: file.fileName,
                  filePath: file.filePath,
                  lastModified: file.lastModified,
                  hasLrcFile: file.hasLrc,
                  lrcContent,
                  genre,
                  playCount: existing ? (existing.playCount || 0) : 0,
                  lastPlayed: existing ? (existing.lastPlayed || 0) : 0,
                  isFavorite: existing ? !!existing.isFavorite : false
                });
              } catch (metaErr) {
                console.error('Failed to parse metadata in background:', file.filePath, metaErr);
                scannedTracks.push({
                  id: file.filePath,
                  title: file.fileName.replace(AUDIO_FILE_EXTENSION, ''),
                  artist: 'Artista Desconhecido',
                  album: 'Álbum Desconhecido',
                  duration: 0,
                  fileName: file.fileName,
                  filePath: file.filePath,
                  lastModified: file.lastModified,
                  hasLrcFile: file.hasLrc,
                  playCount: existing ? (existing.playCount || 0) : 0,
                  lastPlayed: existing ? (existing.lastPlayed || 0) : 0,
                  isFavorite: existing ? !!existing.isFavorite : false
                });
              }
              setLibraryStatus({ phase: 'refreshing', folder: folderPath, processed: fileIndex + 1, total: files.length });
            }

            // Filter out existing tracks belonging to this folder path to avoid duplicates
            const otherTracks = updatedTracks.filter(t => !isTrackInFolder(t.filePath, folderPath));
            updatedTracks = [...otherTracks, ...scannedTracks];
          } catch (folderErr) {
            if (isScanCancelledError(folderErr)) throw folderErr;
            // Its songs stay: it may be on a drive that is not connected.
            if (isFolderMissing(folderErr)) {
              missing.push(folderPath);
              continue;
            }
            console.error('Failed to scan folder in background:', folderPath, folderErr);
            if (String(folderErr).includes('FOLDER_NOT_AUTHORIZED')) {
              permissionRequiredFolder = folderPath;
            }
          }
        }

        if (scan.cancelled) throw createScanCancelledError();
        if (libraryChanged) {
          setTracks(updatedTracks);
        }
        setFolders(cachedFolders);
        setMissingFolders(missing);
        if (libraryChanged) {
          await saveLibraryToCache(updatedTracks, cachedFolders);
        }
        setLibraryStatus(permissionRequiredFolder
          ? { phase: 'permission-required', folder: permissionRequiredFolder }
          : { phase: 'idle' });
      } catch (err) {
        if (isScanCancelledError(err)) {
          setLibraryStatus({ phase: 'idle' });
        } else {
          console.warn('Error in background scan:', err);
          setLibraryStatus({ phase: 'error', message: 'Não foi possível atualizar a biblioteca.' });
        }
      } finally {
        recordPerformanceMetric('library-indexation', performance.now() - scanStartedAt, {
          source: 'refresh-electron',
          trackCount: tracksRef.current.length,
          cancelled: scan.cancelled,
        });
        if (activeScanRef.current === scan) activeScanRef.current = null;
        isScanningRef.current = false;
        if (pendingFolderSelectionRef.current) {
          pendingFolderSelectionRef.current = false;
          setTimeout(() => { void scanLocalFolder(pendingReplaceRef.current); }, 0);
        }
      }
      return;
    }

    try {
      const handles = await getSavedDirectoryHandles();
      if (handles.length === 0) {
        setLibraryStatus({ phase: 'idle' });
        isScanningRef.current = false;
        return;
      }

      setLibraryStatus({ phase: 'refreshing' });
      let updatedTracks: Track[] = [...tracksRef.current];
      const updatedFolders: string[] = [];

      for (const handle of handles) {
        if (scan.cancelled) throw createScanCancelledError();
        if (!handle || typeof (handle as any).queryPermission !== 'function') {
          // If the handle is invalid or not a function (e.g. on Android/browser fallback), skip
          if (handle && handle.name && !updatedFolders.includes(handle.name)) {
            updatedFolders.push(handle.name);
          }
          continue;
        }

        // Check if we still have read permission
        const opt = { mode: 'read' as const };
        if ((await (handle as any).queryPermission(opt)) === 'granted') {
          const { tracks: scanned } = await scanDirectoryHandle(
            handle, 
            new Map(tracksRef.current.map(t => [t.filePath, t])),
            (processed, total) => setLibraryStatus({ phase: 'refreshing', folder: handle.name, processed, total }),
            () => scan.cancelled
          );
          
          // Merge scanned tracks, replace any matching folder tracks
          const otherTracks = updatedTracks.filter(t => !isTrackInFolder(t.filePath, handle.name));
          updatedTracks = [...otherTracks, ...scanned];
          if (!updatedFolders.includes(handle.name)) {
            updatedFolders.push(handle.name);
          }
        } else {
          if (!updatedFolders.includes(handle.name)) {
            updatedFolders.push(handle.name);
          }
        }
      }

      if (scan.cancelled) throw createScanCancelledError();
      setTracks(updatedTracks);
      setFolders(updatedFolders);
      await saveLibraryToCache(updatedTracks, updatedFolders);
    } catch (err) {
      if (!isScanCancelledError(err)) {
        console.warn('Skipped permission check or reload:', err);
        setLibraryStatus({ phase: 'error', message: 'Não foi possível atualizar a biblioteca.' });
      }
    } finally {
      recordPerformanceMetric('library-indexation', performance.now() - scanStartedAt, {
        source: 'refresh-browser',
        trackCount: tracksRef.current.length,
        cancelled: scan.cancelled,
      });
      if (activeScanRef.current === scan) activeScanRef.current = null;
      isScanningRef.current = false;
      setLibraryStatus(previous => previous.phase === 'error' ? previous : { phase: 'idle' });
    }
  };

  // Helper to resolve track file handle on-the-fly
  const resolveFileHandle = async (track: Track): Promise<FileSystemFileHandle | null> => {
    try {
      const handles = await getSavedDirectoryHandles();
      for (const handle of handles) {
        if (!handle || typeof (handle as any).queryPermission !== 'function' || typeof (handle as any).requestPermission !== 'function') {
          continue;
        }
        
        const prefix = handle.name + '/';
        if (track.filePath.startsWith(prefix)) {
          // Request permission if not granted
          const opt = { mode: 'read' as const };
          let permissionStatus = await (handle as any).queryPermission(opt);
          if (permissionStatus !== 'granted') {
            permissionStatus = await (handle as any).requestPermission(opt);
            if (permissionStatus !== 'granted') {
              return null;
            }
          }
          
          // Navigate to the file handle
          const relativePath = track.filePath.substring(prefix.length);
          const parts = relativePath.split('/');
          let currentHandle = handle;
          for (let i = 0; i < parts.length - 1; i++) {
            currentHandle = await currentHandle.getDirectoryHandle(parts[i]);
          }
          return await currentHandle.getFileHandle(parts[parts.length - 1]);
        }
      }
    } catch (err) {
      console.error('Erro ao resolver fileHandle:', err);
    }
    return null;
  };

  // Play a specific track
  const playTrack = async (track: Track, newQueue?: Track[], preserveQueue = false, position?: number) => {
    if (native) {
      playRequestRef.current++;
      return android.player.select(track, newQueue ?? tracks, position, preserveQueue);
    }
    if (!audioRef.current) return;
    const playbackStartedAt = performance.now();
    // Loading is asynchronous: a slower, older request must not take over a newer one.
    const request = ++playRequestRef.current;
    const isOutdated = () => request !== playRequestRef.current;

    if (sleep.timer === 'end') sleep.start(null);
    if (!preserveQueue) queueOrder.select(track, newQueue ?? tracks, position);

    try {
      // Revoke old URL
      if (currentObjectUrlRef.current) {
        URL.revokeObjectURL(currentObjectUrlRef.current);
        currentObjectUrlRef.current = null;
      }

      // Downloaded into app storage: play the file itself, with no Blob in memory.
      const audioFile = tracksRef.current.find(t => t.id === track.id)?.audioFile ?? track.audioFile;
      if (audioFile) {
        let uri: string;
        try {
          const app = getOnlineServices().app;
          if (!app) throw { code: 'NOT_FOUND' };
          uri = (await app.getAudioFile(audioFile)).uri;
        } catch (err) {
          if (toFailure(err).code !== 'NOT_FOUND') throw err;
          if (isOutdated()) return;
          audioRef.current.pause();
          audioRef.current.removeAttribute('src');
          setCurrentTrack(null);
          void offerDownloadAgain(track, request);
          return;
        }
        if (isOutdated()) return;
        listening.reset();
        playTimeIncrementedRef.current = false;
        audioRef.current.src = Capacitor.convertFileSrc(uri);
        setCurrentTrack(track);
        await audioRef.current.play();
        if (isOutdated()) return;
        recordFirstAudioMetric(playbackStartedAt);
        setIsPlaying(true);
        return;
      }

      let source: Blob | undefined;

      if (window.electronAPI?.isElectron) {
        const buffer = await window.electronAPI.readFile(track.filePath);
        const type = getAudioMimeType(track.filePath);
        source = new Blob([buffer], { type });
      } else {
        // In-memory file first, then the copy stored on the device.
        source = track.fileBlob || await loadTrackOfflineBlob(track.id);
      }

      if (!source) {
        // Desktop handle resolution (with on-the-fly permissions recovery)
        let handle = track.fileHandle;
        if (!handle) {
          handle = await resolveFileHandle(track) || undefined;
          if (handle) {
            track.fileHandle = handle;
          }
        }

        if (handle) {
          source = await handle.getFile();
        } else if (isPhone() || isTrackInFolder(track.filePath, LOOSE_IMPORT_FOLDER)) {
          if (isOutdated()) return;
          audioRef.current.pause();
          audioRef.current.removeAttribute('src');
          setCurrentTrack(null);
          showAlert('Áudio não encontrado', `O áudio de "${track.title}" não está salvo neste dispositivo. Importe o arquivo novamente.`);
          return;
        } else {
          throw new Error('Nenhuma fonte de arquivo disponível para reprodução');
        }
      }

      if (isOutdated()) return;
      const url = URL.createObjectURL(source);
      currentObjectUrlRef.current = url;
      listening.reset();
      playTimeIncrementedRef.current = false;
      audioRef.current.src = url;
      setCurrentTrack(track);
      
      await audioRef.current.play();
      if (isOutdated()) return;
      recordFirstAudioMetric(playbackStartedAt);
      setIsPlaying(true);
    } catch (err) {
      // Replacing the source rejects the older play(); that is not an error to report.
      if (isOutdated()) return;
      console.error('Erro ao reproduzir faixa:', err);
      showAlert('Erro de Reprodução', track.audioFile
        ? 'Não foi possível tocar o áudio baixado. Exclua a música e baixe novamente.'
        : isPhone()
          ? 'Não foi possível ler o arquivo de áudio. Importe o arquivo novamente.'
          : isFolderMissing(err)
            ? 'O arquivo desta música não existe mais. Se você mudou as músicas de lugar, vá em Configurações e use "Trocar pasta".'
            : 'Não foi possível ler o arquivo de áudio. Certifique-se de que a permissão da pasta está ativa.');
    }
  };

  const offerDownloadAgain = async (track: Track, request: number) => {
    const { app, capabilities } = getOnlineServices();
    if (app && track.videoId && !capabilities.download.single) {
      void showAlert('Áudio não encontrado', ONLINE_ERROR_MESSAGES.NO_PLUGIN);
      return;
    }
    if (!app || !track.videoId) {
      void showAlert('Áudio não encontrado', `O áudio de "${track.title}" não está salvo neste dispositivo.`);
      return;
    }
    const confirmed = await showConfirm(
      'Áudio não encontrado',
      `O áudio de "${track.title}" não está mais no telefone. Deseja baixar novamente?`
    );
    if (!confirmed) return;
    const outcome = await app.download({
      videoId: track.videoId,
      name: track.title,
      artist: track.artist,
      album: track.album,
      coverUrl: '',
      duration: track.duration || null,
    });
    if (!outcome.ok) {
      if (outcome.error.code === 'CANCELLED') return;
      void showAlert('Erro no Download', errorMessage(outcome.error));
      return;
    }
    // Play it, unless something else was chosen while it downloaded.
    const fresh = tracksRef.current.find(t => t.id === track.id);
    if (fresh && request === playRequestRef.current) await playTrack(fresh, undefined, true);
  };

  const togglePlay = () => {
    if (native) {
      if (currentTrack) void android.player.toggle();
      else if (tracks.length) void playTrack(tracks[0]);
      return;
    }
    if (!audioRef.current) return;
    if (isPlaying) {
      audioRef.current.pause();
      setIsPlaying(false);
    } else {
      if (currentTrack) {
        audioRef.current.play().catch(console.error);
        setIsPlaying(true);
      } else if (tracks.length > 0) {
        playTrack(tracks[0]);
      }
    }
  };

  function playNext() {
    if (native) return void android.player.command({ action: 'next' });
    const { queue, queueIndex, repeatMode, isShuffle } = playbackStateRef.current;
    if (queue.length === 0) return;

    let nextIndex = queueIndex + 1;
    if (nextIndex >= queue.length) {
      if (repeatMode !== 'all') return;
      nextIndex = 0;
      if (isShuffle) {
        const next = queueOrder.restart(queue);
        setQueueIndex(0);
        void playTrack(next, undefined, true);
        return;
      }
    }

    setQueueIndex(nextIndex);
    playTrack(queue[nextIndex], undefined, true);
  }

  const seek = (seconds: number) => {
    if (native) return void android.player.command({ action: 'seek', position: seconds });
    if (audioRef.current) {
      audioRef.current.currentTime = seconds;
      setCurrentTime(seconds);
    }
  };

  useMediaControls({
    audio: audioRef, track: currentTrack, nextTrack: android.nextTrack,
    view: currentView, goBack, next: playNext, previous: () => playPrev(), seek,
  });

  function handleSongEnded() {
    listening.reset();
    if (sleep.onEnded()) return;
    const { repeatMode, queue, queueIndex, isShuffle } = playbackStateRef.current;
    const current = currentTrackRef.current;
    if (repeatMode === 'one') {
      if (audioRef.current) {
        playTimeIncrementedRef.current = false;
        seek(0);
        audioRef.current.play().catch(console.error);
      }
      return;
    }
    if (autoplay && current && !isShuffle && repeatMode === 'none'
      && queueIndex === queue.length - 1 && queue[queueIndex]?.id === current.id) {
      const next = getUpNext(tracksRef.current, current, recentTracksRef.current, { now: Date.now(), seed: 0 });
      if (next.length) void playTrack(next[0], next);
      else setIsPlaying(false);
      return;
    }
    playNext();
  }

  const handleSongEndedRef = useRef(handleSongEnded);
  useLayoutEffect(() => {
    handleSongEndedRef.current = handleSongEnded;
  });

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const onEnded = () => handleSongEndedRef.current();
    audio.addEventListener('ended', onEnded);
    return () => audio.removeEventListener('ended', onEnded);
  }, []);

  function playPrev() {
    if (native) return void android.player.command({ action: 'previous' });
    const { queue, queueIndex, repeatMode, isShuffle } = playbackStateRef.current;
    if (queue.length === 0) return;

    let prevIndex = queueIndex - 1;

    if (audioRef.current && audioRef.current.currentTime > 3) {
      audioRef.current.currentTime = 0;
      return;
    }

    if (isShuffle && prevIndex < 0 && repeatMode === 'all') {
      const previous = queueOrder.rewind();
      if (previous) void playTrack(previous, undefined, true);
      return;
    }

    if (prevIndex < 0) {
      if (repeatMode === 'all') {
        prevIndex = queue.length - 1;
      } else {
        prevIndex = 0; // stay on first track
      }
    }

    setQueueIndex(prevIndex);
    playTrack(queue[prevIndex], undefined, true);
  }

  const changeVolume = (vol: number) => {
    const safeVol = Math.max(0, Math.min(1, vol));
    setVolume(safeVol);
    if (native) void android.player.options({ volume: safeVol });
    void saveAppSetting('player.volume', safeVol);
    if (audioRef.current && !sleep.timer) {
      audioRef.current.volume = safeVol;
    }
  };

  const setEqualizerPreset = async (preset: string) => {
    const nextPreset = EQUALIZER_PRESETS[preset] ? preset : 'flat';
    const gains = [...EQUALIZER_PRESETS[nextPreset].gains];
    if (native) void android.player.options({ equalizer: gains });
    setEqualizerPresetState(nextPreset);
    setEqualizerGains(gains);
    await saveAppSetting('player.equalizer', { preset: nextPreset, gains });
  };

  const setEqualizerGain = async (bandIndex: number, gain: number) => {
    if (bandIndex < 0 || bandIndex >= EQUALIZER_BANDS.length) return;
    const nextGains = equalizerGains.map((currentGain, index) => (
      index === bandIndex ? Math.max(-12, Math.min(12, gain)) : currentGain
    ));
    if (native) void android.player.options({ equalizer: nextGains });
    setEqualizerPresetState('custom');
    setEqualizerGains(nextGains);
    await saveAppSetting('player.equalizer', { preset: 'custom', gains: nextGains });
  };

  const toggleAutoplay = () => {
    setAutoplay(!autoplay);
    void saveAppSetting('player.autoplay', !autoplay);
  };

  const toggleRepeatMode = () => {
    if (native) return void android.player.toggleRepeat();
    setRepeatMode(prev => {
      if (prev === 'none') return 'all';
      if (prev === 'all') return 'one';
      return 'none';
    });
  };


  // Listen for playback events from Chromecast via Electron IPC
  useEffect(() => {
    if (!window.electronAPI?.isElectron) return;

    let cleanupChanged: (() => void) | undefined;
    let cleanupSkip: (() => void) | undefined;

    if (window.electronAPI.onCastPlaybackChanged) {
      cleanupChanged = window.electronAPI.onCastPlaybackChanged((data: { isPlaying: boolean; currentTime: number | null }) => {
        if (!isCasting) return;
        
        console.log('[MediaLibraryContext] Chromecast state sync:', data);
        
        // Sync play/pause state
        if (audioRef.current) {
          if (data.isPlaying && audioRef.current.paused) {
            audioRef.current.play().catch(console.error);
          } else if (!data.isPlaying && !audioRef.current.paused) {
            audioRef.current.pause();
          }
          
          // Sync current seek time if drift is significant (> 2.5 seconds)
          if (data.currentTime !== null) {
            const currentLocalTime = audioRef.current.currentTime;
            if (Math.abs(currentLocalTime - data.currentTime) > 2.5) {
              audioRef.current.currentTime = data.currentTime;
            }
          }
        }
      });
    }

    if (window.electronAPI.onCastSkipTrack) {
      cleanupSkip = window.electronAPI.onCastSkipTrack((direction: 'next' | 'prev') => {
        if (!isCasting) return;
        
        console.log('[MediaLibraryContext] Chromecast skipped track via TV Remote:', direction);
        if (direction === 'next') {
          skipRef.current.playNext();
        } else if (direction === 'prev') {
          skipRef.current.playPrev();
        }
      });
    }

    return () => {
      if (cleanupChanged) cleanupChanged();
      if (cleanupSkip) cleanupSkip();
    };
  }, [isCasting]);

  const createPlaylist = async (name: string, trackIds: string[] = [], ytPlaylistId?: string, coverUrl?: string, sourceTracks?: SourceTrack[]) => {
    const newPlaylist: Playlist = {
      id: `playlist_${Date.now()}`,
      name,
      trackIds,
      coverUrl,
      ytPlaylistId,
      sourceTracks
    };
    const updated = [...playlistsRef.current, newPlaylist];
    setPlaylists(updated);
    await savePlaylistsToCache(updated);
    return newPlaylist.id;
  };

  const deletePlaylist = async (playlistId: string) => {
    const playlist = playlists.find(p => p.id === playlistId);
    if (!playlist) return;

    // A download still running for it must not bring it back.
    const app = getOnlineServices().app;
    if (app && playlist.ytPlaylistId) await app.forgetCollection(playlist.ytPlaylistId);

    const updated = playlistsRef.current.filter(p => p.id !== playlistId);
    updateLibraryPreferences(previous => ({
      ...previous, pins: previous.pins.filter(key => key !== 'playlist:' + playlistId)
    }));
    updateAdditions(previous => {
      if (!previous[playlistId]) return previous;
      const next = { ...previous };
      delete next[playlistId];
      return next;
    });
    setPlaylists(updated);
    await savePlaylistsToCache(updated);

    if (currentView === 'playlist' && viewParams.id === playlistId) {
      setView('home');
    }

    // Se estiver no Electron e houver músicas associadas à playlist
    if (window.electronAPI?.isElectron && playlist.trackIds && playlist.trackIds.length > 0) {
      // Encontrar as faixas reais pertencentes a esta playlist
      const playlistTracks = tracks.filter(t => playlist.trackIds.includes(t.id));
      const localTracks = playlistTracks.filter(t => t.filePath);

      if (localTracks.length > 0) {
        const shouldDeleteFiles = await showConfirm(
          'Excluir Arquivos de Músicas',
          `Deseja excluir também os arquivos físicos de música (.m4a e .lrc) desta playlist do seu disco rígido?\n\nEsta ação apagará permanentemente ${localTracks.length} arquivo(s) de áudio do seu computador.`
        );

        if (shouldDeleteFiles) {
          const tracksToDeleteIds = localTracks.map(t => t.id);

          for (const track of localTracks) {
            try {
              // Deleta arquivo de áudio principal
              if (window.electronAPI.deleteFile) {
                await window.electronAPI.deleteFile(track.filePath);
                
                // Deleta arquivo de letra sincronizada (.lrc) se houver
                if (track.hasLrcFile) {
                  const lrcPath = track.filePath.replace(/\.[^.]+$/, '.lrc');
                  await window.electronAPI.deleteFile(lrcPath);
                }
              }
              // Deleta o blob offline ( IndexedDB )
              await removeTrackOfflineBlob(track.id);
            } catch (err) {
              console.error(`Erro ao deletar arquivos físicos para a faixa ${track.title}:`, err);
            }
          }

          // Atualiza lista de faixas globais em memória e no cache SQLite
          const remainingTracks = tracks.filter(t => !tracksToDeleteIds.includes(t.id));
          setTracks(remainingTracks);
          await saveLibraryToCache(remainingTracks, folders);

          // Se a música atual em reprodução foi excluída, para a reprodução
          if (currentTrack && tracksToDeleteIds.includes(currentTrack.id)) {
            audioRef.current?.pause();
            setCurrentTrack(null);
            setIsPlaying(false);
          }

          // Remove as referências dessas músicas deletadas de outras playlists
          const cleanedPlaylists = updated.map(p => ({
            ...p,
            trackIds: p.trackIds.filter(id => !tracksToDeleteIds.includes(id))
          }));
          setPlaylists(cleanedPlaylists);
          await savePlaylistsToCache(cleanedPlaylists);

          // Remove do painel de fila de reprodução (queue)
          setQueue(prev => prev.filter(t => !tracksToDeleteIds.includes(t.id)));
        }
      }
    }
  };

  const deleteTrack = async (trackId: string) => {
    const track = tracks.find(t => t.id === trackId);
    if (!track) return;

    // Check if the track belongs to any playlist
    const associatedPlaylists = playlists.filter(p => p.trackIds.includes(trackId));
    
    // If it belongs to any playlist, we alert/confirm using showConfirm
    if (associatedPlaylists.length > 0) {
      const playlistNames = associatedPlaylists.map(p => `"${p.name}"`).join(', ');
      const confirmed = await showConfirm(
        'Excluir Música',
        `Esta música pertence às seguintes playlists: ${playlistNames}.\n\nSe você excluí-la da biblioteca, ela também será removida dessas playlists. Deseja continuar?`
      );
      if (!confirmed) return;
    } else {
      // Just a simple confirmation to be safe
      const confirmed = await showConfirm(
        'Excluir Música',
        `Tem certeza que deseja excluir "${track.title}" da sua biblioteca?`
      );
      if (!confirmed) return;
    }

    try {
      // 1. Delete physical files if we are on Electron and it has a filePath
      if (window.electronAPI?.deleteFile && track.filePath) {
        try {
          await window.electronAPI.deleteFile(track.filePath);
          if (track.hasLrcFile) {
            const lrcPath = track.filePath.replace(/\.[^.]+$/, '.lrc');
            await window.electronAPI.deleteFile(lrcPath);
          }
        } catch (err) {
          console.error(`Erro ao deletar arquivos físicos para a faixa ${track.title}:`, err);
        }
      }
      
      // 2. Delete offline blob (from IndexedDB)
      await removeTrackOfflineBlob(track.id);
    } catch (err) {
      console.error('Erro ao remover arquivo/blob da música:', err);
    }

    // 3. Update global tracks list in state and SQLite cache
    const remainingTracks = tracksRef.current.filter(t => t.id !== trackId);
    tracksRef.current = remainingTracks;
    setTracks(remainingTracks);
    await saveLibraryToCache(remainingTracks, foldersRef.current);
    await deleteAppAudio([track]);

    // 4. Update playlists (remove this trackId)
    const cleanedPlaylists = playlistsRef.current.map(p => ({
      ...p,
      trackIds: p.trackIds.filter(id => id !== trackId)
    }));
    setPlaylists(cleanedPlaylists);
    await savePlaylistsToCache(cleanedPlaylists);

    // 5. Update queue
    setQueue(prev => prev.filter(t => t.id !== trackId));

    // 6. Stop playback if it's the current track
    if (!native && currentTrack && currentTrack.id === trackId) {
      audioRef.current?.pause();
      setCurrentTrack(null);
      setIsPlaying(false);
    }

    await showAlert('Música Excluída', `A música "${track.title}" foi excluída com sucesso.`);
  };

  const deleteAlbum = async (albumTracks: Track[]) => {
    if (albumTracks.length === 0) return;

    // Check if any of these tracks belong to any playlist
    const associatedPlaylists: string[] = [];
    albumTracks.forEach(track => {
      playlists.forEach(p => {
        if (p.trackIds.includes(track.id) && !associatedPlaylists.includes(p.name)) {
          associatedPlaylists.push(p.name);
        }
      });
    });

    let confirmed = false;
    if (associatedPlaylists.length > 0) {
      const playlistNames = associatedPlaylists.map(name => `"${name}"`).join(', ');
      confirmed = await showConfirm(
        'Excluir Álbum',
        `Algumas músicas deste álbum pertencem às seguintes playlists: ${playlistNames}.\n\nSe você excluir o álbum da biblioteca, as músicas também serão excluídas dessas playlists. Deseja continuar?`
      );
    } else {
      confirmed = await showConfirm(
        'Excluir Álbum',
        `Tem certeza que deseja excluir o álbum "${albumTracks[0].album}" (${albumTracks.length} música(s)) da sua biblioteca?`
      );
    }

    if (!confirmed) return;

    const tracksToDeleteIds = albumTracks.map(t => t.id);

    try {
      // 1. Delete physical files if on Electron
      for (const track of albumTracks) {
        if (window.electronAPI?.deleteFile && track.filePath) {
          try {
            await window.electronAPI.deleteFile(track.filePath);
            if (track.hasLrcFile) {
              const lrcPath = track.filePath.replace(/\.[^.]+$/, '.lrc');
              await window.electronAPI.deleteFile(lrcPath);
            }
          } catch (err) {
            console.error(`Erro ao deletar arquivos físicos para a faixa ${track.title}:`, err);
          }
        }
        // 2. Delete offline blob (from IndexedDB)
        await removeTrackOfflineBlob(track.id);
      }
    } catch (err) {
      console.error('Erro ao remover arquivos/blobs do álbum:', err);
    }

    // 3. Update global tracks list in state and SQLite cache
    const remainingTracks = tracksRef.current.filter(t => !tracksToDeleteIds.includes(t.id));
    tracksRef.current = remainingTracks;
    setTracks(remainingTracks);
    await saveLibraryToCache(remainingTracks, foldersRef.current);
    await deleteAppAudio(albumTracks);

    // 4. Update playlists (remove tracks of this album)
    const cleanedPlaylists = playlistsRef.current.map(p => ({
      ...p,
      trackIds: p.trackIds.filter(id => !tracksToDeleteIds.includes(id))
    }));
    setPlaylists(cleanedPlaylists);
    await savePlaylistsToCache(cleanedPlaylists);

    // 5. Update queue
    setQueue(prev => prev.filter(t => !tracksToDeleteIds.includes(t.id)));

    // 6. Stop playback if it's playing a track from this album
    if (!native && currentTrack && tracksToDeleteIds.includes(currentTrack.id)) {
      audioRef.current?.pause();
      setCurrentTrack(null);
      setIsPlaying(false);
    }

    // 7. Go back or change view to home since the album is gone
    setView('home');

    await showAlert('Álbum Excluído', `O álbum "${albumTracks[0].album}" foi excluído com sucesso.`);
  };

  const addTrackToPlaylist = async (playlistId: string, trackId: string, allowDuplicate = false) => {
    const playlist = playlistsRef.current.find(item => item.id === playlistId);
    if (!playlist || (!allowDuplicate && playlist.trackIds.includes(trackId))) return;
    const index = playlist.trackIds.length;
    const addedAt = Date.now();
    const updated = playlistsRef.current.map(item => item === playlist
      ? { ...item, trackIds: [...item.trackIds, trackId] } : item);
    setPlaylists(updated);
    updateAdditions(previous => ({
      ...previous,
      [playlistId]: [...(previous[playlistId] ?? []), { id: trackId, addedAt }]
    }));
    notify('Adicionada a ' + playlist.name, () => { void removeTrackFromPlaylist(playlistId, trackId, index); });
    await savePlaylistsToCache(updated);
  };

  const updatePlaylistTrackIds = async (playlistId: string, trackIds: string[]) => {
    const updated = playlistsRef.current.map(p => {
      if (p.id === playlistId) {
        return { ...p, trackIds };
      }
      return p;
    });
    setPlaylists(updated);
    await savePlaylistsToCache(updated);
  };

  const updatePlaylistSource = async (playlistId: string, sourceTracks: SourceTrack[]) => {
    const updated = playlistsRef.current.map(p => (p.id === playlistId ? { ...p, sourceTracks } : p));
    setPlaylists(updated);
    await savePlaylistsToCache(updated);
  };

  const withoutSource = (sources: SourceTrack[] | undefined, trackId: string) => {
    if (!sources) return sources;
    const find = libraryIndex(tracksRef.current);
    return sources.filter(source => find(source)?.id !== trackId);
  };

  const removeTrackFromPlaylist = async (playlistId: string, trackId: string, index?: number) => {
    const playlist = playlistsRef.current.find(item => item.id === playlistId);
    const position = index ?? playlist?.trackIds.indexOf(trackId);
    if (!playlist || position === undefined || playlist.trackIds[position] !== trackId) return;
    const updated = playlistsRef.current.map(item => item === playlist
      ? {
        ...item,
        trackIds: item.trackIds.filter((_, i) => i !== position),
        // Otherwise the song would go back to its place by itself.
        sourceTracks: withoutSource(item.sourceTracks, trackId),
      } : item);
    setPlaylists(updated);
    updateAdditions(previous => {
      const dates = previous[playlistId] ?? [];
      const remaining = removeAddition(dates, playlist.trackIds, position);
      return remaining === dates ? previous : { ...previous, [playlistId]: remaining };
    });
    await savePlaylistsToCache(updated);
  };

  const toggleTrackFavorite = async (trackId: string) => {
    try {
      const isFav = await toggleFavorite(trackId);
      if (isFav !== null) {
        setTracks(prevTracks => prevTracks.map(t => {
          if (t.id === trackId) {
            return { ...t, isFavorite: isFav };
          }
          return t;
        }));
      }
    } catch (err) {
      console.error('Failed to toggle favorite in context:', err);
    }
  };

  const updateTrackMetadata = async (trackId: string, metadata: Partial<Track>): Promise<boolean> => {
    try {
      const track = tracks.find(t => t.id === trackId);
      if (!track) return false;

      const updatedTrack = { ...track, ...metadata };
      // Renamed by hand: the album it was downloaded with no longer applies.
      if (updatedTrack.artist !== track.artist || updatedTrack.album !== track.album) updatedTrack.albumArtist = undefined;
      const updatedTracks = tracks.map(t => (t.id === trackId ? updatedTrack : t));
      setTracks(updatedTracks);
      await saveLibraryToCache(updatedTracks, folders);
      await updateTrackMetadataInSQLite(trackId, {
        title: metadata.title,
        artist: metadata.artist,
        album: metadata.album,
        year: metadata.year ?? null,
        trackNumber: metadata.trackNumber ?? null,
        genre: metadata.genre ?? null,
        coverArt: metadata.coverArt ?? null
      });

      if (currentTrack?.id === trackId) {
        setCurrentTrack(updatedTrack);
      }
      return true;
    } catch (err) {
      console.error('Failed to update track metadata in context:', err);
      return false;
    }
  };

  const updatePlaylistMetadata = async (playlistId: string, metadata: Partial<Playlist>): Promise<boolean> => {
    try {
      const updated = playlistsRef.current.map(p => (p.id === playlistId ? { ...p, ...metadata } : p));
      setPlaylists(updated);
      await savePlaylistsToCache(updated);
      await updatePlaylistMetadataInSQLite(playlistId, {
        name: metadata.name,
        coverUrl: metadata.coverUrl ?? null
      });
      return true;
    } catch (err) {
      console.error('Failed to update playlist metadata in context:', err);
      return false;
    }
  };

  const insertIntoQueue = (track: Track, next: boolean) => {
    if (native) return notify('Adicionada à fila', android.player.insert(track, next));
    if (queueIndex < 0) {
      void playTrack(track, [track]);
      notify('Adicionada à fila');
      return;
    }
    const index = next ? queueIndex + 1 : queue.length;
    const entry = { ...track };
    const updated = [...queue];
    updated.splice(index, 0, entry);
    setQueue(updated);
    notify('Adicionada à fila', () => {
      const state = playbackStateRef.current;
      const position = state.queue.indexOf(entry);
      if (position > state.queueIndex) setQueue(state.queue.filter(item => item !== entry));
    });
  };

  const addToQueue = (track: Track) => insertIntoQueue(track, false);
  const addToQueueNext = (track: Track) => insertIntoQueue(track, true);

  const removeFromQueue = (index: number) => {
    if (native) return void android.player.remove(index);
    setQueue(prev => {
      const updated = prev.filter((_, i) => i !== index);
      if (index === queueIndex) {
        if (updated.length === 0) {
          audioRef.current?.pause();
          setCurrentTrack(null);
          setIsPlaying(false);
          setQueueIndex(-1);
        } else {
          const nextIdx = index >= updated.length ? 0 : index;
          setQueueIndex(nextIdx);
          setTimeout(() => playTrack(updated[nextIdx], updated), 0);
        }
      } else if (index < queueIndex) {
        setQueueIndex(prevIdx => prevIdx - 1);
      }
      return updated;
    });
  };

  const clearQueue = () => {
    if (native) return void android.player.clear();
    if (currentTrack) {
      setQueue([currentTrack]);
      setQueueIndex(0);
    } else {
      setQueue([]);
      setQueueIndex(-1);
    }
  };

  const reorderQueue = (fromIndex: number, toIndex: number) => {
    if (native) return void android.player.reorder(fromIndex, toIndex);
    setQueue(prev => {
      if (fromIndex < 0 || fromIndex >= prev.length || toIndex < 0 || toIndex >= prev.length) return prev;
      const updated = [...prev];
      const [moved] = updated.splice(fromIndex, 1);
      updated.splice(toIndex, 0, moved);
      
      if (queueIndex === fromIndex) {
        setQueueIndex(toIndex);
      } else if (queueIndex > fromIndex && queueIndex <= toIndex) {
        setQueueIndex(prevIdx => prevIdx - 1);
      } else if (queueIndex < fromIndex && queueIndex >= toIndex) {
        setQueueIndex(prevIdx => prevIdx + 1);
      }
      
      return updated;
    });
  };



  useEffect(() => {
    const handleFullscreenChange = () => {
      if (!document.fullscreenElement && currentView === 'fullscreen') {
        goBack();
      }
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
    };
  }, [currentView]);

  const saveSwitch = async (leaving: Track[], staying: Track[], nextFolders: string[]) => {
    // Reading a folder takes time; likes and plays may have changed since it started.
    const latest = new Map(tracksRef.current.map(track => [track.id, track]));
    const next = switchLibrary(leaving, staying.map(track => {
      const { isFavorite, playCount, lastPlayed } = latest.get(track.id) ?? track;
      return { ...track, isFavorite, playCount, lastPlayed };
    }), playlistsRef.current);
    if (!await saveLibraryAndPlaylists(next.tracks, nextFolders, next.playlists, false)) {
      await saveLibraryAndPlaylists(tracksRef.current, foldersRef.current, playlistsRef.current, false);
      throw new Error('Falha ao salvar a biblioteca');
    }
    commitLibrary(next.tracks, nextFolders);
    setPlaylists(next.playlists);
    listening.move(next.moved);
    setMissingFolders(missingFoldersRef.current.filter(folder => nextFolders.includes(folder)));

    const kept = new Set(next.tracks.map(track => track.id));
    const playing = currentTrackRef.current;
    if (native) {
      await android.player.removeTracks(new Set(leaving.filter(track => !kept.has(track.id)).map(track => track.id)));
    } else if (playing && !kept.has(playing.id)) {
      playRequestRef.current++;
      audioRef.current?.pause();
      audioRef.current?.removeAttribute('src');
      setCurrentTrack(null);
      setIsPlaying(false);
      setQueue([]);
      setQueueIndex(-1);
    } else {
      const queue = playbackStateRef.current.queue.filter(track => kept.has(track.id));
      setQueue(queue);
      setQueueIndex(queue.findIndex(track => track.id === playing?.id));
    }
    return leaving.filter(track => !kept.has(track.id));
  };

  /** Puts a folder that was just read in the library, in place of the folders in `gone`. */
  const applyFolder = async (scanned: Track[], folder: string, gone: string[], replace: boolean) => {
    const before = tracksRef.current;
    const leaves = (track: Track) => replace || [folder, ...gone].some(name => isTrackInFolder(track.filePath, name));
    const keptFolders = replace ? [] : foldersRef.current.filter(name => !gone.includes(name) && name !== folder);
    // The first folder is the one that gets the downloads.
    const nextFolders = foldersRef.current[0] === folder ? [folder, ...keptFolders] : [...keptFolders, folder];
    const removed = await saveSwitch(
      before.filter(leaves), [...before.filter(track => !leaves(track)), ...scanned], nextFolders,
    );
    if (!window.electronAPI?.isElectron) await Promise.all(removed.map(track => removeTrackOfflineBlob(track.id)));
  };

  const confirmReplace = () => showConfirm('Trocar pasta', isPhone()
    ? 'A biblioteca vai mostrar só as músicas da nova pasta. As importadas antes saem do app e os downloads existentes vão para a nova pasta.\n\nCurtidas e playlists continuam nas músicas que também estiverem na nova pasta.'
    : 'A biblioteca vai mostrar só as músicas da nova pasta, e os downloads passam a ser salvos nela. Nenhum arquivo é apagado do computador.\n\nCurtidas e playlists continuam nas músicas que também estiverem na nova pasta.');

  // Import folder via Directory Picker (Desktop)
  const scanLocalFolder = async (replaceAll = false) => {
    // With no songs, folders left in the library are only an old download place.
    const replace = replaceAll || tracksRef.current.length === 0;
    if (replaceAll && downloadQueueRef.current.some(item => item.status !== 'completed' && item.status !== 'error')) {
      void showAlert('Downloads em andamento', 'Espere os downloads terminarem para trocar a pasta.');
      return;
    }
    if (isScanningRef.current) {
      pendingFolderSelectionRef.current = true;
      pendingReplaceRef.current = replaceAll;
      void showAlert('Biblioteca em atualização', isPhone()
        ? 'Aguarde a atualização atual terminar e tente novamente.'
        : 'O seletor de pasta será aberto assim que a atualização atual terminar.');
      return;
    }
    const scanStartedAt = performance.now();

    // On a phone a folder needs the plugin; without it the user picks the audio files.
    if (isPhone()) {
      if (!canImportFolder()) pickSongs();
      else if (!replaceAll || !tracksRef.current.length || await confirmReplace()) await importFolder(false, replaceAll);
      return;
    }

    if (replaceAll && tracksRef.current.length && !await confirmReplace()) return;
    isScanningRef.current = true;
    const scan = { cancelled: false, id: `library-add-${Date.now()}-${Math.random().toString(36).slice(2)}` };
    activeScanRef.current = scan;

    if (window.electronAPI?.isElectron) {
      try {
        setLibraryStatus({ phase: 'selecting' });
        const folderPath = await window.electronAPI.selectFolder();
        if (!folderPath) {
          setLibraryStatus({ phase: 'idle' });
          isScanningRef.current = false;
          return; // Cancelled
        }

        const folderPathNormalized = folderPath.replace(/\\/g, '/');
        setLibraryStatus({ phase: 'scanning', folder: folderPathNormalized, processed: 0, total: 0 });

        const files = await window.electronAPI.readDirectory(folderPathNormalized, scan.id);
        const scannedTracks: Track[] = [];

        const gone: string[] = [];
        if (!replace) {
          for (const folder of missingFoldersRef.current.filter(name => name !== folderPathNormalized)) {
            if (await showConfirm('Pasta não encontrada',
              `A pasta "${folder}" não existe mais ou está em um disco desconectado. Quer tirar as músicas dela da biblioteca?`)) gone.push(folder);
          }
        }

        if (files.length === 0 && replaceAll && tracksRef.current.length) {
          if (!await showConfirm('Pasta sem músicas',
            'Essa pasta não tem músicas, então a biblioteca vai ficar vazia. Quer trocar mesmo assim?')) return;
        } else if (files.length === 0) {
          await showAlert(
            'Nenhum áudio compatível encontrado',
            'A pasta foi adicionada, mas não contém arquivos MP3, M4A, FLAC, OGG, WAV ou AAC.'
          );
        }

        for (let fileIndex = 0; fileIndex < files.length; fileIndex++) {
          if (scan.cancelled) throw createScanCancelledError();
          const file = files[fileIndex];
          setLibraryStatus({ phase: 'scanning', folder: folderPathNormalized, processed: fileIndex, total: files.length });
          const existing = tracksRef.current.find(t => t.filePath === file.filePath);
          if (existing && existing.lastModified === file.lastModified) {
            scannedTracks.push(existing);
            setLibraryStatus({ phase: 'scanning', folder: folderPathNormalized, processed: fileIndex + 1, total: files.length });
            continue;
          }

          try {
            const buffer = await withOperationTimeout(window.electronAPI.readFile(file.filePath), 10000, 'FILE_READ_TIMEOUT');
            const blob = new Blob([buffer]);
            const metadata = await withOperationTimeout(mm.parseBlob(blob), 10000, 'METADATA_TIMEOUT');

            let coverArt: string | undefined;
            if (metadata.common.picture && metadata.common.picture.length > 0) {
              const pic = metadata.common.picture[0];
              const picBlob = new Blob([new Uint8Array(pic.data)], { type: pic.format });
              coverArt = await blobToDataURL(picBlob);
            }

            const embeddedLyrics = extractEmbeddedLyrics(metadata);
            let lrcContent = embeddedLyrics;
            if (file.hasLrc) {
              const ext = file.filePath.substring(file.filePath.lastIndexOf('.'));
              const lrcPath = file.filePath.substring(0, file.filePath.length - ext.length) + '.lrc';
              const text = await withOperationTimeout(window.electronAPI.readTextFile(lrcPath), 5000, 'LYRICS_READ_TIMEOUT');
              if (text) lrcContent = text;
            }

            const genre = metadata.common.genre && metadata.common.genre.length > 0 
              ? metadata.common.genre[0] 
              : undefined;

            scannedTracks.push({
              id: file.filePath,
              title: metadata.common.title || file.fileName.replace(AUDIO_FILE_EXTENSION, ''),
              artist: metadata.common.artist || 'Artista Desconhecido',
              album: metadata.common.album || 'Álbum Desconhecido',
              duration: metadata.format.duration || 0,
              trackNumber: metadata.common.track.no || undefined,
              year: metadata.common.year || undefined,
              coverArt,
              embeddedLyrics,
              fileName: file.fileName,
              filePath: file.filePath,
              lastModified: file.lastModified,
              hasLrcFile: file.hasLrc,
              lrcContent,
              genre,
              playCount: existing ? (existing.playCount || 0) : 0,
              lastPlayed: existing ? (existing.lastPlayed || 0) : 0,
              isFavorite: existing ? !!existing.isFavorite : false
            });
          } catch (metaErr) {
            console.error('Failed to parse metadata:', file.filePath, metaErr);
            scannedTracks.push({
              id: file.filePath,
              title: file.fileName.replace(AUDIO_FILE_EXTENSION, ''),
              artist: 'Artista Desconhecido',
              album: 'Álbum Desconhecido',
              duration: 0,
              fileName: file.fileName,
              filePath: file.filePath,
              lastModified: file.lastModified,
              hasLrcFile: file.hasLrc,
              playCount: existing ? (existing.playCount || 0) : 0,
              lastPlayed: existing ? (existing.lastPlayed || 0) : 0,
              isFavorite: existing ? !!existing.isFavorite : false
            });
          }
          setLibraryStatus({ phase: 'scanning', folder: folderPathNormalized, processed: fileIndex + 1, total: files.length });
        }

        if (scan.cancelled) throw createScanCancelledError();
        await applyFolder(scannedTracks, folderPathNormalized, gone, replace);
      } catch (err) {
        if (isScanCancelledError(err)) {
          setLibraryStatus({ phase: 'idle' });
        } else {
          console.error('Erro ao ler diretório nativo:', err);
          setLibraryStatus({ phase: 'error', message: 'Não foi possível adicionar a pasta selecionada.' });
        }
      } finally {
        recordPerformanceMetric('library-indexation', performance.now() - scanStartedAt, {
          source: 'add-electron',
          trackCount: tracksRef.current.length,
          cancelled: scan.cancelled,
        });
        setLibraryStatus(previous => previous.phase === 'error' ? previous : { phase: 'idle' });
        if (activeScanRef.current === scan) activeScanRef.current = null;
        isScanningRef.current = false;
        if (pendingFolderSelectionRef.current) {
          pendingFolderSelectionRef.current = false;
          setTimeout(() => { void scanLocalFolder(pendingReplaceRef.current); }, 0);
        }
      }
      return;
    }

    try {
      if (!(window as any).showDirectoryPicker) {
        showAlert('API não suportada', 'Seu navegador não suporta o File System Access API diretamente. Use a opção de importar arquivos.');
        isScanningRef.current = false;
        return;
      }

      const dirHandle = await (window as any).showDirectoryPicker({
        mode: 'readwrite',
      });

      setLibraryStatus({ phase: 'scanning', folder: dirHandle.name, processed: 0, total: 0 });

      // Perform scan
      const existingMap = new Map(tracksRef.current.map(t => [t.filePath, t]));
      const { tracks: scanned } = await scanDirectoryHandle(
        dirHandle,
        existingMap,
        (processed, total) => setLibraryStatus({ phase: 'scanning', folder: dirHandle.name, processed, total }),
        () => scan.cancelled
      );

      if (scan.cancelled) throw createScanCancelledError();
      await applyFolder(scanned, dirHandle.name, [], replace);
      await saveDirectoryHandle(dirHandle, replace);
    } catch (err) {
      if (!isScanCancelledError(err)) {
        console.error('Erro ao ler diretório:', err);
        setLibraryStatus({ phase: 'error', message: 'Não foi possível adicionar a pasta selecionada.' });
      }
    } finally {
      recordPerformanceMetric('library-indexation', performance.now() - scanStartedAt, {
        source: 'add-browser',
        trackCount: tracksRef.current.length,
        cancelled: scan.cancelled,
      });
      setLibraryStatus(previous => previous.phase === 'error' ? previous : { phase: 'idle' });
      if (activeScanRef.current === scan) activeScanRef.current = null;
      isScanningRef.current = false;
    }
  };

  const reauthorizeLibraryFolder = async (folder?: string) => {
    const targetFolder = folder || (libraryStatus.phase === 'permission-required' ? libraryStatus.folder : '');
    if (!targetFolder || !window.electronAPI?.authorizeFolder) return false;
    setLibraryStatus({ phase: 'selecting' });
    try {
      const authorized = await window.electronAPI.authorizeFolder(targetFolder);
      if (!authorized) {
        setLibraryStatus({ phase: 'permission-required', folder: targetFolder });
        return false;
      }
      await checkPermissionsAndReload(tracksRef.current);
      return true;
    } catch (error) {
      console.error('Failed to reauthorize library folder:', error);
      setLibraryStatus({ phase: 'permission-required', folder: targetFolder });
      void showAlert('Permissão necessária', 'Selecione exatamente a pasta indicada para restaurar o acesso.');
      return false;
    }
  };

  const pickSongs = () => pickAudioFiles(files => { void importLocalFiles(files); });

  /** After importing another folder: what it did not bring, and downloads that are gone, leave the library. */
  const dropPreviousFolder = async (imported: Set<string>) => {
    const leaving: Track[] = [];
    const app = getOnlineServices().app;
    for (const track of tracksRef.current) {
      if (imported.has(track.id)) continue;
      if (!track.audioFile || (native && !track.videoId)) leaving.push(track);
      else if (app) {
        const missing = await app.getAudioFile(track.audioFile)
          .then(() => false, err => toFailure(err).code === 'NOT_FOUND');
        if (missing) leaving.push(track);
      }
    }
    if (!leaving.length) return;
    const gone = new Set(leaving);
    const staying = tracksRef.current.filter(track => !gone.has(track));
    const nextFolders = foldersRef.current.filter(folder => staying.some(track => isTrackInFolder(track.filePath, folder)));
    const removed = await saveSwitch(leaving, staying, nextFolders);
    await Promise.all(removed.map(track => removeTrackOfflineBlob(track.id)));
    if (native) await deleteAppAudio(removed.filter(track => !track.videoId), false);
  };

  // Imports the music of a folder chosen on the phone (Android plugin).
  const importFolder = async (forDownload = false, replace = false) => {
    if (isScanningRef.current) return;
    isScanningRef.current = true;
    const scan = { cancelled: false };
    const scanStartedAt = performance.now();
    activeScanRef.current = scan;
    setLibraryStatus({ phase: 'selecting' });
    try {
      const folder = await pickMusicFolder();
      if (!folder) return;
      androidLibrary.selected();
      if (scan.cancelled) return;
      if (folder.sources.every(source => /\.lrc$/i.test(source.name))) {
        if (replace) await dropPreviousFolder(new Set());
        await androidLibrary.restore(folder, new Map());
        if (!forDownload && !folder.backup?.tracks.length) {
          void showAlert('Importar pasta', `Nenhuma música encontrada na pasta "${folder.name}".`);
        }
        return;
      }
      const songCount = folder.sources.filter(source => !/\.lrc$/i.test(source.name)).length;
      setLibraryStatus({ phase: 'scanning', folder: folder.name, processed: 0, total: songCount });
      const imported = await importPickedFiles(folder.sources, true, () => scan.cancelled);
      if (scan.cancelled || !imported) return;
      // A folder that could not be read at all does not empty the library.
      if (replace && imported.ids.size) await dropPreviousFolder(imported.ids);
      await androidLibrary.restore(folder, imported.restored);
    } catch (err) {
      if (!isScanCancelledError(err)) {
        console.error('Erro ao importar a pasta:', err);
        void showAlert('Importar pasta', 'Não foi possível ler a pasta escolhida. Tente novamente.');
      }
    } finally {
      await releaseMusicFolder();
      recordPerformanceMetric('library-indexation', performance.now() - scanStartedAt, {
        source: 'import-folder',
        trackCount: tracksRef.current.length,
        cancelled: scan.cancelled,
      });
      setLibraryStatus({ phase: 'idle' });
      if (activeScanRef.current === scan) activeScanRef.current = null;
      isScanningRef.current = false;
    }
  };

  useLayoutEffect(() => {
    chooseFolder.current = () => importFolder(true);
  });

  // Adds picked files to the library (Android)
  const importPickedFiles = async (files: Array<File | LooseSource>, persist: boolean, shouldCancel: () => boolean) => {
    // Ask the system not to evict the stored audio; best effort.
    if (persist) void navigator.storage?.persist?.().catch(() => undefined);

    const before = tracksRef.current;
    const result = await importLooseFiles(files, before, {
      persist,
      copies: native ? android.copies : undefined,
      shouldCancel,
      onProgress: (processed, total) => setLibraryStatus({ phase: 'scanning', folder: 'Importação local', processed, total }),
    });

    if (result.imported > 0) {
      // The library may have changed during the import (a download finished).
      const previous = tracksRef.current;
      const previousFolders = foldersRef.current;
      const merged = mergeImportedTracks(before, result.tracks, previous);
      const newFoldersList = previousFolders.includes(LOOSE_IMPORT_FOLDER) ? previousFolders : [...previousFolders, LOOSE_IMPORT_FOLDER];
      tracksRef.current = merged;
      foldersRef.current = newFoldersList;
      if (!await saveLibraryToCache(merged, newFoldersList)) {
        await Promise.all(result.newBlobIds.map(removeTrackOfflineBlob));
        // Undo the in-memory rows too, or a later save would list tracks without audio.
        const originals = new Map(previous.map(t => [t.id, t]));
        const imported = new Set(merged.filter(t => originals.get(t.id) !== t).map(t => t.id));
        const restored = tracksRef.current.flatMap(t => {
          if (!imported.has(t.id)) return [t];
          const original = originals.get(t.id);
          return original ? [original] : [];
        });
        commitLibrary(restored, previousFolders);
        await saveLibraryToCache(restored, previousFolders);
        void showAlert('Importação não salva', 'Não foi possível salvar a biblioteca. Libere espaço no dispositivo e importe novamente.');
        return;
      }
      commitLibrary(tracksRef.current, foldersRef.current);
    }

    const problems: string[] = [];
    if (result.failed.length > 0) {
      problems.push(result.outOfSpace
        ? `Sem espaço no dispositivo para salvar ${result.failed.length} música(s): ${result.failed.join(', ')}. Libere espaço e importe novamente.`
        : `Não foi possível importar: ${result.failed.join(', ')}.`);
    }
    if (result.unmatchedLyrics.length > 0) {
      problems.push(`Letras sem a música correspondente: ${result.unmatchedLyrics.join(', ')}. ${files.every(file => file instanceof File)
        ? 'Selecione a música junto com o arquivo de letra, com o mesmo nome.'
        : 'A letra precisa ter o mesmo nome da música e estar na mesma pasta.'}`);
    }
    if (result.ignored.length > 0) {
      problems.push(`Ignorados por não serem áudio: ${result.ignored.join(', ')}.`);
    }
    if (problems.length > 0) void showAlert('Importação', problems.join('\n\n'));
    const known = new Set(before);
    return {
      restored: result.restoredIds,
      ids: new Set(result.tracks.filter(track => !known.has(track)).map(track => track.id)),
    };
  };

  // Imports files chosen in a file input (folder selection or individual files)
  const importLocalFiles = async (files: FileList | File[], shouldSaveOffline: boolean = false) => {
    if (isScanningRef.current) {
      if (isPhone()) void showAlert('Biblioteca em atualização', 'Aguarde a importação atual terminar e tente novamente.');
      return;
    }
    isScanningRef.current = true;
    const scan = { cancelled: false };
    const scanStartedAt = performance.now();
    activeScanRef.current = scan;
    setLibraryStatus({ phase: 'scanning', folder: 'Importação local', processed: 0, total: 0 });
    try {
      const fileArray = Array.from(files);
      if (!fileArray.some(file => file.webkitRelativePath)) {
        // On a phone the audio is always stored, otherwise it cannot be played after a restart.
        await importPickedFiles(fileArray, shouldSaveOffline || isPhone(), () => scan.cancelled);
        return;
      }

      const existingMap = new Map(tracksRef.current.map(t => [t.filePath, t]));
      const unsaved: string[] = [];
      const scanned = await scanFileList(
        files,
        existingMap,
        shouldSaveOffline,
        (processed, total) => setLibraryStatus({ phase: 'scanning', folder: 'Importação local', processed, total }),
        () => scan.cancelled,
        fileName => unsaved.push(fileName)
      );
      if (unsaved.length > 0) {
        void showAlert('Importação', `Não foi possível salvar no dispositivo, disponíveis apenas nesta sessão: ${unsaved.join(', ')}.`);
      }

      // Extract a simulated folder name from the paths
      let simulatedFolder = 'Importado';
      if (files instanceof FileList && files.length > 0 && files[0].webkitRelativePath) {
        simulatedFolder = files[0].webkitRelativePath.split('/')[0];
      }

      if (scan.cancelled) throw createScanCancelledError();
      const otherTracks = tracksRef.current.filter(t => !isTrackInFolder(t.filePath, simulatedFolder));
      const newTracksList = [...otherTracks, ...scanned];

      const newFoldersList = folders.includes(simulatedFolder) 
        ? folders 
        : [...folders, simulatedFolder];

      setTracks(newTracksList);
      setFolders(newFoldersList);

      await saveLibraryToCache(newTracksList, newFoldersList);
    } catch (err) {
      if (!isScanCancelledError(err)) {
        console.error('Erro ao importar arquivos:', err);
        setLibraryStatus({ phase: 'error', message: 'Não foi possível importar os arquivos selecionados.' });
      }
    } finally {
      recordPerformanceMetric('library-indexation', performance.now() - scanStartedAt, {
        source: 'import-files',
        trackCount: tracksRef.current.length,
        cancelled: scan.cancelled,
      });
      setLibraryStatus(previous => previous.phase === 'error' ? previous : { phase: 'idle' });
      if (activeScanRef.current === scan) activeScanRef.current = null;
      isScanningRef.current = false;
    }
  };

  const deleteFolder = async (folderName: string) => {
    if (isScanningRef.current) return;
    isScanningRef.current = true;
    setIsLoading(true);
    try {
      const before = tracksRef.current;
      const kept = new Set((await removeDirectoryHandle(folderName, before)).map(t => t.id));
      const removed = before.filter(t => !kept.has(t.id));
      const removedIds = new Set(removed.map(t => t.id));
      // A download may have finished meanwhile; keep it.
      const remainingTracks = tracksRef.current.filter(t => !removedIds.has(t.id));
      const remainingFolders = foldersRef.current.filter(f => f !== folderName);
      const changedMeanwhile = remainingTracks.length !== kept.size;
      commitLibrary(remainingTracks, remainingFolders);
      if (changedMeanwhile) await saveLibraryToCache(remainingTracks, remainingFolders);
      const nextPlaylists = playlistsRef.current.map(playlist => ({
        ...playlist, trackIds: playlist.trackIds.filter(id => !removedIds.has(id)),
      }));
      setPlaylists(nextPlaylists);
      await savePlaylistsToCache(nextPlaylists);
      setQueue(previous => previous.filter(track => !removedIds.has(track.id)));
      setMissingFolders(missingFoldersRef.current.filter(folder => folder !== folderName));
      await deleteAppAudio(removed);

      // If playing track is deleted, stop playback
      if (!native && currentTrack && removedIds.has(currentTrack.id)) {
        audioRef.current?.pause();
        setCurrentTrack(null);
        setIsPlaying(false);
      }
    } catch (err) {
      console.error('Erro ao remover pasta:', err);
    } finally {
      setIsLoading(false);
      isScanningRef.current = false;
    }
  };

  const downloadQueueRef = useRef<QueuedDownload[]>([]);
  const isProcessingBatchRef = useRef(false);
  
  useEffect(() => {
    downloadQueueRef.current = downloadQueue;
  }, [downloadQueue]);

  // Auto-close download notification when all downloads are finished
  const autoDismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (downloadQueue.length === 0) return;
    const allDone = downloadQueue.every(item => item.status === 'completed' || item.status === 'error');
    if (allDone) {
      // Auto-dismiss after 5 seconds
      autoDismissTimerRef.current = setTimeout(() => {
        setDownloadQueue([]);
      }, 5000);
    } else {
      // Cancel any pending auto-dismiss if new items arrive
      if (autoDismissTimerRef.current) {
        clearTimeout(autoDismissTimerRef.current);
        autoDismissTimerRef.current = null;
      }
    }
    return () => {
      if (autoDismissTimerRef.current) {
        clearTimeout(autoDismissTimerRef.current);
      }
    };
  }, [downloadQueue]);

  const runConcurrent = async (tasks: (() => Promise<any>)[], maxConcurrency: number) => {
    let index = 0;
    const workers = Array(Math.min(tasks.length, maxConcurrency)).fill(null).map(async () => {
      while (index < tasks.length) {
        const currentIdx = index++;
        try {
          await tasks[currentIdx]();
        } catch (err) {
          console.error(`Concurrent task ${currentIdx} failed:`, err);
        }
      }
    });
    await Promise.all(workers);
  };

  const runBatchPipeline = async (batchItems: QueuedDownload[]) => {
    const downloadDir = folders[0] || '';
    if (!downloadDir || downloadDir.trim() === '') {
      showAlert(
        'Pasta de Biblioteca Não Configurada', 
        'Por favor, vá em Configurações e adicione uma Pasta da Biblioteca antes de iniciar.'
      );
      setDownloadQueue(prev => prev.map(q => 
        batchItems.some(bi => bi.videoId === q.videoId) ? { ...q, status: 'error' as const } : q
      ));
      return;
    }

    // 1. DOWNLOAD STAGE (Concurrency = 4). The plugin finds the audio of each song.
    const tempAudioMap = new Map<string, string>();
    const tempCoverMap = new Map<string, string>();
    const downloadTasks = batchItems.map(item => async () => {
      const { videoId } = item;
      setDownloadQueue(prev => prev.map(q => q.videoId === videoId ? { ...q, status: 'downloading' } : q));

      // Stagger requests: delay start of task to avoid rate limits
      const delayMs = 1500 + Math.random() * 2000;
      await new Promise(resolve => setTimeout(resolve, delayMs));

      try {
        const [tempAudioPath, tempCoverPath] = await Promise.all([
          window.electronAPI!.ytDownloadTempAudio({
            videoId, title: item.name, artist: item.artist, album: item.album, duration: item.duration,
          }),
          window.electronAPI!.ytDownloadTempCover({ videoId, coverUrl: item.coverUrl })
        ]);

        if (tempAudioPath) {
          tempAudioMap.set(videoId, tempAudioPath);
        }
        if (tempCoverPath) {
          tempCoverMap.set(videoId, tempCoverPath);
        }
      } catch (err) {
        console.error(`Failed to download temp files for ${item.name}:`, err);
        // Without a plugin the song stays in the queue until one is on.
        const status = toFailure(err).code === 'NO_PLUGIN' ? 'pending' : 'error';
        setDownloadQueue(prev => prev.map(q => q.videoId === videoId ? { ...q, status } : q));
      }
    });

    await runConcurrent(downloadTasks, 4);

    // 2. PACKAGING STAGE (Concurrency = 5)
    const packagedTracks: Track[] = [];
    const packageTasks = batchItems
      .filter(item => tempAudioMap.has(item.videoId))
      .map(item => async () => {
        const { videoId } = item;
        const tempAudioPath = tempAudioMap.get(item.videoId)!;
        const tempCoverPath = tempCoverMap.get(item.videoId) || '';
        
        setDownloadQueue(prev => prev.map(q => q.videoId === item.videoId ? { ...q, status: 'packaging' } : q));
        
        try {
          const resolvedAlbum = item.album;
          const finalFilePath = await window.electronAPI!.ytPackageAudio({
            tempAudioPath,
            tempCoverPath,
            title: item.name,
            artist: item.artist,
            album: resolvedAlbum,
            genre: item.genre || '',
            year: item.year || null,
            downloadDir,
            videoId
          });

          const lyricsRes = await window.electronAPI!.ytFetchSaveLyrics({
            title: item.name,
            artist: item.artist,
            album: resolvedAlbum,
            duration: item.duration,
            finalFilePath,
            videoId
          });
          
          await window.electronAPI!.ytCleanupTempFiles({ tempAudioPath, tempCoverPath });
          
          const normalizedFilePath = finalFilePath.replace(/\\/g, '/');
          const fileName = normalizedFilePath.substring(normalizedFilePath.lastIndexOf('/') + 1);
          const cleanedTitleFromFilename = fileName
            .replace(/\.[^/.]+$/, "") // remove extension
            .replace(new RegExp(`\\s*\\[${videoId}\\]$`), ""); // remove [videoId]

          const newTrack: Track = {
            id: normalizedFilePath,
            title: cleanedTitleFromFilename,
            artist: item.artist,
            album: resolvedAlbum,
            duration: item.duration || 0,
            coverArt: item.coverUrl || undefined,
            fileName,
            filePath: normalizedFilePath,
            lastModified: Date.now(),
            hasLrcFile: !!lyricsRes.hasLrc,
            lrcContent: lyricsRes.lrcContent || undefined,
            genre: item.genre || undefined,
            year: item.year || undefined,
            playCount: 0,
            lastPlayed: 0,
            isFavorite: false
          };
          
          packagedTracks.push(newTrack);
          
          setTracks(prev => {
            const filtered = prev.filter(t => t.filePath !== normalizedFilePath);
            return [...filtered, newTrack];
          });

          setDownloadQueue(prev => prev.map(q => q.videoId === item.videoId ? { ...q, status: 'completed' } : q));
        } catch (err) {
          console.error(`Failed to package ${item.name}:`, err);
          setDownloadQueue(prev => prev.map(q => q.videoId === item.videoId ? { ...q, status: 'error' } : q));
          await window.electronAPI!.ytCleanupTempFiles({ tempAudioPath, tempCoverPath }).catch(() => {});
        }
      });
      
    await runConcurrent(packageTasks, 5);

    if (packagedTracks.length > 0) {
      setTracks(currentTracks => {
        saveLibraryToCache(currentTracks, folders).catch(err => {
          console.error('Failed to save library cache after batch download:', err);
        });
        return currentTracks;
      });
    }

    await checkPermissionsAndReload().catch(err => {
      console.error('Failed to run final library reload scan:', err);
    });
  };

  const processDownloadQueue = async () => {
    if (isProcessingBatchRef.current || !getOnlineServices().capabilities.download.single) return;

    const queue = downloadQueueRef.current;
    const pendingItems = queue.filter(item => item.status === 'pending');
    if (pendingItems.length === 0) return;

    isProcessingBatchRef.current = true;

    try {
      await runBatchPipeline(pendingItems);
    } catch (err) {
      console.error('Batch download pipeline error:', err);
    } finally {
      isProcessingBatchRef.current = false;
      // Schedule check for newly added items
      setTimeout(() => {
        processDownloadQueue();
      }, 500);
    }
  };

  const addTracksToDownloadQueue = (tracksToAdd: {
    videoId: string;
    name: string;
    artist: string;
    album: string;
    coverUrl: string;
    duration: number | null;
    genre?: string;
    year?: number | null;
  }[], options?: { requeue?: boolean }) => {
    // A download being taken up again waits in the queue even if no plugin is on by now.
    if (isPhone() || (!options?.requeue && !getOnlineServices().capabilities.download.single)) {
      showAlert('Indisponível', ONLINE_ERROR_MESSAGES.NO_PLUGIN);
      return;
    }
    const downloadDir = folders[0] || '';
    if (!downloadDir || downloadDir.trim() === '') {
      showAlert(
        'Pasta de Biblioteca Necessária', 
        'Por favor, vá em Configurações e adicione pelo menos uma Pasta da Biblioteca (onde os downloads serão salvos).'
      );
      return;
    }

    // Ensure download directory is registered as a library folder so it gets scanned
    if (window.electronAPI?.isElectron && downloadDir) {
      const normalizedDir = downloadDir.replace(/\\/g, '/');
      const alreadyAdded = folders.some(f => f.replace(/\\/g, '/').toLowerCase() === normalizedDir.toLowerCase());
      if (!alreadyAdded) {
        const updatedFolders = [...folders, downloadDir];
        setFolders(updatedFolders);
        void saveLibraryToCache(tracksRef.current, updatedFolders);
      }
    }

    // Extract videoIds that are already downloaded locally
    const existingLocalVideoIds = new Set(
      tracksRef.current.map(t => getYouTubeIdFromTrack(t)).filter((id): id is string => id !== null)
    );

    const newItems = tracksToAdd.map(track => ({
      ...track,
      status: 'pending' as const
    })).filter(track => {
      const inQueue = downloadQueueRef.current.some(q => q.videoId === track.videoId);
      const isDownloaded = existingLocalVideoIds.has(track.videoId);
      return !inQueue && !isDownloaded;
    });

    if (newItems.length === 0) {
      showAlert('Fila de Download', 'Todas as músicas já estão na fila de download ou na sua biblioteca local.');
      return;
    }

    setDownloadQueue(prev => [...prev, ...newItems]);
    
    // Start processing queue (schedule in next tick to let state update)
    setTimeout(() => {
      processDownloadQueue();
    }, 100);
  };

  // Turning a plugin on takes the queue up again.
  const canDownload = useOnlineServices().capabilities.download.single;
  useEffect(() => {
    if (canDownload) void processDownloadQueue();
  }, [canDownload]);

  // Songs of an online list that have since been downloaded go into their playlist.
  useEffect(() => {
    if (!isLibraryLoaded) return;
    let changed = false;
    const next = playlistsRef.current.map(playlist => {
      const trackIds = adoptSongs(playlist, tracks);
      if (!trackIds) return playlist;
      changed = true;
      return { ...playlist, trackIds };
    });
    if (!changed) return;
    setPlaylists(next);
    void savePlaylistsToCache(next);
  }, [tracks, playlists, isLibraryLoaded]);

  const clearDownloadQueue = () => {
    // Only keep items that are currently downloading or pending, clear completed/error
    setDownloadQueue(prev => prev.filter(item => item.status === 'downloading' || item.status === 'pending'));
  };

  const triggerNativeAirPlay = () => {
    if (audioRef.current && typeof (audioRef.current as any).webkitShowPlaybackTargetPicker === 'function') {
      (audioRef.current as any).webkitShowPlaybackTargetPicker();
    } else {
      console.warn("webkitShowPlaybackTargetPicker is not supported on this browser/environment.");
    }
  };

  return (
    <MediaLibraryContext.Provider value={{
      libraryPreferences,
      updateLibraryPreferences,
      tracks,
      folders,
      playlists,
      currentTrack,
      isPlaying,
      currentTime,
      duration,
      volume,
      queue,
      queueIndex,
      isShuffle,
      repeatMode,
      autoplay,
      toggleAutoplay,
      currentView,
      viewParams,
      lyrics,
      isLoading,
      libraryStatus,
      
      isMiniPlayer,
      enterMiniPlayer,
      exitMiniPlayer,
      
      listeningHistory: listening.history,
      sleep,
      guitar: native ? android.guitar : null,
      playTrack,
      togglePlay,
      playNext,
      playPrev,
      seek,
      changeVolume,
      equalizerPreset,
      equalizerGains,
      setEqualizerPreset,
      setEqualizerGain,
      toggleShuffle: native ? android.player.toggleShuffle : queueOrder.toggle,
      toggleRepeatMode,
      setView,
      triggerNativeAirPlay,
      
      scanLocalFolder,
      missingFolders,
      pickSongs,
      importLocalFiles,
      deleteFolder,
      checkPermissionsAndReload,
      reauthorizeLibraryFolder,
      cancelLibraryScan,
      setTracks,
      createPlaylist,
      deletePlaylist,
      deleteTrack,
      deleteAlbum,
      notice,
      playlistAdditions,
      addTrackToPlaylist,
      updatePlaylistTrackIds,
      updatePlaylistSource,
      removeTrackFromPlaylist,
      updateTrackMetadata,
      updatePlaylistMetadata,
      addToQueue,
      addToQueueNext,
      removeFromQueue,
      clearQueue,
      reorderQueue,
      goBack,
      showAlert,
      showConfirm,
      showPrompt,
      toggleTrackFavorite,
      isCasting,
      setIsCasting,

      downloadQueue,
      addTracksToDownloadQueue,
      clearDownloadQueue,

      ytSearchQuery,
      setYtSearchQuery,
      ytSearchMode,
      setYtSearchMode,
      ytSearchResults,
      setYtSearchResults,
      ytSearchCategory,
      setYtSearchCategory
    }}>
      {children}
      {toast}
      {modalConfig && (
        <div className="system-modal-overlay" onClick={() => {
          if (modalConfig.type === 'alert') {
            modalConfig.resolve(undefined);
          } else if (modalConfig.type === 'confirm') {
            modalConfig.resolve(false);
          } else {
            modalConfig.resolve(null);
          }
          setModalConfig(null);
        }}>
          <div className="system-modal-container" onClick={(e) => e.stopPropagation()}>
            <div className="system-modal-title">{modalConfig.title}</div>
            <div className="system-modal-message">{modalConfig.message}</div>
            
            {modalConfig.type === 'prompt' && (
              <input 
                type="text" 
                className="system-modal-input" 
                value={promptInputValue} 
                onChange={(e) => setPromptInputValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    modalConfig.resolve(promptInputValue);
                    setModalConfig(null);
                  } else if (e.key === 'Escape') {
                    modalConfig.resolve(null);
                    setModalConfig(null);
                  }
                }}
                autoFocus
              />
            )}
            
            <div className="system-modal-actions">
              {modalConfig.type !== 'alert' && (
                <button 
                  className="system-modal-btn secondary"
                  onClick={() => {
                    if (modalConfig.type === 'confirm') {
                      modalConfig.resolve(false);
                    } else {
                      modalConfig.resolve(null);
                    }
                    setModalConfig(null);
                  }}
                >
                  Cancelar
                </button>
              )}
              <button 
                className="system-modal-btn primary"
                onClick={() => {
                  if (modalConfig.type === 'alert') {
                    modalConfig.resolve(undefined);
                  } else if (modalConfig.type === 'confirm') {
                    modalConfig.resolve(true);
                  } else {
                    modalConfig.resolve(promptInputValue);
                  }
                  setModalConfig(null);
                }}
              >
                {modalConfig.type === 'alert' ? 'OK' : modalConfig.type === 'confirm' ? 'Confirmar' : 'Salvar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </MediaLibraryContext.Provider>
  );
};
