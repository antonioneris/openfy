import type { LyricLine } from '../../utils/lrcParser';

export function coverBackground(color: string) {
  const channels = color.match(/\d+/g)?.map(Number);
  if (!channels || channels.length !== 3) return '#535353';
  const [red, green, blue] = channels;
  if (blue > green && red > green) return 'rgb(21, 93, 49)';

  // White needs a relative luminance of at most 0.183 for 4.5:1 contrast.
  const linear = channels.map(value => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  const scale = Math.min(1, Math.sqrt(0.18 / luminance));
  return `rgb(${channels.map(value => Math.floor(value * scale)).join(', ')})`;
}

export function lyricWindow(lines: LyricLine[], time: number) {
  const active = lines.findLastIndex(line => Number.isFinite(line.time) && line.time <= time);
  const start = Math.max(0, Math.min(active - 2, lines.length - 5));
  return { active, start, preview: lines.slice(start, start + 5) };
}

export function formatTime(time: number) {
  if (!Number.isFinite(time) || time < 0) return '0:00';
  return `${Math.floor(time / 60)}:${String(Math.floor(time % 60)).padStart(2, '0')}`;
}
