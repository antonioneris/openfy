import { useCallback, useEffect, useRef, useState } from 'react';
import { getAppSetting, saveAppSetting } from '../utils/libraryEngine';

export function useAppSetting<T>(key: string, fallback: T) {
  const [value, setValue] = useState(fallback);
  const current = useRef(fallback);
  const pending = useRef<Promise<void> | null>(null);

  useEffect(() => {
    if (pending.current) return;
    pending.current = getAppSetting(key, current.current).then(saved => {
      current.current = saved;
      setValue(saved);
    }).catch(error => console.warn('Could not load setting', key, error));
  }, [key]);

  const update = useCallback((change: (previous: T) => T, persist = true) => {
    pending.current = (pending.current ?? Promise.resolve()).then(async () => {
      const next = change(current.current);
      if (next === current.current) return;
      current.current = next;
      setValue(next);
      if (persist) await saveAppSetting(key, next);
    }).catch(error => console.warn('Could not save setting', key, error));
  }, [key]);

  return [value, update] as const;
}
