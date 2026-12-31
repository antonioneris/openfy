/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { downloadAudio } from '../download.cjs';

const FILE = Buffer.from('0123456789abcdef');
const audio = { url: 'https://media.example.com/a', format: 'm4a', headers: { 'User-Agent': 'me', Range: 'no' }, size: null, version: 1, duration: 9, hosts: ['media.example.com'] };

/** A server that answers ranges of `file`; `script` overrides the answer of a request. */
const server = (script: Record<number, number | Buffer> = {}) => {
  let count = 0;
  return jest.fn(async (_url: string, init: { headers: Record<string, string> }) => {
    const override = script[++count];
    if (typeof override === 'number') return new Response('', { status: override });
    const file = override || FILE;
    const [start, end] = init.headers.Range.slice(6).split('-').map(Number);
    const part = file.subarray(start, end + 1);
    return new Response(new Uint8Array(part), { status: 206, headers: { 'content-range': `bytes ${start}-${start + part.length - 1}/${file.length}` } });
  });
};

describe('downloadAudio', () => {
  let folder: string;
  beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'openfy-audio-')); });
  afterEach(() => { fs.rmSync(folder, { recursive: true, force: true }); });

  const run = (fetch: jest.Mock, resolve = jest.fn(async () => audio), options = {}) =>
    downloadAudio({ id: 'song', folder, resolve, fetch, chunk: 4, ...options });

  it('takes the file in ranges, with the headers of the plugin', async () => {
    const fetch = server();
    const result = await run(fetch);
    expect(fs.readFileSync(result.path)).toEqual(FILE);
    expect(path.basename(result.path)).toMatch(/^temp_audio_song_[0-9a-f-]{36}\.m4a$/);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(fetch.mock.calls[0][1].headers).toEqual({ 'User-Agent': 'me', 'Accept-Encoding': 'identity', Range: 'bytes=0-3' });
    expect(fs.readdirSync(folder)).toEqual([path.basename(result.path)]);
  });

  it('asks for a new address after a 403 and goes on where it stopped', async () => {
    const fetch = server({ 3: 403 });
    const resolve = jest.fn(async () => audio);
    const result = await run(fetch, resolve);
    expect(fs.readFileSync(result.path)).toEqual(FILE);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[3][1].headers.Range).toBe('bytes=8-11');
  });

  it('starts over when the new address is of another version', async () => {
    const fetch = server({ 3: 403 });
    const resolve = jest.fn().mockResolvedValueOnce(audio).mockResolvedValue({ ...audio, version: 2 });
    await run(fetch, resolve);
    expect(fetch.mock.calls[3][1].headers.Range).toBe('bytes=0-3');
  });

  it('calls a second refusal at the same byte a rate limit', async () => {
    await expect(run(server({ 3: 403, 4: 403 }))).rejects.toMatchObject({ code: 'RATE_LIMITED', data: { httpStatus: 403, bytes: 8, attempts: 2 } });
    expect(fs.readdirSync(folder)).toEqual([]);
  });

  it('gives up on an address refused from the start', async () => {
    const resolve = jest.fn(async () => audio);
    await expect(run(server({ 1: 403, 2: 410, 3: 404 }), resolve)).rejects.toMatchObject({ code: 'EXTRACTOR_OUTDATED' });
    expect(resolve).toHaveBeenCalledTimes(3);
  });

  it.each([[429, 'RATE_LIMITED'], [503, 'INTERRUPTED'], [500, 'INTERRUPTED'], [418, 'EXTRACTOR_OUTDATED']])('stops at once on %i', async (status, code) => {
    const fetch = server({ 2: status });
    await expect(run(fetch)).rejects.toMatchObject({ code, data: { httpStatus: status, bytes: 4 } });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('starts over once when the size changes, and gives up the second time', async () => {
    const other = Buffer.from('ABCDEFGHIJKLMNOPQRST');
    const result = await run(server({ 2: other }));
    expect(fs.readFileSync(result.path)).toEqual(FILE);
    await expect(run(server({ 2: other, 4: other }))).rejects.toMatchObject({ code: 'INTERRUPTED', data: { detail: 'file size changed' } });
  });

  it('refuses a full disk and a server outside the list', async () => {
    await expect(run(server(), undefined, { freeSpace: async () => 0 })).rejects.toMatchObject({ code: 'NO_SPACE' });
    const fetch = server();
    await expect(run(fetch, jest.fn(async () => ({ ...audio, url: 'https://evil.com/a' })))).rejects.toMatchObject({ code: 'EXTRACTOR_OUTDATED' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('shares one download between calls for the same song', async () => {
    const fetch = server();
    const [first, second] = await Promise.all([run(fetch), run(fetch)]);
    expect(second.path).toBe(first.path);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect((await run(server())).path).not.toBe(first.path);
  });

  it('stops and deletes the partial file when the plugin changes', async () => {
    const abort = new AbortController();
    const files = server();
    const fetch = jest.fn(async (url: string, init: { headers: Record<string, string> }) => {
      if (fetch.mock.calls.length === 2) abort.abort(Object.assign(new Error('plugin changed'), { code: 'NO_PLUGIN' }));
      return files(url, init);
    });
    const resolve = jest.fn(async () => audio);
    await expect(run(fetch, resolve, { signal: abort.signal })).rejects.toMatchObject({ code: 'NO_PLUGIN', message: 'plugin changed' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(folder)).toEqual([]);
  });

  it('refuses a whole file over 16 MB sent instead of a range', async () => {
    const big = Buffer.alloc(16 * 1024 * 1024 + 1);
    const fetch = jest.fn(async () => new Response(big, { headers: { 'content-length': String(big.length) } }));
    await expect(run(fetch)).rejects.toMatchObject({ code: 'INTERRUPTED' });
    expect(fs.readdirSync(folder)).toEqual([]);
  });
});
