/** Phone app: the native OpenFyOnline plugin runs the installed plugin. */
import { Capacitor } from '@capacitor/core';
import { NATIVE_PLUGIN_NAME, OpenFyOnline } from './nativePlugin';
import type { PluginSourceCalls } from './index';

/** True only inside the app build that ships the plugin; the user agent does not count. */
export const hasNativePlugin = () => Capacitor.isPluginAvailable(NATIVE_PLUGIN_NAME);

export const nativeSource: PluginSourceCalls = {
  search: query => OpenFyOnline.search({ query }),
  suggest: query => OpenFyOnline.suggest({ query }),
  artist: artistId => OpenFyOnline.getArtist({ artistId }),
  collection: playlistId => OpenFyOnline.getCollection({ playlistId }),
  link: url => OpenFyOnline.resolveLink({ url }),
};
