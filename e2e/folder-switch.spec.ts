import fs from 'fs';
import path from 'path';
import { test, expect, type Page } from '@playwright/test';
import { ELECTRON_API_SCRIPT } from './fixtures/electron-mock';
import { ANDROID_UA, installPlugin, nativeState } from './fixtures/android-plugin-mock';

// Regression (v1.3.0): choosing another folder merged it with the old one, so
// songs showed twice and the ones from a deleted folder gave an error.

type Disk = Record<string, string[]>;
type DesktopWindow = Window & { disk: Disk; pick: string; downloads: { downloadDir: string }[] };

const OLD = '/Users/teste/Antiga';
const NEW = '/Users/teste/Nova';

async function openDesktop(page: Page, disk: Disk) {
  await page.addInitScript(ELECTRON_API_SCRIPT);
  await page.addInitScript(initial => {
    const saved = sessionStorage.getItem('disk');
    const w = window as unknown as DesktopWindow;
    w.disk = saved ? JSON.parse(saved) : initial;
    w.downloads = [];
    const api = window.electronAPI!;
    api.selectFolder = async () => w.pick;
    api.readDirectory = async folder => {
      if (!w.disk[folder]) throw new Error('FOLDER_NOT_FOUND:' + folder);
      return w.disk[folder].map(name => ({ filePath: `${folder}/${name}`, fileName: name, lastModified: 1, hasLrc: false }));
    };
    api.readFile = async file => {
      const at = file.lastIndexOf('/');
      if (!w.disk[file.slice(0, at)]?.includes(file.slice(at + 1))) throw new Error('ENOENT: no such file or directory');
      return new ArrayBuffer(64);
    };
    api.downloadSong = (async (request: { downloadDir: string }) => {
      w.downloads.push(request);
      return { status: 'success' };
    }) as unknown as typeof api.downloadSong;
  }, disk);
  await page.goto('/');
}

const pick = (page: Page, folder: string) => page.evaluate(value => { (window as unknown as DesktopWindow).pick = value; }, folder);
const setDisk = (page: Page, disk: Disk) => page.evaluate(value => {
  (window as unknown as DesktopWindow).disk = value;
  sessionStorage.setItem('disk', JSON.stringify(value));
}, disk);
const settings = (page: Page) => page.getByRole('button', { name: /configurações/i }).locator('visible=true').first().click();
const button = (page: Page, name: string) => page.locator('main').getByRole('button', { name, exact: true });

const saved = (page: Page) => page.evaluate(async modulePath => {
  const library: typeof import('../src/utils/libraryEngine') = await import(modulePath);
  const [tracks, folders, playlists] = await Promise.all([
    library.loadCachedLibrary(), library.loadCachedFolders(), library.loadCachedPlaylists(),
  ]);
  return {
    folders, tracks: tracks.map(track => track.id).sort(),
    liked: tracks.filter(track => track.isFavorite).map(track => track.id),
    playlist: playlists[0]?.trackIds,
  };
}, '/src/utils/libraryEngine.ts');

async function addOldFolder(page: Page) {
  await pick(page, OLD);
  await page.getByRole('button', { name: 'Adicionar pasta de música' }).click();
  await expect.poll(async () => (await saved(page)).tracks.length).toBe(2);
  await page.evaluate(async ({ modulePath, old }) => {
    const library: typeof import('../src/utils/libraryEngine') = await import(modulePath);
    const tracks = (await library.loadCachedLibrary());
    await library.saveLibraryAndPlaylists(tracks.map(track => ({ ...track, isFavorite: track.fileName === 'comum.mp3' })), [old],
      [{ id: 'p', name: 'Viagem', trackIds: tracks.map(track => track.id) }], false);
  }, { modulePath: '/src/utils/libraryEngine.ts', old: OLD });
}

