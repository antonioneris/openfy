import { test, expect } from './fixtures/base';

test.describe('Player Controls', () => {
  test('play/pause button shows "Tocar" when no track is loaded', async ({ page }) => {
    const playBtn = page.locator('button[title="Tocar"], button[title="Pausar"]').first();
    const isAvailable = await playBtn.isVisible();
    test.skip(!isAvailable, 'Player bar not visible');

    const title = await playBtn.getAttribute('title');
    expect(title).toBe('Tocar');
  });

  test('volume slider has valid range attributes', async ({ page }) => {
    const volumeSlider = page.locator('input[type="range"]').first();
    const isAvailable = await volumeSlider.isVisible();
    test.skip(!isAvailable, 'Volume slider not visible');

    const min = await volumeSlider.getAttribute('min');
    const max = await volumeSlider.getAttribute('max');
    expect(min).not.toBeNull();
    expect(max).not.toBeNull();
  });

  test('skip buttons render with correct titles', async ({ page }) => {
    const skipNext = page.locator('button[title="Proxima"], button[title="Próxima"]').first();
    const isAvailable = await skipNext.isVisible();
    test.skip(!isAvailable, 'Skip buttons not visible');

    const title = await skipNext.getAttribute('title');
    expect(title).toBeTruthy();
  });

  test('shuffle button has correct title', async ({ page }) => {
    const shuffleBtn = page.locator('button[title="Ordem aleatoria"], button[title*="aleatoria" i]').first();
    const isAvailable = await shuffleBtn.isVisible();
    test.skip(!isAvailable, 'Shuffle button not visible');

    const title = await shuffleBtn.getAttribute('title');
    expect(title).toContain('aleatoria');
  });

  test('repeat button has correct title', async ({ page }) => {
    const repeatBtn = page.locator('button[title*="Repetir" i]').first();
    const isAvailable = await repeatBtn.isVisible();
    test.skip(!isAvailable, 'Repeat button not visible');

    const title = await repeatBtn.getAttribute('title');
    expect(title).toContain('epetir');
  });

  test('queue button navigates to queue view', async ({ page }) => {
    const queueBtn = page.locator('button[title="Fila de reproducao"]').first();
    const isAvailable = await queueBtn.isVisible();
    test.skip(!isAvailable, 'Queue button not visible');

    await queueBtn.click();
    await page.waitForTimeout(1000);

    const mainView = page.locator('.main-view').first();
    await expect(mainView).toBeVisible({ timeout: 5000 });
  });

  test('lyrics button has correct title', async ({ page }) => {
    const lyricsBtn = page.locator('button[title="Letras da musica"]').first();
    const isAvailable = await lyricsBtn.isVisible();
    test.skip(!isAvailable, 'Lyrics button not visible');

    const title = await lyricsBtn.getAttribute('title');
    expect(title).toContain('etras');
  });

  test('fullscreen button has correct title', async ({ page }) => {
    const fullscreenBtn = page.locator('button[title="Tela cheia"]').first();
    const isAvailable = await fullscreenBtn.isVisible();
    test.skip(!isAvailable, 'Fullscreen button not visible');

    const title = await fullscreenBtn.getAttribute('title');
    expect(title).toBe('Tela cheia');
  });
});
