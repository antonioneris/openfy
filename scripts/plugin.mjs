#!/usr/bin/env node
/**
 * Packs and tries out an OpenFy plugin, without the app.
 *
 *   node scripts/plugin.mjs pack <folder> [output]
 *   node scripts/plugin.mjs run <folder> <search|suggest|artist|collection|link|audio> <text or id> [key=value ...]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const RUNTIME = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../public/plugin-runtime.js'), 'utf8');
const ARGUMENT = { search: 'query', suggest: 'query', link: 'url' };

function stop(message) {
  console.error(message);
  process.exit(1);
}

function context(code) {
  const box = vm.createContext(Object.create(null));
  vm.runInContext(RUNTIME, box);
  if (code) vm.runInContext(code, box, { filename: 'plugin.js' });
  return box.__openfy;
}

const open = answer => {
  const { value, error } = JSON.parse(answer);
  if (error) stop(`${error.code}: ${error.detail}`);
  return value;
};

function read(folder) {
  const text = JSON.stringify({
    manifest: JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')),
    code: readFileSync(join(folder, 'plugin.js'), 'utf8'),
  });
  const { manifest, code } = open(context().check(text));
  const api = context(code);
  const missing = manifest.capabilities.filter(name => !api.ready().split(',').includes(name));
  if (missing.length) stop(`O plugin declara, mas não implementa: ${missing.join(', ')}`);
  return { text, manifest, api };
}

const allowed = (hosts, address) => {
  const { protocol, hostname, port, username, password } = new URL(address);
  return protocol === 'https:' && !port && !username && !password
    && hosts.some(host => (host.startsWith('*.') ? hostname.endsWith(host.slice(1)) : hostname === host));
};

async function answer(hosts, { id, url, method, headers, body }) {
  try {
    for (let hop = 0; hop <= 5; hop++) {
      if (!allowed(hosts, url)) return { id, error: { code: 'INVALID_INPUT', detail: `host not allowed: ${new URL(url).hostname}` } };
      const response = await fetch(url, { method, headers, body: body ?? undefined, redirect: 'manual', signal: AbortSignal.timeout(30_000) });
      console.error(`${method} ${response.status} ${url.slice(0, 120)}`);
      const next = response.status >= 300 && response.status < 400 && response.headers.get('location');
      if (!next) return { id, response: { status: response.status, url, headers: Object.fromEntries(response.headers), text: await response.text() } };
      url = new URL(next, url).href;
      method = 'GET';
      body = null;
    }
    return { id, error: { code: 'INTERRUPTED', detail: 'too many redirects' } };
  } catch (error) {
    return { id, error: { code: 'INTERRUPTED', detail: String(error.message) } };
  }
}

async function run({ manifest, api }, kind, input, extra) {
  const args = { [ARGUMENT[kind] ?? 'id']: input, ...(kind === 'audio' && { formats: ['m4a', 'mp3'] }), ...extra };
  api.start(JSON.stringify({ call: 1, kind, args, settings: extra }));
  for (;;) {
    await new Promise(done => setTimeout(done));
    const { requests, result } = JSON.parse(api.take(1));
    if (result?.error) stop(`${result.error.code}: ${result.error.detail}`);
    if (result) return open(context().clean(JSON.stringify({ kind, value: result.value, input: args })));
    if (!requests.length) stop('O plugin parou de responder: há uma promessa que nunca termina.');
    api.deliver(JSON.stringify({ call: 1, answers: await Promise.all(requests.map(item => answer(manifest.hosts, item))) }));
  }
}

const [command, folder, ...rest] = process.argv.slice(2);
if (!['pack', 'run'].includes(command) || !folder) stop('Uso: node scripts/plugin.mjs pack <pasta> [saída] | run <pasta> <função> <texto ou id> [chave=valor ...]');
const plugin = read(folder);
if (command === 'pack') {
  const output = resolve(rest[0] ?? `${plugin.manifest.id}-${plugin.manifest.version}.openfy-plugin`);
  writeFileSync(output, plugin.text);
  console.log(output);
} else {
  const [kind, input, ...pairs] = rest;
  if (!plugin.manifest.capabilities.includes(kind) || !input) stop(`Funções deste plugin: ${plugin.manifest.capabilities.join(', ')}`);
  console.log(JSON.stringify(await run(plugin, kind, input, Object.fromEntries(pairs.map(pair => pair.split(/=(.*)/s)))), null, 2));
}
