import { useEffect, useLayoutEffect, useRef } from 'react';
import type { Playlist, Track } from '../../shared/types';
import { createCarSync } from './carLibrary';
import { OpenFyOnline } from './nativePlugin';
import type { LibraryAccess } from './saveDownload';

/** Android with the plugin: the library Android Auto shows. Enable only once the library has loaded. */
export function useCarLibrary(
  enabled: boolean, tracks: Track[], playlists: Playlist[], autoplay: boolean, library: LibraryAccess,
) {
  const latest = useRef({ library, autoplay });
  const sync = useRef<ReturnType<typeof createCarSync>>(null);
  useLayoutEffect(() => { latest.current = { library, autoplay }; });

  useEffect(() => {
    if (!enabled) return;
    const current = createCarSync(() => latest.current);
    sync.current = current;
    const listener = OpenFyOnline.addListener('libraryChanged', current.applyChanges);
    void listener.then(current.applyChanges).catch(console.error);
    const onVisibility = () => {
      if (document.hidden) current.flush();
      else current.resume();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', current.flush);
    return () => {
      current.stop();
      sync.current = null;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', current.flush);
      void listener.then(handle => handle.remove()).catch(console.error);
    };
  }, [enabled]);

  useEffect(() => { sync.current?.schedule(); }, [enabled, tracks, playlists, autoplay]);
}
