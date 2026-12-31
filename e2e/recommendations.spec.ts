import { test, expect, type Page } from '@playwright/test';
import { ANDROID_UA, installPlugin, nativeState } from './fixtures/android-plugin-mock';
import { ELECTRON_API_SCRIPT, MOCK_LIBRARY_PATH, MOCK_TRACKS } from './fixtures/electron-mock';

const autoplay = (page: Page) => page.getByRole('switch', { name: 'Tocar sugestões ao fim da fila' });

async function openPlaybackSettings(page: Page) {
  await page.locator('main').getByRole('button', { name: 'Abrir configurações da biblioteca' }).click();
  await page.getByRole('tab', { name: 'Reprodução' }).click();
}

const recent = (page: Page) => page.getByRole('region', { name: 'Tocadas recentemente' });
const discovery = (page: Page) => page.getByRole('region', { name: 'Para descobrir' });
const player = (page: Page) => page.getByRole('region', { name: 'Reprodutor de áudio' });

async function seed(page: Page, android = false, count = 15) {
  const folder = android ? 'Importado' : MOCK_LIBRARY_PATH;
  const now = Date.now();
  const tracks = Array.from({ length: count }, (_, index) => {
    const fileName = `faixa-${index + 1}.mp3`;
    const filePath = `${folder}/${fileName}`;
    return {
      ...MOCK_TRACKS[0], id: filePath, filePath, fileName, title: `Faixa ${index + 1}`,
      artist: `Artista ${index % 3 + 1}`, album: `Álbum ${index + 1}`, playCount: index < 12 ? 12 - index : 0,
      lastPlayed: index < 12 ? now - index * 1000 : 0, lastModified: now - 100000,
    };
  });
  if (android) {
    await installPlugin(page);
  } else {
    await page.addInitScript(ELECTRON_API_SCRIPT + `
      Math.random = () => 0;
      // Keep the SQLite bytes intact across reloads without expanding them into a JSON array.
      window.electronAPI.saveDatabase = async bytes => {
        const cache = await caches.open('mock-library');
        await cache.put('/library.sqlite', new Response(bytes));
        return true;
      };
      window.electronAPI.loadDatabase = async () => {
        const cache = await caches.open('mock-library');
        const entry = await cache.match('/library.sqlite');
        return entry ? entry.arrayBuffer() : null;
      };
      window.electronAPI.readDirectory = async () => ${JSON.stringify(tracks)};
      window.__source.search = async ({ query }) => {
        (window.queries ??= []).push(query);
        return {
          songs: [{ videoId: 'abcdefghijk', name: 'Nova música', artist: { name: query }, thumbnails: [] }],
          playlists: [{ playlistId: 'suggested', name: 'Seleção da semana', artist: { name: 'Equipe' } }],
        };
      };
      window.__source.collection = async ({ id }) => ({
        type: 'PLAYLIST', playlistId: id, name: 'Seleção da semana', artist: { artistId: null, name: 'Equipe' },
        thumbnails: [], year: null, skipped: 0, truncated: false,
        tracks: [{ videoId: 'abcdefghijk', name: 'Nova música', artist: { name: 'Artista 1' }, thumbnails: [] }],
      });
      window.electronAPI.downloadSong = async request => {
        window.downloadRequest = request;
        return { status: 'success' };
      };
      window.player = new Audio();
      window.Audio = function () { return window.player; };
      window.player.play = async () => window.player.dispatchEvent(new Event('play'));
    `);
  }
  await page.goto('/');
  await expect(page.getByText('Sua biblioteca está vazia')).toBeVisible();
  await page.evaluate(async ({ tracks, folder, modulePath }) => {
    const library: typeof import('../src/utils/libraryEngine') = await import(modulePath);
    if (!await library.saveLibraryToCache(tracks, [folder])) throw new Error('Falha ao salvar a biblioteca');
    await library.savePlaylistsToCache([{ id: 'recent', name: 'Viagem', trackIds: [tracks[0].id] }]);
  }, { tracks, folder, modulePath: '/src/utils/libraryEngine.ts' });
  await page.reload();
  await expect(recent(page)).toBeVisible();
}

async function finishTrack(page: Page) {
  await page.evaluate(() => {
    const audio = (window as unknown as { player: HTMLAudioElement }).player;
    audio.dispatchEvent(new Event('pause'));
    audio.dispatchEvent(new Event('ended'));
  });
}

