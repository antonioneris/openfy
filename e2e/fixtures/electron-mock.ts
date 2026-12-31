import path from 'path';
import { PLUGIN_REGISTRY_SCRIPT } from './plugin-mock';

// Get the project root path dynamically
const PROJECT_ROOT = process.cwd();
const LIBRARY_PATH = path.join(PROJECT_ROOT, 'e2e', 'fixtures', 'test-library');
const DOWNLOADS_PATH = path.join(PROJECT_ROOT, 'e2e', 'downloads');

export const MOCK_ONLINE_PLAYLIST = {
  id: '4iVma1T5JWR8T8PqVpBlyH',
  name: 'Playlist de Teste E2E',
  artist: 'Artista Teste',
  coverUrl: 'https://via.placeholder.com/300/1DB954/ffffff?text=Test+Playlist',
  tracks: [
    { id: 'track-1', name: 'Música Teste 1', artist: { name: 'Artista A' }, album: { name: 'Álbum A' }, duration: 180, videoId: 'mock-video-1', thumbnails: [{ url: '', width: 640, height: 640 }] },
    { id: 'track-2', name: 'Música Teste 2', artist: { name: 'Artista B' }, album: { name: 'Álbum B' }, duration: 240, videoId: 'mock-video-2', thumbnails: [{ url: '', width: 640, height: 640 }] },
    { id: 'track-3', name: 'Música Teste 3', artist: { name: 'Artista C' }, album: { name: 'Álbum C' }, duration: 200, videoId: 'mock-video-3', thumbnails: [{ url: '', width: 640, height: 640 }] },
  ]
};

export const MOCK_LIBRARY_PATH = LIBRARY_PATH;
export const MOCK_DOWNLOADS_PATH = DOWNLOADS_PATH;

export const MOCK_TRACKS = [
  {
    id: 'local-1',
    title: 'Test Song One',
    artist: 'Test Artist A',
    album: 'Test Album A',
    duration: 3.0,
    filePath: LIBRARY_PATH + '/test-song-1.mp3',
    fileName: 'test-song-1.mp3',
    lastModified: Date.now(),
    hasLrcFile: false,
    isFavorite: false,
    playCount: 0,
    coverArt: '',
    dominantColor: '#1DB954',
  },
  {
    id: 'local-2',
    title: 'Test Song Two',
    artist: 'Test Artist B',
    album: 'Test Album B',
    duration: 4.0,
    filePath: LIBRARY_PATH + '/test-song-2.mp3',
    fileName: 'test-song-2.mp3',
    lastModified: Date.now(),
    hasLrcFile: false,
    isFavorite: false,
    playCount: 0,
    coverArt: '',
    dominantColor: '#1a1a2e',
  },
];

