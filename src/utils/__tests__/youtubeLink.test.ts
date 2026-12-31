import { findLink } from '../youtubeLink';

describe('findLink', () => {
  it.each([
    ['https://example.com/list?id=1&si=abc', 'https://example.com/list?id=1&si=abc'],
    ['Ouça minha playlist: https://example.com/p/abc. Muito boa!', 'https://example.com/p/abc'],
    ['(HTTPS://example.com/x)', 'HTTPS://example.com/x'],
    ['spotify:https://example.com/y', 'https://example.com/y'],
  ])('finds the address in %s', (text, address) => {
    expect(findLink(text)).toBe(address);
  });

  it('leaves ordinary searches alone', () => {
    for (const text of ['Dream Theater', 'AC/DC list=1', 'www.example.com', 'http://example.com', 'https:// nada']) {
      expect(findLink(text)).toBeNull();
    }
  });
});
