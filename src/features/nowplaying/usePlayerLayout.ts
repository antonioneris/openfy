import { useEffect, useState } from 'react';
import { getDominantColor } from '../../utils/colorExtractor';
import { coverBackground } from './playerUtils';

export const miniPlayerQuery = '(max-width: 768px)';
export const nowPlayingQuery = miniPlayerQuery + ', (max-height: 500px)';

export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const media = window.matchMedia?.(query);
    if (!media) return;
    const update = () => setMatches(media.matches);
    media.addEventListener('change', update);
    update();
    return () => media.removeEventListener('change', update);
  }, [query]);
  return matches;
}

export function useCoverBackground(src?: string) {
  const [color, setColor] = useState('#535353');
  useEffect(() => {
    let current = true;
    getDominantColor(src).then(value => {
      if (current) setColor(coverBackground(value));
    });
    return () => { current = false; };
  }, [src]);
  return color;
}
