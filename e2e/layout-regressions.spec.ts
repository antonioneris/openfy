import { expect, test, type Locator, type Page } from '@playwright/test';
import { ANDROID_UA } from './fixtures/android-plugin-mock';
import { album, artist, playlist, prepare } from './fixtures/layout';

async function openLibrary(page: Page, android: boolean) {
  const seed = await prepare(page, android);
  await seed();
  await page.getByRole('button', { name: 'Sua biblioteca', exact: true }).filter({ visible: true }).click();
  await expect(page.getByRole('heading', { name: 'Sua Biblioteca' })).toBeVisible();
}

async function checkTarget(button: Locator) {
  await expect(button).toBeInViewport({ ratio: 1 });
  const box = await button.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(await button.evaluate(el => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  })).toBe(true);
}

test.describe('Android', () => {
  test.use({ userAgent: ANDROID_UA, hasTouch: true, isMobile: true, viewport: { width: 360, height: 740 } });

  test('listas com títulos legíveis e último item acima do player', async ({ page }) => {
    await openLibrary(page, true);
    const main = page.locator('main');
    for (const name of [playlist, album, artist]) {
      await main.getByText(name, { exact: true }).tap();
      const row = main.locator('tbody tr').last();
      await row.scrollIntoViewIfNeeded();
      const title = row.locator('[class*="trackRowTitle_"]');
      expect((await title.boundingBox())!.width).toBeGreaterThan(150);
      const rect = (await row.boundingBox())!;
      const player = (await page.getByRole('region', { name: 'Reprodutor de áudio' }).boundingBox())!;
      expect(rect.y + rect.height).toBeLessThanOrEqual(player.y);
      await checkTarget(row.getByTitle('Opções'));
      await main.getByRole('button', { name: 'Voltar' }).tap();
    }
    await page.getByRole('button', { name: 'Início', exact: true }).tap();
    await main.getByRole('button', { name: 'Favoritas' }).tap();
    expect((await main.locator('tbody tr [class*="trackRowTitle_"]').first().boundingBox())!.width).toBeGreaterThan(150);
  });

  test('pílulas e mini player aproveitam a largura sem cortar os controles', async ({ page }) => {
    const seed = await prepare(page, true);
    await seed();
    const main = page.locator('main');
    const pills = main.locator('[class*="categoryPillsContainer"]');
    const player = page.getByRole('region', { name: 'Reprodutor de áudio' });
    expect(await pills.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
    for (const pill of await pills.getByRole('button').all()) {
      expect(await pill.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    const empty = player.getByText('Nenhuma música tocando');
    expect((await empty.boundingBox())!.height).toBeLessThan(25);
    await main.getByRole('button', { name: /Tocar Faixa 1 —/ }).first().tap();
    const title = player.locator('[class*="trackTitle"]');
    await expect(title).toBeVisible();
    const titleBox = (await title.boundingBox())!;
    expect(titleBox.width).toBeGreaterThan(80);
    let right = titleBox.x + titleBox.width;
    await checkTarget(player.getByLabel('Abrir player'));
    for (const name of ['Remover dos favoritos', 'Pausar']) {
      const control = player.getByRole('button', { name, exact: true });
      await checkTarget(control);
      const box = (await control.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(right);
      right = box.x + box.width;
    }
    const active = pills.getByRole('button', { name: 'Mais tocadas' });
    await active.tap();
    await expect(active).toBeInViewport({ ratio: 1 });
  });

  test('folha de opções, acordeão e editor acima do player', async ({ page }) => {
    await openLibrary(page, true);
    await page.locator('main').getByText(playlist, { exact: true }).tap();
    await page.getByTitle('Opções', { exact: true }).first().tap();
    const menu = page.getByRole('dialog', { name: 'Opções da música' });
    const box = (await menu.boundingBox())!;
    expect(box.y + box.height).toBeCloseTo(740, 0);
    await menu.getByRole('button', { name: 'Adicionar à playlist' }).tap();
    const choice = menu.getByRole('button', { name: 'Playlist de teste 1', exact: true });
    await choice.scrollIntoViewIfNeeded();
    await checkTarget(choice);
    await menu.getByRole('button', { name: 'Editar metadados' }).tap();
    await page.setViewportSize({ width: 360, height: 340 });
    const editor = page.locator('.meta-editor-container');
    await editor.getByRole('button', { name: 'Salvar' }).scrollIntoViewIfNeeded();
    await checkTarget(editor.getByRole('button', { name: 'Salvar' }));
    await editor.getByRole('button', { name: 'Cancelar' }).tap();
  });

  for (const viewport of [{ width: 800, height: 360 }, { width: 1024, height: 768 }]) {
    test(`o acordeão fica na tela em ${viewport.width} × ${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await openLibrary(page, true);
      const main = page.locator('main');
      await main.getByText(playlist, { exact: true }).tap();
      await main.getByTitle('Opções', { exact: true }).first().tap();
      const menu = page.getByRole('dialog', { name: 'Opções da música' });
      await menu.getByRole('button', { name: 'Adicionar à playlist' }).tap();
      await expect(menu).toBeInViewport({ ratio: 1 });
      const choice = menu.getByRole('button', { name: 'Playlist de teste 9', exact: true });
      await choice.scrollIntoViewIfNeeded();
      await checkTarget(choice);
      await expect(menu).toBeInViewport({ ratio: 1 });
    });
  }

  test('paisagem curta permite ordenar, filtrar, buscar e criar playlist', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 360 });
    await openLibrary(page, true);
    const main = page.locator('main');
    await main.getByRole('button', { name: 'Playlists' }).tap();
    const order = main.getByLabel('Ordenar biblioteca');
    await order.selectOption('recent');
    const first = main.locator('[class*="itemName"]').first();
    await expect(first).toHaveText(playlist);
    await order.selectOption('name');
    await expect(first).toHaveText('Playlist de teste 1');
    await order.selectOption('artist');
    await main.getByTitle('Buscar').tap();
    await main.getByPlaceholder('Buscar na biblioteca').fill('madrugada');
    await expect(main.locator('[class*="mobileLibraryItem"]')).toHaveCount(1);
    await main.getByTitle('Adicionar').tap();
    await main.getByRole('button', { name: 'Criar Playlist' }).tap();
    await page.locator('.system-modal-input').fill('Nova seleção');
    await page.getByRole('button', { name: 'Salvar' }).tap();
    await main.locator('.clear-btn').tap();
    await expect(main.getByText('Nova seleção')).toBeVisible();
  });

  test('expandir a faixa, acessar comandos e deslizar para voltar', async ({ page }) => {
    await openLibrary(page, true);
    await page.locator('main').getByText(album, { exact: true }).tap();
    await page.locator('tbody tr').first().tap();
    const expand = page.getByRole('button', { name: 'Abrir player' });
    await checkTarget(expand);
    await expand.tap();
    const player = page.getByRole('region', { name: 'Player', exact: true });
    for (const name of ['Mostrar fila de reprodução', 'Mostrar letras da música', 'Ativar repetição',
      'Alternar ordem aleatória', 'Remover dos favoritos', 'Abrir opções da música atual']) {
      await checkTarget(player.getByRole('button', { name }));
    }
    const controls = player.locator('[class*="controls"]');
    const bar = (await controls.boundingBox())!;
    expect(bar.x + bar.width / 2).toBeCloseTo(180, 0);
    await expect(player.getByRole('slider', { name: 'Posição da música' })).toBeInViewport({ ratio: 1 });
    const lyrics = (await player.getByLabel('Abrir letra').boundingBox())!;
    expect(lyrics.y + lyrics.height).toBeLessThanOrEqual(bar.y);
    const cover = page.locator('[data-player-cover]');
    await cover.evaluate(el => {
      for (const [type, clientY] of [['touchstart', 90], ['touchend', 210]] as const) {
        const touch = new Touch({ identifier: 1, target: el, clientX: 170, clientY });
        el.dispatchEvent(new TouchEvent(type, {
          bubbles: true, touches: type === 'touchstart' ? [touch] : [], changedTouches: [touch],
        }));
      }
    });
    await expect(page.getByRole('heading', { name: album })).toBeVisible();
  });
});

test('desktop abre o submenu por teclado fora da área rolável e permite escolher uma playlist', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openLibrary(page, false);
  await page.locator('main').getByText(album, { exact: true }).click();
  const trigger = page.getByTitle('Opções', { exact: true }).first();
  await trigger.press('Enter');
  const menu = page.getByRole('dialog', { name: 'Opções da música' });
  await menu.getByRole('button', { name: 'Adicionar à playlist' }).press('Enter');
  const choice = menu.getByRole('button', { name: 'Playlist de teste 1', exact: true });
  await expect(choice).toBeInViewport({ ratio: 1 });
  await expect(menu.locator('.add-playlist-submenu button:enabled').first()).toBeFocused();
  await choice.press('Enter');
  await expect(page.getByText('Adicionada a Playlist de teste 1', { exact: true })).toBeVisible();
});
