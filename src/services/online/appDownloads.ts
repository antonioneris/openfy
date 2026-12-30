/**
 * Downloads into app storage. The queue belongs to the native side and survives
 * the app; this mirrors it for the screens and moves finished songs into the
 * library. A job is only forgotten (acknowledged) once the library has it saved.
 */
import { OpenFyOnline, type NativeAudioFile, type NativeJob, type NativeDownloadRequest } from './nativePlugin';
import { toFailure } from './errors';
import type { DownloadFailure, DownloadRequest, DownloadState } from './types';

/** A job whose file is ready. */
export type FinishedJob = NativeJob & { result: NonNullable<NativeJob['result']> };

/** Adds a finished file to the library; throws if it cannot. */
export type SaveDownload = (job: FinishedJob) => Promise<void>;

export type DownloadOutcome = { ok: true } | { ok: false; error: DownloadFailure };

/** Whether this WebView plays Opus in WebM, the fallback when there is no M4A. */
const canPlayWebm = () => document.createElement('audio').canPlayType('audio/webm; codecs="opus"') !== '';

export function createAppDownloads() {
  let states: Readonly<Record<string, DownloadState>> = {};
  const listeners = new Set<() => void>();
  const waiters = new Map<string, ((outcome: DownloadOutcome) => void)[]>();
  const requests = new Map<string, NativeDownloadRequest>();
  /** Finished jobs not yet saved, so saving can be retried without downloading. */
  const finished = new Map<string, FinishedJob>();
  const saving = new Set<string>();
  const enqueuing = new Set<string>();
  const cancelled = new Set<string>();
  /** When each video was last changed by an event or the user; an older list must not undo it. */
  const touched = new Map<string, number>();
  let clock = 0;
  let saveDownload: SaveDownload | null = null;
  let saveChain: Promise<void> = Promise.resolve();
  let subscription: Promise<unknown> | null = null;

  const emit = () => listeners.forEach(listener => listener());
  const touch = (videoId: string) => touched.set(videoId, ++clock);

  function setState(request: NativeDownloadRequest, state: DistributiveOmit<DownloadState, 'title' | 'artist' | 'coverUrl'>) {
    const { videoId, title, artist, coverUrl } = request;
    requests.set(videoId, request);
    states = { ...states, [videoId]: { title, artist, coverUrl, ...state } as DownloadState };
    emit();
  }

  function removeState(videoId: string) {
    if (!(videoId in states)) return;
    const next = { ...states };
    delete next[videoId];
    states = next;
    emit();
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

  async function acknowledge(videoId: string) {
    try {
      await OpenFyOnline.acknowledgeDownloads({ videoIds: [videoId] });
    } catch (err) {
      // The job is listed again next time; saving it twice changes nothing.
      console.error('Failed to acknowledge download:', err);
    }
  }

  async function store(job: FinishedJob) {
    const { videoId } = job.request;
    try {
      if (!saveDownload) return;
      try {
        await OpenFyOnline.getAudioFile({ audioFile: job.result.audioFile });
      } catch (err) {
        if (toFailure(err).code !== 'NOT_FOUND') throw err;
        // Nothing to save: forget the job, so a retry downloads again.
        finished.delete(videoId);
        await acknowledge(videoId);
        fail(job.request, { code: 'NOT_FOUND' });
        return;
      }
      await saveDownload(job);
      finished.delete(videoId);
      await acknowledge(videoId);
      touch(videoId);
      removeState(videoId);
      settle(videoId, { ok: true });
    } catch (err) {
      console.error('Failed to save download:', err);
      fail(job.request, { code: 'SAVE_FAILED' });
    } finally {
      saving.delete(videoId);
    }
  }

  function save(job: FinishedJob) {
    const { videoId } = job.request;
    finished.set(videoId, job);
    if (saving.has(videoId)) return;
    setState(job.request, { status: 'saving' });
    // Until the library has loaded, the job just waits; setSaveHandler lists it again.
    if (!saveDownload) return;
    saving.add(videoId);
    // One at a time: every save writes the whole library.
    saveChain = saveChain.then(() => store(job));
  }

  function apply(job: NativeJob) {
    const { videoId } = job.request;
    if (job.state === 'done' && job.result) {
      cancelled.delete(videoId);
      save(job as FinishedJob);
    } else if (cancelled.has(videoId)) {
      return;
    } else if (job.state === 'queued') {
      setState(job.request, { status: 'queued' });
    } else if (job.state === 'running') {
      setState(job.request, { status: 'downloading', bytes: job.bytes, totalBytes: job.totalBytes });
    } else if (job.state === 'failed') {
      fail(job.request, toFailure(job.error ?? {}));
    }
  }

  /** Subscribes first, so nothing that happens while listing is lost. */
  function subscribeToNative() {
    subscription ??= Promise.resolve(OpenFyOnline.addListener('downloadChanged', job => {
      touch(job.request.videoId);
      apply(job);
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
      const known = Object.keys(states);
      const { jobs } = await OpenFyOnline.listDownloads();
      const changedSince = (videoId: string) => (touched.get(videoId) ?? 0) > start;
      jobs.filter(job => !changedSince(job.request.videoId)).forEach(apply);
      const listed = new Set(jobs.map(job => job.request.videoId));
      for (const videoId of known) {
        const state = states[videoId];
        if (!state || listed.has(videoId) || changedSince(videoId) || enqueuing.has(videoId)) continue;
        if (state.status === 'saving' || finished.has(videoId)) continue;
        removeState(videoId);
        settle(videoId, { ok: false, error: { code: 'CANCELLED' } });
      }
    } catch (err) {
      console.error('Failed to read the download queue:', err);
    }
  }

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible' && saveDownload) void reconcile();
  };

  function enqueue(request: NativeDownloadRequest) {
    const { videoId } = request;
    cancelled.delete(videoId);
    touch(videoId);
    setState(request, { status: 'queued' });
    enqueuing.add(videoId);
    OpenFyOnline.enqueueDownloads({ requests: [request] })
      .catch(err => {
        console.error('Failed to enqueue download:', err);
        fail(request, toFailure(err));
      })
      .finally(() => enqueuing.delete(videoId));
  }

  const waitFor = (videoId: string) => new Promise<DownloadOutcome>(resolve => {
    waiters.set(videoId, [...(waiters.get(videoId) ?? []), resolve]);
  });

  return {
    getStates: () => states,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** Call only once the library has loaded: finished jobs are saved into it. */
    setSaveHandler(handler: SaveDownload | null): Promise<void> {
      saveDownload = handler;
      if (!handler) {
        document.removeEventListener('visibilitychange', onVisibilityChange);
        return Promise.resolve();
      }
      document.addEventListener('visibilitychange', onVisibilityChange);
      return reconcile();
    },
    reconcile,
    /** Queues a song, or retries it; resolves when it is in the library or has failed. */
    download(request: DownloadRequest): Promise<DownloadOutcome> {
      const { videoId } = request;
      const status = states[videoId]?.status;
      const outcome = waitFor(videoId);
      if (status === 'queued' || status === 'downloading' || status === 'saving') return outcome;
      const done = finished.get(videoId);
      if (done) {
        touch(videoId);
        save(done);
      } else {
        enqueue({
          videoId,
          title: request.name,
          artist: request.artist,
          album: request.album,
          coverUrl: request.coverUrl,
          duration: request.duration,
          allowWebm: canPlayWebm(),
        });
      }
      return outcome;
    },
    /** Tries a failed download again: only the saving, if the file is already there. */
    retry(videoId: string): void {
      const done = finished.get(videoId);
      const request = requests.get(videoId);
      touch(videoId);
      if (done) save(done);
      else if (request && states[videoId]?.status === 'failed') enqueue(request);
    },
    /** Drops a queued, running or failed download and its partial file. */
    async cancel(videoId: string): Promise<void> {
      if (finished.has(videoId)) return;
      cancelled.add(videoId);
      touch(videoId);
      try {
        await OpenFyOnline.cancelDownloads({ videoIds: [videoId] });
      } catch (err) {
        console.error('Failed to cancel download:', err);
        cancelled.delete(videoId);
        return;
      }
      // It may have finished while being cancelled; then it is saved instead.
      if (finished.has(videoId)) return;
      removeState(videoId);
      settle(videoId, { ok: false, error: { code: 'CANCELLED' } });
    },
    getAudioFile: (audioFile: string): Promise<NativeAudioFile> => OpenFyOnline.getAudioFile({ audioFile }),
    async deleteAudioFile(audioFile: string): Promise<void> {
      await OpenFyOnline.deleteAudioFile({ audioFile });
    },
  };
}

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;

export const appDownloads = createAppDownloads();
export type AppDownloads = ReturnType<typeof createAppDownloads>;
