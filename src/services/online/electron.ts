/**
 * Desktop: a thin pass-through to window.electronAPI, read at call time. A method
 * is undefined when the preload does not offer it, as callers already expect.
 */
import type { ElectronAPI } from '../../shared/types/electron-api';
import type { OnlineCapabilities } from './types';

const CAPABILITIES: OnlineCapabilities = {
  search: { songs: true, artists: true, albums: true, playlists: true, autocomplete: true },
  download: { single: true, collection: true, target: 'library-folder' },
  spotify: true,
  cast: true,
};

type Method = keyof ElectronAPI;

function pass<K extends Method>(name: K): ElectronAPI[K] | undefined {
  const api = window.electronAPI as unknown as Record<string, unknown> | undefined;
  if (typeof api?.[name] !== 'function') return undefined;
  return ((...args: unknown[]) => {
    const current = window.electronAPI as unknown as Record<string, (...values: unknown[]) => unknown>;
    return current[name](...args);
  }) as ElectronAPI[K];
}

export const electronServices = {
  capabilities: CAPABILITIES,
  get search() { return pass('searchYouTubeMusic'); },
  get autocomplete() { return pass('getSearchAutocomplete'); },
  get getArtist() { return pass('getYtArtistDetails'); },
  get getAlbumTracks() { return pass('getAlbumTracks'); },
  get getPlaylistDetails() { return pass('getPlaylistDetails'); },
  get getPlaylistTracks() { return pass('getPlaylistTracks'); },
  get resolveSpotifyUrl() { return pass('resolveSpotifyUrl'); },
  get downloadToFolder() { return pass('downloadSong'); },
  app: undefined,
};
