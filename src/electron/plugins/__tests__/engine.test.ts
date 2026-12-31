/** @jest-environment node */
import { readFileSync } from 'fs';
import { join } from 'path';
import vm from 'vm';
import { createEngine } from '../engine.cjs';
import { performRequest } from '../network.cjs';

const RUNTIME = readFileSync(join(process.cwd(), 'public/plugin-runtime.js'), 'utf8');

/** Stands for the hidden window: a context with only the language. */
const vmContext = () => {
  const box = vm.createContext(Object.create(null));
  return Promise.resolve({
    evaluate: async (code: string) => vm.runInContext(code, box, { timeout: 500 }),
    destroy: () => {},
  });
};

const manifest = (change: object = {}) => ({
  id: 'com.example.demo', name: 'Demo', version: '1.0.0', apiVersion: 1,
  capabilities: ['search'], hosts: ['api.example.com'], ...change,
});

/** Code whose `search` runs `body` and answers its songs. */
const searching = (body: string) =>
  `openfy.plugin({ async search(args, context) { ${body} } });`;

const active = (body: string, change: object = {}) => ({
  manifest: manifest(change), code: searching(body), settings: {}, sha256: body,
});
const answer = (body = '', init: ResponseInit = {}) => new Response(body, init);
const engine = (fetch: jest.Mock, options: object = {}) =>
  createEngine({ runtime: RUNTIME, createContext: vmContext, fetch, ...options });
const song = (title: string) => `{ songs: [{ id: 'a', title: ${title} }] }`;

