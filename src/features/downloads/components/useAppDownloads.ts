import { useSyncExternalStore } from 'react';
import { getOnlineServices, type DownloadState } from '../../../services/online';

const NONE: Readonly<Record<string, DownloadState>> = {};
const none = () => NONE;
const noSubscription = () => () => {};

/** The downloads not yet in the library; empty where the app has no download queue. */
export function useAppDownloads() {
  const { app } = getOnlineServices();
  const states = useSyncExternalStore(app?.subscribe ?? noSubscription, app?.getStates ?? none);
  return { app, states };
}
