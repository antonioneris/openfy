// Installed plugins: one private file each, and the id of the one that is on.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { fail, follow } = require('./network.cjs');

const MAX_PACKAGE = 1536 * 1024;
const MAX_VALUE = 500;
const ID = /^[a-z0-9]+([.-][a-z0-9]+)*$/;

const isNewer = (version, than) => {
  const [a, b] = [version, than].map(value => value.split('.').map(Number));
  const at = a.findIndex((part, index) => part !== b[index]);
  return at >= 0 && a[at] > b[at];
};

// A wildcard covers the names below it, not the name itself.
const covered = (host, hosts) => hosts.includes(host) || hosts.some(old => old.startsWith('*.') && host.endsWith(old.slice(1)));

function createStore({ directory, engine, fetch: send, onChange = () => {} }) {
  let pending = null;

  const fileOf = id => {
    if (typeof id !== 'string' || id.length > 64 || !ID.test(id)) throw fail('INVALID_INPUT', 'invalid plugin id');
    return path.join(directory, `${id}.plugin.json`);
  };
  const enabledFile = path.join(directory, 'enabled');

  function writeAtomic(file, content) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = `${file}.tmp`;
    fs.writeFileSync(temporary, content, { mode: 0o600 });
    fs.renameSync(temporary, file);
  }

  function read(id) {
    try { return JSON.parse(fs.readFileSync(fileOf(id), 'utf8')); } catch { return null; }
  }

  function enabledId() {
    try { return fs.readFileSync(enabledFile, 'utf8'); } catch { return ''; }
  }

  function installed(id) {
    const plugin = read(id);
    if (!plugin) throw fail('INVALID_INPUT', 'plugin not installed');
    return plugin;
  }

  /** The plugin that is on, or null. */
  function active() {
    const id = enabledId();
    return id && ID.test(id) ? read(id) : null;
  }

  function list() {
    let names = [];
    try { names = fs.readdirSync(directory); } catch { /* nothing installed */ }
    const enabled = enabledId();
    const plugins = names.filter(name => name.endsWith('.plugin.json')).sort().map(name => read(name.slice(0, -12))).filter(Boolean)
      .map(({ manifest, settings }) => {
        const filled = manifest.settings.filter(field => settings[field.key]).map(field => field.key);
        const values = Object.fromEntries(manifest.settings.map(field => [field.key, field.secret ? '' : settings[field.key] || '']));
        return { ...manifest, enabled: manifest.id === enabled, values, filled };
      });
    return { plugins };
  }

  function changed() {
    engine.sync(active());
    const result = list();
    onChange(result);
    return result;
  }

  async function fetchPackage(address) {
    const sent = await follow(address, { fetch: send });
    if (sent.response.status !== 200) throw fail('UNAVAILABLE', 'package not found', { httpStatus: sent.response.status });
    return new TextDecoder().decode(await sent.read(MAX_PACKAGE));
  }

  async function preview(source) {
    let data = source?.data;
    let updating = null;
    if (typeof source?.url === 'string') {
      data = await fetchPackage(source.url);
    } else if (source?.updateOf !== undefined) {
      updating = installed(source.updateOf).manifest;
      if (!updating.updateUrl) return { preview: null };
      data = await fetchPackage(updating.updateUrl);
    }
    if (typeof data !== 'string' || Buffer.byteLength(data) > MAX_PACKAGE) throw fail('INVALID_INPUT', 'Pacote inválido ou grande demais.');
    const { manifest, code } = await engine.inspect(data);
    const old = read(manifest.id)?.manifest;
    if (updating) {
      if (manifest.id !== updating.id) throw fail('INVALID_INPUT', 'A atualização é de outro plugin.');
      if (!isNewer(manifest.version, updating.version)) return { preview: null };
    }
    const token = crypto.createHash('sha256').update(data).digest('hex');
    pending = { token, manifest, code };
    return {
      preview: {
        manifest, token,
        installedVersion: old ? old.version : null,
        newHosts: old ? manifest.hosts.filter(host => !covered(host, old.hosts)) : []
      }
    };
  }

  function install({ token } = {}) {
    if (!pending || token !== pending.token) throw fail('INVALID_INPUT', 'preview the plugin again');
    const { manifest, code } = pending;
    const old = read(manifest.id);
    // A field that stopped or started being secret loses its value.
    const kept = field => old?.settings[field.key] &&
      old.manifest.settings.find(item => item.key === field.key)?.secret === field.secret;
    const settings = Object.fromEntries(manifest.settings.filter(kept).map(field => [field.key, old.settings[field.key]]));
    writeAtomic(fileOf(manifest.id), JSON.stringify({ manifest, code, settings, sha256: token }));
    if (!old) writeAtomic(enabledFile, manifest.id);
    pending = null;
    return changed();
  }

  function setEnabled({ id, enabled } = {}) {
    installed(id);
    if (enabled === true) writeAtomic(enabledFile, id);
    else if (enabledId() === id) fs.rmSync(enabledFile, { force: true });
    return changed();
  }

  function setSettings({ id, values } = {}) {
    const plugin = installed(id);
    const keys = plugin.manifest.settings.map(field => field.key);
    Object.entries(values || {}).forEach(([key, value]) => {
      if (!keys.includes(key) || typeof value !== 'string' || value.length > MAX_VALUE) throw fail('INVALID_INPUT', 'invalid setting');
      if (value) plugin.settings[key] = value;
      else delete plugin.settings[key];
    });
    writeAtomic(fileOf(id), JSON.stringify(plugin));
    return changed();
  }

  function remove({ id } = {}) {
    fs.rmSync(fileOf(id), { force: true });
    if (enabledId() === id) fs.rmSync(enabledFile, { force: true });
    return changed();
  }

  return { active, list, preview, install, setEnabled, setSettings, remove };
}

module.exports = { createStore };
