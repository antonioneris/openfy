/*
 * The part of the plugin system that is the same on every platform. Hosts load it
 * twice, in separate JavaScript contexts without network, files or DOM:
 *
 *  - trusted context: only this file. __openfy.check() reads a package and
 *    __openfy.clean() turns what a plugin answered into what the app uses.
 *  - plugin context: this file and then the plugin's code. A call goes
 *    start() -> take() -> deliver() -> take() ... until take() brings the result.
 *
 * Plain ES2019, with nothing from browsers or Node. See docs/plugins/.
 */
(function (root) {
  'use strict';

  const API_VERSION = 1;
  const CAPABILITIES = ['search', 'suggest', 'artist', 'collection', 'link', 'audio'];
  const FORMATS = ['m4a', 'mp3'];
  const MAX_CODE = 1024 * 1024;
  const MAX_TRACKS = 5000;
  const MAX_RESULTS = 100;
  const SONG_ID = /^[A-Za-z0-9_-]{1,48}$/;
  const PAGE_ID = /^[A-Za-z0-9_-]{1,80}$/;
  const PLUGIN_ID = /^[a-z0-9]+([.-][a-z0-9]+)*$/;
  const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
  const HOST = /^(\*\.)?([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;
  const HTTPS = /^https:\/\/([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9](\/[^\s\\]*)?$/i;
  /** What a plugin may say went wrong; the rest is decided by the app. */
  const CODES = ['OFFLINE', 'UNAVAILABLE', 'RATE_LIMITED', 'EXTRACTOR_OUTDATED', 'INTERRUPTED', 'INVALID_INPUT', 'UNSUPPORTED_FORMAT'];

  // ---- Checks ------------------------------------------------------------

  const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);
  const tidy = value => value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();
  const text = (value, max) => (typeof value === 'string' ? tidy(value).slice(0, max) : '');
  const list = value => (Array.isArray(value) ? value : []);
  const whole = value => (Number.isFinite(value) && value > 0 && value < 1e6 ? Math.round(value) : null);
  /** A day at most, as the queues on the phones expect. */
  const seconds = value => (whole(value) <= 86400 ? whole(value) : null);
  const isHttps = value => typeof value === 'string' && value.length <= 4096 && HTTPS.test(value);

  function fail(message) {
    const error = new Error(message);
    error.code = 'INVALID_INPUT';
    throw error;
  }

  /** The manifest and code of a package, or an error that explains what is wrong. */
  function check(source) {
    let pack;
    try { pack = JSON.parse(source); } catch (error) { fail('Este arquivo não é um plugin do OpenFy.'); }
    if (!isObject(pack) || !isObject(pack.manifest) || typeof pack.code !== 'string') fail('Este arquivo não é um plugin do OpenFy.');
    const raw = pack.manifest;
    if (raw.apiVersion !== API_VERSION) {
      fail(raw.apiVersion > API_VERSION ? 'Este plugin precisa de uma versão mais nova do OpenFy.' : 'Este plugin foi feito para outra versão do OpenFy.');
    }
    if (typeof raw.id !== 'string' || raw.id.length > 64 || !PLUGIN_ID.test(raw.id)) fail('O plugin tem um "id" inválido.');
    if (typeof raw.version !== 'string' || !VERSION.test(raw.version)) fail('O plugin tem uma "version" inválida. Use o formato 1.0.0.');
    const name = text(raw.name, 60);
    if (!name) fail('O plugin não tem nome.');
    const capabilities = CAPABILITIES.filter(item => list(raw.capabilities).includes(item));
    if (!capabilities.length || capabilities.length !== list(raw.capabilities).length) fail('O plugin tem "capabilities" inválidas.');
    const hosts = list(raw.hosts);
    if (hosts.length > 30 || !hosts.every(host => typeof host === 'string' && host.length <= 253 && HOST.test(host))) {
      fail('O plugin tem "hosts" inválidos.');
    }
    if (!pack.code.trim() || pack.code.length > MAX_CODE) fail('O código do plugin está vazio ou é grande demais.');
    const settings = list(raw.settings).slice(0, 10).map(field => {
      if (!isObject(field) || typeof field.key !== 'string' || !/^[A-Za-z][A-Za-z0-9]{0,31}$/.test(field.key) || !text(field.label, 60)) {
        fail('O plugin tem "settings" inválidas.');
      }
      return { key: field.key, label: text(field.label, 60), help: text(field.help, 300), secret: field.secret === true };
    });
    return {
      manifest: {
        id: raw.id, name, version: raw.version, apiVersion: API_VERSION,
        author: text(raw.author, 60), description: text(raw.description, 300),
        homepage: isHttps(raw.homepage) ? raw.homepage : '',
        updateUrl: isHttps(raw.updateUrl) ? raw.updateUrl : '',
        capabilities, hosts: Array.from(new Set(hosts)), settings,
      },
      code: pack.code,
    };
  }

  // ---- Answers -----------------------------------------------------------

  const id = (value, shape) => (typeof value === 'string' && shape.test(value) ? value : null);

  function images(value) {
    return list(value).filter(item => isObject(item) && isHttps(item.url) && item.url.length <= 2048).slice(0, 10)
      .map(item => ({ url: item.url, width: whole(item.width) || 0, height: whole(item.height) || 0 }))
      .sort((a, b) => a.width * a.height - b.width * b.height);
  }

  function person(value) {
    const row = isObject(value) ? value : { name: value };
    return { artistId: id(row.id, PAGE_ID), name: text(row.name, 300) };
  }

  function song(row) {
    const videoId = isObject(row) && id(row.id, SONG_ID);
    const name = videoId && text(row.title, 500);
    if (!name) return null;
    const album = text(row.album, 300);
    return {
      type: 'SONG', videoId, name, artist: person(row.artist), album: album ? { albumId: '', name: album } : null,
      duration: seconds(row.duration), thumbnails: images(row.images),
    };
  }

  function listing(row, type) {
    const key = isObject(row) && id(row.id, PAGE_ID);
    const name = key && text(row.name, 300);
    if (!name) return null;
    if (type === 'ARTIST') return { type, artistId: key, name, thumbnails: images(row.images) };
    return {
      type, playlistId: key, ...(type === 'ALBUM' && { albumId: key }), name,
      artist: person(row.artist), thumbnails: images(row.images),
    };
  }

  const rows = (value, read, max) => list(value).map(read).filter(Boolean).slice(0, max || MAX_RESULTS);

  /** What came back unreadable is a plugin problem, not an empty answer. */
  function outdated(detail) {
    const error = new Error(detail);
    error.code = 'EXTRACTOR_OUTDATED';
    throw error;
  }

  const cleaners = {
    search(value) {
      if (!isObject(value)) outdated('search: no object');
      const names = ['songs', 'artists', 'albums', 'playlists'];
      return {
        songs: rows(value.songs, song),
        artists: rows(value.artists, row => listing(row, 'ARTIST')),
        albums: rows(value.albums, row => listing(row, 'ALBUM')),
        playlists: rows(value.playlists, row => listing(row, 'PLAYLIST')),
        failed: names.filter(name => list(value.failed).includes(name)),
      };
    },
    suggest(value) {
      if (!isObject(value)) outdated('suggest: no object');
      return {
        suggestions: list(value.suggestions).map(item => text(item, 100)).filter(Boolean).slice(0, 10),
        artists: rows(value.artists, row => listing(row, 'ARTIST'), 10),
      };
    },
    artist(value, input) {
      if (!isObject(value) || !text(value.name, 300)) outdated('artist: no name');
      return {
        artistId: input.id, name: text(value.name, 300), thumbnails: images(value.images),
        songs: rows(value.songs, song), albums: rows(value.albums, row => listing(row, 'ALBUM')),
      };
    },
    collection(value, input) {
      if (!isObject(value)) outdated('collection: no object');
      const seen = new Set();
      const all = list(value.tracks);
      const tracks = rows(all, song, all.length).filter(item => !seen.has(item.videoId) && seen.add(item.videoId));
      const name = text(value.name, 300);
      if (!name || !tracks.length) outdated('collection: no name or tracks');
      const year = Number.isInteger(value.year) && value.year > 1000 && value.year < 3000 ? value.year : null;
      return {
        type: value.type === 'album' ? 'ALBUM' : 'PLAYLIST', playlistId: input.id, name, year,
        artist: person(value.artist), thumbnails: images(value.images), tracks: tracks.slice(0, MAX_TRACKS),
        skipped: (whole(value.skipped) || 0) + all.length - tracks.length,
        truncated: value.truncated === true || tracks.length > MAX_TRACKS,
      };
    },
    /** null: the address is not one this plugin knows. */
    link(value) {
      if (value === null || value === undefined) return { link: null };
      if (isObject(value) && text(value.message, 300)) return { link: { kind: 'unsupported', message: text(value.message, 300) } };
      const target = isObject(value) && id(value.id, PAGE_ID);
      if (!target || !['album', 'playlist', 'artist'].includes(value.type)) outdated('link: invalid');
      return { link: { kind: value.type === 'artist' ? 'artist' : 'collection', id: target } };
    },
    audio(value) {
      if (!isObject(value) || !isHttps(value.url)) outdated('audio: no address');
      if (!FORMATS.includes(value.format)) {
        const error = new Error('audio: format');
        error.code = 'UNSUPPORTED_FORMAT';
        throw error;
      }
      const headers = {};
      if (isObject(value.headers)) {
        Object.keys(value.headers).slice(0, 10).forEach(name => {
          if (/^[A-Za-z0-9-]{1,40}$/.test(name) && typeof value.headers[name] === 'string') headers[name] = text(value.headers[name], 1000);
        });
      }
      const size = Number.isInteger(value.size) && value.size > 0 && value.size < 2 ** 31 ? value.size : null;
      // Says whether a second address leads to the same bytes, so a download can go on.
      const version = Number.isInteger(value.version) && value.version > 0 && value.version < 1e6 ? value.version : 0;
      return { url: value.url, format: value.format, headers, size, version, duration: seconds(value.duration) };
    },
  };

  /** The id of a call, checked before the plugin sees it. */
  function clean(kind, value, input) {
    if (!Object.prototype.hasOwnProperty.call(cleaners, kind)) fail('kind');
    return cleaners[kind](value, input || {});
  }

  // ---- Calls -------------------------------------------------------------

  let handlers = null;
  const calls = new Map();
  let lastRequest = 0;

  /** An address may carry a token, and details are shown and logged. */
  const ADDRESSES = /[a-z][a-z0-9+.-]*:\/\/\S+/gi;

  const describe = error => {
    const code = error && CODES.includes(error.code) ? error.code : 'EXTRACTOR_OUTDATED';
    return { code, detail: String((error && error.message) || error).replace(ADDRESSES, '<url>').slice(0, 300) };
  };

  function context(call, settings) {
    return Object.freeze({
      settings: Object.freeze(Object.assign({}, settings)),
      /** Resolves with { status, url, headers, text } for any HTTP status. */
      fetch(request) {
        const options = typeof request === 'string' ? { url: request } : request || {};
        return new Promise((resolve, reject) => {
          const key = ++lastRequest;
          call.waiting.set(key, { resolve, reject });
          call.requests.push({
            id: key, url: String(options.url), method: options.method || (options.body === undefined ? 'GET' : 'POST'),
            headers: options.headers || {}, body: options.body === undefined ? null : String(options.body),
          });
        });
      },
    });
  }

  function start(input) {
    const { call: key, kind, args, settings } = input;
    const call = { requests: [], waiting: new Map(), result: null };
    calls.set(key, call);
    const handler = handlers && handlers[kind];
    if (typeof handler !== 'function') {
      call.result = { error: { code: 'EXTRACTOR_OUTDATED', detail: `no ${kind}` } };
      return;
    }
    new Promise(resolve => resolve(handler.call(handlers, args, context(call, settings)))).then(
      value => { call.result = { value: value === undefined ? null : value }; },
      error => { call.result = { error: describe(error) }; },
    );
  }

  /** New requests, and the result once there is one; a finished call is forgotten. */
  function take(key) {
    const call = calls.get(key);
    if (!call) return { requests: [], result: { error: { code: 'EXTRACTOR_OUTDATED', detail: 'unknown call' } } };
    if (call.result) {
      calls.delete(key);
      return { requests: [], result: call.result };
    }
    return { requests: call.requests.splice(0), result: null };
  }

  /** answers: [{ id, response } or { id, error: { code, detail } }] */
  function deliver(input) {
    const call = calls.get(input.call);
    if (!call) return;
    input.answers.forEach(answer => {
      const waiting = call.waiting.get(answer.id);
      call.waiting.delete(answer.id);
      if (!waiting) return;
      if (answer.error) waiting.reject(problem(answer.error.code, answer.error.detail));
      else waiting.resolve(answer.response);
    });
  }

  function problem(code, detail) {
    const error = new Error(detail || code);
    error.code = code;
    return error;
  }

  // What crosses to the host is always text.
  const guarded = run => input => {
    try { return JSON.stringify({ value: run(input) }); } catch (error) { return JSON.stringify({ error: describe(error) }); }
  };

  root.__openfy = Object.freeze({
    /** The package text -> { value: { manifest, code } } or { error }. */
    check: guarded(check),
    /** { kind, value, input } as text -> { value } or { error }. */
    clean: guarded(input => { const { kind, value, input: args } = JSON.parse(input); return clean(kind, value, args); }),
    start: input => { start(JSON.parse(input)); return ''; },
    take: key => JSON.stringify(take(key)),
    deliver: input => { deliver(JSON.parse(input)); return ''; },
    ready: () => (handlers ? CAPABILITIES.filter(name => typeof handlers[name] === 'function').join(',') : ''),
  });

  /** What plugins see. */
  root.openfy = Object.freeze({
    apiVersion: API_VERSION,
    plugin(value) {
      if (handlers) throw new Error('openfy.plugin() can be called only once.');
      if (!isObject(value)) throw new Error('openfy.plugin() needs an object.');
      handlers = value;
    },
    /** throw openfy.error('UNAVAILABLE', 'why') */
    error: problem,
    /** Base64 of the text's UTF-8 bytes. */
    base64(value) {
      const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
      const bytes = unescape(encodeURIComponent(String(value)));
      let out = '';
      for (let i = 0; i < bytes.length; i += 3) {
        const chunk = (bytes.charCodeAt(i) << 16) | ((bytes.charCodeAt(i + 1) || 0) << 8) | (bytes.charCodeAt(i + 2) || 0);
        out += letters[chunk >> 18] + letters[(chunk >> 12) & 63]
          + (i + 1 < bytes.length ? letters[(chunk >> 6) & 63] : '=') + (i + 2 < bytes.length ? letters[chunk & 63] : '=');
      }
      return out;
    },
  });
}(globalThis));
