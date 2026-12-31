// The plugin host of the desktop: the parts put together, and their IPC channels.
const { ipcMain, app } = require('electron');
const fs = require('fs');
const path = require('path');
const state = require('../utils/state.cjs');
const { assertTrustedSender } = require('../utils/ipcSecurity.cjs');
const { fail, scrub } = require('./network.cjs');
const { createEngine } = require('./engine.cjs');
const { createStore } = require('./store.cjs');

const CALLS = ['search', 'suggest', 'artist', 'collection', 'link'];

let engine = null;
let store = null;

function register() {
  const root = path.join(__dirname, '..', '..', '..');
  const runtime = fs.readFileSync(path.join(root, app.isPackaged ? 'dist' : 'public', 'plugin-runtime.js'), 'utf8');
  engine = createEngine({ runtime });
  store = createStore({
    directory: path.join(app.getPath('userData'), 'plugins'),
    engine,
    onChange: list => {
      if (state.mainWindow && !state.mainWindow.isDestroyed()) state.mainWindow.webContents.send('plugins:changed', list);
    }
  });

  // Errors lose their code on the way out of Electron, so they travel as data.
  const handle = (channel, run) => ipcMain.handle(channel, async (event, ...args) => {
    assertTrustedSender(event);
    try {
      return { value: await run(...args) };
    } catch (error) {
      console.warn(`[Plugins] ${channel}:`, scrub(error.message));
      // Only our errors carry `data`; any other code would mean nothing to the interface.
      return { error: { code: error.data ? error.code : 'UNKNOWN', message: scrub(error.message), data: error.data } };
    }
  });
  handle('plugins:list', () => store.list());
  handle('plugins:preview', source => store.preview(source));
  handle('plugins:install', options => store.install(options));
  handle('plugins:enable', options => store.setEnabled(options));
  handle('plugins:settings', options => store.setSettings(options));
  handle('plugins:remove', options => store.remove(options));
  handle('plugins:call', (kind, args) => {
    if (!CALLS.includes(kind)) throw fail('INVALID_INPUT', 'unknown kind');
    return engine.run(store.active(), kind, args);
  });
}

/** A download belongs to the plugin that is on when it starts. */
function audioSession() {
  const plugin = store.active();
  return {
    signal: engine.lease(plugin),
    /** Where the audio of a song is now, with the servers it may come from. */
    resolve: async args => ({ ...await engine.run(plugin, 'audio', args), hosts: plugin.manifest.hosts })
  };
}

/** Closes the hidden windows plugins run in; the next call opens another. */
function dispose() {
  engine?.dispose();
}

module.exports = { register, audioSession, dispose };