describe('engine', () => {
  it('runs rounds of parallel requests, at most 8 at a time', async () => {
    let running = 0;
    let most = 0;
    const fetch = jest.fn(async (url: string) => {
      most = Math.max(most, ++running);
      await new Promise(resolve => setTimeout(resolve, 5));
      running -= 1;
      return answer(new URL(url).pathname.slice(1));
    });
    const plugin = active(`
      let text = '';
      for (let round = 0; round < 2; round++) {
        const all = await Promise.all(Array.from({ length: 20 }, (_, i) => context.fetch('https://api.example.com/' + i)));
        text += all.map(item => item.text).join('');
      }
      return ${song('text')};`);
    const result = await engine(fetch).run(plugin, 'search', { query: 'x' });
    const once = Array.from({ length: 20 }, (_, i) => i).join('');
    expect(result.songs[0].name).toBe(once + once);
    expect(fetch).toHaveBeenCalledTimes(40);
    expect(most).toBe(8);
  });

  it('refuses a server outside the list without touching the network', async () => {
    const fetch = jest.fn();
    const plugin = active(`
      try { await context.fetch('https://evil.com/'); } catch (error) { return ${song("error.code + ' ' + error.message")}; }`);
    const result = await engine(fetch).run(plugin, 'search', { query: 'x' });
    expect(result.songs[0].name).toBe('INVALID_INPUT host not allowed: evil.com');
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['http://api.example.com/', 'https://api.example.com:8443/', 'https://u:p@api.example.com/', 'https://example.com/', 'file:///etc/passwd'])(
    'refuses %s', async url => {
      const fetch = jest.fn();
      const sent = await performRequest({ id: 1, url, method: 'GET', headers: {}, body: null }, ['api.example.com', '*.example.com'].slice(0, 1), { fetch });
      expect(sent.error.code).toBe('INVALID_INPUT');
      expect(fetch).not.toHaveBeenCalled();
    });

  it('does not follow a redirect that leaves the list', async () => {
    const fetch = jest.fn(async () => answer('', { status: 302, headers: { location: 'https://evil.com/x' } }));
    const sent = await performRequest({ id: 1, url: 'https://api.example.com/', method: 'GET', headers: {}, body: null }, ['api.example.com'], { fetch });
    expect(sent.error).toEqual({ code: 'INVALID_INPUT', detail: 'host not allowed: evil.com' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('drops forbidden headers and received cookies', async () => {
    const fetch = jest.fn(async () => answer('ok', { headers: { 'set-cookie': 'a=1', 'X-Mine': '2' } }));
    const headers = { Cookie: 'a', host: 'x', 'Content-Length': '1', Connection: 'x', 'Transfer-Encoding': 'x', 'Origin-Trial': 'x', 'Proxy-Authorization': 'x', 'Sec-Fetch-Mode': 'x', 'Bad Name': 'x', Broken: 'a\r\nb', 'User-Agent': 'me' };
    const sent = await performRequest({ id: 7, url: 'https://api.example.com/', method: 'GET', headers, body: null }, ['api.example.com'], { fetch });
    expect((fetch.mock.calls[0] as unknown[])[1]).toMatchObject({ headers: { 'User-Agent': 'me' }, redirect: 'manual', credentials: 'omit' });
    expect((fetch.mock.calls[0] as { headers: object }[])[1].headers).toEqual({ 'User-Agent': 'me' });
    expect(sent.response.headers['x-mine']).toBe('2');
    expect(sent.response.headers['set-cookie']).toBeUndefined();
  });

  it('passes on the code of the plugin error', async () => {
    const plugin = active(`throw openfy.error('RATE_LIMITED', 'slow down');`);
    await expect(engine(jest.fn()).run(plugin, 'search', { query: 'x' })).rejects.toMatchObject({ code: 'RATE_LIMITED', data: { detail: 'slow down' } });
  });

  it('gives up after the time limit, and the next call works', async () => {
    const plugin = active(`if (args.query === 'stuck') await new Promise(() => {}); return ${song("'ok'")};`);
    const contexts = jest.fn(vmContext);
    const host = createEngine({ runtime: RUNTIME, createContext: contexts, callTimeout: 120 });
    await expect(host.run(plugin, 'search', { query: 'stuck' })).rejects.toMatchObject({ code: 'INTERRUPTED', data: { detail: 'plugin timeout' } });
    expect((await host.run(plugin, 'search', { query: 'x' })).songs[0].name).toBe('ok');
    expect(contexts).toHaveBeenCalledTimes(2);
  });

  it('stops a call that asks for too much', async () => {
    const plugin = active(`for (;;) await context.fetch('https://api.example.com/');`);
    const fetch = jest.fn(async () => answer('x'));
    await expect(engine(fetch).run(plugin, 'search', { query: 'x' })).rejects.toMatchObject({ code: 'INTERRUPTED' });
    expect(fetch).toHaveBeenCalledTimes(400);
  });

  it('needs a plugin that does what is asked, and checks the arguments', async () => {
    const host = engine(jest.fn());
    await expect(host.run(null, 'search', { query: 'x' })).rejects.toMatchObject({ code: 'NO_PLUGIN' });
    await expect(host.run(active(''), 'artist', { id: 'x' })).rejects.toMatchObject({ code: 'NO_PLUGIN' });
    await expect(host.run(active(''), 'search', { query: 1 })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('ends a call when the plugin is turned off, and never loads it again', async () => {
    const destroyed = jest.fn();
    const contexts = jest.fn(async () => ({ ...await vmContext(), destroy: destroyed }));
    const host = createEngine({ runtime: RUNTIME, createContext: contexts });
    const plugin = active(`await new Promise(() => {});`);
    const call = host.run(plugin, 'search', { query: 'x' });
    await new Promise(resolve => setTimeout(resolve, 20));
    host.sync(null);
    await expect(call).rejects.toMatchObject({ code: 'NO_PLUGIN', data: { detail: 'plugin changed' } });
    await expect(host.run(plugin, 'search', { query: 'x' })).rejects.toMatchObject({ code: 'NO_PLUGIN' });
    expect(contexts).toHaveBeenCalledTimes(1);
    expect(destroyed).toHaveBeenCalledTimes(1);
  });

  it('goes on with a call when only the settings change', async () => {
    const host = engine(jest.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 60));
      return answer('ok');
    }));
    const plugin = active(`const sent = await context.fetch('https://api.example.com/'); return ${song('sent.text')};`);
    const call = host.run(plugin, 'search', { query: 'x' });
    await new Promise(resolve => setTimeout(resolve, 20));
    host.sync({ ...plugin, settings: { a: 'b' } });
    expect((await call).songs[0].name).toBe('ok');
  });

  it('starts no request after the deadline', async () => {
    const fetch = jest.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 80));
      return answer('x');
    });
    const plugin = active(`await Promise.all(Array.from({ length: 30 }, () => context.fetch('https://api.example.com/')));`);
    await expect(engine(fetch, { callTimeout: 40 }).run(plugin, 'search', { query: 'x' })).rejects.toMatchObject({ code: 'INTERRUPTED' });
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(fetch).toHaveBeenCalledTimes(8);
  });

  const hanging = (destroy: jest.Mock) => async () => {
    const context = await vmContext();
    return {
      destroy,
      evaluate: (code: string) => (code === '__openfy.ready()' ? new Promise<string>(() => {}) : context.evaluate(code)),
    };
  };
  const source = JSON.stringify({ manifest: manifest(), code: searching('') });

  it('keeps the load deadline while asking what the plugin implements', async () => {
    const destroy = jest.fn();
    const host = createEngine({ runtime: RUNTIME, createContext: hanging(destroy), loadTimeout: 40 });
    await expect(host.inspect(source)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(destroy).toHaveBeenCalled();
  });

  it('closes the context of a preview on dispose', async () => {
    const destroy = jest.fn();
    const host = createEngine({ runtime: RUNTIME, createContext: hanging(destroy) });
    const preview = host.inspect(source);
    await new Promise(resolve => setTimeout(resolve, 20));
    host.dispose();
    await expect(preview).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(destroy).toHaveBeenCalled();
  });

  it('keeps addresses out of error details', async () => {
    const plugin = active(`await context.fetch('https://api.example.com/?key=secret');`);
    const fetch = jest.fn(async () => { throw new Error('cannot reach https://api.example.com/?key=secret'); });
    const sent = await performRequest({ id: 1, url: 'https://api.example.com/', method: 'GET', headers: {}, body: null }, ['api.example.com'], { fetch });
    expect(sent.error.detail).toBe('cannot reach <url>');
    const error = await engine(fetch).run(plugin, 'search', { query: 'x' }).catch(problem => problem);
    expect(JSON.stringify([error.message, error.data])).not.toContain('secret');
  });
});
