import fs from 'fs';
import path from 'path';
import { test, expect, type Page } from '@playwright/test';

// Regression: music imported on Android stopped playing after the app was
// reopened, and the picker only took one file. Runs without the Electron mock.
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36';

type TestWindow = Window & { showDirectoryPicker: unknown; __players: HTMLAudioElement[]; __blobReads: string[]; __lateRead?: boolean };

test.use({ userAgent: ANDROID_UA, isMobile: true, hasTouch: true, viewport: { width: 412, height: 915 } });

const fixture = (name: string) => fs.readFileSync(path.join(process.cwd(), 'e2e', 'fixtures', 'test-library', name));
const audio = (name: string, source = name, mimeType = 'audio/mpeg') => ({ name, mimeType, buffer: fixture(source) });
const SONG_1 = audio('test-song-1.mp3');
const SONG_2 = audio('test-song-2.mp3');

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    // The Android WebView picker has no folder mode: files arrive without a relative path.
    const setAttribute = HTMLInputElement.prototype.setAttribute;
    HTMLInputElement.prototype.setAttribute = function (name: string, value: string) {
      if (name !== 'webkitdirectory' && name !== 'directory') setAttribute.call(this, name, value);
    };
    delete (window as Partial<TestWindow>).showDirectoryPicker;
    const NativeAudio = window.Audio;
    const players: HTMLAudioElement[] = [];
    (window as unknown as TestWindow).__players = players;
    const reads: string[] = [];
    (window as unknown as TestWindow).__blobReads = reads;
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (query: IDBValidKey | IDBKeyRange) {
      if (String(query).startsWith('spotify_local_blob_')) reads.push(String(query));
      return get.call(this, query);
    };
    window.Audio = function () {
      const player = new NativeAudio();
      players.push(player);
      return player;
    } as unknown as typeof Audio;
  });
  await page.goto('/');
});

type Picked = ReturnType<typeof audio>;

const nav = (page: Page, name: string) => page.locator('.mobile-bottom-nav').getByRole('button', { name }).click();

async function openPicker(page: Page) {
  const chooser = page.waitForEvent('filechooser');
  await nav(page, 'Início');
  const emptyState = page.getByRole('button', { name: 'Importar músicas', exact: true });
  if (await emptyState.isVisible()) {
    await emptyState.click();
  } else {
    await nav(page, 'Sua Biblioteca');
    await page.getByTitle('Adicionar').locator('visible=true').click();
    await page.getByRole('button', { name: 'Importar músicas', exact: true }).locator('visible=true').click();
  }
  return chooser;
}

async function importFiles(page: Page, files: Picked[]) {
  await (await openPicker(page)).setFiles(files);
}

async function openSettings(page: Page) {
  await nav(page, 'Início');
  await page.getByRole('button', { name: /configurações/i }).locator('visible=true').first().click();
}

async function expectLibrarySize(page: Page, count: number) {
  await openSettings(page);
  await expect(page.getByText(new RegExp(`^${count} músicas?$`)).first()).toBeVisible();
}

// The library save is the last step of an import; wait for it before reloading.
const storedKeys = (page: Page) => page.evaluate(() => new Promise<string[]>((resolve, reject) => {
  const open = indexedDB.open('keyval-store');
  open.onupgradeneeded = () => open.result.createObjectStore('keyval');
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const request = open.result.transaction('keyval').objectStore('keyval').getAllKeys();
    request.onsuccess = () => { open.result.close(); resolve(request.result.map(String)); };
  };
}));
const blobKeys = async (page: Page) => (await storedKeys(page)).filter(key => key.startsWith('spotify_local_blob_')).sort();

async function reload(page: Page) {
  await expect.poll(() => storedKeys(page)).toContain('spotify_local_sqlite_db');
  await page.waitForTimeout(500);
  await page.reload();
}

async function play(page: Page, title: string) {
  await nav(page, 'Início');
  await page.getByText(title, { exact: true }).locator('visible=true').first().click();
}

async function expectAudible(page: Page) {
  await expect.poll(() => page.evaluate(() => {
    const player = (window as unknown as TestWindow).__players.at(-1)!;
    return !player.error && player.src.startsWith('blob:') && player.currentTime > 0.1;
  })).toBe(true);
}

