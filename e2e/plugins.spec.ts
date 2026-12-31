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
      // Said on the first screen, before anything is typed.
      await expect(page.getByRole('main').getByText('Para buscar e baixar da internet, instale um plugin.')).toBeVisible();
      await expect(page.getByRole('main').getByRole('button', { name: 'Abrir Plugins' })).toBeVisible();
      await shot(page, phone ? 'busca-sem-plugin' : 'busca-sem-plugin-computador');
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
        'todos os subdomínios de media.example.com', 'o que você busca, os dados das músicas que baixa e as chaves', 'O OpenFy não verifica', 'você responde pelo uso']) {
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

      // Erasing a key asks first and keeps what was typed elsewhere.
      await card.getByLabel('Região').fill('pt');
      const modal = page.locator('.system-modal-container');
      await card.getByRole('button', { name: 'Apagar Chave' }).click();
      await modal.getByRole('button', { name: 'Cancelar' }).click();
      await expect(card.getByLabel('Chave', { exact: true })).toHaveAttribute('placeholder', 'Preenchido');
      await card.getByRole('button', { name: 'Apagar Chave' }).click();
      await modal.locator('.system-modal-btn.primary').click();
      await expect(card.getByLabel('Chave', { exact: true })).toHaveAttribute('placeholder', '');
      await expect(card.getByLabel('Região')).toHaveValue('pt');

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
  // Three songs waiting: said once, with no progress, and it leads to the plugins.
  const waiting = page.locator('aside').getByRole('button', { name: /Esperando um plugin/ });
  await expect(waiting).toContainText('3 músicas');
  await expect(page.locator('aside')).not.toContainText('Baixando');
  await openSaved();
  await waiting.click();
  await expect(page.getByRole('tab', { name: 'Plugins' })).toHaveAttribute('aria-selected', 'true');
  await openSaved();
  await expect(page.getByRole('main').getByRole('button', { name: 'Abrir Plugins' })).toHaveCount(1);
  const play = page.getByRole('button', { name: 'Tocar playlist' });
  await expect(play).toBeDisabled();
  await expect(play).toHaveCSS('opacity', '0.35');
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

const SAVED_LIST = () => {
  const list = (ids: string[], label: string) => ({
    type: 'PLAYLIST', playlistId: 'lista', name: 'Lista salva', artist: { artistId: null, name: 'Equipe' },
    thumbnails: [], year: null, skipped: 0, truncated: false,
    tracks: ids.map((videoId, i) => ({ videoId, name: `${label} ${i + 1}`, artist: { name: 'Artista' }, thumbnails: [] })),
  });
  const w = window as unknown as { __source: Record<string, unknown>; __version: string };
  w.__version = 'first';
  w.__source.collection = async () => (w.__version === 'first' ? list(['a1', 'a2'], 'Antiga')
    : w.__version === 'empty' ? list([], '') : list(['b1'], 'Nova'));
};

test('syncing a list that was emptied or swapped asks before replacing', async ({ page }) => {
  await page.addInitScript(ELECTRON_API_SCRIPT);
  await page.addInitScript(SAVED_LIST);
  await page.addInitScript(() => {
    (window.electronAPI as unknown as Record<string, unknown>).ytDownloadTempAudio = () => new Promise(() => {});
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Adicionar pasta de música' }).click();
  await page.getByRole('button', { name: /buscar/i }).first().click();
  await page.getByRole('button', { name: 'Fonte de teste', exact: true }).click();
  const input = page.getByPlaceholder('Pesquisar ou colar um endereço');
  await input.fill('https://example.com/playlist/lista');
  await input.press('Enter');
  await page.getByRole('button', { name: 'Baixar Playlist Completa' }).click();
  const modal = page.locator('.system-modal-container');
  await modal.getByRole('button').last().click();
  await page.locator('aside').getByText('Lista salva', { exact: true }).first().click();
  const rows = page.locator('tr[data-missing]');
  await expect(rows).toHaveCount(2);

  for (const version of ['empty', 'swapped']) {
    await page.evaluate(value => { (window as unknown as { __version: string }).__version = value; }, version);
    await page.getByRole('button', { name: 'Sincronizar' }).click();
    await expect(modal).toContainText('A lista online mudou por completo. Substituir as músicas que faltam?');
    await modal.getByRole('button', { name: 'Cancelar' }).click();
    await expect(rows).toHaveCount(2);
  }
  await page.getByRole('button', { name: 'Sincronizar' }).click();
  await modal.locator('.system-modal-btn.primary').click();
  await expect(modal).toContainText('1 música nova.');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Nova 1');
});

test('late suggestions never cover the results, and come back only with typing', async ({ page }) => {
  await page.addInitScript(ELECTRON_API_SCRIPT);
  await page.addInitScript(() => {
    const w = window as unknown as { __source: Record<string, () => Promise<unknown>>; suggested: number };
    w.suggested = 0;
    w.__source.suggest = () => new Promise(resolve => setTimeout(() => {
      w.suggested += 1;
      resolve({ suggestions: ['palpite atrasado'], artists: [] });
    }, 1500));
  });
  await page.goto('/');
  await page.getByRole('button', { name: /buscar/i }).first().click();
  await page.getByRole('button', { name: 'Fonte de teste', exact: true }).click();
  const input = page.getByPlaceholder('Pesquisar ou colar um endereço');
  const box = page.getByText('palpite atrasado', { exact: true });
  const answered = (n: number) => expect.poll(() => page.evaluate(() => (window as unknown as { suggested: number }).suggested)).toBe(n);

  // Enter while the answer is still on its way.
  await input.fill('rock');
  await page.waitForTimeout(600);
  await input.press('Enter');
  await answered(1);
  await expect(box).toHaveCount(0);

  // Typing opens it again; choosing closes it, also after the focus returns.
  await input.fill('rock n');
  await expect(box).toBeVisible();
  await box.click();
  await expect(input).toHaveValue('palpite atrasado');
  await input.blur();
  await input.focus();
  await page.waitForTimeout(2200);
  await expect(box).toHaveCount(0);
});

test('without artist pages an artist is searched by name, and cards work from the keyboard', async ({ page }) => {
  await noPlugin(page);
  await page.addInitScript(ELECTRON_API_SCRIPT);
  await page.addInitScript(() => {
    const w = window as unknown as { __source: Record<string, (args: { query: string }) => Promise<unknown>>; asked: string[] };
    w.asked = [];
    w.__source.search = async ({ query }) => {
      w.asked.push(query);
      return {
        songs: [], artists: [{ name: 'Artista Sem Página', artistId: 'x', thumbnails: [] }],
        albums: [{ name: 'Disco', albumId: 'd', artist: { name: 'Alguém' }, thumbnails: [] }], playlists: [], failed: [],
      };
    };
    w.__source.link = async () => ({ link: { kind: 'artist', id: 'x' } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: /configurações/i }).locator('visible=true').first().click();
  await page.getByRole('tab', { name: 'Plugins' }).click();
  await page.getByTestId('plugin-file').setInputFiles(file(pluginPackage({ capabilities: ['search', 'link'] })));
  await page.getByRole('dialog').getByRole('button', { name: 'Instalar' }).click();
  await page.getByRole('button', { name: /buscar/i }).first().click();
  await page.getByRole('main').getByRole('button', { name: 'Fonte de teste', exact: true }).click();
  const input = page.getByPlaceholder('Pesquisar ou colar um endereço');
  await input.fill('teste');
  await input.press('Enter');

  await expect(page.getByRole('main').getByRole('button', { name: /Disco/ })).toHaveAttribute('tabindex', '0');
  await page.getByRole('main').getByRole('button', { name: /Artista Sem Página/ }).first().focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => (window as unknown as { asked: string[] }).asked.at(-1))).toBe('Artista Sem Página');

  await input.fill('https://example.com/artista');
  await input.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Este endereço não é reconhecido pelo plugin.');
});
