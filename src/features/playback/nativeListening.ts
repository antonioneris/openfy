import type { Database } from 'sql.js';
import { OpenFyOnline, type NativeListening } from '../../services/online/nativePlugin';
import { getDatabase } from '../../utils/sqliteDatabase';
import { persistSQLiteDB } from '../../utils/libraryEngine';
import { monthKey, recordListening, type History } from '../home/monthly';

const months = 'listening.months';
const applied = 'listening.nativeEntries';

function read<T>(db: Database, key: string, fallback: T): T {
  const value = db.exec('SELECT value FROM settings WHERE key = ?', [key])[0]?.values[0][0];
  return value ? JSON.parse(String(value)) : fallback;
}

export function applyListening(db: Database, entries: NativeListening[]) {
  let history = read<History>(db, months, {});
  const seen = new Set(read<string[]>(db, applied, []));
  const ids = new Set<string>();
  const tracks = new Set<string>();
  db.run('BEGIN');
  try {
    for (const entry of entries) {
      if (seen.has(entry.entryId) || ids.has(entry.entryId)) {
        ids.add(entry.entryId);
        continue;
      }
      ids.add(entry.entryId);
      const { trackId: id, plays, seconds, at } = entry;
      history = recordListening(history, monthKey(new Date(at)), { id, plays, seconds });
      if (plays) {
        db.run('UPDATE tracks SET playCount = COALESCE(playCount, 0) + ?, lastPlayed = MAX(COALESCE(lastPlayed, 0), ?) WHERE id = ?',
          [plays, at, id]);
      }
      tracks.add(id);
    }
    // Only entries still on the native side can be delivered again.
    db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?), (?, ?)',
      [months, JSON.stringify(history), applied, JSON.stringify([...ids])]);
    db.run('COMMIT');
  } catch (error) {
    db.run('ROLLBACK');
    throw error;
  }
  const stats = new Map<string, { playCount: number; lastPlayed: number }>();
  for (const id of tracks) {
    const row = db.exec('SELECT playCount, lastPlayed FROM tracks WHERE id = ?', [id])[0]?.values[0];
    if (row) stats.set(id, { playCount: Number(row[0]), lastPlayed: Number(row[1]) });
  }
  return { history, stats, entryIds: [...ids] };
}

export async function syncListening(update: (result: ReturnType<typeof applyListening>) => void) {
  const { entries } = await OpenFyOnline.listListening();
  if (!entries.length) return;
  const db = await getDatabase();
  if (!db) return;
  const result = applyListening(db, entries);
  update(result);
  if (await persistSQLiteDB(true)) {
    await OpenFyOnline.acknowledgeListening({ entryIds: result.entryIds });
  }
}