test('imported music still plays after the app is reopened', async ({ page }) => {
  await importFiles(page, [SONG_1]);
  await expect(page.getByText('test-song-1', { exact: true }).locator('visible=true').first()).toBeVisible();
  // v1.2.x asked whether to save the audio; accept if asked.
  const confirm = page.getByRole('button', { name: /^(ok|confirmar|sim)$/i });
  if (await confirm.isVisible()) await confirm.click();
  await reload(page);
  await play(page, 'test-song-1');
  await expectAudible(page);
});

test('accepts several files at once', async ({ page }) => {
  await importFiles(page, [SONG_1, SONG_2]);
  await expectLibrarySize(page, 2);
  await reload(page);
  await expectLibrarySize(page, 2);
  const reads = () => page.evaluate(() => (window as unknown as TestWindow).__blobReads);
  expect(await reads()).toEqual([]);
  await play(page, 'test-song-2');
  await expectAudible(page);
  expect(await reads()).toEqual(['spotify_local_blob_Importado/test-song-2.mp3']);
});

test('a second import adds to the first without duplicating or overwriting', async ({ page }) => {
  await importFiles(page, [SONG_1]);
  await expectLibrarySize(page, 1);
  await importFiles(page, [SONG_2]);
  await expectLibrarySize(page, 2);
  await importFiles(page, [SONG_1]);
  await expectLibrarySize(page, 2);
  // Same name, different audio.
  await importFiles(page, [audio('test-song-1.mp3', 'test-song-2.mp3')]);
  await expectLibrarySize(page, 3);
  expect(await blobKeys(page)).toHaveLength(3);
});

test('cancelling the picker leaves the app idle and a new attempt works', async ({ page }) => {
  await openPicker(page);
  await page.evaluate(() => document.querySelector('input[type=file][data-openfy-picker]')?.dispatchEvent(new Event('cancel')));
  await openSettings(page);
  await expect(page.getByText(/Selecionando pasta/)).toHaveCount(0);
  await importFiles(page, [SONG_1]);
  await expectLibrarySize(page, 1);
  await expect(page.locator('input[type=file][data-openfy-picker]')).toHaveCount(0);
});

test('removing the Importado folder removes tracks and stored audio', async ({ page }) => {
  await importFiles(page, [SONG_1, SONG_2]);
  await expectLibrarySize(page, 2);
  expect(await blobKeys(page)).toHaveLength(2);
  await page.getByRole('button', { name: 'Remover pasta Importado' }).click();
  await page.getByRole('button', { name: /^(ok|confirmar|sim|remover|excluir)$/i }).click();
  await expect.poll(() => blobKeys(page)).toEqual([]);
  await reload(page);
  await expect(page.getByRole('button', { name: 'Importar músicas', exact: true })).toBeVisible();
});

test('a track without stored audio asks for a new import, which repairs it', async ({ page }) => {
  await importFiles(page, [SONG_1]);
  await expectLibrarySize(page, 1);
  await expect.poll(() => blobKeys(page)).toHaveLength(1);
  // Same state v1.2.x left behind: metadata saved, audio not.
  await page.evaluate(() => new Promise<void>(resolve => {
    const open = indexedDB.open('keyval-store');
    open.onsuccess = () => {
      const transaction = open.result.transaction('keyval', 'readwrite');
      transaction.objectStore('keyval').delete(IDBKeyRange.bound('spotify_local_blob_', 'spotify_local_blob_\uffff'));
      transaction.oncomplete = () => { open.result.close(); resolve(); };
    };
  }));
  await reload(page);
  await play(page, 'test-song-1');
  await expect(page.getByText(/Importe o arquivo novamente/)).toBeVisible();
  await page.getByRole('button', { name: /^(ok|entendi|fechar)$/i }).click();

  await importFiles(page, [SONG_1]);
  await expectLibrarySize(page, 1);
  await reload(page);
  await play(page, 'test-song-1');
  await expectAudible(page);
});

test('files with unusual names are imported or reported, never silently dropped', async ({ page }) => {
  await importFiles(page, [
    audio('AUD-0001', 'test-song-1.mp3'),
    { name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF') },
  ]);
  await expect(page.getByText(/notes\.pdf/)).toBeVisible();
  await page.getByRole('button', { name: /^(ok|entendi|fechar)$/i }).click();
  await expectLibrarySize(page, 1);
});

test('reports a full storage and does not list unsaved tracks', async ({ page }) => {
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (String(key).startsWith('spotify_local_blob_')) throw new DOMException('full', 'QuotaExceededError');
      return put.call(this, value, key);
    };
  });
  await importFiles(page, [SONG_1]);
  await expect(page.getByText(/espaço/i)).toBeVisible();
  await page.getByRole('button', { name: /^(ok|entendi|fechar)$/i }).click();
  await nav(page, 'Início');
  await expect(page.getByRole('button', { name: 'Importar músicas', exact: true })).toBeVisible();
});

