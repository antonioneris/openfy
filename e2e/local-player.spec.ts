import { expect, test, type Page } from '@playwright/test';
import { ANDROID_UA } from './fixtures/android-plugin-mock';
import { album, artist, playlist, prepare } from './fixtures/layout';

const nav = (page: Page, name: string) =>
  page.locator('aside, .mobile-bottom-nav').getByRole('button', { name, exact: true }).filter({ visible: true }).click();

async function seed(page: Page, android = true) {
  const load = await prepare(page, android);
  await load();
  await nav(page, 'Sua biblioteca');
  await expect(page.locator('main').getByText(playlist, { exact: true })).toBeVisible();
}

test.describe('Biblioteca e player no celular', () => {
  test.use({ userAgent: ANDROID_UA, hasTouch: true, isMobile: true, viewport: { width: 360, height: 740 } });

  test('fixa itens e lembra a grade após recarregar', async ({ page }) => {
    await seed(page);
    const main = page.locator('main');
    await expect(main.getByText('Pastas', { exact: true })).toHaveCount(0);
    await expect(main.getByText('Importado', { exact: true })).toHaveCount(0);
    const items = main.locator('[class*="itemName_"]');
    await expect(items.first()).toHaveText('Músicas curtidas');
    await main.getByRole('button', { name: 'Opções de ' + artist }).click();
    await page.getByRole('button', { name: 'Fixar na biblioteca' }).click();
    await expect(items.nth(1)).toHaveText(artist);
    await main.getByRole('button', { name: 'Mostrar grade' }).click();
    await expect(main.getByRole('button', { name: 'Mostrar lista' })).toBeVisible();
    await page.reload();
    await nav(page, 'Sua biblioteca');
    await expect(main.getByRole('button', { name: 'Mostrar lista' })).toBeVisible();
    await expect(items.nth(1)).toHaveText(artist);
    await main.getByRole('button', { name: 'Opções de ' + artist }).click();
    await page.getByRole('button', { name: 'Desafixar' }).click();
    await items.first().click();
    await expect(main.locator('tbody tr')).toHaveCount(24);
  });

  test('explora o gênero local e apaga buscas individuais ou todas', async ({ page }) => {
    await seed(page);
    await nav(page, 'Buscar');
    const main = page.locator('main');
    await main.getByRole('button', { name: 'Rock', exact: true }).click();
    await expect(main.locator('tbody tr')).toHaveCount(24);
    const input = main.getByPlaceholder(/O que você quer ouvir/);
    await input.press('Enter');
    await main.getByRole('button', { name: 'Limpar busca' }).click();
    await expect(main.getByRole('button', { name: 'Apagar busca Rock' })).toBeVisible();
    await input.fill('Faixa 1');
    await input.press('Enter');
    await input.fill('');
    await main.getByRole('button', { name: 'Apagar busca Rock' }).click();
    await expect(main.getByRole('button', { name: 'Apagar busca Faixa 1' })).toBeVisible();
    await main.getByRole('button', { name: 'Limpar tudo' }).click();
    await expect(main.getByText('Buscas recentes')).toHaveCount(0);
  });

  test('adiciona várias músicas, confirma uma repetida e remove apenas uma cópia', async ({ page }) => {
    await seed(page);
    const main = page.locator('main');
    await main.getByText('Playlist de teste 1', { exact: true }).click();
    await main.getByRole('button', { name: 'Adicionar músicas' }).click();
    const sheet = page.getByRole('dialog', { name: 'Adicionar músicas' });
    const input = sheet.getByPlaceholder('Buscar na biblioteca');
    await input.fill('Faixa 3');
    await sheet.getByRole('button', { name: /Adicionar Faixa 3 —/ }).click();
    await input.fill('Faixa 4');
    await sheet.getByRole('button', { name: /Adicionar Faixa 4 —/ }).click();
    await sheet.getByRole('button', { name: /Adicionar Faixa 4 —/ }).click();
    await sheet.getByRole('button', { name: 'Adicionar mesmo assim' }).click();
    await sheet.getByRole('button', { name: 'Fechar' }).click();
    await main.getByLabel('Ordenar playlist').selectOption('recent');
    await main.getByPlaceholder('Buscar na playlist').fill('Faixa 4');
    await expect(main.locator('tbody tr')).toHaveCount(2);
    await main.getByTitle('Opções').first().click();
    await page.getByRole('button', { name: 'Remover desta playlist' }).click();
    await expect(main.locator('tbody tr')).toHaveCount(1);
  });

  test('o mini player troca de música, curte e abre o timer em tela cheia', async ({ page }) => {
    await seed(page);
    await page.evaluate(async modulePath => {
      const engine: typeof import('../src/utils/libraryEngine') = await import(modulePath);
      const blob = await (await fetch('/audit-audio.mp3')).blob();
      await engine.saveTrackOfflineBlob('Importado/faixa-02.mp3', blob);
    }, '/src/utils/libraryEngine.ts');
    await page.locator('main').getByText(playlist, { exact: true }).click();
    await page.locator('main tbody tr').first().click();
    const player = page.getByRole('region', { name: 'Reprodutor de áudio' });
    await expect(player.getByText(/Faixa 1 —/)).toBeVisible();
    const swipe = async (x: number, y: number) => {
      const pointer = { pointerType: 'touch', pointerId: 1, isPrimary: true };
      await player.dispatchEvent('pointerdown', { ...pointer, clientX: 150, clientY: 620 });
      await player.dispatchEvent('pointerup', { ...pointer, clientX: x, clientY: y });
    };
    await swipe(70, 620);
    await expect(player.getByText(/Faixa 2 —/)).toBeVisible();
    await player.getByRole('button', { name: 'Remover dos favoritos' }).click();
    await expect(player.getByRole('button', { name: 'Adicionar aos favoritos' })).toBeVisible();
    await swipe(150, 570);
    await page.getByTitle('Timer para dormir').locator('visible=true').click();
    await page.getByRole('button', { name: '5 minutos', exact: true }).click();
    await page.getByTitle('Timer para dormir').locator('visible=true').click();
    await page.getByRole('button', { name: 'Cancelar timer' }).click();
    await expect(page.getByTitle('Timer para dormir').locator('visible=true')).toHaveAttribute('aria-pressed', 'false');
  });
});

