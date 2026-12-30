import fs from 'fs';
import path from 'path';
import { test, expect, type Page } from '@playwright/test';
import { ANDROID_UA, installPlugin, nativeState, type NativeWindow } from './fixtures/android-plugin-mock';

test.use({ userAgent: ANDROID_UA, isMobile: true, hasTouch: true, viewport: { width: 360, height: 800 } });

const shot = (page: Page, name: string) => (process.env.OPENFY_SHOTS
  ? page.screenshot({ path: path.join(process.env.OPENFY_SHOTS, `${name}.png`) })
  : undefined);

const nav = (page: Page, name: string) =>
  page.locator('.mobile-bottom-nav').getByRole('button', { name }).click();

async function search(page: Page, term = 'canção') {
  await nav(page, 'Buscar');
  const online = page.getByRole('button', { name: 'Buscar na internet' });
  const input = page.getByPlaceholder(/pesquisar músicas/i);
  if (!await input.isVisible()) await online.click();
  await input.fill(term);
  await input.press('Enter');
}

const row = (page: Page, name: string) => page.getByRole('row', { name: new RegExp(name) });

async function download(page: Page, name: string) {
  await row(page, name).getByTitle('Baixar música').click();
  await expect(row(page, name).getByText('Baixada')).toBeVisible();
}

const player = (page: Page) => page.evaluate(() => {
  const audio = (window as unknown as NativeWindow).__players.at(-1)!;
  return { src: audio.getAttribute('src'), time: audio.currentTime, paused: audio.paused, error: audio.error?.code ?? null };
});

async function expectPlaying(page: Page, videoId: string) {
  await expect.poll(async () => (await player(page)).time).toBeGreaterThan(0);
  expect((await player(page)).src).toBe(`/_capacitor_file_/data/audio/${videoId}.mp3`);
  expect((await player(page)).error).toBeNull();
}

async function openSettings(page: Page) {
  await nav(page, 'Início');
  await page.getByRole('button', { name: /configurações/i }).locator('visible=true').first().click();
}

/** The library tab of the search screen lists every track with its menu. */
async function findInLibrary(page: Page, name: string) {
  await nav(page, 'Buscar');
  await page.getByRole('button', { name: 'Biblioteca Local' }).click();
  await page.getByPlaceholder('O que você quer ouvir na sua biblioteca?').fill(name);
}

let ranges: string[];

test.beforeEach(async ({ page }) => {
  ({ ranges } = await installPlugin(page));
  await page.goto('/');
});

test('search lists every song, with no artist, album, playlist or Spotify offer', async ({ page }) => {
  await search(page);
  for (const name of ['Primeira', 'Segunda', 'Terceira', 'Quarta']) await expect(row(page, name)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Músicas', exact: true })).toBeVisible();
  for (const pill of ['Artistas', 'Álbuns', 'Playlists']) {
    await expect(page.getByRole('button', { name: pill, exact: true })).toHaveCount(0);
  }
  await expect(page.getByText(/spotify/i)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await expect(row(page, 'Primeira').getByTitle('Baixar música')).toBeInViewport();
  await shot(page, '1-resultados');

  await search(page, 'https://open.spotify.com/playlist/abc');
  await expect(page.getByRole('alert')).toContainText('Links ainda não são aceitos');
});

test('a search failure is explained in Portuguese', async ({ page }) => {
  await page.evaluate(() => { (window as unknown as NativeWindow).__native.searchFail = { code: 'RATE_LIMITED' }; });
  await search(page);
  await expect(page.getByRole('alert')).toContainText('O YouTube limitou os pedidos');
});

test('a download keeps going off screen, then plays, seeks and survives a reload', async ({ page }) => {
  await search(page);
  await page.evaluate(() => { (window as unknown as NativeWindow).__native.hold = true; });
  await row(page, 'Primeira').getByTitle('Baixar música').click();
  await expect(row(page, 'Primeira').getByRole('status', { name: 'Baixando' })).toBeVisible();
  await shot(page, '2-baixando');

  await nav(page, 'Início');
  await nav(page, 'Buscar');
  await expect(row(page, 'Primeira').getByRole('status', { name: 'Baixando' })).toBeVisible();
  await nav(page, 'Início');
  await page.evaluate(() => (window as unknown as NativeWindow).__native.release());

  await findInLibrary(page, 'Primeira');
  await expect(row(page, 'Primeira')).toContainText('Artista 1');
  await expect(row(page, 'Primeira').locator('img')).toHaveAttribute('src', /^data:image\/png;base64,/);
  const title = row(page, 'Primeira').getByText('Primeira Canção');
  expect((await title.boundingBox())!.width).toBeGreaterThan(100);

  await nav(page, 'Sua biblioteca');
  await page.getByText('Baixadas', { exact: true }).locator('visible=true').first().click();
  await expect(row(page, 'Primeira')).toBeVisible();
  await shot(page, '4-biblioteca');
  await findInLibrary(page, 'Primeira');
  await shot(page, '5-busca-local');
  await row(page, 'Primeira').click();
  await expectPlaying(page, 'video000001');

  await page.reload();
  await findInLibrary(page, 'Primeira');
  await row(page, 'Primeira').click();
  await expectPlaying(page, 'video000001');
  await page.evaluate(() => {
    const audio = (window as unknown as NativeWindow).__players.at(-1)!;
    audio.pause();
    audio.currentTime = 2.5;
  });
  await expect.poll(async () => (await player(page)).time).toBeCloseTo(2.5, 1);
  expect(ranges.length).toBeGreaterThan(0);

  const { calls } = await nativeState(page);
  expect(calls.filter(([method]) => method === 'downloadSong')).toEqual([
    ['downloadSong', { videoId: 'video000001', allowWebm: true }],
  ]);
});

test('a failed download shows the reason and details, and can be retried', async ({ page }) => {
  await search(page);
  await page.evaluate(() => {
    (window as unknown as NativeWindow).__native.fail = {
      code: 'EXTRACTOR_OUTDATED', data: { httpStatus: 403, bytes: 1024, totalBytes: 4096, itag: 140, attempts: 3 },
    };
  });
  await row(page, 'Segunda').getByTitle('Baixar música').click();
  await expect(row(page, 'Segunda').getByRole('alert')).toContainText('componente de download está desatualizado');
  await row(page, 'Segunda').getByText('detalhes').click();
  for (const line of ['código: EXTRACTOR_OUTDATED', 'HTTP: 403', 'bytes: 1024', 'total: 4096', 'itag: 140', 'tentativas: 3']) {
    await expect(row(page, 'Segunda').getByText(line, { exact: true })).toBeVisible();
  }
  await shot(page, '3-erro-detalhes');

  await row(page, 'Segunda').getByTitle('Tentar baixar novamente').click();
  await expect(row(page, 'Segunda').getByText('Baixada')).toBeVisible();
  await expect(row(page, 'Segunda').getByRole('alert')).toHaveCount(0);
});

test('when the library cannot be saved the file is deleted and the screen says so', async ({ page }) => {
  await search(page);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (key === 'spotify_local_sqlite_db') throw new DOMException('full', 'QuotaExceededError');
      return put.call(this, value, key);
    };
  });
  await row(page, 'Primeira').getByTitle('Baixar música').click();
  await expect(row(page, 'Primeira').getByRole('alert')).toContainText('Não foi possível salvar a música');
  expect((await nativeState(page)).files).toEqual([]);
});

