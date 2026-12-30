import { Capacitor } from '@capacitor/core';
import { getOnlineServices } from './online';

export type Platform = 'electron' | 'android' | 'ios' | 'browser';

let cachedPlatform: Platform | null = null;

export function getPlatform(): Platform {
  if (cachedPlatform) return cachedPlatform;
  if (window.electronAPI?.isElectron) {
    cachedPlatform = 'electron';
  } else if (/android/i.test(navigator.userAgent)) {
    cachedPlatform = 'android';
  } else if (Capacitor.getPlatform() === 'ios') {
    // The app only: Safari on an iPhone is a browser like any other.
    cachedPlatform = 'ios';
  } else {
    cachedPlatform = 'browser';
  }
  return cachedPlatform;
}

export const isElectron = (): boolean => getPlatform() === 'electron';
export const isAndroid = (): boolean => getPlatform() === 'android';
export const isIos = (): boolean => getPlatform() === 'ios';
/** The phone app, which keeps its music in its own storage. */
export const isPhone = (): boolean => isAndroid() || isIos();
// Whether the desktop's staged batch pipeline (the download queue in the context
// and the screens built on it) works. The phone app downloads collections too,
// through its own native queue: it never uses that pipeline.
export const isOnlineCapable = (): boolean => {
  const { download } = getOnlineServices().capabilities;
  return download.collection && download.target === 'library-folder';
};
