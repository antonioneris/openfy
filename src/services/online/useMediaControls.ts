import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { ActiveView, Track } from '../../shared/types';
import { OpenFyOnline, type MediaAction } from './nativePlugin';
import { hasNativePlugin } from './android';
import { handleBack, closeOverlay } from './androidBack';

async function thumbnail(src?: string): Promise<string> {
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
  playing: boolean;
  duration: number;
  hasNext: boolean;
  hasPrevious: boolean;
  view: ActiveView;
  goBack: () => void;
  next: () => void;
  previous: () => void;
  seek: (seconds: number) => void;
}

const seconds = (value: number) => Number.isFinite(value) ? Math.max(0, Math.min(value, 86400)) : 0;

export function useMediaControls(controls: Controls) {
  const { audio, track, playing, duration, hasNext, hasPrevious } = controls;
  const latest = useRef(controls);
  const android = !window.electronAPI?.isElectron && hasNativePlugin();
  useLayoutEffect(() => { latest.current = controls; });

  useEffect(() => {
    const act = ({ action, position }: MediaAction) => {
      const { audio, next, previous, seek } = latest.current;
      switch (action) {
        case 'play': void audio.current?.play().catch(console.error); break;
        case 'pause': audio.current?.pause(); break;
        case 'next': next(); break;
        case 'previous': previous(); break;
        case 'seek': if (position != null && Number.isFinite(position)) seek(seconds(position)); break;
      }
    };
    if (navigator.mediaSession) {
      const session = navigator.mediaSession;
      session.setActionHandler('play', () => act({ action: 'play' }));
      session.setActionHandler('pause', () => act({ action: 'pause' }));
      session.setActionHandler('nexttrack', () => act({ action: 'next' }));
      session.setActionHandler('previoustrack', () => act({ action: 'previous' }));
      try {
        session.setActionHandler('seekto', ({ seekTime }) => act({ action: 'seek', position: seekTime }));
      } catch {
        // Older WebViews omit seekto.
      }
    }
    if (!android) return;
    const listeners = [
      OpenFyOnline.addListener('mediaAction', act),
      OpenFyOnline.addListener('backPressed', () => {
        const { view, goBack } = latest.current;
        handleBack(view, closeOverlay, goBack, () => void OpenFyOnline.minimizeApp().catch(console.error));
      }),
    ];
    return () => {
      for (const listener of listeners) void listener.then(handle => handle.remove()).catch(console.error);
      void OpenFyOnline.stopPlayback().catch(console.error);
    };
  }, [android]);

  function send(cover?: string) {
    const { track, audio, playing, duration, hasNext, hasPrevious } = latest.current;
    if (!track || !audio.current) return;
    void OpenFyOnline.updatePlayback({
      title: track.title.slice(0, 1000), artist: track.artist.slice(0, 1000), album: track.album.slice(0, 1000),
      playing, duration: seconds(duration), position: seconds(audio.current.currentTime),
      hasNext, hasPrevious, ...(cover !== undefined && { cover }),
    }).catch(console.error);
  }

  useEffect(() => {
    if (!android) return;
    const element = audio.current;
    const onSeek = () => send();
    element?.addEventListener('seeked', onSeek);
    return () => element?.removeEventListener('seeked', onSeek);
  }, [android, audio]);

  useEffect(() => {
    if (!android) return;
    if (track) send();
    else void OpenFyOnline.stopPlayback().catch(console.error);
  }, [android, track, playing, duration, hasNext, hasPrevious]);

  const trackId = track?.id;
  const coverArt = track?.coverArt;
  useEffect(() => {
    if (!android || !trackId) return;
    let cancelled = false;
    send('');
    if (coverArt) {
      void thumbnail(coverArt).then(cover => {
        if (!cancelled && cover) send(cover);
      }).catch(() => undefined);
    }
    return () => { cancelled = true; };
  }, [android, trackId, coverArt]);
}
