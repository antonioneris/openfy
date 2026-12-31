import { test, expect, type Page } from '@playwright/test';
import { ANDROID_UA, installPlugin, IPHONE_UA, nativeState } from './fixtures/android-plugin-mock';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const settings = async (page: Page, tab: string) => {
  await page.getByRole('button', { name: /Abrir configurações/ }).first().click();
  await page.getByRole('tab', { name: tab }).click();
};
const verse = (page: Page) => page.getByRole('switch', { name: 'Letra na tela bloqueada e no carro' });

test.use({ viewport: { width: 402, height: 874 }, hasTouch: true });

test.describe('iPhone app', () => {
  test.use({ userAgent: IPHONE_UA });

  test('searches and downloads through the plugin, and plays at full volume', async ({ page }) => {
    await installPlugin(page, { ios: true });
    await page.goto('/');
    await expect(page.getByText('importe arquivos de áudio do seu celular')).toBeVisible();
    await button(page, 'Buscar').click();
    await button(page, 'Fonte de teste').click();
    await page.getByRole('searchbox').or(page.getByRole('textbox')).first().fill('canção');
    await page.keyboard.press('Enter');
    await button(page, 'Baixar música').first().click();
    await expect.poll(async () => (await nativeState(page)).files.length).toBe(1);
    const { calls } = await nativeState(page);
    const options = calls.filter(([name]) => name === 'setPlayerOptions').map(([, value]) => value as { volume?: number });
    expect(options.find(value => value.volume !== undefined)?.volume).toBe(1);
  });

  test('has the verse setting and none of what belongs to Android', async ({ page }) => {
    await installPlugin(page, { ios: true });
    await page.goto('/');
    await settings(page, 'Reprodução');
    await expect(verse(page)).toHaveAttribute('aria-checked', 'false');
    await verse(page).click();
    await expect(verse(page)).toHaveAttribute('aria-checked', 'true');
    expect((await nativeState(page)).calls).toContainEqual(['setPlayerOptions', { verse: true }]);
    await page.getByRole('tab', { name: 'Integrações' }).click();
    await expect(page.getByText('Android Auto')).toHaveCount(0);
    await page.getByRole('switch', { name: 'Ativar modo guitarrista' }).click();
    expect((await nativeState(page)).calls).toContainEqual(['setPlayerOptions', { guitar: true }]);
    await page.getByRole('tab', { name: 'Aplicativo' }).click();
    await expect(page.getByText('Código aberto sob licença MIT.')).toBeVisible();
    await expect(page.getByText('· iPhone')).toBeVisible();
  });

  test('leaves room for the status bar', async ({ page }) => {
    await installPlugin(page, { ios: true });
    await page.goto('/');
    await expect(page.locator('html')).toHaveClass(/ios/);
    await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /viewport-fit=cover/);
  });

  test('is an ordinary browser in Safari', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('Sua biblioteca está vazia')).toBeVisible();
    await expect(page.locator('html')).not.toHaveClass(/ios/);
    await settings(page, 'Aplicativo');
    await expect(page.getByText('· Navegador')).toBeVisible();
  });
});

test.describe('Android app', () => {
  test.use({ userAgent: ANDROID_UA });

  test('keeps its own settings and layout', async ({ page }) => {
    await installPlugin(page);
    await page.goto('/');
    await expect(page.locator('html')).not.toHaveClass(/ios/);
    await settings(page, 'Reprodução');
    await expect(verse(page)).toHaveCount(0);
    await page.getByRole('tab', { name: 'Integrações' }).click();
    await expect(page.getByText('Android Auto').first()).toBeVisible();
    await page.getByRole('tab', { name: 'Aplicativo' }).click();
    await expect(page.getByText('Código aberto sob licença MIT.')).toBeVisible();
    await expect(page.getByText(/GPL|NewPipe/)).toHaveCount(0);
  });
});
