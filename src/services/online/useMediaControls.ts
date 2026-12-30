import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { ActiveView, Track } from '../../shared/types';
import { OpenFyOnline } from './nativePlugin';
import { hasNativePlugin } from './android';
import { isAndroid } from '../platformService';
import { handleBack, closeOverlay } from './androidBack';
import { isOutsideLibrary } from '../../features/playback/nativePlayer';

export async function thumbnail(src?: string): Promise<string> {
  if (!src) return '';
  const image = new Image();
  image.crossOrigin = 'anonymous';
  image.src = src;
  await image.decode();
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 320 / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
  const data = canvas.toDataURL('image/jpeg', 0.8).split(',')[1];
  return data && data.length <= 200000 ? data : '';
}

interface Controls {
  audio: RefObject<HTMLAudioElement | null>;
  track: Track | null;
  nextTrack?: Track;
  view: ActiveView;
  goBack: () => void;
  next: () => void;
  previous: () => void;
  seek: (seconds: number) => void;
}

function useTrackCover(enabled: boolean, track?: Track | null) {
  const trackId = track?.id;
  const source = track?.coverArt;
  // A song still downloading has no cover here; an empty one would remove the native one.
  const known = !track || !isOutsideLibrary(track);
  useEffect(() => {
    if (!enabled || !trackId || !known) return;
    let cancelled = false;
    void thumbnail(source).catch(() => '').then(cover => {
      if (!cancelled) return OpenFyOnline.setTrackCover({ trackId, cover });
    }).catch(console.error);
    return () => { cancelled = true; };
  }, [enabled, trackId, source, known]);
}

export function useMediaControls(controls: Controls) {
  const latest = useRef(controls);
  const android = !window.electronAPI?.isElectron && isAndroid() && hasNativePlugin();
  useLayoutEffect(() => { latest.current = controls; });

  useEffect(() => {
    if (android) {
      const listener = OpenFyOnline.addListener('backPressed', () => {
        const { view, goBack } = latest.current;
        handleBack(view, closeOverlay, goBack, () => void OpenFyOnline.minimizeApp().catch(console.error));
      });
      return () => { void listener.then(handle => handle.remove()).catch(console.error); };
    }
    const session = navigator.mediaSession;
    if (!session) return;
    session.setActionHandler('play', () => void latest.current.audio.current?.play().catch(console.error));
    session.setActionHandler('pause', () => latest.current.audio.current?.pause());
    session.setActionHandler('nexttrack', () => latest.current.next());
    session.setActionHandler('previoustrack', () => latest.current.previous());
    try {
      session.setActionHandler('seekto', ({ seekTime }) => {
        if (seekTime != null && Number.isFinite(seekTime)) latest.current.seek(Math.max(0, Math.min(seekTime, 86400)));
      });
    } catch {
      // Older WebViews omit seekto.
    }
  }, [android]);

  useTrackCover(android, controls.track);
  useTrackCover(android && controls.nextTrack?.id !== controls.track?.id, controls.nextTrack);
}
