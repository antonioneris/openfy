import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { installPlugin, SONGS } from './android-plugin-mock';
import { ELECTRON_API_SCRIPT, MOCK_LIBRARY_PATH, MOCK_ONLINE_PLAYLIST, MOCK_TRACKS } from './electron-mock';

export const album = 'Álbum das manhãs de verão';
export const artist = 'Grupo da Estação Central';
export const playlist = 'Seleção para viajar de madrugada';
const audio = fs.readFileSync(path.join(MOCK_LIBRARY_PATH, 'test-song-2.mp3'));

export async function prepare(page: Page, android: boolean) {
  const folder = android ? 'Importado' : MOCK_LIBRARY_PATH;
  const tracks = Array.from({ length: 24 }, (_, i) => {
    const fileName = 'faixa-' + String(i + 1).padStart(2, '0') + '.mp3';
    const filePath = folder + '/' + fileName;
    return {
      ...MOCK_TRACKS[i % 2], fileName, filePath, id: filePath, lastModified: 1700000000000,
      title: 'Faixa ' + (i + 1) + ' — Uma viagem pelas estações do ano',
      artist, album, genre: 'Rock', year: i < 12 ? 2015 : 2025, trackNumber: i + 1, isFavorite: true,
      playCount: 23 - i, lastPlayed: 1700000000000 + i, hasLrcFile: true,
      lrcContent: Array.from({ length: 30 }, (_, n) => '[00:' + String(n).padStart(2, '0') + '.00]Verso ' + (n + 1)).join('\n'),
    };
  });
  const playlists = Array.from({ length: 14 }, (_, i) => ({
    id: 'audit-' + i, name: i ? 'Playlist de teste ' + i : playlist,
    trackIds: i ? [tracks[i].id] : tracks.map(track => track.id),
    ytPlaylistId: i ? undefined : 'audit-online',
  }));
  if (android) {
    await installPlugin(page);
    await page.route('**/audit-audio.mp3', route => route.fulfill({ body: audio, contentType: 'audio/mpeg' }));
  } else {
    await page.route('https://via.placeholder.com/**', route => route.fulfill({
      path: path.resolve('public', 'icon.png'), contentType: 'image/png',
    }));
    const extendMock = ({ tracks, songs, spotify }: {
      tracks: { filePath: string; fileName: string; lastModified: number }[];
      songs: typeof SONGS;
      spotify: typeof MOCK_ONLINE_PLAYLIST;
    }) => {
      const api = (window as unknown as { electronAPI: object }).electronAPI;
      const source = (window as unknown as { __source: Record<string, (args: { id: string }) => Promise<unknown>> }).__source;
      const defaultCollection = source.collection;
      Object.assign(source, {
        suggest: async () => ({ suggestions: ['Viagem de verão', 'Viagem de inverno'], artists: [{ name: 'Artista sugerido' }] }),
        search: async () => ({
          songs, artists: [{ name: 'Artista online', artistId: 'artist', thumbnails: [] }],
          albums: [{ name: 'Álbum online', albumId: 'album', playlistId: 'album', artist: { name: 'Artista online' }, thumbnails: [] }],
          playlists: [{ name: 'Playlist online', playlistId: 'online', artist: spotify.tracks[0].artist, thumbnails: [] }],
          failed: [],
        }),
        collection: async (args: { id: string }) => (args.id === spotify.id ? defaultCollection(args) : {
          type: 'PLAYLIST', playlistId: args.id, name: 'Playlist online', artist: { artistId: null, name: 'Artista online' },
          thumbnails: [], year: null, tracks: args.id === 'audit-online' ? [] : songs, skipped: 0, truncated: false,
        }),
      });
      Object.assign(api, {
        readDirectory: async () => tracks.map(({ filePath, fileName, lastModified }) => ({ filePath, fileName, lastModified, hasLrc: true })),
        // Keep the desktop queue visible until the page context is closed.
        ytDownloadTempAudio: () => new Promise(() => {}),
        castGetDevices: async () => [{ id: 'tv', name: 'TV da sala', host: '192.0.2.1', port: 8009 }],
        exportPlaylist: () => new Promise(resolve => {
          window.addEventListener('audit-export-complete', () => resolve({
            success: true, path: '/Músicas/Exportadas', successCount: tracks.length, failCount: 0,
          }), { once: true });
        }),
        enterMiniPlayer: () => window.dispatchEvent(new Event('audit-mini')),
        exitMiniPlayer: () => window.dispatchEvent(new Event('audit-restore')),
        onMiniPlayerChanged: (callback: (enabled: boolean) => void) => {
          const enter = () => callback(true);
          const exit = () => callback(false);
          window.addEventListener('audit-mini', enter);
          window.addEventListener('audit-restore', exit);
          return () => {
            window.removeEventListener('audit-mini', enter);
            window.removeEventListener('audit-restore', exit);
          };
        },
      });
    };
    const data = { tracks, songs: SONGS.map(song => ({ ...song, thumbnails: [] })), spotify: MOCK_ONLINE_PLAYLIST };
    await page.addInitScript(ELECTRON_API_SCRIPT + '\n;(' + extendMock.toString() + ')(' + JSON.stringify(data) + ');');
  }
  await page.addInitScript(() => {
    // Keep the current track and the entire queue stable during long measurements.
    HTMLMediaElement.prototype.play = async () => {};
    Element.prototype.requestFullscreen = async () => {};
  });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.getByText('Sua biblioteca está vazia', { exact: true }).waitFor({ timeout: 15000 });
  return async () => {
    await page.evaluate(async ({ tracks, playlists, folder, android, modulePath }) => {
      const engine: typeof import('../../src/utils/libraryEngine') = await import(modulePath);
      if (!await engine.initSQLiteLibrary()) throw new Error('SQLite indisponível');
      if (android) {
        const blob = await (await fetch('/audit-audio.mp3')).blob();
        for (const track of tracks) await engine.saveTrackOfflineBlob(track.id, blob);
      }
      if (!await engine.saveLibraryToCache(tracks, [folder])) throw new Error('Falha ao salvar biblioteca');
      await engine.savePlaylistsToCache(playlists);
    }, { tracks, playlists, folder, android, modulePath: '/src/utils/libraryEngine.ts' });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('main').getByText('Favoritas', { exact: true }).waitFor({ timeout: 15000 });
  };
}

