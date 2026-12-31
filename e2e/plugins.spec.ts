import path from 'path';
import { test, expect, type Page } from '@playwright/test';
import { ELECTRON_API_SCRIPT, MOCK_ONLINE_PLAYLIST } from './fixtures/electron-mock';
import { ANDROID_UA, installPlugin } from './fixtures/android-plugin-mock';
import { pluginPackage } from './fixtures/plugin-mock';

const shot = async (page: Page, name: string) => {
  if (!process.env.OPENFY_SHOTS) return;
  await page.screenshot({ path: path.join(process.env.OPENFY_SHOTS, `${name}.png`), fullPage: true, animations: 'disabled' });
};

const file = (content: string) => ({ name: 'fonte.openfy-plugin', mimeType: 'application/octet-stream', buffer: Buffer.from(content) });

const noPlugin = (page: Page) => page.addInitScript(() => { sessionStorage.setItem('mock-no-plugin', '1'); });

for (const phone of [false, true]) {
  test.describe(phone ? 'telefone' : 'computador', () => {
    test.use(phone
      ? { userAgent: ANDROID_UA, isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } }
      : { viewport: { width: 1280, height: 800 } });
    const device = phone ? 'telefone' : 'computador';

    test.beforeEach(async ({ page }) => {
      await noPlugin(page);
      if (phone) await installPlugin(page);
      else await page.addInitScript(ELECTRON_API_SCRIPT);
      await page.goto('/');
    });

    const openSearch = (page: Page) => (phone
      ? page.locator('.mobile-bottom-nav').getByRole('button', { name: 'Buscar' }).click()
      : page.getByRole('button', { name: /buscar/i }).first().click());

    const openPlugins = async (page: Page) => {
      if (phone) await page.locator('.mobile-bottom-nav').getByRole('button', { name: 'Início' }).click();
      await page.getByRole('button', { name: /configurações/i }).locator('visible=true').first().click();
      await page.getByRole('tab', { name: 'Plugins' }).click();
    };

    const choose = (page: Page, content: string) => page.getByTestId('plugin-file').setInputFiles(file(content));
    const source = (page: Page) => page.getByRole('main').getByRole('button', { name: 'Fonte de teste', exact: true });

    test('without a plugin there is no online search or download', async ({ page }) => {
      await openSearch(page);
      const input = page.getByPlaceholder('O que você quer ouvir na sua biblioteca?');
      await input.fill('nada disso');
      await expect(source(page)).toHaveCount(0);
      await expect(page.getByTitle('Baixar música')).toHaveCount(0);
      await page.getByRole('button', { name: 'Plugins podem buscar em outras fontes' }).click();
      await expect(page.getByRole('tab', { name: 'Plugins' })).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByText('O OpenFy não traz nenhum.')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Como criar um plugin' })).toBeVisible();
      await expect(page.getByRole('main')).not.toContainText(/youtube|spotify/i);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await shot(page, `plugins-${device}-vazio`);
    });

    test('install from a file, turn off and on, configure and remove', async ({ page }) => {
      await openPlugins(page);
      await choose(page, 'isto não é um plugin');
      await expect(page.getByRole('alert')).toContainText('o arquivo não é um plugin');
      await expect(page.getByRole('dialog')).toHaveCount(0);

      await choose(page, pluginPackage());
      const dialog = page.getByRole('dialog', { name: 'Instalar plugin' });
      for (const text of ['Fonte de teste', 'Versão 1.0.0', 'Equipe de teste', 'Baixar músicas', 'api.example.com',
        '*.media.example.com', 'O OpenFy não verifica', 'você responde pelo uso']) {
        await expect(dialog).toContainText(text);
      }
      await shot(page, `plugins-${device}-dialogo`);
      await dialog.getByRole('button', { name: 'Cancelar' }).click();
      await expect(page.getByRole('listitem', { name: 'Fonte de teste' })).toHaveCount(0);

      await choose(page, pluginPackage());
      await dialog.getByRole('button', { name: 'Instalar' }).click();
      const card = page.getByRole('listitem', { name: 'Fonte de teste' });
      const toggle = card.getByRole('switch', { name: 'Ligar Fonte de teste' });
      await expect(toggle).toHaveAttribute('aria-checked', 'true');

      await card.getByLabel('Região').fill('br');
      await card.getByLabel('Chave', { exact: true }).fill('segredo');
      await card.getByRole('button', { name: 'Salvar' }).click();
      await expect(card.getByRole('status')).toHaveText('Configurações salvas.');
      await expect(card.getByLabel('Chave', { exact: true })).toHaveValue('');
      await expect(card.getByLabel('Chave', { exact: true })).toHaveAttribute('placeholder', 'Preenchido');
      await expect(card.getByLabel('Região')).toHaveValue('br');
      await shot(page, `plugins-${device}-lista`);

      await card.getByRole('button', { name: 'Procurar atualização' }).click();
      await expect(page.getByText('Este plugin já está na versão mais nova.')).toBeVisible();

      await openSearch(page);
      await expect(source(page)).toBeVisible();

      await openPlugins(page);
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-checked', 'false');
      await openSearch(page);
      await expect(source(page)).toHaveCount(0);

      await openPlugins(page);
      await toggle.click();
      await choose(page, pluginPackage({ id: 'outro', name: 'Outra fonte' }));
      await dialog.getByRole('button', { name: 'Instalar' }).click();
      await expect(page.getByText('Só um plugin fica ligado por vez')).toBeVisible();
      await expect(toggle).toHaveAttribute('aria-checked', 'false');
      await toggle.click();
      await expect(page.getByText('Fonte de teste ligado. Outra fonte foi desligado.')).toBeVisible();

      await card.getByRole('button', { name: 'Remover' }).click();
      await page.locator('.system-modal-container').getByRole('button', { name: /confirmar|ok|sim/i }).click();
      await expect(card).toHaveCount(0);
    });

    test('an update shows both versions and the new sites; an address asks before installing', async ({ page }) => {
      await openPlugins(page);
      await choose(page, pluginPackage());
      await page.getByRole('dialog').getByRole('button', { name: 'Instalar' }).click();
      await choose(page, pluginPackage({ version: '1.1.0', hosts: ['api.example.com', 'novo.example.com'] }));
      const update = page.getByRole('dialog', { name: 'Atualizar plugin' });
      await expect(update).toContainText('Versão 1.0.0 → 1.1.0');
      await expect(update).toContainText('novo.example.com (novo)');
      await update.getByRole('button', { name: 'Cancelar' }).click();

      await page.getByRole('button', { name: 'Instalar por endereço' }).click();
      await page.getByLabel('Endereço do plugin').fill('https://plugins.example.com/p.openfy-plugin');
      await page.getByRole('button', { name: 'Continuar' }).click();
      await expect(page.getByRole('dialog')).toContainText('Plugin por endereço');
    });
  });
}

