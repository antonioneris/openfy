import fs from 'fs';
import path from 'path';
import { TextDecoder, TextEncoder } from 'util';
import initSqlJs from 'sql.js';
import {
  getDatabase, loadTracksFromSQLite, loadPlaylistsFromSQLite, saveTracksToSQLite, savePlaylistsToSQLite,
} from '../sqliteDatabase';

// jsdom lacks these; sql.js needs them.
Object.assign(global, { TextDecoder, TextEncoder });

const wasm = fs.readFileSync(path.join(process.cwd(), 'node_modules/sql.js/dist/sql-wasm.wasm'));

// Copied verbatim from the v1.2.2 release.
const V122_SCHEMA = `
      CREATE TABLE IF NOT EXISTS tracks (
        id TEXT PRIMARY KEY,
        title TEXT,
        artist TEXT,
        album TEXT,
        duration REAL,
        trackNumber INTEGER,
        year INTEGER,
        coverArt TEXT,
        embeddedLyrics TEXT,
        fileName TEXT,
        filePath TEXT,
        lastModified INTEGER,
        hasLrcFile INTEGER,
        lrcContent TEXT,
        playCount INTEGER DEFAULT 0,
        lastPlayed INTEGER DEFAULT 0,
        isFavorite INTEGER DEFAULT 0,
        genre TEXT
      );
      CREATE TABLE IF NOT EXISTS folders (
        name TEXT PRIMARY KEY
      );
      CREATE TABLE IF NOT EXISTS playlists (
        id TEXT PRIMARY KEY,
        name TEXT,
        trackIds TEXT,
        ytPlaylistId TEXT,
        coverUrl TEXT
      );
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
`;

/** A database as v1.2.2 left it on the phone. */
async function v122Database(): Promise<Uint8Array> {
  const SQL = await initSqlJs({ wasmBinary: wasm as unknown as ArrayBuffer });
  const db = new SQL.Database();
  db.run(V122_SCHEMA);
  db.run(`INSERT INTO tracks (id, title, artist, album, duration, fileName, filePath, lastModified, hasLrcFile, lrcContent, playCount, lastPlayed, isFavorite, genre)
    VALUES ('Importado/song.mp3', 'Song', 'Artist', 'Album', 12, 'song.mp3', 'Importado/song.mp3', 1, 1, '[00:01.00]la', 7, 99, 1, 'Rock')`);
  db.run("INSERT INTO folders (name) VALUES ('Importado')");
  db.run(`INSERT INTO playlists (id, name, trackIds) VALUES ('playlist_1', 'Mine', '["Importado/song.mp3"]')`);
  return db.export();
}

beforeAll(() => {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { isElectron: true, getWasmBinary: () => wasm },
  });
});

it('adds videoId and audioFile to a v1.2.2 database without losing anything', async () => {
  await getDatabase(await v122Database());

  const before = await loadTracksFromSQLite();
  expect(before.folders).toEqual(['Importado']);
  expect(before.tracks).toHaveLength(1);
  expect(before.tracks[0]).toMatchObject({
    id: 'Importado/song.mp3', title: 'Song', playCount: 7, lastPlayed: 99, isFavorite: true,
    genre: 'Rock', lrcContent: '[00:01.00]la',
  });
  expect(before.tracks[0].videoId).toBeUndefined();
  expect(before.tracks[0].audioFile).toBeUndefined();

  const downloaded = {
    ...before.tracks[0], id: 'Baixadas/[abcdefghijk].m4a', filePath: 'Baixadas/[abcdefghijk].m4a',
    fileName: '[abcdefghijk].m4a', videoId: 'abcdefghijk', audioFile: 'abcdefghijk.m4a', isFavorite: false,
  };
  await saveTracksToSQLite([...before.tracks, downloaded], ['Importado', 'Baixadas']);

  const after = await loadTracksFromSQLite();
  expect(after.tracks[0]).toMatchObject({ id: 'Importado/song.mp3', playCount: 7, isFavorite: true });
  expect(after.tracks[1]).toMatchObject({ videoId: 'abcdefghijk', audioFile: 'abcdefghijk.m4a' });
  const [old] = await loadPlaylistsFromSQLite();
  expect(old).toMatchObject({ id: 'playlist_1', name: 'Mine', trackIds: ['Importado/song.mp3'] });
  expect(old.sourceTracks).toBeUndefined();

  const sourceTracks = [{ id: 'abc', name: 'Falta', artist: 'Grupo', duration: 10, coverUrl: '' }];
  await savePlaylistsToSQLite([{ ...old, ytPlaylistId: 'PL1', sourceTracks }]);
  expect((await loadPlaylistsFromSQLite())[0]).toMatchObject({ ytPlaylistId: 'PL1', sourceTracks });
});
