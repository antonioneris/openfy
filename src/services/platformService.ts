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
// Whether the desktop's staged batch pipeline (the download queue in the context
// and the screens built on it) works. The phone app downloads collections too,
// through its own native queue: it never uses that pipeline.
export const isOnlineCapable = (): boolean => {
  const { download } = getOnlineServices().capabilities;
  return download.collection && download.target === 'library-folder';
};