export const ELECTRON_API_SCRIPT = `
  ${PLUGIN_REGISTRY_SCRIPT}
  (function() {
    var MOCK_TRACKS = ${JSON.stringify(MOCK_TRACKS)};
    var LIBRARY_PATH = ${JSON.stringify(LIBRARY_PATH)};
    var DOWNLOADS_PATH = ${JSON.stringify(DOWNLOADS_PATH)};
    var MOCK_PLAYLIST = ${JSON.stringify(MOCK_ONLINE_PLAYLIST)};
    var MOCK_PLAYLISTS = [{ id: 'pl-1', name: 'Minha Playlist', cover: '', trackCount: 2 }];

    // What the plugin answers; tests replace these.
    window.__source = {
      search: function() {
        return Promise.resolve({
          songs: [
            { type: 'SONG', videoId: 'yt-1', name: 'YT Result 1', artist: { name: 'YT Artist 1' }, album: null, duration: 210, thumbnails: [] },
            { type: 'SONG', videoId: 'yt-2', name: 'YT Result 2', artist: { name: 'YT Artist 2' }, album: null, duration: 195, thumbnails: [] },
          ],
          artists: [], albums: [], playlists: [], failed: []
        });
      },
      suggest: function() { return Promise.resolve({ suggestions: [], artists: [] }); },
      artist: function(args) { return Promise.resolve({ artistId: args.id, name: 'Artista', thumbnails: [], songs: [], albums: [] }); },
      collection: function(args) {
        return Promise.resolve({
          type: 'PLAYLIST', playlistId: args.id, name: MOCK_PLAYLIST.name, artist: { artistId: null, name: MOCK_PLAYLIST.artist },
          thumbnails: [{ url: MOCK_PLAYLIST.coverUrl, width: 300, height: 300 }], year: null,
          tracks: MOCK_PLAYLIST.tracks, skipped: 0, truncated: false
        });
      },
      link: function(args) {
        var id = /(?:playlist\\/|[?&]list=)([\\w-]+)/.exec(args.url);
        return Promise.resolve({ link: id ? { kind: 'collection', id: id[1] } : null });
      }
    };
    var pluginListeners = [];
    var registry = window.__pluginRegistry(function(list) { pluginListeners.forEach(function(l) { l(list); }); });
    var answer = function(run) {
      return Promise.resolve().then(run).then(
        function(value) { return { value: value }; },
        function(error) { return { error: { code: error.code || 'UNKNOWN', message: error.message, data: error.data } }; });
    };
    var plugins = {
      onChanged: function(callback) { pluginListeners.push(callback); return function() {}; },
      call: function(kind, args) { return answer(function() { return window.__source[kind](args); }); }
    };
    Object.keys(registry).forEach(function(name) {
      plugins[name] = function(options) { return answer(function() { return registry[name](options); }); };
    });

    window.electronAPI = {
      plugins: plugins,
      isElectron: true,
      platform: 'darwin',

      // Database (SQLite WASM)
      loadDatabase: function() {
        var stored = sessionStorage.getItem('mock-sqlite-database');
        return Promise.resolve(stored ? Uint8Array.from(JSON.parse(stored)).buffer : null);
      },
      saveDatabase: function(binary) {
        sessionStorage.setItem('mock-sqlite-database', JSON.stringify(Array.from(new Uint8Array(binary))));
        return Promise.resolve(true);
      },
      getWasmBinary: function() { return null; },

      // Library - select folder returns the test-library path
      selectFolder: function() { return Promise.resolve(LIBRARY_PATH); },
      authorizeFolder: function() { return Promise.resolve(true); },
      cancelDirectoryScan: function() { return Promise.resolve(true); },
      onDirectoryScanProgress: function() { return function() {}; },
      readDirectory: function(dirPath) {
        if (sessionStorage.getItem('mock-folder-permission-denied') === 'true') {
          return Promise.reject(new Error('FOLDER_NOT_AUTHORIZED:' + dirPath));
        }
        return Promise.resolve([
          { filePath: LIBRARY_PATH + '/test-song-1.mp3', fileName: 'test-song-1.mp3', lastModified: Date.now(), hasLrc: false },
          { filePath: LIBRARY_PATH + '/test-song-2.mp3', fileName: 'test-song-2.mp3', lastModified: Date.now(), hasLrc: false },
        ]);
      },
      readFile: function() { return Promise.resolve(new ArrayBuffer(1024)); },
      readTextFile: function() { return Promise.resolve(''); },
      deleteFile: function() { return Promise.resolve({ success: true }); },
      deleteFolder: function() { return Promise.resolve(true); },
      getFolderContents: function() { return Promise.resolve([]); },
      importLocalFiles: function() { return Promise.resolve(); },

      // Playlists
      getPlaylists: function() { return Promise.resolve(MOCK_PLAYLISTS); },
      createPlaylist: function(name) { return Promise.resolve({ id: 'pl-new', name: name }); },
      deletePlaylist: function() { return Promise.resolve(true); },
      addToPlaylist: function() { return Promise.resolve(true); },
      removeFromPlaylist: function() { return Promise.resolve(true); },
      toggleFavorite: function() { return Promise.resolve(true); },
      incrementPlayCount: function() { return Promise.resolve(true); },
      updateLastPlayed: function() { return Promise.resolve(true); },

      // Downloads - uses the real downloads path
      downloadSong: function(opts) {
        return Promise.resolve({ status: 'success', filepath: DOWNLOADS_PATH + '/' + opts.title + '.m4a', hasLrc: false });
      },
      ytDownloadTempAudio: function() { return Promise.resolve('/tmp/audio.m4a'); },
      ytDownloadTempCover: function() { return Promise.resolve('/tmp/cover.jpg'); },
      ytPackageAudio: function(opts) { return Promise.resolve(DOWNLOADS_PATH + '/' + opts.title + '.m4a'); },
      ytFetchSaveLyrics: function() { return Promise.resolve({ lrcContent: '', hasLrc: false }); },
      ytCleanupTempFiles: function() { return Promise.resolve(true); },

      // Window
      enterMiniPlayer: function() { return Promise.resolve(); },
      exitMiniPlayer: function() { return Promise.resolve(); },
      openExternal: function() { return Promise.resolve(true); },
      updatePlaybackState: function() { return Promise.resolve(true); },

      // Cast
      getLocalIp: function() { return Promise.resolve('192.168.1.100'); },
      castGetDevices: function() { return Promise.resolve([]); },
      castScan: function() { return Promise.resolve([]); },
      castToDevice: function() { return Promise.resolve({ status: 'connected' }); },
      castStop: function() { return Promise.resolve({ status: 'stopped' }); },

      // Event listeners (no-op)
      onCastPlaybackChanged: function() { return function() {}; },
      onCastSkipTrack: function() { return function() {}; },
      onMiniPlayerChanged: function() { return function() {}; },
    };
  })();
`;
