import { OpenFyOnline } from '../../services/online/nativePlugin';
import type { Track } from '../../shared/types';
import { loadTrackOfflineBlob, persistSQLiteDB, removeTrackOfflineBlob } from '../../utils/libraryEngine';
import { getDatabase } from '../../utils/sqliteDatabase';

const chunkSize = 512 * 1024;
type Copy = { audioFile: string; audioHash: string };

export async function audioHash(bytes: ArrayBuffer) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function copyAudio(track: Track, audio: Blob, hash?: string): Promise<Copy> {
  const trackId = track.id;
  const sha256 = hash ?? await audioHash(await audio.arrayBuffer());
  await OpenFyOnline.beginAudioCopy({ trackId, fileName: track.fileName, sizeBytes: audio.size });
  for (let offset = 0; offset < audio.size; offset += chunkSize) {
    const bytes = new Uint8Array(await audio.slice(offset, offset + chunkSize).arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    await OpenFyOnline.appendAudioCopy({ trackId, offset, data: btoa(binary) });
  }
  const file = await OpenFyOnline.finishAudioCopy({ trackId, sha256 });
  if (!file.audioFile || file.sizeBytes !== audio.size) throw new Error('Cópia de áudio incompleta');
  return { audioFile: file.audioFile, audioHash: sha256 };
}

interface Library {
  getTracks(): Track[];
  update(id: string, copy: Copy): void;
  noSpace(): void;
}

export function createAudioCopies(library: Library) {
  const waiting = new Map<string, () => Promise<void>>();
  const pending = new Map<string, Promise<Copy | undefined>>();
  let running = false;
  let full = false;
  let priority = '';
  let background: string[] = [];
  const attempted = new Set<string>();

  async function migrate(id: string) {
    const track = library.getTracks().find(item => item.id === id);
    if (!track || track.videoId || attempted.has(id)) return;
    attempted.add(id);
    const audio = track.fileBlob ?? await loadTrackOfflineBlob(id);
    if (!audio) return;
    if (track.audioFile) {
      // A previous launch may have ended between the SQLite write and Blob removal.
      if (!track.audioHash || track.audioHash !== await audioHash(await audio.arrayBuffer())) return;
      const file = await OpenFyOnline.getAudioFile({ audioFile: track.audioFile });
      if (file.sizeBytes !== audio.size) return;
    } else {
      const copy = await copyAudio(track, audio);
      const db = await getDatabase();
      if (!db || !library.getTracks().some(item => item.id === id && !item.audioFile)) return;
      db.run('UPDATE tracks SET audioFile = ?, audioHash = ? WHERE id = ? AND audioFile IS NULL',
        [copy.audioFile, copy.audioHash, id]);
      if (!db.getRowsModified()) return;
      if (!await persistSQLiteDB(true)) {
        db.run('UPDATE tracks SET audioFile = NULL, audioHash = NULL WHERE id = ? AND audioFile = ?', [id, copy.audioFile]);
        return;
      }
      const row = db.exec('SELECT audioFile, audioHash FROM tracks WHERE id = ?', [id])[0]?.values[0];
      if (row?.[0] !== copy.audioFile || row[1] !== copy.audioHash) return;
      library.update(id, copy);
    }
    await removeTrackOfflineBlob(id);
  }

  async function run() {
    if (running) return;
    running = true;
    while (waiting.size || (!full && background.length)) {
      const id = waiting.has(priority) ? priority : waiting.keys().next().value;
      if (id !== undefined) {
        const job = waiting.get(id)!;
        waiting.delete(id);
        await job();
      } else {
        const next = background.shift()!;
        enqueueMigration(next);
      }
    }
    running = false;
  }

  function schedule(id: string, job: () => Promise<Copy | undefined>) {
    const queued = pending.get(id);
    if (queued) return queued;
    const result = new Promise<Copy | undefined>(resolve => {
      waiting.set(id, async () => {
        try {
          resolve(full ? undefined : await job());
        } catch (error) {
          if ((error as { code?: string })?.code === 'NO_SPACE') {
            full = true;
            library.noSpace();
          } else console.error('Erro ao copiar áudio:', error);
          resolve(undefined);
        } finally {
          pending.delete(id);
        }
      });
    });
    pending.set(id, result);
    void run();
    return result;
  }

  function enqueueMigration(id: string) {
    return schedule(id, async () => {
      await migrate(id);
      return undefined;
    });
  }

  return {
    start() {
      background = library.getTracks().filter(track => !track.videoId && (!track.audioFile || track.audioHash))
        .map(track => track.id);
      void run();
    },
    async prioritize(id: string) {
      if (full) return;
      priority = id;
      background = background.filter(item => item !== id);
      await enqueueMigration(id);
    },
    importAudio(track: Track, audio: Blob, hash: string) {
      return schedule('import:' + track.id, () => copyAudio(track, audio, hash));
    },
    get full() { return full; },
  };
}
