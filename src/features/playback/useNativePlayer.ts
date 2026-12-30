import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { OpenFyOnline, type NativeLoop, type NativePlayerError } from '../../services/online/nativePlugin';
import type { Track } from '../../shared/types';
import { createNativePlayer, positionAt, trackFor } from './nativePlayer';
import { createAudioCopies } from './audioCopies';
import { syncListening, type applyListening } from './nativeListening';
import { remainingSeconds, type SleepTimer } from './useSleepTimer';

type Snapshot = NonNullable<ReturnType<typeof createNativePlayer>['state']>;
type Options = {
  enabled: boolean;
  loaded: boolean;
  tracks: Track[];
  getTracks(): Track[];
  autoplay: boolean;
  updateCopy(id: string, copy: Pick<Track, 'audioFile' | 'audioHash'>): void;
  updateListening(result: ReturnType<typeof applyListening>): void;
  noSpace(): void;
  missing(track: Track): void;
  error(track: Track, error: NativePlayerError): void;
  refused(error: unknown): void;
};

export function useNativePlayer(options: Options) {
  const { enabled, loaded, tracks, autoplay } = options;
  const [latest] = useState(() => {
    let current = options;
    return { get: () => current, update: (next: Options) => { current = next; } };
  });
  useLayoutEffect(() => { latest.update(options); });
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [now, setNow] = useState(Date.now);
  const [nextId, setNextId] = useState<string>();
  const [copies] = useState(() => createAudioCopies({
    getTracks: () => latest.get().getTracks(),
    update: (id, copy) => latest.get().updateCopy(id, copy),
    noSpace: () => latest.get().noSpace(),
  }));
  const [player] = useState(() => createNativePlayer({
    tracks: () => latest.get().getTracks(),
    autoplay: () => latest.get().autoplay,
    publish: setSnapshot,
    next: setNextId,
    copy: copies.prioritize,
    missing: track => { if (!copies.full) latest.get().missing(track); },
    failed: error => console.error('Erro no player nativo:', error),
    refused: error => latest.get().refused(error),
  }));

  useEffect(() => {
    if (!enabled || !loaded) return;
    const timer = window.setTimeout(copies.start, 0);
    return () => window.clearTimeout(timer);
  }, [enabled, loaded, copies]);

  useEffect(() => {
    if (!enabled || !loaded) return;
    let active = true;
    let syncing = false;
    let dirty = false;
    function sync() {
      if (!active) return;
      if (syncing) {
        dirty = true;
        return;
      }
      syncing = true;
      void syncListening(result => latest.get().updateListening(result)).catch(console.error).finally(() => {
        syncing = false;
        if (dirty) {
          dirty = false;
          sync();
        }
      });
    }
    const resume = () => {
      if (document.hidden) return;
      void player.refresh();
      sync();
    };
    const listeners = [
      OpenFyOnline.addListener('playerChanged', event => {
        if (!active) return;
        player.changed(event);
        if (!document.hidden) sync();
      }),
      OpenFyOnline.addListener('playerError', error => {
        if (!active) return;
        const track = latest.get().getTracks().find(t => t.id === error.trackId);
        if (track) latest.get().error(track, error);
      }),
    ];
    void Promise.all(listeners).then(() => { if (active) resume(); }).catch(console.error);
    const interval = window.setInterval(() => { if (!document.hidden && player.state?.playing) sync(); }, 10000);
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', resume);
    return () => {
      active = false;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pageshow', resume);
      for (const listener of listeners) void listener.then(handle => handle.remove()).catch(console.error);
    };
  }, [enabled, loaded, player, latest]);

  useEffect(() => {
    if (enabled && loaded) player.libraryChanged();
  }, [enabled, loaded, player, tracks, autoplay]);

  useEffect(() => {
    if (!snapshot || (!snapshot.playing && typeof snapshot.sleep !== 'number')) return;
    let timer = 0;
    const tick = () => {
      window.clearInterval(timer);
      if (document.hidden) return;
      setNow(Date.now());
      timer = window.setInterval(() => setNow(Date.now()), 250);
    };
    tick();
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [snapshot]);

  const items = snapshot?.items;
  const queue = useMemo(() => {
    if (!items) return [];
    const byId = new Map(tracks.map(track => [track.id, track]));
    return items.map(item => trackFor(item, byId));
  }, [items, tracks]);
  const queueIndex = snapshot?.index ?? -1;
  const currentTime = snapshot ? positionAt(snapshot, now) : 0;
  const timer = snapshot?.sleep ?? null;
  const remaining = remainingSeconds(timer, now, snapshot?.duration ?? 0, currentTime);

  return {
    player, copies, queue, queueIndex, currentTime,
    currentTrack: queue[queueIndex] ?? null,
    nextTrack: queue[queueIndex + 1] ?? tracks.find(t => t.id === nextId),
    duration: snapshot?.duration ?? 0,
    isPlaying: snapshot?.playing ?? false,
    isShuffle: snapshot?.shuffle ?? false,
    repeatMode: snapshot?.repeat ?? 'none',
    sleep: {
      timer, remaining: remaining === null ? null : Math.ceil(remaining),
      start: (sleep: SleepTimer) => { void player.options({ sleep }); },
      onEnded: () => false,
    },
    guitar: {
      on: snapshot?.guitar ?? false,
      pitch: snapshot?.pitch ?? 0,
      loop: snapshot?.loop ?? null,
      setOn: (guitar: boolean) => { void player.options({ guitar }); },
      setPitch: (pitch: number) => { void player.options({ pitch }); },
      mark: () => { void player.command({ action: 'markLoop' }); },
      setLoop: (loop: NativeLoop | null) => {
        void player.command(loop ? { action: 'setLoop', ...loop } : { action: 'clearLoop' });
      },
    },
  };
}
