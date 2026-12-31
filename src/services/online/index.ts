/**
 * Online features come from the plugin that is on; where downloads go and casting
 * come from the platform. Without a plugin there is no search and no download.
 */
import { activePlugin, useActivePlugin } from '../../plugins/store';
import type { PluginCapability, PluginInfo, PluginLink } from '../../plugins/types';
import type { ElectronAPI } from '../../shared/types/electron-api';
import { appDownloads, type AppDownloads } from './appDownloads';
import { hasNativePlugin } from './android';
import { nativeSource } from './android';
import { desktopSource, downloadToFolder } from './electron';
import type { OnlineCapabilities } from './types';
import type { NativeArtist, NativeArtistPage, NativeCollectionPage, NativeSearchResult } from './nativePlugin';

/** What a plugin answers, on any platform, in the shapes of nativePlugin.ts. */
export interface PluginSourceCalls {
  search(query: string): Promise<NativeSearchResult>;
  suggest(query: string): Promise<{ suggestions: string[]; artists: NativeArtist[] }>;
  artist(id: string): Promise<NativeArtistPage>;
  collection(id: string): Promise<NativeCollectionPage>;
  link(url: string): Promise<{ link: PluginLink | null }>;
}

export interface OnlineServices {
  capabilities: OnlineCapabilities;
  /** Name of the plugin that is on. */
  pluginName?: string;
  search?: PluginSourceCalls['search'];
  autocomplete?: PluginSourceCalls['suggest'];
  getArtist?: (artistId: string) => Promise<{
    artist: NativeArtist;
    songs: NativeArtistPage['songs'];
    albums: NativeArtistPage['albums'];
  }>;
  /** An album or playlist with every track. */
  getCollection?: PluginSourceCalls['collection'];
  resolveLink?: (url: string) => Promise<PluginLink | null>;
  /** capabilities.download.target === 'library-folder' */
  downloadToFolder?: ElectronAPI['downloadSong'];
  /** capabilities.download.target === 'app-storage'; there without a plugin too, for the old queue. */
  app?: AppDownloads;
}

type Platform = 'desktop' | 'phone' | 'none';

function build(platform: Platform, plugin: PluginInfo | null): OnlineServices {
  const can = (capability: PluginCapability) => platform !== 'none' && !!plugin?.capabilities.includes(capability);
  const source = platform === 'desktop' ? desktopSource : nativeSource;
  const search = can('search');
  const audio = can('audio');
  return {
    capabilities: {
      search: { songs: search, artists: search, albums: search, playlists: search, autocomplete: can('suggest') },
      download: {
        single: audio,
        collection: audio && can('collection'),
        target: platform === 'phone' ? 'app-storage' : 'library-folder',
      },
      cast: platform === 'desktop',
    },
    pluginName: platform === 'none' ? undefined : plugin?.name,
    search: search ? source.search : undefined,
    autocomplete: can('suggest') ? source.suggest : undefined,
    getArtist: can('artist') ? async artistId => {
      const { name, thumbnails, songs, albums } = await source.artist(artistId);
      return { artist: { type: 'ARTIST', artistId, name, thumbnails }, songs, albums };
    } : undefined,
    getCollection: can('collection') ? source.collection : undefined,
    resolveLink: can('link') ? async url => (await source.link(url)).link : undefined,
    downloadToFolder: platform === 'desktop' && audio ? downloadToFolder() : undefined,
    app: platform === 'phone' ? appDownloads : undefined,
  };
}

let last: { platform: Platform; plugin: PluginInfo | null; bridge: unknown; services: OnlineServices } | undefined;

export function getOnlineServices(): OnlineServices {
  const platform: Platform = window.electronAPI?.isElectron ? 'desktop' : hasNativePlugin() ? 'phone' : 'none';
  const plugin = activePlugin();
  const bridge = window.electronAPI;
  // The same object while nothing changed, so it can be a dependency of effects.
  if (!last || last.platform !== platform || last.plugin !== plugin || last.bridge !== bridge) {
    last = { platform, plugin, bridge, services: build(platform, plugin) };
  }
  return last.services;
}

/** getOnlineServices() for render: draws again when the plugin changes. */
export function useOnlineServices(): OnlineServices {
  useActivePlugin();
  return getOnlineServices();
}

export * from './types';
export * from './errors';
export type { NativeCollection, NativeCollectionPage, NativeSong } from './nativePlugin';
