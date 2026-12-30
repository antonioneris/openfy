import { getOnlineServices } from './online';

export type Platform = 'electron' | 'android' | 'browser';

let cachedPlatform: Platform | null = null;

export function getPlatform(): Platform {
  if (cachedPlatform) return cachedPlatform;
  if (window.electronAPI?.isElectron) {
    cachedPlatform = 'electron';
  } else if (/android/i.test(navigator.userAgent)) {
    cachedPlatform = 'android';
  } else {
    cachedPlatform = 'browser';
  }
  return cachedPlatform;
}

export const isElectron = (): boolean => getPlatform() === 'electron';
export const isAndroid = (): boolean => getPlatform() === 'android';
// Albums and playlists need the staged batch pipeline; single-song features ask
// getOnlineServices().capabilities directly.
export const isOnlineCapable = (): boolean => getOnlineServices().capabilities.download.collection;