// Settings and the tablet sidebar have their own import buttons.
test('the settings and sidebar buttons use the same multi-file picker', async ({ page }) => {
  await openSettings(page);
  let chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Importar músicas', exact: true }).click();
  await (await chooser).setFiles([SONG_1]);
  await expectLibrarySize(page, 1);

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByTitle(/criar|adicionar/i).locator('visible=true').first().click();
  chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Importar músicas', exact: true }).locator('visible=true').first().click();
  const picker = await chooser;
  expect(picker.isMultiple()).toBe(true);
  await picker.setFiles([SONG_2]);
  await expect.poll(() => blobKeys(page)).toHaveLength(2);
});

test('lyrics selected without the song are explained', async ({ page }) => {
  await importFiles(page, [{ name: 'test-song-1.lrc', mimeType: '', buffer: Buffer.from('[00:01.00]oi') }]);
  await expect(page.getByText(/Selecione a música junto com o arquivo de letra/)).toBeVisible();
  await page.getByRole('button', { name: 'OK' }).click();
  await expect(page.getByRole('button', { name: 'Importar músicas', exact: true })).toBeVisible();
});

test('a slower earlier tap does not take over the last one', async ({ page }) => {
  await importFiles(page, [SONG_1, SONG_2]);
  await expectLibrarySize(page, 2);
  await reload(page);
  // Deliver the stored audio of the first song late.
  await page.evaluate(() => {
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (query: IDBValidKey | IDBKeyRange) {
      const request = get.call(this, query);
      if (!String(query).endsWith('test-song-1.mp3')) return request;
      const late = { result: undefined as unknown, onsuccess: null as null | (() => void) };
      request.onsuccess = () => {
        late.result = request.result;
        setTimeout(() => { late.onsuccess?.(); (window as unknown as TestWindow).__lateRead = true; }, 1000);
      };
      return late as unknown as IDBRequest;
    };
  });
  await play(page, 'test-song-1');
  await play(page, 'test-song-2');
  await expectAudible(page);
  await page.waitForFunction(() => (window as unknown as TestWindow).__lateRead);
  await page.waitForTimeout(300);
  await expect(page.locator('[aria-label="Reprodutor de áudio"]').getByText('test-song-2')).toBeVisible();
  await expect(page.getByText('Erro de Reprodução')).toHaveCount(0);
});

test('the previous button goes back one track', async ({ page }) => {
  await importFiles(page, [SONG_1, SONG_2]);
  await expectLibrarySize(page, 2);
  const player = page.locator('[aria-label="Reprodutor de áudio"]');
  await play(page, 'test-song-2');
  await expectAudible(page);
  // The previous button is only on the wide player bar.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByTitle('Anterior').click();
  await expect(player.getByText('test-song-1')).toBeVisible();
  await expectAudible(page);
  // Again on the first track: it stays there.
  await page.getByTitle('Anterior').click();
  await expect(player.getByText('test-song-1')).toBeVisible();
});

test.describe('desktop browser', () => {
  test.use({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/126.0.0.0 Safari/537.36', isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 } });

  test('a folder saved offline still plays after a reload', async ({ page }) => {
    // Undo the Android emulation: desktop browsers do return relative paths.
    await page.addInitScript(() => {
      delete (HTMLInputElement.prototype as Partial<HTMLInputElement>).setAttribute;
    });
    await page.reload();
    await page.getByRole('button', { name: /configurações/i }).locator('visible=true').first().click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: /importar pasta/i }).click();
    await (await chooser).setFiles(path.join(process.cwd(), 'e2e', 'fixtures', 'test-library'));
    await page.getByRole('button', { name: 'Confirmar' }).click();
    await expect.poll(() => blobKeys(page)).toEqual([
      'spotify_local_blob_test-library/test-song-1.mp3',
      'spotify_local_blob_test-library/test-song-2.mp3',
    ]);
    await reload(page);
    await page.locator('button[title*="Início" i], button:has-text("Início")').locator('visible=true').first().click();
    await page.getByText('test-song-1', { exact: true }).locator('visible=true').first().click();
    await expectAudible(page);
  });
});