test('a fila aleatória mostra a próxima música e anterior retorna à tocada', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await seed(page, false);
  const main = page.locator('main');
  await main.getByText(album, { exact: true }).click();
  await main.locator('tbody tr').first().click();
  const player = page.getByRole('region', { name: 'Reprodutor de áudio' });
  await expect(player.getByText(/Faixa 1 —/)).toBeVisible();
  await player.getByRole('button', { name: 'Alternar ordem aleatória' }).click();
  await player.getByRole('button', { name: 'Mostrar fila de reprodução' }).click();
  const upcoming = main.locator('table').last().locator('tbody tr [class*="trackRowTitle_"]');
  await expect(upcoming).toHaveCount(23);
  const titles = await upcoming.allTextContents();
  expect(new Set(titles).size).toBe(23);
  await player.getByRole('button', { name: 'Próxima faixa' }).click();
  await expect(player.getByText(titles[0], { exact: true })).toBeVisible();
  await player.getByRole('button', { name: 'Faixa anterior' }).click();
  await expect(player.getByText(/Faixa 1 —/)).toBeVisible();
});

test('a rádio local inicia pela música escolhida e preenche a fila', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await seed(page, false);
  const main = page.locator('main');
  await main.getByRole('strong').filter({ hasText: artist }).click();
  await main.getByTitle('Opções').first().click();
  await page.getByRole('button', { name: 'Ir para a rádio da música' }).click();
  const player = page.getByRole('region', { name: 'Reprodutor de áudio' });
  await expect(player.getByText(/Faixa 1 —/)).toBeVisible();
  await player.getByRole('button', { name: 'Mostrar fila de reprodução' }).click();
  await expect(main.locator('table').last().locator('tbody tr')).toHaveCount(23);
});

test('o resumo mensal aparece a partir da quinta reprodução', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await seed(page, false);
  await nav(page, 'Início');
  const main = page.locator('main');
  const card = main.getByRole('button', { name: /Seu mês em música/ });
  await expect(card).toHaveCount(0);
  await page.evaluate(async modulePath => {
    const engine: typeof import('../src/utils/libraryEngine') = await import(modulePath);
    const tracks = await engine.loadCachedLibrary();
    const now = new Date();
    const key = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
    await engine.saveAppSetting('listening.months', {
      [key]: [{ id: tracks[0].id, plays: 5, seconds: 300 }]
    });
  }, '/src/utils/libraryEngine.ts');
  await page.reload();
  await card.click();
  await expect(main.getByText('5 min', { exact: true })).toBeVisible();
  await expect(main.getByText(artist, { exact: true })).toBeVisible();
  await main.getByRole('button', { name: 'Tocar minhas mais ouvidas' }).click();
  await expect(page.getByRole('region', { name: 'Reprodutor de áudio' }).getByText(/Faixa/)).toBeVisible();
});
