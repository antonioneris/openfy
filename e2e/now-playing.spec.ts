import { expect, test, type Locator, type Page } from '@playwright/test';
import { ANDROID_UA, type NativeWindow } from './fixtures/android-plugin-mock';
import { album, artist, prepare } from './fixtures/layout';

async function start(page: Page, android: boolean) {
  // Positions are measured at once, so the player must not be sliding in.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const seed = await prepare(page, android);
  await seed();
  if (android) {
    await page.evaluate(async modulePath => {
      const engine: typeof import('../src/utils/libraryEngine') = await import(modulePath);
      const audio = await (await fetch('/audit-audio.mp3')).blob();
      await engine.saveTrackOfflineBlob('Importado/faixa-02.mp3', audio);
    }, '/src/utils/libraryEngine.ts');
  }
  await page.getByRole('button', { name: 'Sua biblioteca', exact: true }).filter({ visible: true }).click();
  await page.locator('main').getByText(album, { exact: true }).click();
  await page.locator('main tbody tr').first().click();
  const bar = page.getByRole('region', { name: 'Reprodutor de áudio' });
  await expect(bar.getByText(/Faixa 1 —/)).toBeVisible();
  return bar;
}

async function checkControls(controls: Locator) {
  const boxes: { x: number; y: number; width: number; height: number; name: string }[] = [];
  for (const control of await controls.all()) {
    await expect(control).toBeInViewport({ ratio: 1 });
    const box = (await control.boundingBox())!;
    const name = await control.evaluate(el => el.getAttribute('aria-label') || el.textContent || '');
    expect(box.width).toBeGreaterThan(43.9);
    expect(box.height).toBeGreaterThan(43.9);
    expect(await control.evaluate(el => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    })).toBe(true);
    for (const other of boxes) {
      const width = Math.min(box.x + box.width, other.x + other.width) - Math.max(box.x, other.x);
      const height = Math.min(box.y + box.height, other.y + other.height) - Math.max(box.y, other.y);
      expect(Math.min(width, height), `${name} sobre ${other.name}`).toBeLessThanOrEqual(0.5);
    }
    boxes.push({ ...box, name });
  }
}

async function swipe(cover: Locator, dx: number, dy: number) {
  await cover.evaluate((el, { dx, dy }) => {
    const rect = el.getBoundingClientRect();
    for (const type of ['touchstart', 'touchmove', 'touchend']) {
      const touch = new Touch({
        identifier: 1, target: el,
        clientX: rect.x + rect.width / 2 + (type === 'touchstart' ? 0 : dx),
        clientY: rect.y + rect.height / 2 + (type === 'touchstart' ? 0 : dy),
      });
      el.dispatchEvent(new TouchEvent(type, {
        bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [touch], changedTouches: [touch],
      }));
    }
  }, { dx, dy });
}