test('trocar a pasta deixa só as músicas da nova, sem perder curtidas e playlists', async ({ page }) => {
  await openDesktop(page, { [OLD]: ['comum.mp3', 'so-antiga.mp3'], [NEW]: ['comum.mp3', 'so-nova.mp3'] });
  await addOldFolder(page);
  // The old folder is deleted from the disk before the change.
  await setDisk(page, { [NEW]: ['comum.mp3', 'so-nova.mp3'] });
  await page.reload();
  await expect(page.getByText('Pasta de músicas não encontrada')).toBeVisible();
  expect((await saved(page)).tracks).toHaveLength(2);

  await settings(page);
  await expect(page.getByText('Pasta não encontrada')).toBeVisible();
  await pick(page, NEW);
  await button(page, 'Trocar pasta').click();
  await page.getByRole('button', { name: 'Confirmar' }).click();
  const expected = {
    folders: [NEW], tracks: [`${NEW}/comum.mp3`, `${NEW}/so-nova.mp3`],
    liked: [`${NEW}/comum.mp3`], playlist: [`${NEW}/comum.mp3`],
  };
  await expect.poll(() => saved(page)).toEqual(expected);
  await expect(page.getByText('Pasta não encontrada')).toHaveCount(0);

  await page.reload();
  await expect(page.getByText('so-nova').first()).toBeVisible();
  await expect(page.getByText('so-antiga')).toHaveCount(0);
  expect(await saved(page)).toEqual(expected);
});

test('conserta a biblioteca que a 1.3.0 misturou', async ({ page }) => {
  await openDesktop(page, { [OLD]: ['comum.mp3', 'so-antiga.mp3'], [NEW]: ['comum.mp3', 'so-nova.mp3'] });
  await addOldFolder(page);
  await page.reload();
  await settings(page);
  await pick(page, NEW);
  await button(page, 'Adicionar outra pasta').click();
  await expect.poll(async () => (await saved(page)).tracks.length).toBe(4);
  await setDisk(page, { [NEW]: ['comum.mp3', 'so-nova.mp3'] });
  await page.reload();
  await settings(page);
  await pick(page, NEW);
  await button(page, 'Trocar pasta').click();
  await page.getByRole('button', { name: 'Confirmar' }).click();
  await expect.poll(() => saved(page)).toEqual({
    folders: [NEW], tracks: [`${NEW}/comum.mp3`, `${NEW}/so-nova.mp3`],
    liked: [`${NEW}/comum.mp3`], playlist: [`${NEW}/comum.mp3`],
  });
});

test('cancelar a troca, ou escolher por engano uma pasta vazia, não muda nada', async ({ page }) => {
  await openDesktop(page, { [OLD]: ['comum.mp3', 'so-antiga.mp3'], [NEW]: [] });
  await addOldFolder(page);
  await page.reload();
  const before = await saved(page);
  await settings(page);
  await button(page, 'Trocar pasta').click();
  await page.locator('.system-modal-overlay').getByRole('button', { name: 'Cancelar', exact: true }).click();
  await pick(page, NEW);
  await button(page, 'Trocar pasta').click();
  await page.getByRole('button', { name: 'Confirmar' }).click();
  await expect(page.getByText('Pasta sem músicas')).toBeVisible();
  await page.locator('.system-modal-overlay').getByRole('button', { name: 'Cancelar', exact: true }).click();
  expect(await saved(page)).toEqual(before);
});

test('adicionar outra pasta soma, e oferece tirar a que não existe mais', async ({ page }) => {
  await openDesktop(page, { [OLD]: ['comum.mp3', 'so-antiga.mp3'], [NEW]: ['so-nova.mp3'] });
  await addOldFolder(page);
  await page.reload();
  await settings(page);
  await pick(page, NEW);
  await button(page, 'Adicionar outra pasta').click();
  await expect.poll(async () => (await saved(page)).folders).toEqual([OLD, NEW]);
  expect((await saved(page)).tracks).toHaveLength(3);

  await setDisk(page, { [NEW]: ['so-nova.mp3'] });
  await page.reload();
  await expect(page.getByText('Pasta de músicas não encontrada')).toBeVisible();
  await settings(page);
  await pick(page, NEW);
  await button(page, 'Adicionar outra pasta').click();
  await page.getByRole('button', { name: 'Confirmar' }).click();
  await expect.poll(() => saved(page)).toMatchObject({ folders: [NEW], tracks: [`${NEW}/so-nova.mp3`] });
});