test('atalhos e Tocar tudo usam a ordem da seção na fila', async ({ page }) => {
  await seed(page);
  await expect(page.getByRole('button', { name: 'Abrir playlist Viagem' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Tocar Faixa 1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Tocar tudo em Tocadas recentemente' }).click();
  await expect(player(page).getByText('Faixa 1', { exact: true })).toBeVisible();
  await page.locator('main').getByTitle('Fila de reprodução', { exact: true }).click();
  await expect(page.locator('main tbody tr').last()).toContainText('Faixa 12');
  await expect(page.locator('main').getByText('Faixa 13', { exact: true })).toHaveCount(0);
});

test('descoberta no computador usa o download na pasta da biblioteca', async ({ page }) => {
  await seed(page);
  await expect(discovery(page)).toBeVisible();
  await expect(discovery(page).getByRole('button', { name: 'Baixar Nova música' })).toHaveCount(1);
  await discovery(page).getByRole('button', { name: 'Baixar Nova música' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { downloadRequest: unknown }).downloadRequest))
    .toMatchObject({ id: 'abcdefghijk', title: 'Nova música', downloadDir: MOCK_LIBRARY_PATH });
  expect(await page.evaluate(() => (window as unknown as { queries: string[] }).queries))
    .toEqual(['Artista 1', 'Playlist Hits']);
});

test('uma importação sem histórico pede playlists uma vez, mesmo sem artista conhecido', async ({ page }) => {
  await page.addInitScript(ELECTRON_API_SCRIPT + `
    window.queries = [];
    window.__source.search = async ({ query }) => {
      window.queries.push(query);
      return { playlists: [{ name: 'Hits da semana', playlistId: 'hits' }] };
    };
  `);
  await page.goto('/');
  await page.getByRole('button', { name: 'Adicionar pasta de música' }).click();
  await expect(page.getByRole('region', { name: 'Playlists recomendadas para você' })).toContainText('Hits da semana');
  expect(await page.evaluate(() => (window as unknown as { queries: string[] }).queries))
    .toEqual(['Playlist Hits']);
});

test('o Início abre a playlist recomendada e pede confirmação antes de baixar', async ({ page }) => {
  await seed(page);
  const shelf = page.getByRole('region', { name: 'Playlists recomendadas para você' });
  await expect(shelf).toBeVisible();
  await expect(page.getByRole('region', { name: 'Mixtapes criadas para você' })).toBeVisible();
  await page.locator('main').getByRole('button', { name: 'Álbuns', exact: true }).click();
  await page.locator('main').getByRole('button', { name: 'Tudo', exact: true }).click();
  await expect(shelf).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { queries: string[] }).queries))
    .toEqual(['Artista 1', 'Playlist Hits']);
  await discovery(page).getByRole('button', { name: 'Baixar e ouvir Nova música' }).click();
  await page.getByRole('button', { name: 'Cancelar' }).click();
  expect(await page.evaluate(() => 'downloadRequest' in window)).toBe(false);
  await shelf.getByRole('button', { name: /Seleção da semana/ }).click();
  await expect(page.getByRole('heading', { name: 'Seleção da semana' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Baixar Playlist Completa' })).toBeEnabled();
});

test('o autoplay evita a faixa que o usuário acabou de pular', async ({ page }) => {
  await seed(page);
  await recent(page).getByRole('button', { name: 'Tocar Faixa 3 de Artista 3' }).click();
  await expect(player(page).getByText('Faixa 3', { exact: true })).toBeVisible();
  await recent(page).getByRole('button', { name: 'Tocar Faixa 12 de Artista 3' }).click();
  await expect(player(page).getByText('Faixa 12', { exact: true })).toBeVisible();
  await finishTrack(page);
  await expect(player(page).getByText('Faixa 1', { exact: true })).toBeVisible();
});

test('autoplay só continua ao terminar a última faixa e respeita a preferência após recarregar', async ({ page }) => {
  await seed(page);
  const last = () => recent(page).getByRole('button', { name: 'Tocar Faixa 12 de Artista 3' }).click();
  await last();
  await expect(player(page).getByText('Faixa 12')).toBeVisible();
  await player(page).getByRole('button', { name: 'Próxima faixa' }).click();
  await expect(player(page).getByText('Faixa 12')).toBeVisible();
  await finishTrack(page);
  await expect(player(page).getByText('Faixa 3', { exact: true })).toBeVisible();
  await expect(autoplay(page)).toHaveCount(0);
  await openPlaybackSettings(page);
  await autoplay(page).click();
  await expect(autoplay(page)).toHaveAttribute('aria-checked', 'false');
  await expect.poll(() => page.evaluate(async modulePath => {
    const library: typeof import('../src/utils/libraryEngine') = await import(modulePath);
    return library.getAppSetting('player.autoplay', true);
  }, '/src/utils/libraryEngine.ts')).toBe(false);
  await page.reload();
  await expect(recent(page)).toBeVisible();
  await openPlaybackSettings(page);
  await expect(autoplay(page)).toHaveAttribute('aria-checked', 'false');
  await page.getByRole('button', { name: 'Voltar para o início' }).click();
  await last();
  await expect(player(page).getByText('Faixa 12')).toBeVisible();
  await finishTrack(page);
  await expect(player(page).getByRole('button', { name: 'Tocar', exact: true })).toBeVisible();
  await expect(player(page).getByText('Faixa 12')).toBeVisible();
});

test('biblioteca com 5 mil faixas mantém a página limitada e a grade aproveita a tela larga', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await seed(page, false, 5000);
  await expect(recent(page).getByRole('button')).toHaveCount(12);
  await expect(recent(page).getByRole('button').last()).toBeInViewport();
  await page.locator('main').getByRole('button', { name: 'Artistas', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Todos os Artistas' })).toBeVisible();
  await page.locator('main').getByRole('button', { name: 'Álbuns', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Todos os Álbuns' })).toBeVisible();
  await expect(page.locator('main').getByTitle(/^Tocar álbum/)).toHaveCount(60);
  await page.getByRole('button', { name: 'Mostrar mais' }).click();
  await expect(page.locator('main').getByTitle(/^Tocar álbum/)).toHaveCount(120);
});

test.describe('Android', () => {
  test.use({ userAgent: ANDROID_UA, isMobile: true, hasTouch: true, viewport: { width: 360, height: 740 } });

  test('carrossel responde ao teclado e à roda, com alvos de toque de 44 px', async ({ page }) => {
    await seed(page, true);
    const row = recent(page);
    const offset = () => row.evaluate(element => element.scrollLeft);
    await row.focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(offset).toBeGreaterThan(0);
    const before = await offset();
    await row.hover();
    await page.mouse.wheel(0, 180);
    await expect.poll(offset).toBeGreaterThan(before);
    await openPlaybackSettings(page);
    for (const [width, height] of [[360, 740], [412, 915], [800, 360], [768, 1024], [1024, 768]]) {
      await page.setViewportSize({ width, height });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const box = (await autoplay(page).boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
  });

  test('consulta só artistas, limita o dia, reutiliza o cache e baixa pelo serviço nativo', async ({ page }) => {
    await seed(page, true);
    const searches = async () => (await nativeState(page)).calls.filter(([method]) => method === 'search');
    await expect(discovery(page)).toBeVisible();
    expect(await searches()).toEqual([['search', { query: 'Artista 1' }], ['search', { query: 'Artista 2' }]]);
    await page.reload();
    await expect(discovery(page)).toBeVisible();
    expect(await searches()).toHaveLength(2);
    const refresh = page.getByRole('button', { name: 'Atualizar sugestões para descobrir' });
    await refresh.click();
    await expect.poll(searches).toHaveLength(3);
    expect((await searches())[2]).toEqual(['search', { query: 'Artista 3' }]);
    await refresh.click();
    await expect(refresh).toBeEnabled();
    expect(await searches()).toHaveLength(3);
    await discovery(page).getByRole('button', { name: 'Baixar Primeira Canção' }).click();
    await expect.poll(async () => (await nativeState(page)).acknowledged).toContain('video000001');
    await expect(discovery(page).getByText('Primeira Canção')).toHaveCount(0);
  });

  test('sem internet ou com falha de busca, as sugestões locais continuam disponíveis', async ({ page, context }) => {
    await seed(page, true);
    await expect(discovery(page)).toBeVisible();
    await context.setOffline(true);
    await expect(discovery(page)).toHaveCount(0);
    await expect(recent(page)).toBeVisible();
    await context.setOffline(false);
    await expect(discovery(page)).toBeVisible();
    await page.evaluate(() => {
      (window as unknown as { __native: { searchFail: { code: string } } }).__native.searchFail = { code: 'OFFLINE' };
    });
    await page.getByRole('button', { name: 'Atualizar sugestões para descobrir' }).click();
    await expect(discovery(page)).toHaveCount(0);
    await expect(recent(page)).toBeVisible();
  });
});
