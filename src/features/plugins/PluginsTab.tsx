import { useId, useRef, useState, type FormEvent } from 'react';
import { Puzzle } from 'lucide-react';
import { useMediaLibrary } from '../../context/MediaLibraryContext';
import { Sheet } from '../../components/ui/Sheet';
import { getPluginHost, type ManagedPluginHost } from '../../plugins/host';
import { applyPlugins, loadPlugins, usePlugins } from '../../plugins/store';
import type { PluginCapability, PluginInfo, PluginPreview, PluginSource } from '../../plugins/types';
import { errorMessage, toFailure } from '../../services/online';
import settings from '../settings/styles/SettingsView.module.css';
import styles from './PluginsTab.module.css';

const GUIDE = 'https://github.com/antonioneris/openfy/blob/main/docs/plugins/README.md';
const MAX_BYTES = 1_500_000;

const CAPABILITIES: Record<PluginCapability, string> = {
  search: 'Buscar músicas, artistas, álbuns e playlists',
  suggest: 'Sugerir enquanto você digita',
  artist: 'Mostrar páginas de artistas',
  collection: 'Abrir álbuns e playlists',
  link: 'Abrir endereços colados na busca',
  audio: 'Baixar músicas',
};

/** A refused package says why; other failures have the app's own words. */
function explain(error: unknown): string {
  const { code, data } = toFailure(error);
  return code === 'INVALID_INPUT' && data?.detail ? `Plugin recusado: ${data.detail}` : errorMessage(error);
}

/** `*.a.com` is every subdomain of a.com, and not a.com itself. */
const reach = (host: string) => (host.startsWith('*.') ? `todos os subdomínios de ${host.slice(2)}` : host);

type Status = { kind: 'success' | 'error'; text: string } | null;

