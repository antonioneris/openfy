import { test, expect } from './fixtures/base';
import { MOCK_ONLINE_PLAYLIST } from './fixtures/electron-mock';

const ADDRESS = 'https://example.com/playlist/' + MOCK_ONLINE_PLAYLIST.id;

async function paste(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: /buscar/i }).first().click();
  await page.getByRole('button', { name: 'Fonte de teste', exact: true }).click();
  const input = page.getByPlaceholder('Pesquisar ou colar um endereço');
  await input.fill(ADDRESS);
  return input;
}

async function expectPlaylist(page: import('@playwright/test').Page) {
  await expect(page.getByRole('heading', { name: MOCK_ONLINE_PLAYLIST.name, level: 1 })).toBeVisible();
  for (const track of MOCK_ONLINE_PLAYLIST.tracks) await expect(page.getByText(track.name, { exact: true })).toBeVisible();
}

test('a pasted address is detected while typing and opens the list', async ({ page }) => {
  await paste(page);
  await expect(page.getByText('Playlist Detectada')).toBeVisible();
  await page.getByText(MOCK_ONLINE_PLAYLIST.name).click();
  await expectPlaylist(page);
});

test('Enter on a pasted address opens the list', async ({ page }) => {
  const input = await paste(page);
  await input.press('Enter');
  await expectPlaylist(page);
});

test('an address the plugin does not know is explained', async ({ page }) => {
  const input = await paste(page);
  await input.fill('https://example.com/nada');
  await input.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Este endereço não é reconhecido pelo plugin.');
});
