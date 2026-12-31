// Runs plugins as docs/plugins/hospedeiro.md describes. The context a plugin runs
// in comes from `createContext`: a hidden window in the app, a `vm` in the tests.
const vm = require('vm');
const { fail, performRequest } = require('./network.cjs');

const CALL_TIMEOUT = 180_000;
const LOAD_TIMEOUT = 15_000;
const MAX_REQUESTS = 400;
const PARALLEL = 8;
const WAIT = 50;
const SONG_ID = /^[A-Za-z0-9_-]{1,48}$/;
const PAGE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const CODES = ['OFFLINE', 'UNAVAILABLE', 'RATE_LIMITED', 'EXTRACTOR_OUTDATED', 'INTERRUPTED', 'INVALID_INPUT', 'UNSUPPORTED_FORMAT'];

const PAGE = 'data:text/html;charset=utf-8,' + encodeURIComponent(
  '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"><title>plugin</title>');

let partitionReady = null;

/** No request of any kind leaves this session. */
async function preparePartition(ses) {
  ses.webRequest.onBeforeRequest((details, done) => done({ cancel: details.url !== PAGE }));
  ses.setPermissionRequestHandler((contents, permission, done) => done(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', event => event.preventDefault());
  // WebRTC is not seen by webRequest: without UDP it needs the proxy, which leads nowhere.
  await ses.setProxy({ proxyRules: 'http://127.0.0.1:9', proxyBypassRules: '<-loopback>' });
}

/** A renderer of its own, without Node, preload or network. An endless loop dies with it. */
async function createWindowContext() {
  const { BrowserWindow, session } = require('electron');
  const partition = 'openfy-plugin';
  partitionReady ||= preparePartition(session.fromPartition(partition));
  await partitionReady;
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, partition,
      backgroundThrottling: false, disableDialogs: true, spellcheck: false
    }
  });
  const contents = win.webContents;
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => event.preventDefault());
  try {
    await win.loadURL(PAGE);
  } catch (error) {
    win.destroy();
    throw error;
  }
  return {
    evaluate: code => contents.executeJavaScript(code),
    destroy: () => { if (!win.isDestroyed()) win.destroy(); },
    onGone: listener => {
      contents.on('render-process-gone', listener);
      win.on('closed', listener);
    }
  };
}

const timeout = () => fail('INTERRUPTED', 'plugin timeout');
const wait = () => new Promise(resolve => setTimeout(resolve, WAIT));
const quoted = value => JSON.stringify(JSON.stringify(value));
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');

/** The arguments of a call, rebuilt from what the interface sent. */
function readArgs(kind, args) {
  const required = (value, valid) => {
    if (typeof value !== 'string' || !valid(value)) throw fail('INVALID_INPUT', `invalid ${kind}`);
    return value;
  };
  if (kind === 'search' || kind === 'suggest') return { query: required(args?.query, value => value.length > 0 && value.length <= 500) };
  if (kind === 'artist' || kind === 'collection') return { id: required(args?.id, value => PAGE_ID.test(value)) };
  if (kind === 'link') return { url: required(args?.url, value => value.length > 0 && value.length <= 4096) };
  if (kind === 'audio') {
    return {
      id: required(args?.id, value => SONG_ID.test(value)),
      title: text(args.title, 500), artist: text(args.artist, 500), album: text(args.album, 300),
      duration: Number.isFinite(args.duration) && args.duration > 0 ? Math.round(args.duration) : null,
      formats: ['m4a', 'mp3']
    };
  }
  throw fail('INVALID_INPUT', 'unknown kind');
}

/** Wraps a context so anything waiting on it ends when it is thrown away. */
function guard(context) {
  const waiting = new Set();
  const abort = new AbortController();
  const box = {
    gone: null,
    signal: abort.signal,
    race(promise) {
      return new Promise((resolve, reject) => {
        if (box.gone) return reject(box.gone);
        waiting.add(reject);
        promise.then(resolve, reject).finally(() => waiting.delete(reject));
      });
    },
    evaluate: code => box.race(context.evaluate(code)),
    destroy(error) {
      if (box.gone) return;
      box.gone = error;
      abort.abort();
      waiting.forEach(reject => reject(error));
      waiting.clear();
      context.destroy();
    }
  };
  context.onGone?.(() => box.destroy(fail('INTERRUPTED', 'plugin stopped')));
  return box;
}

