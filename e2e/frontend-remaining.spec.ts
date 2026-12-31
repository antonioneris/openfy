import fs from 'fs';
import path from 'path';
import { test, expect, type Page } from '@playwright/test';
import { ELECTRON_API_SCRIPT } from './fixtures/electron-mock';

const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36';
const IPAD_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const LIBRARY = path.join(process.cwd(), 'e2e', 'fixtures', 'test-library');
const LONG = 'Uma musica com um titulo extremamente comprido para testar o corte do texto';

const openLibrary = (page: Page) =>
  page.getByRole('button', { name: /sua biblioteca/i }).locator('visible=true').first().click();

test.describe('narrow track tables', () => {
  test.use({ userAgent: ANDROID_UA, isMobile: true, hasTouch: true, viewport: { width: 360, height: 800 } });

  for (const [view, entry] of [['artist', 'Artista Desconhecido'], ['album', 'Álbum Desconhecido']] as const) {
    test(`${view} table hides the album column and keeps cover and title readable`, async ({ page }, testInfo) => {
      const file = testInfo.outputPath(`${LONG}.mp3`);
      fs.copyFileSync(path.join(LIBRARY, 'test-song-1.mp3'), file);

      await page.goto('/');
      const chooser = page.waitForEvent('filechooser');
      await page.getByRole('button', { name: 'Importar músicas', exact: true }).click();
      await (await chooser).setFiles(file);
      await expect(page.getByText(LONG).first()).toBeVisible();

      await openLibrary(page);
      await page.getByText(entry, { exact: true }).locator('visible=true').first().click();

      await expect(page.getByRole('columnheader', { name: 'Título' })).toBeVisible();
      await expect(page.getByRole('columnheader', { name: 'Álbum' })).toBeHidden();
      const art = (await page.locator('[class*="trackRowArt_"]').first().boundingBox())!;
      expect(art.width).toBe(44);
      const title = (await page.locator('[class*="trackRowTitle_"]').first().boundingBox())!;
      expect(title.width).toBeGreaterThan(130);
    });
  }
});

for (const viewport of [{ width: 360, height: 800 }, { width: 412, height: 915 }, { width: 740, height: 360 }, { width: 1280, height: 800 }]) {
  test.describe(`equalizer ${viewport.width}x${viewport.height}`, () => {
    test.use({ userAgent: ANDROID_UA, isMobile: true, hasTouch: true, viewport });

    test('sliders stay between their labels and inside the panel', async ({ page }) => {
      await page.goto('/');
      await page.getByTitle(/configurações/i).or(page.getByRole('button', { name: /configurações/i }))
        .locator('visible=true').first().click();
      await page.getByRole('tab', { name: /reprodução/i }).or(page.getByRole('button', { name: /reprodução/i }))
        .first().click();

      const panel = (await page.locator('[class*="equalizerBands"]').boundingBox())!;
      const bands = await page.locator('[class*="equalizerBand_"]').all();
      expect(bands).toHaveLength(8);
      for (const band of bands) {
        const value = (await band.locator('output').boundingBox())!;
        const slider = (await band.locator('input').boundingBox())!;
        const frequency = (await band.locator('span').boundingBox())!;
        expect(slider.y).toBeGreaterThanOrEqual(value.y + value.height);
        expect(slider.y + slider.height).toBeLessThanOrEqual(frequency.y);
        expect(slider.x).toBeGreaterThanOrEqual(panel.x);
        expect(slider.x + slider.width).toBeLessThanOrEqual(panel.x + panel.width);
        // Centred under its own label, not leaning into the next band.
        expect(Math.abs(slider.x + slider.width / 2 - (value.x + value.width / 2))).toBeLessThanOrEqual(1);
      }
    });
  });
}

const hangCastSdk = async (page: Page) => {
  const requests: string[] = [];
  await page.route(/www\.gstatic\.com\/.*cast_sender/, route => { requests.push(route.request().url()); });
  return requests;
};

test.describe('Cast SDK in Chrome', () => {
  test.use({ userAgent: CHROME_UA });

  test('app renders while the SDK request hangs', async ({ page }) => {
    const requests = await hangCastSdk(page);
    await page.goto('/', { waitUntil: 'commit' });

    await expect(page.locator('.app-container')).toBeVisible({ timeout: 8000 });
    await expect.poll(() => requests.length).toBe(1);
    expect(await page.evaluate(() => typeof (window as unknown as Record<string, unknown>).__onGCastApiAvailable)).toBe('function');
  });

  test('Electron does not request the SDK', async ({ page }) => {
    await page.addInitScript(ELECTRON_API_SCRIPT);
    const requests = await hangCastSdk(page);
    await page.goto('/', { waitUntil: 'commit' });

    await expect(page.locator('.app-container')).toBeVisible({ timeout: 8000 });
    expect(requests).toHaveLength(0);
  });
});

test.describe('Cast SDK in the Android WebView', () => {
  test.use({ userAgent: ANDROID_UA });

  test('does not request the SDK', async ({ page }) => {
    const requests = await hangCastSdk(page);
    await page.goto('/', { waitUntil: 'commit' });

    await expect(page.locator('.app-container')).toBeVisible({ timeout: 8000 });
    expect(requests).toHaveLength(0);
  });
});

test('fonts are bundled: nothing is requested from external font hosts', async ({ page }) => {
  const external: string[] = [];
  await page.route(/fonts\.(googleapis|gstatic)\.com/, route => {
    external.push(route.request().url());
    return route.abort();
  });
  await page.goto('/');
  await expect(page.locator('.app-container')).toBeVisible();

  const loaded = await page.evaluate(async () => {
    await document.fonts.ready;
    const faces = await document.fonts.load("700 16px 'Outfit'");
    return faces.map(face => face.status);
  });
  expect(loaded).toContain('loaded');
  expect(external).toHaveLength(0);
});

test.describe('online features without the desktop bridge', () => {
  test.use({ userAgent: IPAD_UA, hasTouch: true, viewport: { width: 820, height: 1180 } });

  test('iPad keeps local search and points to plugins', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: /buscar/i }).locator('visible=true').first().click();

    await expect(page.getByPlaceholder('O que você quer ouvir na sua biblioteca?')).toBeVisible();
    await page.getByPlaceholder('O que você quer ouvir na sua biblioteca?').fill('nada disso');
    await expect(page.getByRole('button', { name: 'Plugins podem buscar em outras fontes' })).toBeVisible();
    await expect(page.getByRole('main').getByRole('button', { name: 'Biblioteca', exact: true })).toHaveCount(0);
  });

  test('integrations tab explains itself instead of being empty', async ({ page }) => {
    await page.goto('/');
    await page.getByTitle(/configurações/i).or(page.getByRole('button', { name: /configurações/i }))
      .locator('visible=true').first().click();
    await page.getByRole('tab', { name: /integrações/i }).or(page.getByRole('button', { name: /integrações/i }))
      .first().click();

    await expect(page.getByText(/transmissão para TV está disponível apenas na versão desktop/)).toBeVisible();
  });
});
