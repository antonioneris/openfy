import { act, renderHook, waitFor } from '@testing-library/react';
import { resetPluginStore, useActivePlugin, usePlugins } from '../store';
import type { PluginList } from '../types';

const plugin = (id: string, enabled: boolean) => ({ id, name: id, enabled, capabilities: [] });
let changed: (list: PluginList) => void;

const bridge = (listPlugins: () => Promise<unknown>) => Object.defineProperty(window, 'electronAPI', {
  configurable: true,
  value: { isElectron: true, plugins: { listPlugins, onChanged: (callback: typeof changed) => { changed = callback; } } },
});

afterEach(() => {
  resetPluginStore();
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: undefined });
});

it('is null while loading, then follows the host events', async () => {
  bridge(async () => ({ value: { plugins: [plugin('a', false), plugin('b', true)] } }));
  const { result } = renderHook(() => ({ list: usePlugins(), active: useActivePlugin() }));
  expect(result.current.list.plugins).toBeNull();
  await waitFor(() => expect(result.current.active?.id).toBe('b'));

  act(() => changed({ plugins: [] }));
  expect(result.current.list.plugins).toEqual([]);
  expect(result.current.active).toBeNull();
});

it('keeps the error of a list that could not be read', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  bridge(async () => ({ error: { code: 'UNKNOWN', message: 'quebrou' } }));
  const { result } = renderHook(() => usePlugins());
  await waitFor(() => expect(result.current.error).toMatchObject({ code: 'UNKNOWN' }));
  expect(result.current.plugins).toEqual([]);
});

it('has no plugins in a browser', () => {
  const { result } = renderHook(() => usePlugins());
  expect(result.current.plugins).toEqual([]);
});