/** One action at a time, with what came of it. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);
  const run = async (action: (host: ManagedPluginHost) => Promise<string | void>) => {
    const host = getPluginHost();
    if (!host || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const text = await action(host);
      if (text) setStatus({ kind: 'success', text });
    } catch (error) {
      console.error('Plugin action failed:', error);
      setStatus({ kind: 'error', text: explain(error) });
    } finally {
      setBusy(false);
    }
  };
  return { busy, status, setStatus, run };
}

const Message = ({ status }: { status: Status }) => (status
  ? <p className={status.kind === 'error' ? styles.error : styles.message} role={status.kind === 'error' ? 'alert' : 'status'}>{status.text}</p>
  : null);

function PreviewDialog({ preview, busy, onCancel, onInstall }: {
  preview: PluginPreview;
  busy: boolean;
  onCancel: () => void;
  onInstall: () => void;
}) {
  const { manifest, installedVersion, newHosts } = preview;
  return (
    <Sheet title={installedVersion ? 'Atualizar plugin' : 'Instalar plugin'} onClose={onCancel}>
      <div className={styles.dialog}>
        <div>
          <strong className={styles.name}>{manifest.name}</strong>
          <div>{installedVersion ? `Versão ${installedVersion} → ${manifest.version}` : `Versão ${manifest.version}`} · {manifest.author}</div>
        </div>
        {manifest.description && <div>{manifest.description}</div>}
        <div>
          <strong>O que ele faz</strong>
          <ul>{manifest.capabilities.map(capability => <li key={capability}>{CAPABILITIES[capability] ?? capability}</li>)}</ul>
        </div>
        <div>
          <strong>Pode acessar estes sites</strong>
          <ul>
            {manifest.hosts.map(host => (
              <li key={host} className={newHosts.includes(host) ? styles.new : undefined}>
                {reach(host)}{newHosts.includes(host) && ' (novo)'}
              </li>
            ))}
          </ul>
          <div>O plugin pode enviar a esses sites o que você busca, os dados das músicas que baixa e as chaves que você preencher.</div>
        </div>
        <div className={styles.warning} role="note">
          Instale só plugins de quem você confia. O OpenFy não verifica o conteúdo de terceiros, e você responde pelo uso.
        </div>
        <div className={styles.dialogActions}>
          <button type="button" className={styles.button} onClick={onCancel}>Cancelar</button>
          <button type="button" className={styles.primary} disabled={busy} onClick={onInstall}>
            {busy ? 'Instalando…' : 'Instalar'}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

function PluginSettings({ plugin }: { plugin: PluginInfo }) {
  const { busy, status, run } = useAction();
  const { showConfirm } = useMediaLibrary();
  const [edited, setEdited] = useState<Record<string, string>>({});
  const id = useId();

  const save = (values: Record<string, string>, sent = Object.keys(values)) => run(async host => {
    applyPlugins(await host.setPluginSettings({ id: plugin.id, values }));
    // Only what was sent is forgotten; other unsaved fields stay as typed.
    setEdited(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => !sent.includes(key))));
    return 'Configurações salvas.';
  });

  const erase = async (field: PluginInfo['settings'][number]) => {
    if (await showConfirm('Apagar', `Apagar "${field.label}" de ${plugin.name}?`)) await save({ [field.key]: '' });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    // An empty secret field means "keep what is there".
    const secrets = new Set(plugin.settings.filter(field => field.secret).map(field => field.key));
    void save(Object.fromEntries(Object.entries(edited).filter(([key, value]) => value || !secrets.has(key))), Object.keys(edited));
  };

  return (
    <form onSubmit={submit} aria-label={`Configurações de ${plugin.name}`}>
      {plugin.settings.map(field => {
        const filled = plugin.filled.includes(field.key);
        return (
          <div key={field.key} className={styles.field}>
            <label htmlFor={id + field.key}>{field.label}</label>
            <input
              id={id + field.key}
              className={styles.input}
              type={field.secret ? 'password' : 'text'}
              autoComplete="off"
              maxLength={500}
              aria-describedby={field.help ? `${id}${field.key}-help` : undefined}
              placeholder={field.secret && filled ? 'Preenchido' : ''}
              value={edited[field.key] ?? (field.secret ? '' : plugin.values[field.key] ?? '')}
              onChange={event => setEdited(previous => ({ ...previous, [field.key]: event.target.value }))}
            />
            {field.help && <span id={`${id}${field.key}-help`} className={styles.text}>{field.help}</span>}
            {field.secret && filled && (
              <div>
                <button type="button" className={styles.button} disabled={busy} aria-label={`Apagar ${field.label}`}
                  onClick={() => void erase(field)}>Apagar</button>
              </div>
            )}
          </div>
        );
      })}
      <div className={styles.actions}>
        <button type="submit" className={styles.button} disabled={busy || Object.keys(edited).length === 0}>Salvar</button>
      </div>
      <Message status={status} />
    </form>
  );
}

export function PluginsTab() {
  const { plugins, error } = usePlugins();
  const { showConfirm } = useMediaLibrary();
  const { busy, status, setStatus, run } = useAction();
  const [preview, setPreview] = useState<PluginPreview | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const hosted = !!getPluginHost();

  const show = (source: PluginSource) => run(async host => {
    const { preview } = await host.previewPlugin(source);
    if (!preview) return 'Este plugin já está na versão mais nova.';
    setPreview(preview);
  });

  const choose = async (file: File) => {
    if (file.size > MAX_BYTES) {
      setStatus({ kind: 'error', text: 'Plugin recusado: o arquivo passa de 1,5 MB.' });
      return;
    }
    await show({ data: await file.text() });
  };

  const install = () => run(async host => {
    const { token, manifest, installedVersion } = preview!;
    try {
      applyPlugins(await host.installPlugin({ token }));
    } finally {
      setPreview(null);
    }
    setAddress(null);
    return installedVersion ? `${manifest.name} atualizado.` : `${manifest.name} instalado e ligado.`;
  });

  const toggle = (plugin: PluginInfo) => run(async host => {
    const other = plugins?.find(item => item.enabled && item.id !== plugin.id);
    applyPlugins(await host.setPluginEnabled({ id: plugin.id, enabled: !plugin.enabled }));
    if (plugin.enabled) return `${plugin.name} desligado.`;
    return other ? `${plugin.name} ligado. ${other.name} foi desligado.` : `${plugin.name} ligado.`;
  });

  const remove = async (plugin: PluginInfo) => {
    const confirmed = await showConfirm('Remover plugin', `Remover "${plugin.name}"? As músicas já baixadas ficam na biblioteca.`);
    if (!confirmed) return;
    await run(async host => {
      applyPlugins(await host.removePlugin({ id: plugin.id }));
      return `${plugin.name} removido.`;
    });
  };

  return (
    <section className={settings.settingsSection} aria-labelledby="plugins-title">
      <h2 id="plugins-title" className={settings.settingsSectionTitle}>
        <Puzzle size={20} />
        <span>Plugins</span>
      </h2>
      <p className={styles.text}>Plugins acrescentam fontes de música ao OpenFy. O OpenFy não traz nenhum.</p>

      {!hosted ? (
        <p className={styles.text} role="note">Plugins funcionam no aplicativo para computador ou telefone.</p>
      ) : (
        <>
          <div className={styles.actions}>
            <button type="button" className={styles.primary} disabled={busy} onClick={() => fileRef.current?.click()}>
              Escolher arquivo
            </button>
            <button type="button" className={styles.button} disabled={busy} aria-expanded={address !== null}
              onClick={() => setAddress(value => (value === null ? '' : null))}>
              Instalar por endereço
            </button>
          </div>
          {/* No accept filter: phones do not know the .openfy-plugin extension. */}
          <input ref={fileRef} type="file" hidden data-testid="plugin-file"
            onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void choose(file);
            }} />
          {address !== null && (
            <form onSubmit={event => { event.preventDefault(); if (address.trim()) void show({ url: address.trim() }); }}>
              <label className={styles.field}>
                Endereço do plugin
                <input className={styles.input} type="url" required autoFocus placeholder="https://…"
                  value={address} onChange={event => setAddress(event.target.value)} />
              </label>
              <div className={styles.actions}>
                <button type="submit" className={styles.button} disabled={busy}>Continuar</button>
              </div>
            </form>
          )}
          {busy && !preview && <p className={styles.text} role="status">Um momento…</p>}
          <Message status={status} />

          {plugins === null ? (
            <p className={styles.text} role="status">Carregando plugins…</p>
          ) : error ? (
            <div>
              <p className={styles.error} role="alert">Não foi possível ler os plugins. {explain(error)}</p>
              <div className={styles.actions}>
                <button type="button" className={styles.button} onClick={loadPlugins}>Tentar novamente</button>
              </div>
            </div>
          ) : plugins.length > 0 && (
            <>
              {plugins.length > 1 && (
                <p className={styles.text} style={{ marginTop: 16 }}>Só um plugin fica ligado por vez: ligar um desliga o outro.</p>
              )}
              <ul style={{ listStyle: 'none', padding: 0 }}>
                {plugins.map(plugin => (
                  <li key={plugin.id} className={styles.plugin} aria-label={plugin.name}>
                    <div className={styles.head}>
                      <div>
                        <div className={styles.name}>{plugin.name}</div>
                        <div className={styles.text}>Versão {plugin.version} · {plugin.author}</div>
                      </div>
                      <button type="button" role="switch" aria-checked={plugin.enabled} aria-label={`Ligar ${plugin.name}`}
                        className={styles.switch} disabled={busy} onClick={() => void toggle(plugin)}>
                        {plugin.enabled ? 'Ligado' : 'Desligado'}
                      </button>
                    </div>
                    {plugin.description && <p className={styles.text}>{plugin.description}</p>}
                    {plugin.settings.length > 0 && <PluginSettings plugin={plugin} />}
                    <div className={styles.actions}>
                      {plugin.updateUrl && (
                        <button type="button" className={styles.button} disabled={busy}
                          onClick={() => void show({ updateOf: plugin.id })}>Procurar atualização</button>
                      )}
                      <button type="button" className={styles.danger} disabled={busy}
                        onClick={() => void remove(plugin)}>Remover</button>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}

      <p className={styles.text} style={{ marginTop: 16 }}>
        <a href={GUIDE} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--spotify-green)' }}
          onClick={event => {
            if (!window.electronAPI?.openExternal) return;
            event.preventDefault();
            void window.electronAPI.openExternal(GUIDE);
          }}>
          Como criar um plugin
        </a>
      </p>

      {preview && (
        <PreviewDialog preview={preview} busy={busy} onCancel={() => setPreview(null)} onInstall={() => void install()} />
      )}
    </section>
  );
}
