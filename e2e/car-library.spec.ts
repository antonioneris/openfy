import { test, expect, type Page } from '@playwright/test';
import { ANDROID_UA, installPlugin, nativeState, SONGS, type NativeWindow } from './fixtures/android-plugin-mock';
import { ELECTRON_API_SCRIPT } from './fixtures/electron-mock';
import type { Track } from '../src/shared/types';

const COVER = 'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==';
const songs: Track[] = ['Uma', 'Duas'].map(title => {
  const fileName = title + '.mp3';
  const id = 'Importado/' + fileName;
  return {
    id, filePath: id, fileName, title, artist: 'Grupo', album: 'Disco', duration: 4, coverArt: COVER,
    audioFile: fileName, lastModified: 1, hasLrcFile: false, lrcContent: title === 'Uma' ? '[00:01.00] Verso' : 'Sem tempos', isFavorite: true, playCount: 3, lastPlayed: 10,
  };
});
const bar = (page: Page) => page.getByRole('region', { name: 'Reprodutor de áudio' });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const car = async (page: Page) => (await nativeState(page)).carLibrary;
const saves = async (page: Page) => (await nativeState(page)).calls.filter(([name]) => name === 'saveCarLibrary').length;
const favorites = async (page: Page) => (await car(page))?.tracks.map(track => track.favorite);
const changes = async (page: Page) => (await nativeState(page)).libraryChanges;
const like = (entryId: string, trackId: string, favorite: boolean) =>
  ({ entryId, type: 'favorite' as const, trackId, favorite, at: Date.now() });
const change = (page: Page, value: ReturnType<typeof like>) =>
  page.evaluate(entry => (window as unknown as NativeWindow).__native.carChange(entry), value);

async function seed(page: Page) {
  await page.goto('/');
  await expect(page.getByText('Sua biblioteca está vazia')).toBeVisible();
  await page.evaluate(async ({ tracks, modulePath }) => {
    const library: typeof import('../src/utils/libraryEngine') = await import(modulePath);
    const state = JSON.parse(localStorage.getItem('mock-native') ?? '{}');
    state.files = tracks.map(track => track.audioFile);
    localStorage.setItem('mock-native', JSON.stringify(state));
    if (!await library.saveLibraryToCache(tracks, ['Importado'])) throw new Error('Biblioteca não salva');
    await library.savePlaylistsToCache([{ id: 'list', name: 'Lista', trackIds: tracks.map(t => t.id) }]);
  }, { tracks: songs, modulePath: '/src/utils/libraryEngine.ts' });
  await page.reload();
  await expect(button(page, 'Favoritas')).toBeVisible();
}

const stored = (page: Page) => page.evaluate(async modulePath => {
  const library: typeof import('../src/utils/libraryEngine') = await import(modulePath);
  return { tracks: await library.loadCachedLibrary(), playlists: await library.loadCachedPlaylists() };
}, '/src/utils/libraryEngine.ts');

async function play(page: Page) {
  await button(page, 'Favoritas').click();
  await page.locator('main tbody tr').filter({ hasText: 'Uma' }).first().click();
  await expect(bar(page).getByLabel('Pausar')).toBeVisible();
}

const request = (index: number) => ({
  videoId: SONGS[index].videoId, title: SONGS[index].name, artist: SONGS[index].artist.name,
  album: '', coverUrl: '', duration: 4, allowWebm: true,
});
const collection = {
  collectionId: 'PLdocarro00000001', type: 'PLAYLIST', name: 'Do carro', artist: 'Grupo', coverUrl: '',
  videoIds: [SONGS[0].videoId, SONGS[1].videoId],
};

