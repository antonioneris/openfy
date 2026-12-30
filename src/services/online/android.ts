/** Android: the native OpenFyOnline plugin. Searches, opens albums and playlists, downloads them. */
import { Capacitor } from '@capacitor/core';
import { NATIVE_PLUGIN_NAME, OpenFyOnline } from './nativePlugin';
import { appDownloads } from './appDownloads';
import type { OnlineCapabilities } from './types';

const CAPABILITIES: OnlineCapabilities = {
  search: { songs: true, artists: true, albums: true, playlists: true, autocomplete: false },
  download: { single: true, collection: true, target: 'app-storage' },
  spotify: false,
  cast: false,
};

/** True only inside the app build that ships the plugin; the user agent does not count. */
export const hasNativePlugin = () => Capacitor.isPluginAvailable(NATIVE_PLUGIN_NAME);

export const androidServices = {
  capabilities: CAPABILITIES,
  search: async (query: string) => OpenFyOnline.search({ query }),
  getCollection: (playlistId: string) => OpenFyOnline.getCollection({ playlistId }),
  autocomplete: undefined,
  getArtist: async (artistId: string) => {
    const { name, thumbnails, songs, albums } = await OpenFyOnline.getArtist({ artistId });
    return { artist: { type: 'ARTIST' as const, artistId, name, thumbnails }, songs, albums };
  },
  getAlbumTracks: undefined,
  getPlaylistDetails: undefined,
  getPlaylistTracks: undefined,
  resolveSpotifyUrl: undefined,
  downloadToFolder: undefined,
  app: appDownloads,
};
