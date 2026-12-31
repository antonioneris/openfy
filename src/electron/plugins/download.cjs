// The same rules as the iPhone's Downloader: ranged requests into a partial file,
// renamed only when complete. A refused address is asked for again, twice at most.
// Refused after the start and again at the same byte, it is a rate limit.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { fail, follow, filterHeaders } = require('./network.cjs');

const CHUNK = 1024 * 1024;
const MARGIN = 16 * 1024 * 1024;
// Held in memory, so also the limit of a server that ignores the range.
const MAX_ANSWER = 16 * 1024 * 1024;
const running = new Map();

async function diskFree(folder) {
  const stats = await fs.promises.statfs(folder);
  return stats.bavail * stats.bsize;
}

const refused = status => Object.assign(new Error('refused'), { refused: status });
const sizeChanged = () => Object.assign(new Error('size changed'), { sizeChanged: true });

/** Checks what came, and returns the size of the whole file. */
function check(response, data, offset, end) {
  const status = response.status;
  const problem = (code, detail) => fail(code, detail, { httpStatus: status });
  if (status === 206) {
    const numbers = (response.headers.get('content-range') || '').match(/\d+/g)?.map(Number) || [];
    const [first, last, size] = numbers;
    if (numbers.length !== 3 || first !== offset || last < offset || last > end || last >= size) {
      throw problem('INTERRUPTED', 'unexpected Content-Range');
    }
    if (data.length !== last - first + 1) throw problem('INTERRUPTED', 'response ended early');
    return size;
  }
  if (status === 200) {
    // The range was ignored: only useful from the beginning.
    if (offset !== 0) throw sizeChanged();
    if (!data.length || Number(response.headers.get('content-length')) !== data.length) throw problem('INTERRUPTED', 'incomplete response');
    return data.length;
  }
  if ([403, 404, 410].includes(status)) throw refused(status);
  if (status === 429) throw problem('RATE_LIMITED', 'too many requests');
  if (status >= 500) throw problem('INTERRUPTED', 'server error');
  throw problem('EXTRACTOR_OUTDATED', 'unexpected status');
}

/**
 * resolve() gives what `audio` answers plus the plugin's `hosts`.
 * Returns { path, format, duration }. `signal` aborts when that plugin is no longer on.
 */
function downloadAudio(options) {
  const key = path.join(options.folder, options.id);
  const same = running.get(key);
  if (same && same.signal === options.signal && !options.signal?.aborted) return same.promise;
  const entry = { signal: options.signal };
  entry.promise = download(options).finally(() => { if (running.get(key) === entry) running.delete(key); });
  running.set(key, entry);
  return entry.promise;
}

async function download({ id, folder, resolve, signal, fetch: send, chunk = CHUNK, freeSpace = diskFree }) {
  const name = path.join(folder, `temp_audio_${id}_${crypto.randomUUID()}`);
  const part = `${name}.part`;
  const stopIfChanged = () => { if (signal?.aborted) throw signal.reason; };
  let audio = null;
  let total = null;
  let offset = 0;
  let restarted = false;
  let refusedAt = null;
  let attempts = 0;
  let httpStatus;

  const restart = () => {
    total = null;
    offset = 0;
    refusedAt = null;
  };

  async function transfer() {
    const file = await fs.promises.open(part, offset === 0 ? 'w' : 'r+');
    try {
      while (total === null || offset < total) {
        stopIfChanged();
        const end = Math.min(offset + chunk, total ?? Infinity) - 1;
        let sent;
        let data;
        try {
          sent = await follow(audio.url, {
            headers: { ...filterHeaders(audio.headers), 'Accept-Encoding': 'identity', Range: `bytes=${offset}-${end}` },
            hosts: audio.hosts, fetch: send, signal, timeout: 60_000
          });
          data = await sent.read(MAX_ANSWER);
        } catch (error) {
          if (error.code === 'INVALID_INPUT') throw fail('EXTRACTOR_OUTDATED', 'host not allowed');
          throw error;
        }
        const size = check(sent.response, data, offset, end);
        if (total !== null && size !== total) throw sizeChanged();
        if (total === null) {
          if (audio.size && audio.size !== size) throw fail('INTERRUPTED', 'size differs from the page');
          if (await freeSpace(folder) < size + MARGIN) throw fail('NO_SPACE', 'not enough free space');
          total = size;
        }
        await file.write(data, 0, data.length, offset);
        offset += data.length;
      }
      await file.sync();
    } finally {
      await file.close();
    }
  }

  try {
    await fs.promises.mkdir(folder, { recursive: true });
    for (;;) {
      stopIfChanged();
      attempts += 1;
      const found = await resolve();
      // Only the same stream of the same size can be continued.
      if (audio && (audio.format !== found.format || audio.version !== found.version ||
        (total !== null && found.size && found.size !== total))) restart();
      audio = found;
      try {
        await transfer();
      } catch (error) {
        if (error.refused) {
          httpStatus = error.refused;
          // The address may only have expired, so a new one is tried first.
          if (offset > 0) {
            if (offset === refusedAt || attempts >= 3) throw fail('RATE_LIMITED', 'audio refused after the start');
            refusedAt = offset;
          } else if (attempts >= 3) {
            throw fail('EXTRACTOR_OUTDATED', 'audio address refused');
          }
          continue;
        }
        if (error.sizeChanged) {
          if (restarted || attempts >= 3) throw fail('INTERRUPTED', 'file size changed');
          restarted = true;
          restart();
          continue;
        }
        throw error;
      }
      const { size } = await fs.promises.stat(part);
      if (total === null || size !== total) throw fail('INTERRUPTED', 'incomplete file');
      stopIfChanged();
      const target = `${name}.${audio.format}`;
      await fs.promises.rename(part, target);
      return { path: target, format: audio.format, duration: audio.duration };
    }
  } catch (failure) {
    // The abort reason is shared by everything of that plugin, so it is copied.
    const error = signal?.aborted ? fail(signal.reason.code, signal.reason.message) : failure;
    const data = {
      ...error.data, httpStatus: error.data?.httpStatus ?? httpStatus,
      itag: audio?.version, bytes: offset, totalBytes: total ?? undefined, attempts
    };
    throw Object.assign(error, { data, code: error.code === 'ENOSPC' ? 'NO_SPACE' : error.code });
  } finally {
    await fs.promises.rm(part, { force: true });
  }
}

module.exports = { downloadAudio };