test('deleting a track, or the downloads folder, deletes the audio files', async ({ page }) => {
  await search(page);
  await download(page, 'Primeira');
  await download(page, 'Segunda');
  expect((await nativeState(page)).files).toEqual(['video000001.mp3', 'video000002.mp3']);

  await findInLibrary(page, 'Primeira');
  await row(page, 'Primeira').getByTitle('Opções').click();
  await page.getByRole('button', { name: 'Excluir música' }).click();
  await page.getByRole('button', { name: 'Confirmar' }).click();
  await page.getByRole('button', { name: 'OK' }).click();
  await expect.poll(async () => (await nativeState(page)).files).toEqual(['video000002.mp3']);

  await openSettings(page);
  await page.getByRole('button', { name: 'Remover pasta Baixadas' }).click();
  await page.getByRole('button', { name: 'Confirmar' }).click();
  await expect.poll(async () => (await nativeState(page)).files).toEqual([]);

  await page.reload();
  await findInLibrary(page, 'Canção');
  await expect(page.getByText(/Nenhum resultado encontrado/)).toBeVisible();
});

test('a missing audio file is offered for download again', async ({ page }) => {
  await search(page);
  await download(page, 'Primeira');
  await page.evaluate(() => localStorage.setItem('mock-native', JSON.stringify({ calls: [], files: [] })));

  await findInLibrary(page, 'Primeira');
  await row(page, 'Primeira').click();
  await expect(page.getByText('não está mais no telefone')).toBeVisible();
  await page.getByRole('button', { name: 'Confirmar' }).click();
  await expectPlaying(page, 'video000001');
  await expect(page.locator('tbody tr')).toHaveCount(1);
});

test('a song downloaded while an import is running is kept', async ({ page }) => {
  await search(page);
  await page.evaluate(() => { (window as unknown as NativeWindow).__native.hold = true; });
  await row(page, 'Primeira').getByTitle('Baixar música').click();

  // Hold the import inside its file read.
  await page.evaluate(() => {
    const read = FileReader.prototype.readAsArrayBuffer;
    FileReader.prototype.readAsArrayBuffer = function (blob: Blob) {
      (window as unknown as { __finishImport: () => void }).__finishImport = () => read.call(this, blob);
    };
  });
  await nav(page, 'Sua biblioteca');
  await page.getByTitle('Adicionar').locator('visible=true').click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Importar músicas', exact: true }).locator('visible=true').click();
  await (await chooser).setFiles({
    name: 'importada.mp3', mimeType: 'audio/mpeg',
    buffer: fs.readFileSync(path.join(process.cwd(), 'e2e', 'fixtures', 'test-library', 'test-song-1.mp3')),
  });
  await page.waitForFunction(() => '__finishImport' in window);

  await page.evaluate(() => (window as unknown as NativeWindow).__native.release());
  await findInLibrary(page, 'Primeira');
  await expect(row(page, 'Primeira')).toBeVisible();
  await page.evaluate(() => (window as unknown as { __finishImport: () => void }).__finishImport());

  const settingsShows = async () => {
    await openSettings(page);
    await expect(page.getByText(/^1 música$/)).toHaveCount(2); // one in each folder
    await expect(page.getByRole('button', { name: 'Remover pasta Baixadas' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remover pasta Importado' })).toBeVisible();
  };
  await settingsShows();
  await page.reload();
  await settingsShows();
});
