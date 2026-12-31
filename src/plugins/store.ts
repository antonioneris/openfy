/** The installed plugins, kept in memory for every screen. */
import { useSyncExternalStore } from 'react';
import { getPluginHost } from './host';
import type { PluginInfo, PluginList } from './types';

interface Snapshot {
  /** null while the list is being read. */
  plugins: PluginInfo[] | null;
  error: unknown;
}

const NONE: Snapshot = { plugins: [], error: null };
let snapshot: Snapshot = { plugins: null, error: null };
let started = false;
/** Grows with every list received, so a slow first read cannot undo a newer one. */
let version = 0;
const listeners = new Set<() => void>();

function set(next: Snapshot) {
  snapshot = next;
  listeners.forEach(listener => listener());
}

export function applyPlugins({ plugins }: PluginList) {
  version++;
  set({ plugins, error: null });
}

export function loadPlugins() {
  const host = getPluginHost();
  if (!host) return;
  if (!started) {
    started = true;
    host.onChanged(applyPlugins);
  } else {
    set({ plugins: null, error: null });
  }
  const before = version;
  host.listPlugins().then(
    list => { if (version === before) applyPlugins(list); },
    error => {
      console.error('Failed to list plugins:', error);
      if (version === before) set({ plugins: [], error });
    },
  );
}

function getSnapshot(): Snapshot {
  if (!getPluginHost()) return NONE;
  if (!started) loadPlugins();
  return snapshot;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const enabled = (plugins: PluginInfo[] | null) => plugins?.find(plugin => plugin.enabled) ?? null;

export const activePlugin = () => enabled(getSnapshot().plugins);
export const usePlugins = () => useSyncExternalStore(subscribe, getSnapshot);
export const useActivePlugin = () => useSyncExternalStore(subscribe, activePlugin);

/** For tests only. */
export function resetPluginStore() {
  snapshot = { plugins: null, error: null };
  started = false;
  version = 0;
  listeners.clear();
}
