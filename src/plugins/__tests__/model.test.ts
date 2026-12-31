import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import vm from 'vm';

const at = (path: string) => join(process.cwd(), path);
const RUNTIME = readFileSync(at('public/plugin-runtime.js'), 'utf8');

type Api = { check(text: string): string; clean(input: string): string; start(input: string): string; take(call: number): string; deliver(input: string): string };
function context(code = '') {
  const box = vm.createContext(Object.create(null));
  vm.runInContext(RUNTIME + code, box);
  return (box as unknown as { __openfy: Api }).__openfy;
}

// The packed file, as people get it from the documentation.
const output = join(tmpdir(), 'openfy-model-test.openfy-plugin');
execFileSync(process.execPath, [at('scripts/plugin.mjs'), 'pack', at('docs/plugins/modelo'), output]);
const { value: { manifest, code } } = JSON.parse(context().check(readFileSync(output, 'utf8')));

const PAGES: Record<string, unknown> = {
  advancedsearch: { response: { docs: [{ identifier: 'net-1', title: ['Album'], creator: 'Band' }, { identifier: 'bad.id', title: 'No' }] } },
  metadata: { metadata: { title: 'Album', creator: 'Band', date: '2011-05-01' }, files: [
    { name: 'a.flac', source: 'original' },
    { name: 'a 1.mp3', source: 'original', title: 'One', length: '3:07', size: '900' },
    { name: 'a 1_64kb.mp3', source: 'derivative', original: 'a 1.mp3', title: 'One' },
    { name: 'b.mp3', source: 'original', length: '60.4' },
  ] },
};

async function call(kind: string, args: Record<string, unknown>) {
  const api = context(code);
  api.start(JSON.stringify({ call: 1, kind, args }));
  for (;;) {
    await new Promise(resolve => setTimeout(resolve));
    const { requests, result } = JSON.parse(api.take(1));
    if (result?.error) return result;
    if (result) return JSON.parse(context().clean(JSON.stringify({ kind, value: result.value, input: args })));
    api.deliver(JSON.stringify({ call: 1, answers: requests.map(({ id, url }: { id: number; url: string }) => ({
      id, response: { status: 200, url, headers: {}, text: JSON.stringify(PAGES[/archive\.org\/(\w+)/.exec(url)![1]]) },
    })) }));
  }
}

it('declares only its own servers', () => {
  expect(manifest.hosts).toEqual(['archive.org', '*.archive.org']);
});

it('searches, opens an album and finds the audio of a song', async () => {
  const { value: found } = await call('search', { query: 'x' });
  expect(found.albums.map((row: { playlistId: string }) => row.playlistId)).toEqual(['net-1']);

  const { value: album } = await call('collection', { id: 'net-1' });
  expect(album).toMatchObject({ type: 'ALBUM', name: 'Album', year: 2011, artist: { name: 'Band' } });
  expect(album.tracks.map((row: { videoId: string; name: string; duration: number }) => [row.videoId, row.name, row.duration]))
    .toEqual([['net-1-0', 'One', 187], ['net-1-1', 'b', 60]]);

  const { value: audio } = await call('audio', { id: 'net-1-0' });
  expect(audio).toMatchObject({ url: 'https://archive.org/download/net-1/a%201.mp3', format: 'mp3', size: 900 });
  expect((await call('audio', { id: 'net-1-9' })).error.code).toBe('UNAVAILABLE');
});

it('knows its links and leaves the others alone', async () => {
  expect((await call('link', { url: 'https://archive.org/details/net-1' })).value.link).toEqual({ kind: 'collection', id: 'net-1' });
  expect((await call('link', { url: 'https://example.com/' })).value.link).toBeNull();
});