test.describe('Android Auto', () => {
  test.use({ userAgent: ANDROID_UA, isMobile: true, hasTouch: true, viewport: { width: 412, height: 915 } });
  test.beforeEach(async ({ page }) => {
    await installPlugin(page, { keepPlaying: true });
  });

  test('envia a biblioteca e a capa uma vez, e reenvia só quando muda', async ({ page }) => {
    await seed(page);
    await expect.poll(async () => (await car(page))?.tracks.length).toBe(2);
    const library = (await car(page))!;
    expect(library.playlists).toEqual([{ id: 'list', name: 'Lista', trackIds: songs.map(s => s.id) }]);
    expect(library.tracks[0].coverKey).toMatch(/^[0-9a-f]{40}$/);
    await expect.poll(async () => (await nativeState(page)).carCovers).toEqual([library.tracks[0].coverKey]);
    // Only synced lyrics go to the car.
    expect(library.tracks[1].lyricsKey).toBeUndefined();
    await expect.poll(async () => (await nativeState(page)).carLyrics)
      .toEqual({ [library.tracks[0].lyricsKey!]: '[00:01.00] Verso' });
    const before = await saves(page);
    await page.waitForTimeout(2500);
    expect(await saves(page)).toBe(before);
    await play(page);
    await bar(page).getByRole('button', { name: 'Remover dos favoritos' }).click();
    await expect.poll(() => favorites(page)).toEqual([false, true]);
    expect((await nativeState(page)).carCovers).toHaveLength(1);
  });

  test('aplica a curtida feita no carro com o app aberto', async ({ page }) => {
    await seed(page);
    await play(page);
    await change(page, like('1', songs[0].id, false));
    await expect(bar(page).getByRole('button', { name: 'Adicionar aos favoritos' })).toBeVisible();
    await expect.poll(() => changes(page)).toEqual([]);
    await expect.poll(() => favorites(page)).toEqual([false, true]);
    expect((await stored(page)).tracks[0].isFavorite).toBe(false);
  });

  test('não desfaz uma curtida nova quando a confirmação da antiga se perdeu', async ({ page }) => {
    await seed(page);
    await play(page);
    await page.evaluate(() => { (window as unknown as NativeWindow).__native.failAck = true; });
    await change(page, like('1', songs[0].id, false));
    await bar(page).getByRole('button', { name: 'Adicionar aos favoritos' }).click();
    await expect.poll(async () => (await stored(page)).tracks[0].isFavorite).toBe(true);
    expect(await changes(page)).toHaveLength(1);
    await page.reload();
    await expect.poll(() => changes(page)).toEqual([]);
    expect((await stored(page)).tracks[0].isFavorite).toBe(true);
    await expect.poll(() => favorites(page)).toEqual([true, true]);
  });

  test('salva o que foi baixado no carro com o app fechado, inclusive a curtida', async ({ page }) => {
    await seed(page);
    await page.evaluate(({ requests, collection, entry }) => {
      const native = (window as unknown as NativeWindow).__native;
      native.hold = true;
      native.carDownload(requests, collection);
      native.finishSilently();
      const state = JSON.parse(localStorage.getItem('mock-native')!);
      state.libraryChanges = [entry];
      localStorage.setItem('mock-native', JSON.stringify(state));
    }, { requests: [request(0), request(1)], collection, entry: like('1', 'Baixadas/[video000001].mp3', true) });
    await page.reload();
    await expect.poll(() => changes(page)).toEqual([]);
    const data = await stored(page);
    expect(data.tracks).toHaveLength(4);
    expect(data.tracks.find(t => t.videoId === 'video000001')?.isFavorite).toBe(true);
    expect(data.playlists.find(p => p.name === 'Do carro')?.trackIds).toHaveLength(2);
    await expect.poll(async () => (await car(page))?.tracks.length).toBe(4);
  });

  test('cria a playlist do que o carro baixa com o app aberto', async ({ page }) => {
    await seed(page);
    await expect.poll(async () => (await car(page))?.tracks.length).toBe(2);
    await page.evaluate(({ requests, collection }) => {
      (window as unknown as NativeWindow).__native.carDownload(requests, collection);
    }, { requests: [request(0), request(1)], collection });
    await expect.poll(async () => (await car(page))?.playlists.find(p => p.name === 'Do carro')?.trackIds.length).toBe(2);
    expect((await nativeState(page)).jobs).toEqual([]);
  });

  test('mostra a música que o carro ainda está baixando e troca pela da biblioteca', async ({ page }) => {
    await seed(page);
    await play(page);
    const items = (await nativeState(page)).player!.items;
    const pending = {
      itemId: 'carro', trackId: 'Baixadas/novo', videoId: 'video000009', audioFile: '',
      title: 'Chegando', artist: 'Do carro', album: '', duration: 4,
    };
    await page.evaluate(queue => (window as unknown as NativeWindow).__native.carQueue(queue, 0), [pending, ...items]);
    await expect(bar(page).getByText('Chegando')).toBeVisible();
    await expect(bar(page).getByText('Do carro')).toBeVisible();
    await expect(bar(page).getByRole('button', { name: /favoritos/ })).toBeHidden();
    await bar(page).getByLabel('Abrir player').click();
    await expect(page.getByRole('button', { name: /favoritos/ })).toHaveCount(0);
    await expect(button(page, 'Abrir opções da música atual')).toBeHidden();
    await button(page, 'Mostrar fila de reprodução').click();
    await page.getByRole('button', { name: /Remover Duas da fila/ }).click();
    await expect.poll(async () => (await nativeState(page)).player!.items.length).toBe(2);
    expect((await nativeState(page)).player!.items[0]).toEqual(pending);
    await page.evaluate(queue => (window as unknown as NativeWindow).__native.carQueue(queue, 0),
      [{ ...items[0], itemId: 'carro' }]);
    await expect(bar(page).getByRole('button', { name: /favoritos/ })).toBeVisible();
  });

  test('explica como ativar nas configurações, sem estourar a tela pequena', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await page.goto('/');
    await page.getByRole('button', { name: /configurações/i }).locator('visible=true').first().click();
    await page.getByRole('tab', { name: 'Integrações' }).click();
    const card = page.getByRole('region', { name: 'Android Auto' });
    await expect(card).toContainText('Fontes desconhecidas');
    await expect(card).toContainText('Personalizar tela de apps');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    if (process.env.OPENFY_SHOTS) await page.screenshot({ path: `${process.env.OPENFY_SHOTS}/android-auto.png` });
  });
});

for (const platform of ['Electron', 'navegador']) {
  test(platform + ' não usa a biblioteca do carro', async ({ page }) => {
    await installPlugin(page);
    if (platform === 'Electron') await page.addInitScript(ELECTRON_API_SCRIPT);
    await page.goto('/');
    await expect(page.getByText('Sua biblioteca está vazia')).toBeVisible();
    await page.waitForTimeout(2500);
    expect((await nativeState(page)).calls.filter(([method, args]) => /Car|LibraryChanges/.test(method)
      || args.eventName === 'libraryChanged')).toEqual([]);
    await page.getByRole('button', { name: /configurações/i }).locator('visible=true').first().click();
    await page.getByRole('tab', { name: 'Integrações' }).click();
    await expect(page.getByRole('heading', { name: 'Android Auto' })).toHaveCount(0);
  });
}
