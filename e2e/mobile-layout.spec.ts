import path from 'path';
import { test, expect, type Page } from '@playwright/test';

// Regression: on Android the app rendered black in portrait because the player
// bar stayed in the grid flow and squeezed .main-view to ~0px wide.
// Runs without the Electron mock, like the Android WebView.
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36';

test.use({ userAgent: ANDROID_UA, isMobile: true, hasTouch: true });

const box = async (page: Page, selector: string) => {
  const rect = await page.locator(selector).boundingBox();
  expect(rect, `${selector} should be rendered`).not.toBeNull();
  return rect!;
};

const PLAYER = '[aria-label="Reprodutor de áudio"]';
const LIBRARY = path.join(process.cwd(), 'e2e', 'fixtures', 'test-library');

const importLibrary = async (page: Page) => {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Importar músicas', exact: true }).click();
  await (await chooser).setFiles(['test-song-1.mp3', 'test-song-2.mp3'].map(name => path.join(LIBRARY, name)));
  await expect(page.getByText('test-song-1').locator('visible=true').first()).toBeVisible();
};

for (const viewport of [{ width: 360, height: 800 }, { width: 412, height: 915 }]) {
  test(`portrait ${viewport.width}x${viewport.height} shows content above the mini player and nav`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/');

    await expect(page.getByRole('button', { name: 'Importar músicas', exact: true })).toBeInViewport({ ratio: 1 });

    const main = await box(page, '.main-view');
    const player = await box(page, PLAYER);
    const nav = await box(page, '.mobile-bottom-nav');

    expect(main.width).toBeGreaterThan(viewport.width * 0.9);
    expect(player.width).toBeGreaterThan(viewport.width * 0.9);
    expect(player.x + player.width).toBeLessThanOrEqual(viewport.width);
    expect(player.y + player.height).toBeLessThanOrEqual(nav.y);
  });
}

for (const viewport of [{ width: 800, height: 360 }, { width: 915, height: 412 }]) {
  test(`landscape ${viewport.width}x${viewport.height} shows content above the player`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/');

    await expect(page.getByRole('heading', { name: /^(Bom dia|Boa tarde|Boa noite)$/ })).toBeInViewport();

    const main = await box(page, '.main-view');
    const player = await box(page, PLAYER);

    expect(main.width).toBeGreaterThan(viewport.width * 0.8);
    expect(main.y + main.height).toBeLessThanOrEqual(player.y);
    expect(player.y + player.height).toBeLessThanOrEqual(viewport.height);
  });
}

// Phones in landscape that are still <=768px wide match the mobile breakpoint,
// so the icon-sidebar landscape grid must not apply to them.
for (const viewport of [{ width: 667, height: 375 }, { width: 740, height: 360 }]) {
  test(`narrow landscape ${viewport.width}x${viewport.height} uses the full-width mobile layout`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/');

    await expect(page.getByRole('heading', { name: /^(Bom dia|Boa tarde|Boa noite)$/ })).toBeInViewport();

    const main = await box(page, '.main-view');
    const player = await box(page, PLAYER);
    const nav = await box(page, '.mobile-bottom-nav');

    expect(main.width).toBeGreaterThan(viewport.width * 0.9);
    expect(player.y + player.height).toBeLessThanOrEqual(nav.y);
  });
}

for (const viewport of [{ width: 360, height: 800 }, { width: 412, height: 915 }]) {
  test(`settings are not clipped at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await page.getByTitle(/configurações/i).or(page.getByRole('button', { name: /configurações/i }))
      .locator('visible=true').first().click();

    await expect(page.getByRole('heading', { name: 'Configurações' })).toBeVisible();
    const container = await box(page, '[class*="settingsContainer"]');
    expect(container.x + container.width).toBeLessThanOrEqual(viewport.width);
    await expect(page.getByRole('button', { name: 'Importar músicas', exact: true })).toBeInViewport({ ratio: 1 });
    // Android has no folder picker, so nothing may offer one.
    await expect(page.getByText(/(adicionar|importar) pasta/i)).toHaveCount(0);
  });
}

test('queue keeps track titles readable at 360x800', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');
  await importLibrary(page);
  await page.getByText('test-song-1').locator('visible=true').first().click();
  await page.getByLabel('Abrir player').click();
  await page.getByLabel('Mostrar fila de reprodução').click();

  const title = await box(page, '[class*="trackRowTitle_"] >> nth=0');
  expect(title.width).toBeGreaterThan(100);
});

for (const viewport of [{ width: 800, height: 360 }, { width: 900, height: 600 }]) {
  test(`player sections do not overlap at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await importLibrary(page);
    await page.getByText('test-song-1').locator('visible=true').first().click();
    await expect(page.locator(PLAYER).getByText('test-song-1')).toBeVisible();

    const timeline = await box(page, '[class*="progressContainer"]');
    const rightButtons = page.locator('[class*="playerRight"] button:visible');
    for (const button of await rightButtons.all()) {
      const rect = (await button.boundingBox())!;
      expect(rect.x).toBeGreaterThanOrEqual(timeline.x + timeline.width);
      expect(rect.x + rect.width).toBeLessThanOrEqual(viewport.width);
    }
  });
}
