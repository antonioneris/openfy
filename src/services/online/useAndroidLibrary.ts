import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { Playlist, Track } from '../../shared/types';
import { OpenFyOnline, type BackupRead } from './nativePlugin';
import { makeBackup, mergeBackup } from './backup';
import { saveDownloads, type LibraryAccess } from './saveDownload';
import { getOnlineServices } from './index';

const restoredKey = 'openfy.backup.revision';
const askedKey = 'openfy.musicFolder.asked';
export const folderChanged = 'openfy:musicFolder';

export function useAndroidLibrary(
  loaded: boolean, tracks: Track[], playlists: Playlist[], current: Track | null, library: LibraryAccess,
  confirm: (title: string, message: string) => Promise<boolean>, choose: () => Promise<void>,
) {
  const latest = useRef({ library, current, confirm, choose });
  const session = useRef({ revision: null as string | null, generation: 0, timer: 0, writing: false, dirty: false });
  const prompt = useRef<Promise<void> | null>(null);
  useLayoutEffect(() => {
    latest.current = { library, current, confirm, choose };
  });

  const flush = useCallback(function write() {
    const state = session.current;
    window.clearTimeout(state.timer);
    if (state.revision === null || state.writing || !state.dirty) return;
    const { library } = latest.current;
    const backup = makeBackup(library.getTracks(), library.getPlaylists());
    if (!backup.tracks.length) return;
    const generation = state.generation;
    state.writing = true;
    state.dirty = false;
    void OpenFyOnline.writeBackup({ backup, revision: state.revision }).then(({ revision }) => {
      if (state.generation !== generation) return;
      state.revision = revision;
      localStorage.setItem(restoredKey, revision);
    }).catch(error => {
      console.error('Erro ao salvar a cópia de segurança:', error);
    }).finally(() => {
      state.writing = false;
      if (state.dirty && state.revision !== null) {
        if (document.visibilityState === 'hidden') write();
        else state.timer = window.setTimeout(write, 10000);
      }
    });
  }, []);

  const schedule = useCallback(() => {
    const state = session.current;
    state.dirty = true;
    window.clearTimeout(state.timer);
    if (state.revision === null) return;
    if (document.visibilityState === 'hidden') flush();
    else state.timer = window.setTimeout(flush, 10000);
  }, [flush]);

  const move = useCallback(async (generation: number) => {
    const downloads = latest.current.library.getTracks().filter(track => track.audioFile && track.videoId);
    for (let i = 0; i < downloads.length; i += 50) {
      if (generation !== session.current.generation) return;
      const { current, library } = latest.current;
      const active = library.getTracks().find(track => track.id === current?.id)?.audioFile ?? current?.audioFile;
      const items = downloads.slice(i, i + 50).filter(track => track.audioFile !== active)
        .map(({ audioFile, title, artist, album, albumArtist }) => ({ audioFile: audioFile!, title, artist: albumArtist || artist, album }));
      if (items.length) await OpenFyOnline.moveDownloads({ items });
    }
    if (generation === session.current.generation) schedule();
  }, [schedule]);

  const restore = useCallback(async function restoreLibrary(read: BackupRead, imported?: Map<string, string>): Promise<void> {
    const state = session.current;
    const generation = ++state.generation;
    state.revision = null;
    const { library } = latest.current;
    const { backup, revision } = read;
    const organize = () => void move(generation).catch(error => console.error('Erro ao organizar músicas:', error));
    if (read.backupError) {
      organize();
      return;
    }
    if (backup && (imported || localStorage.getItem(restoredKey) !== revision)) {
      const before = library.getTracks();
      const lists = library.getPlaylists();
      const next = mergeBackup(backup, before, lists, imported);
      if (next.tracks.length !== before.length || next.playlists.length !== lists.length) {
        const folders = library.getFolders();
        const paths = next.tracks.some(track => track.audioFile && track.videoId) && !folders.includes('Baixadas')
          ? [...folders, 'Baixadas'] : folders;
        if (!await library.save(next.tracks, paths, next.playlists)) throw new Error('Falha ao restaurar a biblioteca');
        if (state.generation !== generation) return;
        if (before !== library.getTracks() || lists !== library.getPlaylists()) {
          // A download can finish while SQLite is saving the restored rows.
          return restoreLibrary(read, imported);
        }
        library.commit(next.tracks, paths);
        library.commitPlaylists(next.playlists);
      }
      // Imports not read yet would lose their data; after a full import, what is missing is gone.
      if (!next.complete && !imported) {
        organize();
        return;
      }
      localStorage.setItem(restoredKey, revision);
    }
    if (state.generation !== generation) return;
    state.revision = revision;
    organize();
  }, [move]);

  useEffect(() => {
    const app = getOnlineServices().app;
    if (!loaded || !app) return;
    const state = session.current;
    const generation = ++state.generation;
    void app.setSaveHandler((jobs, collections) => saveDownloads(latest.current.library, jobs, collections), () => {
      prompt.current ??= ask().catch(error => console.error('Erro ao escolher a pasta:', error));
      return prompt.current;
    });
    void OpenFyOnline.getMusicFolder().then(async ({ folder }) => {
      if (!folder?.available || generation !== state.generation) return;
      const read = await OpenFyOnline.readBackup();
      if (generation === state.generation) await restore(read);
    }).catch(error => console.error('Erro ao recuperar a cópia de segurança:', error));
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    return () => {
      void app.setSaveHandler(null);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
      flush();
      state.generation++;
      state.revision = null;
    };
  }, [loaded, flush, restore]);

  useEffect(() => {
    if (loaded && getOnlineServices().app) schedule();
  }, [loaded, tracks, playlists, schedule]);

  async function ask() {
    if (localStorage.getItem(askedKey)) return;
    const { folder } = await OpenFyOnline.getMusicFolder();
    if (folder) return;
    localStorage.setItem(askedKey, '1');
    if (await latest.current.confirm('Pasta de músicas',
      'Quer escolher uma pasta para salvar as músicas baixadas e a cópia de segurança? Se preferir, os downloads ficam no app.')) {
      await latest.current.choose();
    }
  }

  return {
    selected: () => {
      session.current.generation++;
      session.current.revision = null;
      window.dispatchEvent(new Event(folderChanged));
    },
    restore,
  };
}
