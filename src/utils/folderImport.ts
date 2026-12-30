/**
 * Folder import on Android: the plugin picks the folder and hands over one file
 * at a time, so a large folder is never held in memory.
 */
import { Capacitor } from '@capacitor/core';
import { OpenFyOnline, type NativePickedFile } from '../services/online/nativePlugin';
import { hasNativePlugin } from '../services/online/android';
import type { LooseSource } from './looseImport';

/** Only the app build that ships the plugin can pick folders. */
export const canImportFolder = hasNativePlugin;

function toSource({ fileId, name, folder, lastModified }: NativePickedFile): LooseSource {
  return {
    name,
    folder,
    load: async () => {
      // The native copy lasts until the next file is read.
      const { uri, mimeType } = await OpenFyOnline.readPickedFile({ fileId });
      const response = await fetch(Capacitor.convertFileSrc(uri));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return new File([await response.blob()], name, { type: mimeType, lastModified });
    },
  };
}

export async function pickMusicFolder(): Promise<{ name: string; sources: LooseSource[] } | null> {
  const { folder } = await OpenFyOnline.pickFolder();
  return folder && { name: folder.name, sources: folder.files.map(toSource) };
}

export async function releaseMusicFolder(): Promise<void> {
  await OpenFyOnline.releaseFolder().catch(err => console.error('Erro ao liberar a pasta:', err));
}
