import { useState, useEffect } from 'react';
import { getPlatform, isOnlineCapable } from '../services/platformService';
import type { Platform } from '../services/platformService';

export function usePlatform() {
  const [platform, setPlatform] = useState<Platform>('browser');

  useEffect(() => {
    setPlatform(getPlatform());
  }, []);

  return {
    platform,
    isElectron: platform === 'electron',
    isAndroid: platform === 'android',
    isIos: platform === 'ios',
    isBrowser: platform === 'browser',
    isOnlineCapable: isOnlineCapable(),
  };
}
