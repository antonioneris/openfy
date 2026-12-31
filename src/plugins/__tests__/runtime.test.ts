import { readFileSync } from 'fs';
import { join } from 'path';
import vm from 'vm';

const RUNTIME = readFileSync(join(process.cwd(), 'public/plugin-runtime.js'), 'utf8');

type Api = Record<'check' | 'clean' | 'start' | 'deliver', (input: string) => string>
  & { take(call: number): string; ready(): string };

/** A context as bare as the ones of the apps: only the language itself. */
function context(code = '') {
  const box = vm.createContext(Object.create(null));
  vm.runInContext(RUNTIME, box);
  if (code) vm.runInContext(code, box);
  return (box as unknown as { __openfy: Api }).__openfy;
}

const settle = () => new Promise(resolve => setTimeout(resolve));

const manifest = {
  id: 'com.example.demo', name: 'Demo', version: '1.2.0', apiVersion: 1, author: 'Ana',
  description: 'd', capabilities: ['search', 'audio'], hosts: ['example.com', '*.cdn.example.com'],
};
const check = (change: object = {}, code: unknown = 'openfy.plugin({})') =>
  JSON.parse(context().check(JSON.stringify({ manifest: { ...manifest, ...change }, code })));
const clean = (kind: string, value: unknown, input = {}) =>
  JSON.parse(context().clean(JSON.stringify({ kind, value, input })));

describe('check', () => {
  it('reads a package and drops what it does not know', () => {
    const { value } = check({ extra: 1, homepage: 'javascript:alert(1)', name: ' De\u0000mo ' });
    expect(value.manifest).toEqual({
      ...manifest, name: 'De mo', homepage: '', updateUrl: '', settings: [],
    });
  });

  it.each([
    [{ id: '../evil' }], [{ id: 'a/b' }], [{ version: '1' }], [{ name: '' }], [{ apiVersion: 2 }],
    [{ capabilities: [] }], [{ capabilities: ['files'] }], [{ hosts: ['*'] }], [{ hosts: ['localhost'] }],
    [{ hosts: ['127.0.0.1'] }], [{ hosts: ['*.com/'] }], [{ settings: [{ key: '__proto__', label: 'x' }] }],
  ])('refuses %j', change => {
    const { error } = check(change);
    expect(error.code).toBe('INVALID_INPUT');
    expect(error.detail).toMatch(/plugin/i);
  });

  it('refuses text that is not a package, and empty code', () => {
    for (const text of ['', 'x', '[]', '{}', '{"manifest":{}}']) {
      expect(JSON.parse(context().check(text)).error.code).toBe('INVALID_INPUT');
    }
    expect(check({}, ' ').error.code).toBe('INVALID_INPUT');
  });
});

describe('clean', () => {
  const song = { id: 'abc-1', title: 'Song', artist: { id: 'a1', name: 'Band' }, album: 'Record', duration: 61.4,
    images: [{ url: 'https://img.example.com/b', width: 9, height: 9 }, { url: 'https://img.example.com/a', width: 3, height: 3 }, { url: 'http://x.com/c' }] };

  it('turns songs into what the screens read', () => {
    const { value } = clean('search', { songs: [song, { id: '../x', title: 'No' }, null], failed: ['albums', 'other'] });
    expect(value.songs).toEqual([{
      type: 'SONG', videoId: 'abc-1', name: 'Song', artist: { artistId: 'a1', name: 'Band' },
      album: { albumId: '', name: 'Record' }, duration: 61,
      thumbnails: [{ url: 'https://img.example.com/a', width: 3, height: 3 }, { url: 'https://img.example.com/b', width: 9, height: 9 }],
    }]);
    expect(value.failed).toEqual(['albums']);
    expect(value.playlists).toEqual([]);
  });

  it('keeps each song of a list once, under the id that was asked for', () => {
    const { value } = clean('collection', { type: 'album', id: 'other', name: 'Record', year: 2003, skipped: 2, tracks: [song, song, {}] }, { id: 'L1' });
    expect(value).toMatchObject({ type: 'ALBUM', playlistId: 'L1', year: 2003, skipped: 4, truncated: false });
    expect(value.tracks).toHaveLength(1);
  });

  it('refuses audio without https or in an unknown format', () => {
    expect(clean('audio', { url: 'http://example.com/a', format: 'm4a' }).error.code).toBe('EXTRACTOR_OUTDATED');
    expect(clean('audio', { url: 'https://example.com/a', format: 'exe' }).error.code).toBe('UNSUPPORTED_FORMAT');
    expect(clean('audio', { url: 'https://example.com/a', format: 'mp3', headers: { 'X-A': 'b\r\nc', 'bad name': 'x' }, size: 5 }).value)
      .toEqual({ url: 'https://example.com/a', format: 'mp3', headers: { 'X-A': 'b c' }, size: 5, version: 0, duration: null });
  });

  it('drops a duration no song has', () => {
    const { value } = clean('search', { songs: [{ ...song, duration: 90_000 }, { ...song, duration: 86_400 }] });
    expect(value.songs.map((row: { duration: number | null }) => row.duration)).toEqual([null, 86_400]);
  });

  it('reads links', () => {
    expect(clean('link', null).value).toEqual({ link: null });
    expect(clean('link', { type: 'album', id: 'L1' }).value).toEqual({ link: { kind: 'collection', id: 'L1' } });
    expect(clean('link', { message: 'Só com conta.' }).value).toEqual({ link: { kind: 'unsupported', message: 'Só com conta.' } });
  });

  it('has no other kinds', () => {
    expect(clean('constructor', {}).error.code).toBe('INVALID_INPUT');
  });
});