test('a saved playlist shows what is missing and syncing downloads nothing', async ({ page }) => {
  await page.addInitScript(ELECTRON_API_SCRIPT);
  await page.addInitScript(() => {
    const bridge = window.electronAPI as unknown as Record<string, unknown>;
    bridge.ytDownloadTempAudio = () => {
      (window as unknown as { asked: number }).asked = ((window as unknown as { asked?: number }).asked ?? 0) + 1;
      return new Promise(() => {});
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Adicionar pasta de música' }).click();
  await page.getByRole('button', { name: /buscar/i }).first().click();
  await page.getByRole('button', { name: 'Fonte de teste', exact: true }).click();
  const input = page.getByPlaceholder('Pesquisar ou colar um endereço');
  await input.fill('https://example.com/playlist/' + MOCK_ONLINE_PLAYLIST.id);
  await input.press('Enter');
  await page.getByRole('button', { name: 'Baixar Playlist Completa' }).click();
  await page.locator('.system-modal-container').getByRole('button').last().click();

  const openSaved = async () => {
    await page.locator('aside').getByText(MOCK_ONLINE_PLAYLIST.name, { exact: true }).first().click();
    await expect(page.locator('tr[data-missing]')).toHaveCount(3);
  };
  await openSaved();
  await expect(page.locator('tr[data-missing]').first()).toContainText('Música Teste 1');
  await expect(page.getByRole('button', { name: 'Baixar as que faltam (3)' })).toBeVisible();

  const asked = () => page.evaluate(() => (window as unknown as { asked?: number }).asked ?? 0);
  // The three downloads start a moment apart.
  await expect.poll(asked, { timeout: 10000 }).toBe(3);
  const before = await asked();
  await page.getByRole('button', { name: 'Sincronizar' }).click();
  await expect(page.locator('.system-modal-container')).toContainText('Nenhuma música nova. 3 faltam baixar.');
  await page.locator('.system-modal-container').getByRole('button').last().click();
  expect(await asked()).toBe(before);

  // Without a plugin only the label stays.
  await page.getByRole('button', { name: /configurações/i }).locator('visible=true').first().click();
  await page.getByRole('tab', { name: 'Plugins' }).click();
  await page.getByRole('switch', { name: 'Ligar Fonte de teste' }).click();
  await openSaved();
  await expect(page.locator('tr[data-missing]').first()).toContainText(/Falta baixar|Esperando um plugin/);
  await expect(page.getByRole('button', { name: /Baixar as que faltam|Sincronizar/ })).toHaveCount(0);
  await expect(page.locator('tr[data-missing]').getByTitle('Baixar música')).toHaveCount(0);
  await shot(page, 'playlist-faltantes');
});

test('a download cut by a plugin change goes back to the queue, not to failure', async ({ page }) => {
  await page.addInitScript(ELECTRON_API_SCRIPT);
  await page.addInitScript(() => {
    const bridge = window.electronAPI as unknown as Record<string, unknown>;
    const state = window as unknown as { asked: number };
    state.asked = 0;
    // What Electron hands over: only the message survives, with the code inside it.
    bridge.ytDownloadTempAudio = () => {
      state.asked += 1;
      return state.asked === 1
        ? Promise.reject(new Error("Error invoking remote method 'yt-download-temp-audio': Error: [NO_PLUGIN] plugin changed"))
        : Promise.resolve(''); // the others end, so the queue is read again
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Adicionar pasta de música' }).click();
  await page.getByRole('button', { name: /buscar/i }).first().click();
  await page.getByRole('button', { name: 'Fonte de teste', exact: true }).click();
  const input = page.getByPlaceholder('Pesquisar ou colar um endereço');
  await input.fill('https://example.com/playlist/' + MOCK_ONLINE_PLAYLIST.id);
  await input.press('Enter');
  await page.getByRole('button', { name: 'Baixar Playlist Completa' }).click();
  await page.locator('.system-modal-container').getByRole('button').last().click();

  // Three songs, and the one that was cut is asked for again.
  await expect.poll(() => page.evaluate(() => (window as unknown as { asked: number }).asked), { timeout: 20000 }).toBe(4);
});
