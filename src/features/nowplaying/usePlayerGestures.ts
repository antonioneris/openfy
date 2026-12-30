import { useEffect, useRef, type RefObject } from 'react';
import { useMediaLibrary } from '../../context/MediaLibraryContext';

export function usePlayerGestures(page: RefObject<HTMLDivElement | null>) {
  const { goBack, playNext, playPrev } = useMediaLibrary();
  const actions = useRef({ goBack, playNext, playPrev });
  useEffect(() => { actions.current = { goBack, playNext, playPrev }; });

  useEffect(() => {
    const element = page.current!;
    let start: { x: number; y: number; cover: boolean; atTop: boolean } | null = null;
    let direction: 'down' | 'side' | null = null;

    function reset() {
      start = null;
      direction = null;
      element.style.transition = '';
      element.style.translate = '';
    }

    function onStart(event: TouchEvent) {
      const target = event.target as Element;
      if (event.touches.length !== 1 || target.closest('button, input, dialog')) return reset();
      const touch = event.touches[0];
      start = {
        x: touch.clientX, y: touch.clientY,
        cover: !!target.closest('[data-player-cover]'), atTop: element.scrollTop <= 0,
      };
      direction = null;
    }

    function onMove(event: TouchEvent) {
      if (!start || !event.cancelable) return;
      const dx = event.touches[0].clientX - start.x;
      const dy = event.touches[0].clientY - start.y;
      if (!direction) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return;
        if (start.cover && Math.abs(dx) > Math.abs(dy)) direction = 'side';
        else if (start.atTop && dy > Math.abs(dx)) direction = 'down';
        else return reset();
      }
      event.preventDefault();
      if (direction === 'down') {
        element.style.transition = 'none';
        element.style.translate = '0 ' + Math.max(0, dy) + 'px';
      }
    }

    function onEnd(event: TouchEvent) {
      if (!start) return;
      const dx = event.changedTouches[0].clientX - start.x;
      const dy = event.changedTouches[0].clientY - start.y;
      if (direction !== 'side' && start.atTop && dy > 80 && dy > Math.abs(dx)) actions.current.goBack();
      else if (direction !== 'down' && start.cover && Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy)) {
        if (dx < 0) actions.current.playNext();
        else actions.current.playPrev();
      }
      reset();
    }

    element.addEventListener('touchstart', onStart);
    element.addEventListener('touchmove', onMove, { passive: false });
    element.addEventListener('touchend', onEnd);
    element.addEventListener('touchcancel', reset);
    return () => {
      element.removeEventListener('touchstart', onStart);
      element.removeEventListener('touchmove', onMove);
      element.removeEventListener('touchend', onEnd);
      element.removeEventListener('touchcancel', reset);
    };
  }, [page]);
}
