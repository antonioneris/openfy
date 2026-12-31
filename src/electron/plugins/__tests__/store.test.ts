/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';
import vm from 'vm';
import { createEngine } from '../engine.cjs';
import { createStore } from '../store.cjs';

const RUNTIME = fs.readFileSync(path.join(process.cwd(), 'public/plugin-runtime.js'), 'utf8');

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


const settings = [{ key: 'user', label: 'User' }, { key: 'token', label: 'Token', secret: true }];
const pack = (change: object = {}, code = 'openfy.plugin({ search() {} });') =>
  JSON.stringify({ manifest: manifest({ settings, ...change }), code });

describe('store', () => {
  let directory: string;
  const onChange = jest.fn();
  let remote = '';
  const fetch = jest.fn(async () => new Response(remote));
  const open = () => createStore({ directory, onChange, fetch, engine: createEngine({ runtime: RUNTIME, createContext: vmContext }) });

  beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'openfy-plugins-')); });
  afterEach(() => { fs.rmSync(directory, { recursive: true, force: true }); });

  it('previews, installs, configures, updates and removes', async () => {
    const store = open();
    const { preview } = await store.preview({ data: pack({ updateUrl: 'https://plugins.example.org/demo' }) });
    expect(preview).toMatchObject({ installedVersion: null, newHosts: [] });
    expect(() => store.install({ token: 'wrong' })).toThrow('preview');
    expect(store.list().plugins).toEqual([]);

    expect(store.install({ token: preview.token }).plugins[0]).toMatchObject({ enabled: true, filled: [] });
    expect(onChange).toHaveBeenCalled();

    const set = store.setSettings({ id: preview.manifest.id, values: { user: 'ana', token: 's3cret' } });
    expect(set.plugins[0]).toMatchObject({ values: { user: 'ana', token: '' }, filled: ['user', 'token'] });
    expect(JSON.stringify(set)).not.toContain('s3cret');
    expect(() => store.setSettings({ id: preview.manifest.id, values: { other: 'x' } })).toThrow();
    expect(() => store.setSettings({ id: preview.manifest.id, values: { user: 'x'.repeat(501) } })).toThrow();

    expect(store.setEnabled({ id: preview.manifest.id, enabled: false }).plugins[0].enabled).toBe(false);
    expect(store.active()).toBeNull();

    remote = pack();
    expect(await store.preview({ updateOf: preview.manifest.id })).toEqual({ preview: null });
    remote = pack({ id: 'com.example.other', version: '2.0.0' });
    await expect(store.preview({ updateOf: preview.manifest.id })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    remote = pack({ version: '1.10.0', hosts: ['api.example.com', 'new.example.com'] });
    const update = (await store.preview({ updateOf: preview.manifest.id })).preview;
    expect(update).toMatchObject({ installedVersion: '1.0.0', newHosts: ['new.example.com'] });
    // An update keeps it off, with its settings.
    const after = store.install({ token: update.token }).plugins[0];
    expect(after).toMatchObject({ version: '1.10.0', enabled: false, filled: ['user', 'token'] });
    expect(fs.readdirSync(directory).filter(name => name.endsWith('.tmp'))).toEqual([]);

    expect(store.remove({ id: preview.manifest.id }).plugins).toEqual([]);
  });

  it('keeps one plugin on at a time', async () => {
    const store = open();
    for (const id of ['com.example.a', 'com.example.b']) {
      store.install({ token: (await store.preview({ data: pack({ id }) })).preview.token });
    }
    expect(store.list().plugins.map((item: { enabled: boolean }) => item.enabled)).toEqual([false, true]);
  });

  it.each([
    ['does not load', 'openfy.plugin({'],
    ['does not implement what it declares', 'openfy.plugin({})'],
  ])('refuses code that %s', async (_, code) => {
    await expect(open().preview({ data: pack({}, code) })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('refuses ids that leave the folder and local package addresses', async () => {
    const store = open();
    expect(() => store.remove({ id: '../x' })).toThrow();
    for (const url of ['http://example.org/a', 'https://127.0.0.1/a', 'https://localhost/a', 'https://printer.local/a']) {
      await expect(store.preview({ url })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
  });

  it('drops a value when its field stops or starts being secret', async () => {
    const store = open();
    const id = 'com.example.demo';
    const install = async (change: object) => store.install({ token: (await store.preview({ data: pack(change) })).preview.token });
    await install({});
    store.setSettings({ id, values: { user: 'ana', token: 's3cret' } });
    const after = await install({ version: '2.0.0', settings: [{ key: 'user', label: 'User' }, { key: 'token', label: 'Token' }] });
    expect(after.plugins[0]).toMatchObject({ filled: ['user'], values: { token: '' } });
    expect(store.active().settings).toEqual({ user: 'ana' });
  });

  it.each([
    [['a.com'], ['*.a.com'], ['*.a.com']],
    [['*.a.com'], ['a.com'], ['a.com']],
    [['*.a.com'], ['x.a.com', '*.x.a.com', '*.a.com'], []],
    [['x.a.com'], ['*.x.a.com', 'y.a.com'], ['*.x.a.com', 'y.a.com']],
  ])('from %j to %j the new servers are %j', async (before, after, added) => {
    const store = open();
    store.install({ token: (await store.preview({ data: pack({ hosts: before }) })).preview.token });
    const { preview } = await store.preview({ data: pack({ hosts: after, version: '2.0.0' }) });
    expect(preview.newHosts).toEqual(added);
  });
});
