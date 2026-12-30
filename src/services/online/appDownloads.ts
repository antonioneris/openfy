/**
 * Downloads into app storage. The queue belongs to the native side and survives
 * the app; this mirrors it for the screens and moves finished songs into the
 * library. A job is only forgotten (acknowledged) once the library has it saved.
 */
import {
  OpenFyOnline,
  type NativeAudioFile,
  type NativeCollection,
  type NativeDownloadRequest,
  type NativeJob,
} from './nativePlugin';
import { toFailure } from './errors';
import type { DownloadFailure, DownloadRequest, DownloadState } from './types';

/** A job whose file is ready. */
export type FinishedJob = NativeJob & { result: NonNullable<NativeJob['result']> };

/**
 * Adds finished files to the library and brings the playlists of the collections
 * up to date, in one write; throws if it cannot.
 */
export type SaveDownloads = (jobs: FinishedJob[], collections: NativeCollection[]) => Promise<void>;

export type DownloadOutcome = { ok: true } | { ok: false; error: DownloadFailure };

// Media3 supports the WebM/Opus fallback independently of the WebView.
const canPlayWebm = () => true;

const toNative = (request: DownloadRequest, allowWebm: boolean): NativeDownloadRequest => ({
  videoId: request.videoId,
  title: request.name,
  artist: request.artist,
  album: request.album,
  ...(request.albumArtist && { albumArtist: request.albumArtist }),
  coverUrl: request.coverUrl,
  duration: request.duration,
  allowWebm,
});