function createEngine({ runtime, createContext = createWindowContext, fetch: send, callTimeout = CALL_TIMEOUT, loadTimeout = LOAD_TIMEOUT }) {
  // Trusted: only our own runtime ever runs here.
  const trusted = vm.createContext(Object.create(null));
  vm.runInContext(runtime, trusted);
  const answer = (method, input) => {
    const result = JSON.parse(trusted.__openfy[method](input));
    if (result.error) throw fail(result.error.code, result.error.detail);
    return result.value;
  };

  let current = null; // { key, box: Promise }
  let lastCall = 0;

  async function load(code) {
    const box = guard(await createContext());
    const timer = setTimeout(() => box.destroy(timeout()), loadTimeout);
    try {
      await box.evaluate(`${runtime}\n;void 0`);
      await box.evaluate(`${code}\n;void 0`);
      return box;
    } catch (error) {
      box.destroy(error);
      throw box.gone;
    } finally {
      clearTimeout(timer);
    }
  }

  function discard(error = fail('INTERRUPTED', 'plugin changed')) {
    const old = current;
    current = null;
    old?.box.then(box => box.destroy(error), () => {});
  }

  const keyOf = plugin => (plugin ? `${plugin.sha256} ${JSON.stringify(plugin.settings)}` : '');

  /** Throws the plugin's context away when the plugin that is on changed. */
  function sync(plugin) {
    if (current && current.key !== keyOf(plugin)) discard();
  }

  async function context(plugin) {
    sync(plugin);
    if (!current) {
      const entry = { key: keyOf(plugin) };
      entry.box = load(plugin.code).catch(error => {
        if (current === entry) current = null;
        throw CODES.includes(error.code) ? error : fail('EXTRACTOR_OUTDATED', 'plugin does not load');
      });
      current = entry;
    }
    const entry = current;
    const box = await entry.box;
    if (!box.gone) return box;
    if (current === entry) current = null;
    return context(plugin);
  }

  async function requestAll(requests, hosts, signal) {
    const answers = [];
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(PARALLEL, requests.length) }, async () => {
      while (next < requests.length) {
        const index = next++;
        answers[index] = await performRequest(requests[index], hosts, { fetch: send, signal });
      }
    }));
    return answers;
  }

  async function exchange(box, plugin, kind, args) {
    const call = ++lastCall;
    let count = 0;
    await box.evaluate(`__openfy.start(${quoted({ call, kind, args, settings: plugin.settings })})`);
    for (;;) {
      // Whatever comes back was made where the plugin runs: nothing in it is taken for granted.
      let step;
      try { step = JSON.parse(await box.evaluate(`__openfy.take(${call})`)); } catch {
        if (box.gone) throw box.gone;
        throw fail('EXTRACTOR_OUTDATED', 'unreadable answer');
      }
      if (step?.result) return step.result;
      if (Array.isArray(step?.requests) && step.requests.length) {
        count += step.requests.length;
        if (count > MAX_REQUESTS) throw timeout();
        const answers = await box.race(requestAll(step.requests, plugin.manifest.hosts, box.signal));
        await box.evaluate(`__openfy.deliver(${quoted({ call, answers })})`);
      } else {
        await box.race(wait());
      }
    }
  }

  async function run(plugin, kind, input) {
    if (!plugin || !plugin.manifest.capabilities.includes(kind)) throw fail('NO_PLUGIN', 'no plugin does this');
    const args = readArgs(kind, input);
    const box = await context(plugin);
    const timer = setTimeout(() => discard(timeout()), callTimeout);
    let result;
    try {
      result = await exchange(box, plugin, kind, args);
    } catch (error) {
      // Over the limits: the context goes, and everything waiting on it.
      if (error.message === 'plugin timeout') discard(error);
      throw error.code ? error : fail('EXTRACTOR_OUTDATED', String(error.message).slice(0, 300));
    } finally {
      clearTimeout(timer);
    }
    if (result.error) {
      const code = CODES.includes(result.error.code) ? result.error.code : 'EXTRACTOR_OUTDATED';
      throw fail(code, text(result.error.detail, 300));
    }
    return answer('clean', JSON.stringify({ kind, value: result.value, input: args }));
  }

  return {
    run,
    sync,
    dispose: () => discard(),
    /** A package's text -> { manifest, code }, refused unless it loads and does what it declares. */
    async inspect(source) {
      const pack = answer('check', source);
      let box;
      try {
        box = await load(pack.code);
        const ready = String(await box.evaluate('__openfy.ready()')).split(',');
        const missing = pack.manifest.capabilities.filter(item => !ready.includes(item));
        if (missing.length) throw fail('INVALID_INPUT', `O plugin não implementa: ${missing.join(', ')}.`);
      } catch (error) {
        throw error.code === 'INVALID_INPUT' ? error : fail('INVALID_INPUT', 'O código deste plugin não pôde ser carregado.');
      } finally {
        box?.destroy(fail('INTERRUPTED', 'preview done'));
      }
      return pack;
    }
  };
}

module.exports = { createEngine, createWindowContext };
