/** Where plugins are kept and run: the phone's native plugin or the desktop's main process. */
import type { Answer } from '../shared/types/electron-api';
import { hasNativePlugin } from '../services/online/android';
import { OpenFyOnline } from '../services/online/nativePlugin';
import type { PluginHost, PluginList } from './types';

export type ManagedPluginHost = PluginHost & {
  onChanged(callback: (list: PluginList) => void): void;
};

/** A desktop error travels as data; here it becomes a thrown error again. */
export function unwrap<T>(answer: Answer<T>): T {
  if ('error' in answer) {
    const { code, message, data } = answer.error;
    throw Object.assign(new Error(message), { code, data });
  }
  return answer.value;
}

/** null in a browser, which cannot run plugins. */
export function getPluginHost(): ManagedPluginHost | null {
  if (window.electronAPI?.isElectron) {
    const plugins = window.electronAPI.plugins;
    if (!plugins) return null;
    return {
      listPlugins: async () => unwrap(await plugins.listPlugins()),
      previewPlugin: async source => unwrap(await plugins.previewPlugin(source)),
      installPlugin: async options => unwrap(await plugins.installPlugin(options)),
      setPluginEnabled: async options => unwrap(await plugins.setPluginEnabled(options)),
      setPluginSettings: async options => unwrap(await plugins.setPluginSettings(options)),
      removePlugin: async options => unwrap(await plugins.removePlugin(options)),
      onChanged: callback => { plugins.onChanged(callback); },
    };
  }
  if (!hasNativePlugin()) return null;
  return {
    listPlugins: () => OpenFyOnline.listPlugins(),
    previewPlugin: source => OpenFyOnline.previewPlugin(source),
    installPlugin: options => OpenFyOnline.installPlugin(options),
    setPluginEnabled: options => OpenFyOnline.setPluginEnabled(options),
    setPluginSettings: options => OpenFyOnline.setPluginSettings(options),
    removePlugin: options => OpenFyOnline.removePlugin(options),
    onChanged: callback => {
      void Promise.resolve(OpenFyOnline.addListener('pluginsChanged', callback)).catch(console.error);
    },
  };
}
