import { test, expect, type Page } from '@playwright/test';
import { ELECTRON_API_SCRIPT, MOCK_LIBRARY_PATH, MOCK_DOWNLOADS_PATH } from './fixtures/electron-mock';

// Pins what the desktop sends to Electron for search, single download and batch
// download: method names, exact arguments and order.

type Call = [string, ...unknown[]];
type TestWindow = Window & { __calls: Call[] };

const RECORDED = [
  'searchYouTubeMusic', 'getSearchAutocomplete', 'getPlaylistDetails', 'getPlaylistTracks', 'downloadSong',
  'ytResolveId', 'ytDownloadTempAudio', 'ytDownloadTempCover', 'ytPackageAudio', 'ytFetchSaveLyrics', 'ytCleanupTempFiles',
];

const thumbs = [{ url: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', width: 60, height: 60 }, { url: 'data:image/png;base64,iVBORw0KGgo=', width: 544, height: 544 }];
const PLAYLIST_TRACKS = [
  { videoId: 'aaaaaaaaaaa', name: 'Batch One', artist: { name: 'Batch Artist' }, album: { name: 'Batch Album' }, duration: 100, year: 2001, thumbnails: thumbs },
  { videoId: 'bbbbbbbbbbb', name: 'Batch Two', artist: { name: 'Batch Artist' }, album: null, duration: null, thumbnails: [] },
];

test.beforeEach(async ({ page }) => {
  await page.addInitScript(ELECTRON_API_SCRIPT);
  await page.addInitScript(({ recorded, playlistTracks }) => {
    // Zero jitter keeps the batch pipeline's staggered order deterministic.
    Math.random = () => 0;
    const calls: Call[] = [];
    (window as unknown as TestWindow).__calls = calls;
    const api = window.electronAPI as unknown as Record<string, (...args: unknown[]) => unknown>;
    api.getPlaylistTracks = () => Promise.resolve(playlistTracks);
    for (const name of recorded) {
      const original = api[name];
      api[name] = (...args: unknown[]) => {
        calls.push([name, ...JSON.parse(JSON.stringify(args))]);
        return original.apply(api, args);
      };
    }
  }, { recorded: RECORDED, playlistTracks: PLAYLIST_TRACKS });
  await page.goto('/');
  await page.getByRole('button', { name: 'Adicionar pasta de música' }).click();
  // Home asks for recommendations once the library has tracks; let that finish.
  await expect.poll(() => calls(page).then(list => list.filter(c => c[0] === 'searchYouTubeMusic').length)).toBe(1);
});

const calls = (page: Page) => page.evaluate(() => (window as unknown as TestWindow).__calls);
const clearCalls = (page: Page) => page.evaluate(() => { (window as unknown as TestWindow).__calls.length = 0; });

async function openOnlineSearch(page: Page) {
  await page.getByRole('button', { name: /buscar/i }).first().click();
  await page.getByRole('button', { name: /buscar na internet/i }).click();
  await clearCalls(page);
  return page.getByPlaceholder(/pesquisar músicas/i);
}

test('search sends the query and the autocomplete request', async ({ page }) => {
  const input = await openOnlineSearch(page);
  await input.fill('  daft punk  ');
  await input.press('Enter');
  await page.getByRole('button', { name: 'Músicas', exact: true }).click();
  await expect(page.getByText('YT Result 1')).toBeVisible();
  await page.waitForTimeout(800);

  expect(await calls(page)).toEqual([
    ['searchYouTubeMusic', 'daft punk'],
    ['getSearchAutocomplete', 'daft punk'],
  ]);
});

test('single download sends the same request to downloadSong', async ({ page }) => {
  const input = await openOnlineSearch(page);
  await input.fill('daft punk');
  await input.press('Enter');
  await page.getByRole('button', { name: 'Músicas', exact: true }).click();
  await expect(page.getByText('YT Result 1')).toBeVisible();
  await page.waitForTimeout(800);
  await clearCalls(page);

  await page.getByRole('row', { name: /YT Result 1/ }).getByTitle('Baixar música').click();
  await expect.poll(() => calls(page).then(list => list.length)).toBeGreaterThan(0);
  await page.waitForTimeout(800);

  expect(await calls(page)).toEqual([
    ['downloadSong', {
      id: 'yt-1', title: 'YT Result 1', artist: 'YT Artist 1', album: 'Singles', coverUrl: '',
      duration: 210, downloadDir: MOCK_LIBRARY_PATH,
    }],
  ]);
});

test('playlist download runs the same staged pipeline', async ({ page }) => {
  const input = await openOnlineSearch(page);
  await input.fill('https://music.youtube.com/playlist?list=PLregression');
  await input.press('Enter');
  await expect(page.getByText('Batch One')).toBeVisible();
  expect((await calls(page)).filter(c => c[0] === 'getPlaylistTracks')).toEqual([
    ['getPlaylistTracks', 'PLregression'], ['getPlaylistTracks', 'PLregression'], // StrictMode in the dev server
  ]);
  await clearCalls(page);

  await page.getByRole('button', { name: 'Baixar Playlist Completa' }).click();
  await expect.poll(
    () => calls(page).then(list => list.filter(c => c[0] === 'ytCleanupTempFiles').length),
    { timeout: 20000 },
  ).toBe(2);

  const temp = { tempAudioPath: '/tmp/audio.m4a', tempCoverPath: '/tmp/cover.jpg' };
  const one = 'resolved-aaaaaaaaaaa';
  const two = 'resolved-bbbbbbbbbbb';
  expect(await calls(page)).toEqual([
    ['ytResolveId', { id: 'aaaaaaaaaaa', title: 'Batch One', artist: 'Batch Artist' }],
    ['ytResolveId', { id: 'bbbbbbbbbbb', title: 'Batch Two', artist: 'Batch Artist' }],
    ['ytDownloadTempAudio', { videoId: one }],
    ['ytDownloadTempCover', { videoId: one, coverUrl: thumbs[1].url }],
    ['ytDownloadTempAudio', { videoId: two }],
    ['ytDownloadTempCover', { videoId: two, coverUrl: 'https://via.placeholder.com/300' }], // playlist cover
    ['ytPackageAudio', { ...temp, title: 'Batch One', artist: 'Batch Artist', album: 'Batch Album', genre: '', year: 2001, downloadDir: MOCK_LIBRARY_PATH, videoId: one }],
    ['ytPackageAudio', { ...temp, title: 'Batch Two', artist: 'Batch Artist', album: '', genre: '', year: null, downloadDir: MOCK_LIBRARY_PATH, videoId: two }],
    ['ytFetchSaveLyrics', { title: 'Batch One', artist: 'Batch Artist', album: 'Batch Album', duration: 100, finalFilePath: `${MOCK_DOWNLOADS_PATH}/Batch One.m4a`, videoId: one }],
    ['ytFetchSaveLyrics', { title: 'Batch Two', artist: 'Batch Artist', album: '', duration: null, finalFilePath: `${MOCK_DOWNLOADS_PATH}/Batch Two.m4a`, videoId: two }],
    ['ytCleanupTempFiles', temp],
    ['ytCleanupTempFiles', temp],
  ]);
});
