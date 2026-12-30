import type { ElectronAPI } from '../../shared/types/electron-api';
import { electronServices } from './electron';
import { androidServices, hasNativePlugin } from './android';
import type { AppDownloads } from './appDownloads';
import type { OnlineCapabilities } from './types';
import type { NativeCollectionPage } from './nativePlugin';

export interface OnlineServices {
  capabilities: OnlineCapabilities;
  search?: ElectronAPI['searchYouTubeMusic'];
  autocomplete?: ElectronAPI['getSearchAutocomplete'];
  getArtist?: ElectronAPI['getYtArtistDetails'];
  getAlbumTracks?: ElectronAPI['getAlbumTracks'];
  getPlaylistDetails?: ElectronAPI['getPlaylistDetails'];
  getPlaylistTracks?: ElectronAPI['getPlaylistTracks'];
  resolveSpotifyUrl?: ElectronAPI['resolveSpotifyUrl'];
  /** capabilities.download.target === 'library-folder' */
  downloadToFolder?: ElectronAPI['downloadSong'];
  /** capabilities.download.target === 'app-storage' */
  app?: AppDownloads;
  /** With `app`: an album or playlist with every track. */
  getCollection?: (playlistId: string) => Promise<NativeCollectionPage>;
}

const unavailableServices: OnlineServices = {
  capabilities: {
    search: { songs: false, artists: false, albums: false, playlists: false, autocomplete: false },
    download: { single: false, collection: false, target: 'library-folder' },
    spotify: false,
    cast: false,
  },
};

export function getOnlineServices(): OnlineServices {
  if (window.electronAPI?.isElectron) return electronServices;
  return hasNativePlugin() ? androidServices : unavailableServices;
}

export * from './types';
export * from './errors';
export type { NativeCollection, NativeCollectionPage, NativeSong } from './nativePlugin';
