/**
 * Folder import on Android: the plugin picks the folder and hands over one file
 * at a time, so a large folder is never held in memory.
 */
import { Capacitor } from '@capacitor/core';
import { OpenFyOnline, type NativePickedFile, type BackupRead } from '../services/online/nativePlugin';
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
      // On the iPhone, Capacitor hands audio over without an HTTP status (0).
      if (!response.ok && response.status !== 0) throw new Error(`HTTP ${response.status}`);
      return new File([await response.blob()], name, { type: mimeType, lastModified });
    },
  };
}

export async function pickMusicFolder(): Promise<({ name: string; sources: LooseSource[] } & BackupRead) | null> {
  const { folder, backup, revision, backupError } = await OpenFyOnline.pickFolder();
  if (!folder) return null;
  const imports = new Map(backup?.tracks.filter(track => !track.audioFile).map(track => [track.path, track]));
  const sources = folder.files.map(file => {
    const source = toSource(file);
    const path = file.folder ? file.folder + '/' + file.name : file.name;
    source.restore = imports.get(path);
    return source;
  });
  return { name: folder.name, sources, backup: backup ?? null, revision: revision ?? '', backupError };
}

export async function releaseMusicFolder(): Promise<void> {
  await OpenFyOnline.releaseFolder().catch(err => console.error('Erro ao liberar a pasta:', err));
}
