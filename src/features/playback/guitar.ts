import type { NativeLoop } from '../../services/online/nativePlugin';

/** +3, −2 or 0, in semitones. */
export const formatPitch = (pitch: number) => (pitch > 0 ? '+' : pitch < 0 ? '−' : '') + Math.abs(pitch);

/** 1:05,3 */
export function formatTenths(seconds: number) {
  const tenths = Math.round(seconds * 10);
  const rest = tenths % 600;
  return `${Math.floor(tenths / 600)}:${String(Math.floor(rest / 10)).padStart(2, '0')},${rest % 10}`;
}

/** Where the part marked is on the timeline, in percent. */
export function loopSpan(loop: NativeLoop | null | undefined, duration: number) {
  if (!loop || !(duration > 0)) return null;
  const left = Math.min(100, loop.a / duration * 100);
  return { left, width: loop.b === null ? 0 : Math.min(100, loop.b / duration * 100) - left };
}
