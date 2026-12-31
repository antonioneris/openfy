/** Plugins as the interface sees them. The host contract is in docs/plugins/hospedeiro.md. */
export type PluginCapability = 'search' | 'suggest' | 'artist' | 'collection' | 'link' | 'audio';

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  apiVersion: number;
  author: string;
  description: string;
  homepage: string;
  updateUrl: string;
  capabilities: PluginCapability[];
  /** The only servers it can reach; "*.example.com" covers every name below. */
  hosts: string[];
  settings: PluginSetting[];
}

export interface PluginSetting {
  key: string;
  label: string;
  help: string;
  secret: boolean;
}

export interface PluginInfo extends PluginManifest {
  /** At most one plugin is on. */
  enabled: boolean;
  /** Values of the settings; a secret comes as '' and is only listed in `filled`. */
  values: Record<string, string>;
  /** Keys that have a value. */
  filled: string[];
}

export interface PluginPreview {
  manifest: PluginManifest;
  /** Confirms this exact package. */
  token: string;
  /** Version already installed under the same id, or null. */
  installedVersion: string | null;
  /** Servers the installed version could not reach; empty for a new plugin. */
  newHosts: string[];
}

export interface PluginList { plugins: PluginInfo[] }

export type PluginSource = { data: string } | { url: string } | { updateOf: string };

/** What a pasted address points at. */
export type PluginLink =
  | { kind: 'collection' | 'artist'; id: string }
  | { kind: 'unsupported'; message: string };

/** Same methods on the phone (OpenFyOnline) and on the desktop (electronAPI.plugins). */
export interface PluginHost {
  listPlugins(): Promise<PluginList>;
  previewPlugin(source: PluginSource): Promise<{ preview: PluginPreview | null }>;
  installPlugin(options: { token: string }): Promise<PluginList>;
  setPluginEnabled(options: { id: string; enabled: boolean }): Promise<PluginList>;
  setPluginSettings(options: { id: string; values: Record<string, string> }): Promise<PluginList>;
  removePlugin(options: { id: string }): Promise<PluginList>;
}
