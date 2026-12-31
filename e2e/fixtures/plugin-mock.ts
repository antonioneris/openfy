/**
 * The plugin host of docs/plugins/hospedeiro.md as the pages see it, without
 * running any code: it keeps the installed list and checks the package shape.
 */
export const TEST_PLUGIN = {
  id: 'fonte-de-teste',
  name: 'Fonte de teste',
  version: '1.0.0',
  apiVersion: 1,
  author: 'Equipe de teste',
  description: 'Fonte de músicas usada nos testes.',
  homepage: '',
  updateUrl: 'https://plugins.example.com/fonte.openfy-plugin',
  capabilities: ['search', 'suggest', 'artist', 'collection', 'link', 'audio'],
  hosts: ['api.example.com', '*.media.example.com'],
  settings: [
    { key: 'region', label: 'Região', help: 'Duas letras.', secret: false },
    { key: 'key', label: 'Chave', help: '', secret: true },
  ],
};

export const pluginPackage = (manifest: Partial<typeof TEST_PLUGIN> = {}) =>
  JSON.stringify({ manifest: { ...TEST_PLUGIN, ...manifest }, code: '/* test */' });

/**
 * Defines window.__pluginRegistry. TEST_PLUGIN starts installed and on, unless
 * sessionStorage 'mock-no-plugin' was set before the page loaded.
 */
export const PLUGIN_REGISTRY_SCRIPT = `
  window.__pluginRegistry = function(emit) {
    var fail = function(detail) { throw Object.assign(new Error('refused'), { code: 'INVALID_INPUT', data: { detail: detail } }); };
    var shown = null;
    var read = function() {
      var stored = sessionStorage.getItem('mock-plugins');
      if (stored) return JSON.parse(stored);
      return sessionStorage.getItem('mock-no-plugin') ? [] : [Object.assign(${JSON.stringify(TEST_PLUGIN)}, { enabled: true, values: {}, filled: [] })];
    };
    var write = function(plugins) {
      sessionStorage.setItem('mock-plugins', JSON.stringify(plugins));
      setTimeout(function() { emit({ plugins: plugins }); }, 0);
      return { plugins: plugins };
    };
    return {
      listPlugins: function() { return { plugins: read() }; },
      previewPlugin: function(source) {
        var text = source.data;
        if (source.url) text = ${JSON.stringify(pluginPackage({ id: 'por-endereco', name: 'Plugin por endereço' }))};
        if (source.updateOf) return { preview: null };
        var parsed;
        try { parsed = JSON.parse(text); } catch (e) { fail('o arquivo não é um plugin'); }
        var manifest = parsed.manifest;
        if (!manifest || !parsed.code || !Array.isArray(manifest.capabilities)) fail('falta o manifesto');
        var installed = read().find(function(p) { return p.id === manifest.id; });
        shown = { manifest: manifest, token: String(text.length) + manifest.id };
        return { preview: { manifest: manifest, token: shown.token,
          installedVersion: installed ? installed.version : null,
          newHosts: installed ? manifest.hosts.filter(function(h) { return installed.hosts.indexOf(h) < 0; }) : [] } };
      },
      installPlugin: function(options) {
        if (!shown || options.token !== shown.token) fail('pacote não conferido');
        var plugins = read().filter(function(p) { return p.id !== shown.manifest.id; })
          .map(function(p) { return Object.assign(p, { enabled: false }); });
        plugins.push(Object.assign({}, shown.manifest, { enabled: true, values: {}, filled: [] }));
        return write(plugins);
      },
      setPluginEnabled: function(options) {
        return write(read().map(function(p) {
          return Object.assign(p, { enabled: p.id === options.id ? options.enabled : options.enabled ? false : p.enabled });
        }));
      },
      setPluginSettings: function(options) {
        return write(read().map(function(p) {
          if (p.id !== options.id) return p;
          Object.keys(options.values).forEach(function(key) {
            var secret = p.settings.some(function(s) { return s.key === key && s.secret; });
            p.values[key] = secret ? '' : options.values[key];
            p.filled = p.filled.filter(function(k) { return k !== key; });
            if (options.values[key]) p.filled.push(key);
          });
          return p;
        }));
      },
      removePlugin: function(options) { return write(read().filter(function(p) { return p.id !== options.id; })); },
    };
  };
`;