for (const viewport of [{ width: 360, height: 640 }, { width: 412, height: 915 }, { width: 800, height: 360 }]) {
  test.describe(`Player em ${viewport.width} × ${viewport.height}`, () => {
    test.use({ viewport, userAgent: ANDROID_UA, hasTouch: true, isMobile: true });

    test('controles, letra, cartões e gestos', async ({ page }) => {
      const bar = await start(page, true);
      const player = page.getByRole('region', { name: 'Player', exact: true });
      const open = bar.getByLabel('Abrir player');
      if (viewport.width <= 768) {
        await expect(bar.getByLabel('Abrir tela cheia')).toHaveCount(0);
        await checkControls(bar.getByRole('button'));
        await open.getByText(/Faixa 1 —/).tap();
        await player.getByLabel('Fechar player').tap();
        await open.tap({ position: { x: 64, y: 4 } });
      } else {
        await bar.getByLabel('Abrir tela cheia').tap();
      }
      await expect(player.getByLabel('Abrir letra')).toBeVisible();
      await player.getByLabel('Fechar player').tap();
      await (viewport.width <= 768 ? open : bar.getByLabel('Abrir tela cheia')).tap();
      const screen = player.locator('[class*="screen_"]');
      await expect(screen.getByLabel('Abrir letra')).toBeVisible();
      await checkControls(screen.locator('button, input'));
      expect(await player.evaluate(el => [el, ...el.querySelectorAll('[class*="page_"]')]
        .every(node => node.scrollWidth <= node.clientWidth))).toBe(true);
      const cover = player.locator('[data-player-cover]');
      const art = (await cover.locator('img, span').boundingBox())!;
      expect(art.height).toBeCloseTo(art.width, 0);
      if (viewport.width === 800) {
        expect(art.x + art.width).toBeLessThan((await screen.getByRole('heading').boundingBox())!.x);
      }

      await screen.getByLabel('Pausar').tap();
      await screen.getByLabel('Tocar', { exact: true }).tap();
      await screen.getByLabel('Remover dos favoritos').tap();
      await expect(screen.getByLabel('Adicionar aos favoritos')).toBeVisible();
      const slider = screen.getByRole('slider');
      await expect(slider).toBeEnabled();
      const range = (await slider.boundingBox())!;
      await page.mouse.move(range.x + 7, range.y + 22);
      await page.mouse.down();
      await page.mouse.move(range.x + range.width / 2, range.y + 22, { steps: 6 });
      await page.mouse.up();
      expect(Number(await slider.inputValue())).toBeGreaterThan(1);
      await screen.getByLabel('Abrir letra').tap();
      const lyrics = page.getByRole('dialog', { name: 'Letra da música' });
      await lyrics.getByRole('button', { name: 'Verso 2', exact: true }).tap();
      await expect(lyrics.getByRole('slider')).toHaveValue('1');
      await page.evaluate(() => (window as unknown as NativeWindow).__native.backPressed());
      await expect(lyrics).toHaveCount(0);
      await expect(player).toBeVisible();

      await screen.getByLabel('Próxima faixa').tap();
      await expect(screen.getByRole('heading')).toHaveText(/Faixa 2 —/);
      await swipe(cover, 100, 0);
      await expect(screen.getByRole('heading')).toHaveText(/Faixa 1 —/);
      await player.locator('[class*="page_"]').evaluate(el => { el.scrollTop = el.clientHeight; });
      const compact = player.getByLabel('Voltar ao topo');
      await expect(compact).toBeVisible();
      await checkControls(player.locator('header').last().getByRole('button'));
      await expect(player.getByRole('heading', { name: 'Prévia da letra' })).toBeInViewport();
      for (const heading of ['Prévia da letra', 'A seguir', 'Sobre o artista', 'Mais de ' + artist]) {
        await expect(player.getByRole('heading', { name: heading })).toBeVisible();
      }
      await expect(player.getByRole('heading', { name: 'A seguir' }).locator('..').getByRole('button')).toHaveCount(4);
      await expect(player.getByRole('heading', { name: 'Mais de ' + artist }).locator('..').getByRole('button')).toHaveCount(5);
      await compact.tap();
      await expect(compact).toHaveCount(0);
      await swipe(cover, 0, 105);
      await expect(bar).toBeVisible();
      await (viewport.width <= 768 ? open : bar.getByLabel('Abrir tela cheia')).tap();
      await expect(player).toBeVisible();
      await page.evaluate(() => (window as unknown as NativeWindow).__native.backPressed());
      await expect(bar).toBeVisible();
    });
  });
}

test('a tela cheia de computador continua disponível e reage à rotação', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const bar = await start(page, false);
  await bar.getByLabel('Abrir tela cheia').click();
  const desktop = page.locator('[class*="fullscreenTvContainer"]');
  await expect(desktop.getByLabel('Sair da tela cheia')).toBeVisible();
  await expect(desktop.locator('[class*="fullscreenLyricsScroll"]')).toBeVisible();
  await page.setViewportSize({ width: 800, height: 360 });
  await expect(page.getByLabel('Fechar player')).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(desktop.getByLabel('Sair da tela cheia')).toBeVisible();
});