export function createAppDownloads() {
  // One entry per song not yet in the library. Changed in place; screens get a
  // copy, made at most once per burst of changes.
  const jobs = new Map<string, DownloadState>();
  const collections = new Map<string, NativeCollection>();
  let states: Readonly<Record<string, DownloadState>> = {};
  let collectionList: readonly NativeCollection[] = [];
  let statesChanged = false;
  let collectionsChanged = false;
  let notifying = false;
  const listeners = new Set<() => void>();
  const waiters = new Map<string, ((outcome: DownloadOutcome) => void)[]>();
  const requests = new Map<string, NativeDownloadRequest>();
  /** Finished jobs not yet saved, so saving can be retried without downloading. */
  const finished = new Map<string, FinishedJob>();
  /** Finished jobs waiting for the next write, and the ones in the current one. */
  const ready = new Set<string>();
  const inFlight = new Set<string>();
  const enqueuing = new Set<string>();
  const cancelled = new Set<string>();
  /** Collections the user gave up on; a list read earlier must not bring them back. */
  const dropped = new Set<string>();
  /** When each video was last changed by an event or the user; an older list must not undo it. */
  const touched = new Map<string, number>();
  let clock = 0;
  let saveDownloads: SaveDownloads | null = null;
  let beforeDownload: (() => Promise<void>) | null = null;
  let playlistsStale = false;
  /** Whether the queue was read: until then the collections of a finished job are unknown. */
  let hasListed = false;
  let flushScheduled = false;
  let saveChain: Promise<void> = Promise.resolve();
  let subscription: Promise<unknown> | null = null;

  const touch = (videoId: string) => touched.set(videoId, ++clock);

  function notify() {
    if (notifying) return;
    notifying = true;
    queueMicrotask(() => {
      notifying = false;
      listeners.forEach(listener => listener());
    });
  }

  function setState(request: NativeDownloadRequest, state: DistributiveOmit<DownloadState, 'title' | 'artist' | 'coverUrl'>) {
    const { videoId, title, artist, coverUrl } = request;
    requests.set(videoId, request);
    jobs.set(videoId, { title, artist, coverUrl, ...state } as DownloadState);
    statesChanged = true;
    notify();
  }

  function removeState(videoId: string) {
    if (!jobs.delete(videoId)) return;
    statesChanged = true;
    notify();
  }

  function setCollection(collection: NativeCollection) {
    collections.set(collection.collectionId, collection);
    collectionsChanged = true;
    notify();
  }

  function removeCollection(collectionId: string) {
    if (!collections.delete(collectionId)) return;
    collectionsChanged = true;
    notify();
  }

  function settle(videoId: string, outcome: DownloadOutcome) {
    const waiting = waiters.get(videoId);
    waiters.delete(videoId);
    waiting?.forEach(resolve => resolve(outcome));
  }

  function fail(request: NativeDownloadRequest, error: DownloadFailure) {
    setState(request, { status: 'failed', error });
    settle(request.videoId, { ok: false, error });
  }

  async function acknowledge(videoIds: string[]) {
    if (videoIds.length === 0) return;
    try {
      await OpenFyOnline.acknowledgeDownloads({ videoIds });
    } catch (err) {
      // The jobs are listed again next time; saving them twice changes nothing.
      console.error('Failed to acknowledge downloads:', err);
    }
  }

  async function acknowledgeCollections(collectionIds: string[]) {
    if (collectionIds.length === 0) return;
    try {
      await OpenFyOnline.acknowledgeCollections({ collectionIds });
    } catch (err) {
      console.error('Failed to acknowledge collections:', err);
    }
  }

  /** The jobs of a batch whose file is still there; the others are forgotten. */
  async function withAudio(batch: FinishedJob[]): Promise<FinishedJob[]> {
    const present: FinishedJob[] = [];
    for (const job of batch) {
      try {
        await OpenFyOnline.getAudioFile({ audioFile: job.result.audioFile });
        present.push(job);
      } catch (err) {
        const { videoId } = job.request;
        const gone = toFailure(err).code === 'NOT_FOUND';
        if (gone) {
          // Nothing to save: forget the job, so a retry downloads again.
          finished.delete(videoId);
          await acknowledge([videoId]);
        }
        fail(job.request, { code: gone ? 'NOT_FOUND' : 'SAVE_FAILED' });
      }
    }
    return present;
  }

  /** One write for everything that finished while the previous one ran. */
  async function flush() {
    flushScheduled = false;
    if (!saveDownloads || !hasListed) return;
    const batch = [...ready].flatMap(videoId => finished.get(videoId) ?? []);
    ready.clear();
    if (batch.length === 0 && !playlistsStale) return;
    playlistsStale = false;
    batch.forEach(job => inFlight.add(job.request.videoId));
    try {
      const present = await withAudio(batch);
      const current = [...collections.values()];
      try {
        await saveDownloads(present, current);
      } catch (err) {
        console.error('Failed to save downloads:', err);
        present.forEach(job => fail(job.request, { code: 'SAVE_FAILED' }));
        return;
      }
      const saved = present.map(job => job.request.videoId);
      saved.forEach(videoId => finished.delete(videoId));
      await acknowledge(saved);
      saved.forEach(videoId => {
        touch(videoId);
        removeState(videoId);
        settle(videoId, { ok: true });
      });
      // Done with a collection once nothing of it is pending or failed.
      const complete = current.filter(collection => collections.get(collection.collectionId) === collection
        && !collection.videoIds.some(videoId => jobs.has(videoId)));
      complete.forEach(collection => removeCollection(collection.collectionId));
      await acknowledgeCollections(complete.map(collection => collection.collectionId));
    } finally {
      batch.forEach(job => inFlight.delete(job.request.videoId));
    }
  }

  function scheduleFlush() {
    // Until the library has loaded, finished jobs wait; setSaveHandler lists them again.
    if (flushScheduled || !saveDownloads) return;
    flushScheduled = true;
    saveChain = saveChain.then(flush).catch(err => console.error('Failed to save downloads:', err));
  }

  function save(job: FinishedJob) {
    const { videoId } = job.request;
    finished.set(videoId, job);
    if (inFlight.has(videoId)) return;
    ready.add(videoId);
    setState(job.request, { status: 'saving' });
    scheduleFlush();
  }

  /** The playlists of the collections may have changed without a new file. */
  function syncPlaylists() {
    playlistsStale = true;
    scheduleFlush();
  }

  function apply(job: NativeJob) {
    const { videoId } = job.request;
    if (job.state === 'done' && job.result) {
      cancelled.delete(videoId);
      save(job as FinishedJob);
    } else if (cancelled.has(videoId)) {
      return;
    } else if (job.state === 'queued') {
      setState(job.request, { status: 'queued', attempts: job.attempts, retryAt: job.retryAt });
    } else if (job.state === 'running') {
      setState(job.request, { status: 'downloading', bytes: job.bytes, totalBytes: job.totalBytes });
    } else if (job.state === 'failed') {
      fail(job.request, toFailure(job.error ?? {}));
    }
  }

  let readingForeign = false;

  /** Subscribes first, so nothing that happens while listing is lost. */
  function subscribeToNative() {
    subscription ??= Promise.resolve(OpenFyOnline.addListener('downloadChanged', job => {
      const foreign = !requests.has(job.request.videoId);
      touch(job.request.videoId);
      apply(job);
      // Queued in the car while the page is open: its collection is only in the list.
      if (foreign && !readingForeign) {
        readingForeign = true;
        void reconcile().finally(() => { readingForeign = false; });
      }
    })).catch(err => {
      subscription = null;
      throw err;
    });
    return subscription;
  }

  async function reconcile(): Promise<void> {
    try {
      await subscribeToNative();
      const start = ++clock;
      const known = [...jobs.keys()];
      const listed = await OpenFyOnline.listDownloads();
      const changedSince = (videoId: string) => (touched.get(videoId) ?? 0) > start;
      hasListed = true;
      listed.collections.filter(c => !dropped.has(c.collectionId)).forEach(setCollection);
      listed.jobs.filter(job => !changedSince(job.request.videoId)).forEach(apply);
      const present = new Set(listed.jobs.map(job => job.request.videoId));
      for (const videoId of known) {
        const state = jobs.get(videoId);
        if (!state || present.has(videoId) || changedSince(videoId) || enqueuing.has(videoId)) continue;
        if (state.status === 'saving' || finished.has(videoId)) continue;
        removeState(videoId);
        settle(videoId, { ok: false, error: { code: 'CANCELLED' } });
      }
      if (collections.size > 0) syncPlaylists();
    } catch (err) {
      console.error('Failed to read the download queue:', err);
      // Better to save without the collections than not at all.
      hasListed = true;
      if (ready.size > 0) scheduleFlush();
    }
  }

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible' && saveDownloads) void reconcile();
  };

  /** Puts songs in the native queue, all in one call. */
  async function enqueue(batch: NativeDownloadRequest[], collection?: NativeCollection): Promise<void> {
    for (const request of batch) {
      cancelled.delete(request.videoId);
      enqueuing.add(request.videoId);
      touch(request.videoId);
      setState(request, { status: 'queued', attempts: 0, retryAt: null });
    }
    try {
      if (batch.length && beforeDownload) await beforeDownload();
      await OpenFyOnline.enqueueDownloads({ requests: batch, ...(collection && { collection }) });
    } finally {
      batch.forEach(request => enqueuing.delete(request.videoId));
    }
  }

  function enqueueOne(request: NativeDownloadRequest) {
    enqueue([request]).catch(err => {
      console.error('Failed to enqueue download:', err);
      fail(request, toFailure(err));
    });
  }

  const waitFor = (videoId: string) => new Promise<DownloadOutcome>(resolve => {
    waiters.set(videoId, [...(waiters.get(videoId) ?? []), resolve]);
  });

  function retry(videoId: string): void {
    const done = finished.get(videoId);
    const request = requests.get(videoId);
    touch(videoId);
    if (done) save(done);
    else if (request && jobs.get(videoId)?.status === 'failed') enqueueOne(request);
  }

  /** Drops queued, running or failed downloads and their partial files. */
  async function cancelMany(videoIds: string[]): Promise<void> {
    const targets = videoIds.filter(videoId => jobs.has(videoId) && !finished.has(videoId));
    if (targets.length === 0) return;
    targets.forEach(videoId => { cancelled.add(videoId); touch(videoId); });
    try {
      await OpenFyOnline.cancelDownloads({ videoIds: targets });
    } catch (err) {
      console.error('Failed to cancel downloads:', err);
      targets.forEach(videoId => cancelled.delete(videoId));
      return;
    }
    // One may have finished while being cancelled; then it is saved instead.
    for (const videoId of targets.filter(id => !finished.has(id))) {
      removeState(videoId);
      settle(videoId, { ok: false, error: { code: 'CANCELLED' } });
    }
    if (collections.size > 0) syncPlaylists();
  }

  /** The songs of a collection that no other one is also waiting for. */
  function ownSongs(collectionId: string): string[] {
    const shared = new Set([...collections.values()]
      .filter(c => c.collectionId !== collectionId)
      .flatMap(c => c.videoIds));
    return (collections.get(collectionId)?.videoIds ?? []).filter(videoId => !shared.has(videoId));
  }

  return {
    getStates(): Readonly<Record<string, DownloadState>> {
      if (statesChanged) {
        states = Object.fromEntries(jobs);
        statesChanged = false;
      }
      return states;
    },
    getCollections(): readonly NativeCollection[] {
      if (collectionsChanged) {
        collectionList = [...collections.values()];
        collectionsChanged = false;
      }
      return collectionList;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** Call only once the library has loaded: finished jobs are saved into it. */
    setSaveHandler(handler: SaveDownloads | null, prepare?: () => Promise<void>): Promise<void> {
      beforeDownload = prepare ?? null;
      saveDownloads = handler;
      if (!handler) {
        document.removeEventListener('visibilitychange', onVisibilityChange);
        return Promise.resolve();
      }
      document.addEventListener('visibilitychange', onVisibilityChange);
      return reconcile();
    },
    reconcile,
    /** Resolves once what the queue had already finished is in the library. */
    settled: () => reconcile().then(() => saveChain),
    /** Queues a song, or retries it; resolves when it is in the library or has failed. */
    download(request: DownloadRequest): Promise<DownloadOutcome> {
      const { videoId } = request;
      const status = jobs.get(videoId)?.status;
      const outcome = waitFor(videoId);
      if (status === 'queued' || status === 'downloading' || status === 'saving') return outcome;
      if (finished.has(videoId)) retry(videoId);
      else enqueueOne(toNative(request, canPlayWebm()));
      return outcome;
    },
    /**
     * Queues the missing songs of an album or playlist. The collection lists all
     * of its songs, so the playlist can be built in order as they arrive.
     */
    async downloadCollection(collection: NativeCollection, missing: DownloadRequest[]): Promise<void> {
      dropped.delete(collection.collectionId);
      setCollection(collection);
      missing.filter(({ videoId }) => finished.has(videoId)).forEach(({ videoId }) => retry(videoId));
      const allowWebm = canPlayWebm();
      const batch = missing.filter(({ videoId }) => !finished.has(videoId)).map(r => toNative(r, allowWebm));
      if (batch.length > 0) {
        try {
          await enqueue(batch, collection);
        } catch (err) {
          batch.forEach(request => removeState(request.videoId));
          removeCollection(collection.collectionId);
          throw err;
        }
      }
      // With nothing to download it was never stored natively, and is complete.
      syncPlaylists();
    },
    /** Tries a failed download again: only the saving, if the file is already there. */
    retry,
    retryCollection(collectionId: string): void {
      collections.get(collectionId)?.videoIds
        .filter(videoId => jobs.get(videoId)?.status === 'failed')
        .forEach(retry);
    },
    cancel: (videoId: string) => cancelMany([videoId]),
    /** Cancels what is left of a collection; what arrived stays in its playlist. */
    cancelCollection: (collectionId: string) => cancelMany(ownSongs(collectionId)),
    /** Gives up on the failed songs of a collection. */
    dismissCollection: (collectionId: string) =>
      cancelMany(ownSongs(collectionId).filter(videoId => jobs.get(videoId)?.status === 'failed')),
    /** Stops following a collection (its playlist was deleted); its downloads go on. */
    async forgetCollection(collectionId: string): Promise<void> {
      dropped.add(collectionId);
      removeCollection(collectionId);
      await acknowledgeCollections([collectionId]);
    },
    getAudioFile: (audioFile: string): Promise<NativeAudioFile> => OpenFyOnline.getAudioFile({ audioFile, playing: true }),
    async deleteAudioFile(audioFile: string): Promise<void> {
      await OpenFyOnline.deleteAudioFile({ audioFile });
    },
  };
}

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;

export const appDownloads = createAppDownloads();
export type AppDownloads = ReturnType<typeof createAppDownloads>;
