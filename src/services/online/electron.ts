/** Desktop: the plugin runs in the main process; downloads go to the library folder. */
import type { ElectronAPI } from '../../shared/types/electron-api';
import { unwrap } from '../../plugins/host';
import type { PluginCapability } from '../../plugins/types';
import type { PluginSourceCalls } from './index';

async function call<T>(kind: Exclude<PluginCapability, 'audio'>, args: Record<string, string>): Promise<T> {
  return unwrap(await window.electronAPI!.plugins!.call(kind, args)) as T;
}

export const desktopSource: PluginSourceCalls = {
  search: query => call('search', { query }),
  suggest: query => call('suggest', { query }),
  artist: id => call('artist', { id }),
  collection: id => call('collection', { id }),
  link: url => call('link', { url }),
};

/** Read at call time; undefined when the preload does not offer it. */
export function downloadToFolder(): ElectronAPI['downloadSong'] | undefined {
  if (typeof window.electronAPI?.downloadSong !== 'function') return undefined;
  return options => window.electronAPI!.downloadSong(options);
}
