import { useSyncExternalStore } from 'react';
import { useOnlineServices, type DownloadState, type NativeCollection } from '../../../services/online';

const NONE: Readonly<Record<string, DownloadState>> = {};
const NO_COLLECTIONS: readonly NativeCollection[] = [];
const none = () => NONE;
const noCollections = () => NO_COLLECTIONS;
const noSubscription = () => () => {};

/** The downloads not yet in the library; empty where the app has no download queue. */
export function useAppDownloads() {
  const { app } = useOnlineServices();
  const subscribe = app?.subscribe ?? noSubscription;
  const states = useSyncExternalStore(subscribe, app?.getStates ?? none);
  const collections = useSyncExternalStore(subscribe, app?.getCollections ?? noCollections);
  return { app, states, collections };
}