describe('calls', () => {
  it('is ready only for what is a function', () => {
    expect(context('openfy.plugin({ audio() {}, search: 1, other() {} })').ready()).toBe('audio');
    expect(context().ready()).toBe('');
  });

  it('asks the host for the network and goes on with the answers', async () => {
    const api = context(`openfy.plugin({ async search({ query }, { fetch, settings }) {
      const [a, b] = await Promise.all([fetch('https://example.com/' + query), fetch({ url: 'https://example.com/b', body: '{}' })]);
      return { songs: [a.text, b.status, settings.key] };
    } })`);
    expect(api.ready()).toBe('search');
    api.start(JSON.stringify({ call: 1, kind: 'search', args: { query: 'q' }, settings: { key: 'k' } }));
    await settle();
    const { requests, result } = JSON.parse(api.take(1));
    expect(result).toBeNull();
    expect(requests).toEqual([
      { id: 1, url: 'https://example.com/q', method: 'GET', headers: {}, body: null },
      { id: 2, url: 'https://example.com/b', method: 'POST', headers: {}, body: '{}' },
    ]);
    api.deliver(JSON.stringify({ call: 1, answers: [{ id: 1, response: { text: 'x' } }, { id: 2, response: { status: 404 } }] }));
    await settle();
    expect(JSON.parse(api.take(1))).toEqual({ requests: [], result: { value: { songs: ['x', 404, 'k'] } } });
  });

  it('reports the error the plugin chose, and any other as outdated', async () => {
    const api = context(`openfy.plugin({
      search() { throw openfy.error('UNAVAILABLE', 'gone https://a.com/?sig=secret'); }, audio() { return null.x; }, link: ({}, { fetch }) => fetch('https://a.com') })`);
    ['search', 'audio', 'link', 'artist'].forEach((kind, call) => api.start(JSON.stringify({ call, kind, args: {} })));
    await settle();
    expect(JSON.parse(api.take(0)).result.error).toEqual({ code: 'UNAVAILABLE', detail: 'gone <url>' });
    expect(JSON.parse(api.take(1)).result.error.code).toBe('EXTRACTOR_OUTDATED');
    expect(JSON.parse(api.take(3)).result.error.code).toBe('EXTRACTOR_OUTDATED');
    const [request] = JSON.parse(api.take(2)).requests;
    api.deliver(JSON.stringify({ call: 2, answers: [{ id: request.id, error: { code: 'OFFLINE', detail: 'x' } }] }));
    await settle();
    expect(JSON.parse(api.take(2)).result.error.code).toBe('OFFLINE');
  });

  it('encodes base64 like everyone else', () => {
    const api = context(`openfy.plugin({ search: () => ['', 'a', 'ab', 'abc', 'é:ç'].map(openfy.base64) })`);
    api.start(JSON.stringify({ call: 1, kind: 'search', args: {} }));
    return settle().then(() => {
      expect(JSON.parse(api.take(1)).result.value).toEqual(['', 'a', 'ab', 'abc', 'é:ç'].map(t => Buffer.from(t).toString('base64')));
    });
  });
});
