import { formatPitch, formatTenths, loopSpan } from '../guitar';

test('shows the pitch with its sign', () => {
  expect([3, 0, -2].map(formatPitch)).toEqual(['+3', '0', '−2']);
});

test('shows tenths without a 60th second', () => {
  expect([0, 9.94, 59.96, 65.3, 600].map(formatTenths)).toEqual(['0:00,0', '0:09,9', '1:00,0', '1:05,3', '10:00,0']);
});

test('places the loop on the timeline', () => {
  expect(loopSpan({ a: 50, b: 100 }, 200)).toEqual({ left: 25, width: 25 });
  expect(loopSpan({ a: 50, b: null }, 200)).toEqual({ left: 25, width: 0 });
  expect(loopSpan({ a: 50, b: 100 }, 0)).toBeNull();
  expect(loopSpan(null, 200)).toBeNull();
});
