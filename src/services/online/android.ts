/** Android: the native OpenFyOnline plugin. Searches songs and artists, downloads single songs. */
import { Capacitor } from '@capacitor/core';
import { NATIVE_PLUGIN_NAME, OpenFyOnline } from './nativePlugin';
import { appDownloads } from './appDownloads';
import type { OnlineCapabilities } from './types';

const CAPABILITIES: OnlineCapabilities = {
  search: { songs: true, artists: true, albums: false, playlists: false, autocomplete: false },
  download: { single: true, collection: false, target: 'app-storage' },
  spotify: false,
  cast: false,
};

/** True only inside the app build that ships the plugin; the user agent does not count. */
export const hasNativePlugin = () => Capacitor.isPluginAvailable(NATIVE_PLUGIN_NAME);

export const androidServices = {
  capabilities: CAPABILITIES,
  // Albums and playlists cannot be opened yet, so they are not offered.
  search: async (query: string) => {
    const { songs, artists, failed } = await OpenFyOnline.search({ query });
    return {
      songs, artists, albums: [], playlists: [],
      failed: failed.filter(section => section === 'songs' || section === 'artists'),
    };
  },
  autocomplete: undefined,
  getArtist: async (artistId: string) => {
    const { name, thumbnails, songs } = await OpenFyOnline.getArtist({ artistId });
    return { artist: { type: 'ARTIST' as const, artistId, name, thumbnails }, songs, albums: [] };
  },
  getAlbumTracks: undefined,
  getPlaylistDetails: undefined,
  getPlaylistTracks: undefined,
  resolveSpotifyUrl: undefined,
  downloadToFolder: undefined,
  app: appDownloads,
};