test('remover a pasta tira também as músicas dela', async ({ page }) => {
  await openDesktop(page, { [OLD]: ['comum.mp3', 'so-antiga.mp3'] });
  await addOldFolder(page);
  await page.reload();
  await settings(page);
  await page.getByRole('button', { name: `Remover pasta ${OLD}` }).click();
  await page.getByRole('button', { name: 'Confirmar' }).click();
  await expect.poll(() => saved(page)).toEqual({ folders: [], tracks: [], liked: [], playlist: [] });
});

test('os downloads vão para a pasta nova', async ({ page }) => {
  await openDesktop(page, { [OLD]: ['comum.mp3', 'so-antiga.mp3'], [NEW]: ['comum.mp3'] });
  await addOldFolder(page);
  await page.reload();
  await settings(page);
  await pick(page, NEW);
  await button(page, 'Trocar pasta').click();
  await page.getByRole('button', { name: 'Confirmar' }).click();
  await expect.poll(async () => (await saved(page)).folders).toEqual([NEW]);
  await page.getByRole('button', { name: /buscar/i }).first().click();
  await page.getByRole('button', { name: 'Fonte de teste', exact: true }).click();
  await page.getByPlaceholder(/pesquisar ou colar um endereço/i).fill('teste');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Músicas', exact: true }).click();
  await page.getByTitle(/^Baixar/).first().click();
  await expect.poll(() => page.evaluate(() => (window as unknown as DesktopWindow).downloads.map(item => item.downloadDir))).toEqual([NEW]);
});

test.describe('Android', () => {
  test.use({ userAgent: ANDROID_UA, isMobile: true, hasTouch: true, viewport: { width: 360, height: 800 } });
  const audio = (name: string) => fs.readFileSync(path.join(process.cwd(), 'e2e', 'fixtures', 'test-library', name));

  test('trocar a pasta tira as músicas que não estão na nova', async ({ page }) => {
    await installPlugin(page, { folder: [{ name: 'fica.mp3', body: audio('test-song-1.mp3') }, { name: 'nova.mp3', body: audio('test-song-2.mp3') }] });
    await page.goto('/');
    await expect(page.getByText('Sua biblioteca está vazia')).toBeVisible();
    await page.getByRole('button', { name: 'Importar pasta', exact: true }).click();
    await expect.poll(async () => (await saved(page)).tracks).toEqual(['Importado/fica.mp3', 'Importado/nova.mp3']);
    // A song of a previous folder and a download whose file was deleted with it.
    await page.evaluate(async modulePath => {
      const library: typeof import('../src/utils/libraryEngine') = await import(modulePath);
      const tracks = await library.loadCachedLibrary();
      const old = { ...tracks[0], id: 'Importado/antiga.mp3', filePath: 'Importado/antiga.mp3', fileName: 'antiga.mp3', title: 'antiga' };
      const lost = { ...old, id: 'Baixadas/x.m4a', filePath: 'Baixadas/x.m4a', title: 'perdida', videoId: 'video000009', audioFile: 'video000009.m4a' };
      await library.saveLibraryToCache([...tracks, old, lost], ['Importado', 'Baixadas']);
    }, '/src/utils/libraryEngine.ts');
    await page.reload();
    await settings(page);
    await expect(button(page, 'Importar pasta')).toHaveCount(0);
    await button(page, 'Trocar pasta').click();
    await page.getByRole('button', { name: 'Confirmar' }).click();
    await expect.poll(() => saved(page)).toMatchObject({ folders: ['Importado'], tracks: ['Importado/fica.mp3', 'Importado/nova.mp3'] });
    expect((await nativeState(page)).calls.map(([method]) => method)).toContain('releaseFolder');
  });
});
