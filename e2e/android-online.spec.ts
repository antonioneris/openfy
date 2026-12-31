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

/** With artists, the first songs sit in the block beside the artist instead of the table. */
async function search(page: Page, term = 'canção', { artists = false } = {}) {
  await page.evaluate(hide => { (window as unknown as NativeWindow).__native.noArtists = hide; }, !artists);
  await nav(page, 'Buscar');
  const online = page.getByRole('button', { name: 'Fonte de teste', exact: true });
  const input = page.getByPlaceholder(/colar um endereço/i);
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
  const audio = (window as unknown as NativeWindow).__players.at(-1);
  // The native player creates one only when a song starts.
  if (!audio) return { src: null, time: 0, paused: true, error: null };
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
  await page.getByRole('main').getByRole('button', { name: 'Biblioteca', exact: true }).click();
  await page.getByPlaceholder('O que você quer ouvir na sua biblioteca?').fill(name);
}

let ranges: string[];

test.beforeEach(async ({ page }) => {
  ({ ranges } = await installPlugin(page));
  await page.goto('/');
});

const native = <T>(page: Page, change: T) => page.evaluate(
  value => { Object.assign((window as unknown as NativeWindow).__native, value); }, change,
);

test('search shows artists, albums and playlists, and names no service', async ({ page }) => {
  await search(page, 'canção', { artists: true });
  await expect(page.getByRole('heading', { name: 'Dream Theater' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mix', exact: true })).toHaveCount(0);
  await expect(page.getByText('Álbum Escondido')).toBeVisible();
  for (const name of ['Primeira', 'Segunda', 'Terceira', 'Quarta']) await expect(page.getByText(`${name} Canção`)).toBeVisible();
  for (const pill of ['Álbuns', 'Playlists']) await expect(page.getByRole('button', { name: pill, exact: true })).toBeVisible();
  await expect(page.getByText(/spotify|youtube/i)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await shot(page, '1-busca-com-artista');

  await page.getByRole('button', { name: 'Artistas', exact: true }).click();
  await expect(page.getByText('Dream Evil')).toBeVisible();
  await expect.poll(() => page.getByRole('img', { name: 'Dream Evil' }).evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await shot(page, '2-filtro-artistas');

  await page.getByText('Dream Evil').click();
  await expect(page.getByRole('heading', { name: 'Dream Evil' })).toBeVisible();
  await expect(page.getByText('Primeira Canção')).toBeVisible();
  await expect(page.getByText('Quarta Canção')).toHaveCount(0);
  await expect(page.getByText('Álbum Escondido')).toBeVisible();
  await shot(page, '3-artista');
  expect((await nativeState(page)).calls).toContainEqual(['getArtist', { artistId: 'UCartist000000000000000002' }]);

  await search(page, 'https://example.com/pagina-qualquer');
  await expect(page.getByRole('alert')).toContainText('Este endereço não é reconhecido pelo plugin.');
});

test('without an artist every song is still listed, and a failed section is announced', async ({ page }) => {
  await native(page, { searchFailed: ['artists'] });
  await search(page);
  await expect(page.getByText('Não foi possível carregar os artistas agora')).toBeVisible();
  for (const name of ['Primeira', 'Segunda', 'Terceira', 'Quarta']) await expect(row(page, name)).toBeVisible();
});

test('a search failure is explained in Portuguese', async ({ page }) => {
  await page.evaluate(() => { (window as unknown as NativeWindow).__native.searchFail = { code: 'RATE_LIMITED' }; });
  await search(page);
  await expect(page.getByRole('alert')).toContainText('O serviço limitou os pedidos');
});

test('a download keeps going off screen, then plays, seeks, shows lyrics and survives a reload', async ({ page }) => {
  await search(page);
  await native(page, { hold: true });
  await row(page, 'Primeira').getByTitle('Baixar música').click();
  await expect(row(page, 'Primeira').getByRole('status')).toHaveText('Baixando 50%');
  await row(page, 'Segunda').getByTitle('Baixar música').click();
  await expect(row(page, 'Segunda').getByRole('status')).toHaveText('Na fila');
  const cancel = row(page, 'Primeira').getByRole('button', { name: 'Cancelar download de Primeira Canção' });
  const box = (await cancel.boundingBox())!;
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  await shot(page, '4-progresso');

  await nav(page, 'Início');
  await page.getByRole('button', { name: /2 downloads/ }).click();
  await expect(page.getByRole('listitem', { name: 'Primeira Canção' }).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
  await expect(page.getByRole('listitem', { name: 'Segunda Canção' })).toContainText('Na fila');
  await shot(page, '5-fila');
  await page.setViewportSize({ width: 800, height: 360 });
  await expect(page.getByRole('button', { name: 'Cancelar download de Primeira Canção' })).toBeInViewport();
  await shot(page, '6-fila-paisagem');
  await page.setViewportSize({ width: 360, height: 800 });
  await page.evaluate(() => (window as unknown as NativeWindow).__native.release());
  await expect(page.getByText(/Nenhum download em andamento/)).toBeVisible();
  await expect(page.getByRole('button', { name: /downloads?/ })).toHaveCount(0);

  await findInLibrary(page, 'Primeira');
  await expect(row(page, 'Primeira')).toContainText('Artista 1');
  await expect(row(page, 'Primeira').locator('img')).toHaveAttribute('src', /^data:image\/gif;base64,/);
  const title = row(page, 'Primeira').getByText('Primeira Canção');
  expect((await title.boundingBox())!.width).toBeGreaterThan(100);

  await nav(page, 'Sua biblioteca');
  // The downloads folder is managed in the settings only.
  await expect(page.getByText('Baixadas', { exact: true })).toHaveCount(0);
  await shot(page, '4-biblioteca');
  await findInLibrary(page, 'Primeira');
  await shot(page, '5-busca-local');
  await row(page, 'Primeira').click();
  await expectPlaying(page, 'video000001');

  await page.reload();
  await findInLibrary(page, 'Primeira');
  await row(page, 'Primeira').click();
  await expectPlaying(page, 'video000001');
  await page.getByLabel('Abrir player').getByText('Primeira Canção').click();
  await page.getByLabel('Mostrar letras da música').click();
  await expect(page.getByRole('dialog').getByText('primeiro verso')).toBeVisible();
  await expect(page.getByRole('dialog').getByText('segundo verso')).toBeVisible();
  await shot(page, '7-letra');
  await page.getByLabel('Fechar letra').click();
  await page.getByLabel('Fechar player').click();
  await findInLibrary(page, 'Primeira');
  await page.evaluate(() => {
    const audio = (window as unknown as NativeWindow).__players.at(-1)!;
    audio.pause();
    audio.currentTime = 2.5;
  });
  await expect.poll(async () => (await player(page)).time).toBeCloseTo(2.5, 1);
  expect(ranges.length).toBeGreaterThan(0);

  const { calls, jobs, acknowledged } = await nativeState(page);
  const enqueued = calls.filter(([method]) => method === 'enqueueDownloads');
  expect(enqueued).toHaveLength(2);
  expect(enqueued[0][1]).toEqual({ requests: [expect.objectContaining({
    videoId: 'video000001', title: 'Primeira Canção', artist: 'Artista 1', album: 'Singles', duration: 4, allowWebm: true,
  })] });
  expect(acknowledged).toEqual(['video000001', 'video000002']);
  expect(jobs).toEqual([]);
  // The event is subscribed before the queue is listed.
  const methods = calls.map(([method]) => method);
  expect(methods.indexOf('addListener')).toBeLessThan(methods.indexOf('listDownloads'));
});

test('a failed download shows the reason and details, and can be retried', async ({ page }) => {
  await search(page);
  await native(page, { fail: {
    code: 'EXTRACTOR_OUTDATED', data: { httpStatus: 403, bytes: 1024, totalBytes: 4096, itag: 140, attempts: 3 },
  } });
  await row(page, 'Segunda').getByTitle('Baixar música').click();
  await expect(row(page, 'Segunda').getByRole('alert')).toContainText('Procure uma versão nova do plugin');
  await row(page, 'Segunda').getByText('detalhes').click();
  for (const line of ['código: EXTRACTOR_OUTDATED', 'HTTP: 403', 'bytes: 1024', 'total: 4096', 'itag: 140', 'tentativas: 3']) {
    await expect(row(page, 'Segunda').getByText(line, { exact: true })).toBeVisible();
  }
  await shot(page, '8-erro-detalhes');

  // The failure is still there after closing the app.
  await page.reload();
  await expect(page.getByRole('button', { name: /1 com erro/ })).toBeVisible();
  await page.getByRole('button', { name: /1 com erro/ }).click();
  await expect(page.getByRole('alert')).toContainText('Procure uma versão nova do plugin');
  await page.getByRole('button', { name: 'Tentar baixar novamente Segunda Canção' }).click();
  await expect(page.getByText(/Nenhum download em andamento/)).toBeVisible();
  await findInLibrary(page, 'Segunda');
  await expect(row(page, 'Segunda')).toBeVisible();
});

test('a download can be cancelled, from the search and from the queue', async ({ page }) => {
  await search(page);
  await native(page, { hold: true });
  await row(page, 'Primeira').getByTitle('Baixar música').click();
  await row(page, 'Segunda').getByTitle('Baixar música').click();
  await row(page, 'Primeira').getByRole('button', { name: 'Cancelar download de Primeira Canção' }).click();
  await expect(row(page, 'Primeira').getByTitle('Baixar música')).toBeVisible();
  await page.getByRole('button', { name: /1 download/ }).click();
  await page.getByRole('button', { name: 'Cancelar download de Segunda Canção' }).click();
  await expect(page.getByText(/Nenhum download em andamento/)).toBeVisible();
  const { jobs, files } = await nativeState(page);
  expect({ jobs, files }).toEqual({ jobs: [], files: [] });
});

test('a song beside the artist downloads, shows progress and can be cancelled', async ({ page }) => {
  await search(page, 'dream', { artists: true });
  await native(page, { hold: true });
  const item = page.locator('[class*="topTrackItem"]').filter({ hasText: 'Primeira Canção' });
  await item.getByTitle('Baixar música').click();
  await expect(item.getByRole('status')).toHaveText('Baixando 50%');
  await item.getByRole('button', { name: 'Cancelar download de Primeira Canção' }).click();
  await item.getByTitle('Baixar música').click();
  await page.evaluate(() => (window as unknown as NativeWindow).__native.release());
  await expect(item.getByTitle(/favoritos/)).toBeVisible();
});

/** Makes the library impossible to save, or slow to load. */
const breakSaving = (page: Page) => page.evaluate(() => {
  const put = IDBObjectStore.prototype.put;
  (window as unknown as { __fixSaving: () => void }).__fixSaving = () => { IDBObjectStore.prototype.put = put; };
  IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
    if (key === 'spotify_local_sqlite_db') throw new DOMException('full', 'QuotaExceededError');
    return put.call(this, value, key);
  };
});

test('when the library cannot be saved the file is kept and saving is retried without downloading', async ({ page }) => {
  await search(page);
  await breakSaving(page);
  await row(page, 'Primeira').getByTitle('Baixar música').click();
  await expect(row(page, 'Primeira').getByRole('alert')).toContainText('Não foi possível salvar a música');
  let state = await nativeState(page);
  expect(state.files).toEqual(['video000001.mp3']);
  expect(state.acknowledged).toEqual([]);

  await page.evaluate(() => (window as unknown as { __fixSaving: () => void }).__fixSaving());
  await row(page, 'Primeira').getByTitle('Tentar baixar novamente').click();
  await expect(row(page, 'Primeira').getByText('Baixada')).toBeVisible();
  state = await nativeState(page);
  expect(state.acknowledged).toEqual(['video000001']);
  expect(state.calls.filter(([method]) => method === 'enqueueDownloads')).toHaveLength(1);
});

test('a download finished while the app was closed is saved once, without losing the library', async ({ page }) => {
  await search(page);
  await download(page, 'Segunda');
  await native(page, { hold: true });
  await row(page, 'Primeira').getByTitle('Baixar música').click();
  await expect(row(page, 'Primeira').getByRole('status')).toHaveText('Baixando 50%');
  await page.evaluate(() => (window as unknown as NativeWindow).__native.finishSilently());

  // A slow database: the queue must not be saved before the library has loaded.
  await page.addInitScript(() => {
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (key: IDBValidKey) {
      const request = get.call(this, key);
      if (key === 'spotify_local_sqlite_db') {
        Object.defineProperty(request, 'onsuccess', {
          set: handler => request.addEventListener('success', event => setTimeout(() => handler.call(request, event), 1500)),
        });
      }
      return request;
    };
  });
  await page.reload();
  await expect.poll(async () => (await nativeState(page)).acknowledged).toEqual(['video000002', 'video000001']);
  for (let reopen = 0; reopen < 2; reopen++) {
    await findInLibrary(page, 'Canção');
    await expect(page.locator('tbody tr')).toHaveCount(2);
    await page.reload();
  }
});

test('coming back to the app saves what finished meanwhile', async ({ page }) => {
  await search(page);
  await native(page, { hold: true });
  await row(page, 'Primeira').getByTitle('Baixar música').click();
  await expect(row(page, 'Primeira').getByRole('status')).toHaveText('Baixando 50%');
  await page.evaluate(() => {
    (window as unknown as NativeWindow).__native.finishSilently();
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(row(page, 'Primeira').getByText('Baixada')).toBeVisible();
});

test('plain lyrics are shown when there are no synced ones', async ({ page }) => {
  await native(page, { lyrics: { synced: null, plain: 'verso sem tempo\noutro verso' } });
  await search(page);
  await download(page, 'Primeira');
  await page.reload();
  await findInLibrary(page, 'Primeira');
  await row(page, 'Primeira').click();
  await expectPlaying(page, 'video000001');
  await page.getByLabel('Abrir player').getByText('Primeira Canção').click();
  await page.getByLabel('Mostrar letras da música').click();
  await expect(page.getByRole('dialog').getByText('outro verso')).toBeVisible();
});

test('a song already in the library is not downloaded again', async ({ page }) => {
  await search(page);
  await download(page, 'Primeira');
  await page.reload();
  await search(page);
  await expect(row(page, 'Primeira').getByText('Baixada')).toBeVisible();
  // Nothing in the row goes past its edge.
  const box = (await row(page, 'Primeira').boundingBox())!;
  for (const item of await row(page, 'Primeira').locator('button, svg').all()) {
    const inner = await item.boundingBox();
    if (inner) expect(inner.x + inner.width).toBeLessThanOrEqual(box.x + box.width + 1);
  }
  await expect(row(page, 'Primeira').getByTitle('Baixar música')).toHaveCount(0);
  await row(page, 'Primeira').click();
  await expectPlaying(page, 'video000001');
  const { calls } = await nativeState(page);
  expect(calls.filter(([method]) => method === 'enqueueDownloads')).toHaveLength(1);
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
  await native(page, { hold: true });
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
  await page.getByRole('button', { name: 'Escolher músicas', exact: true }).locator('visible=true').click();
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
