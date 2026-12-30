import { untimedLyrics } from '../../../utils/lrcParser';
import { coverBackground, formatTime, lyricWindow } from '../playerUtils';

describe('coverBackground', () => {
  it.each([
    'rgb(255, 255, 255)', 'rgb(255, 255, 0)', 'rgb(255, 150, 100)',
    'rgb(0, 240, 255)', 'rgb(0, 255, 0)', 'rgb(255, 0, 0)', 'rgb(0, 0, 0)',
  ])('keeps white text readable on %s', color => {
    const [r, g, b] = coverBackground(color).match(/\d+/g)!.map(channel => {
      const value = Number(channel) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    expect(1.05 / (luminance + 0.05)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps dark colors and replaces purple', () => {
    expect(coverBackground('rgb(20, 50, 70)')).toBe('rgb(20, 50, 70)');
    expect(coverBackground('rgb(200, 40, 250)')).toBe('rgb(21, 93, 49)');
  });
});

describe('lyricWindow', () => {
  const lines = Array.from({ length: 10 }, (_, index) => ({ time: index + 1, text: String(index) }));

  it.each([[0, -1, 0], [1, 0, 0], [5.9, 4, 2], [10, 9, 5]])('at %s seconds', (time, active, start) => {
    expect(lyricWindow(lines, time)).toEqual({ active, start, preview: lines.slice(start, start + 5) });
  });

  it('shows short and untimed lyrics without highlighting them', () => {
    const preview = untimedLyrics('Um\nDois');
    expect(lyricWindow(preview, 12)).toEqual({ active: -1, start: 0, preview });
    expect(lyricWindow([], 0).preview).toEqual([]);
  });
});

test('formats elapsed time and missing duration', () => {
  expect(formatTime(65.9)).toBe('1:05');
  expect(formatTime(Infinity)).toBe('0:00');
});
