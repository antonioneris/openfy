/** Android: the native OpenFyOnline plugin. Stage 1 searches and downloads single songs. */
import { Capacitor } from '@capacitor/core';
import { NATIVE_PLUGIN_NAME, OpenFyOnline } from './nativePlugin';
import { appDownloads } from './appDownloads';
import type { OnlineCapabilities } from './types';

const CAPABILITIES: OnlineCapabilities = {
  search: { songs: true, artists: false, albums: false, playlists: false, autocomplete: false },
  download: { single: true, collection: false, target: 'app-storage' },
  spotify: false,
  cast: false,
};

/** True only inside the app build that ships the plugin; the user agent does not count. */
export const hasNativePlugin = () => Capacitor.isPluginAvailable(NATIVE_PLUGIN_NAME);

export const androidServices = {
  capabilities: CAPABILITIES,
  search: async (query: string) => {
    const { songs } = await OpenFyOnline.searchSongs({ query });
    return { songs, artists: [], albums: [], playlists: [] };
  },
  autocomplete: undefined,
  getArtist: undefined,
  getAlbumTracks: undefined,
  getPlaylistDetails: undefined,
  getPlaylistTracks: undefined,
  resolveSpotifyUrl: undefined,
  downloadToFolder: undefined,
  app: appDownloads,
};
