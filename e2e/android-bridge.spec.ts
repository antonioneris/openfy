import { test, expect, type Page } from '@playwright/test';
import { ANDROID_UA, installPlugin, nativeState, type NativeWindow } from './fixtures/android-plugin-mock';

test.use({ userAgent: ANDROID_UA, isMobile: true, hasTouch: true, viewport: { width: 360, height: 740 } });

const calls = async (page: Page, method: string) =>
  (await nativeState(page)).calls.filter(([name]) => name === method).map(([, options]) => options);

async function search(page: Page) {
  await page.evaluate(() => { (window as unknown as NativeWindow).__native.noArtists = true; });
  await page.locator('.mobile-bottom-nav').getByRole('button', { name: 'Buscar' }).click();
  const input = page.getByPlaceholder(/colar link de playlist/i);
  if (!await input.isVisible()) await page.getByRole('button', { name: 'Buscar na internet' }).click();
  await input.fill('canção');
  await input.press('Enter');
}

const song = (page: Page, name = 'Primeira') => page.getByRole('row', { name: new RegExp(name) });
const back = (page: Page) => page.evaluate(() => (window as unknown as NativeWindow).__native.backPressed());

test.beforeEach(async ({ page }) => {
  await installPlugin(page, { askForFolder: true });
  await page.goto('/');
});

test('declining the folder once keeps private downloads and back closes the prompt first', async ({ page }) => {
  await search(page);
  await song(page).getByTitle('Baixar música').click();
  await expect(page.getByText('Pasta de músicas', { exact: true })).toBeVisible();
  await back(page);
  await expect(song(page).getByText('Baixada')).toBeVisible();
  await song(page, 'Segunda').getByTitle('Baixar música').click();
  await expect(song(page, 'Segunda').getByText('Baixada')).toBeVisible();
  expect(await calls(page, 'pickFolder')).toHaveLength(0);
  await back(page);
  await back(page);
  await expect.poll(async () => (await calls(page, 'minimizeApp')).length).toBe(1);
});

test('choosing the folder backs up the download and restores it on a fresh library', async ({ page }) => {
  await search(page);
  await song(page).getByTitle('Baixar música').click();
  await page.getByRole('button', { name: 'Confirmar' }).click();
  await expect(song(page).getByText('Baixada')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await expect.poll(async () => (await nativeState(page)).backup?.tracks[0]?.path)
    .toBe('Artista 1/Singles/Primeira Canção.m4a');
  await page.evaluate(async () => {
    const saved = JSON.parse(localStorage.getItem('mock-native')!);
    localStorage.clear();
    localStorage.setItem('mock-native', JSON.stringify({
      files: saved.files, backup: saved.backup, revision: saved.revision,
    }));
    await Promise.all((await indexedDB.databases()).map(({ name }) => new Promise<void>(resolve => {
      const request = indexedDB.deleteDatabase(name!);
      request.onsuccess = () => resolve();
      request.onblocked = () => resolve();
    })));
  });
  await page.reload();
  await page.getByRole('button', { name: 'Importar pasta', exact: true }).click();
  await expect.poll(async () => (await nativeState(page)).paths?.['video000001.m4a']).toBeTruthy();
  await search(page);
  await expect(song(page).getByText('Baixada')).toBeVisible();
  await song(page).click();
  await expect.poll(async () => (await calls(page, 'updatePlayback')).some(item => item.playing)).toBe(true);
  await page.evaluate(() => (window as unknown as NativeWindow).__native.mediaAction({ action: 'pause' }));
  await expect.poll(async () => (await calls(page, 'updatePlayback')).at(-1)?.playing).toBe(false);
  await page.evaluate(() => (window as unknown as NativeWindow).__native.mediaAction({ action: 'seek', position: 1 }));
  await expect.poll(async () => (await calls(page, 'updatePlayback')).at(-1)?.position).toBeCloseTo(1);
});
