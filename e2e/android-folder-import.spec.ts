import fs from 'fs';
import path from 'path';
import { test, expect, type Page } from '@playwright/test';
import { ANDROID_UA, installPlugin, nativeState, type NativeWindow, type PickedFile } from './fixtures/android-plugin-mock';

test.use({ userAgent: ANDROID_UA, isMobile: true, hasTouch: true, viewport: { width: 360, height: 800 } });

const shot = (page: Page, name: string) => (process.env.OPENFY_SHOTS
  ? page.screenshot({ path: path.join(process.env.OPENFY_SHOTS, `${name}.png`) })
  : undefined);

const audio = (name: string) => fs.readFileSync(path.join(process.cwd(), 'e2e', 'fixtures', 'test-library', name));
const lyrics = (line: string) => Buffer.from(`[00:00.10]${line}`);

/** The same file name in two subfolders, each with its own lyrics, and one unreadable file. */
const FOLDER: PickedFile[] = [
  { name: 'faixa.mp3', folder: 'Disco A', body: audio('test-song-1.mp3') },
  { name: 'faixa.lrc', folder: 'Disco A', body: lyrics('letra do disco A') },
  { name: 'faixa.mp3', folder: 'Disco B', body: audio('test-song-2.mp3') },
  { name: 'faixa.lrc', folder: 'Disco B', body: lyrics('letra do disco B') },
  { name: 'quebrada.mp3', body: audio('test-song-1.mp3'), broken: true },
  { name: 'solta.mp3', body: audio('test-song-1.mp3') },
];

const nav = (page: Page, name: string) =>
  page.locator('.mobile-bottom-nav').getByRole('button', { name }).click();
const native = <T>(page: Page, change: T) => page.evaluate(
  value => { Object.assign((window as unknown as NativeWindow).__native, value); }, change,
);
const importButton = (page: Page) => page.getByRole('button', { name: 'Importar pasta', exact: true });
const methods = async (page: Page) => (await nativeState(page)).calls.map(([method]) => method);

async function library(page: Page, term: string) {
  await nav(page, 'Buscar');
  await page.getByRole('main').getByRole('button', { name: 'Biblioteca', exact: true }).click();
  await page.getByPlaceholder('O que você quer ouvir na sua biblioteca?').fill(term);
}

test.beforeEach(async ({ page }) => {
  await installPlugin(page, { folder: FOLDER });
  await page.goto('/');
});

test('a folder is imported with subfolders and lyrics, and a bad file does not stop the rest', async ({ page }) => {
  await expect(page.getByRole('button', { name: 'Escolher músicas' })).toBeVisible();
  await shot(page, '9-importar-vazio');
  await native(page, { holdRead: true });
  await importButton(page).click();
  await expect(page.getByText('0 de 4', { exact: false }).locator('visible=true').first()).toBeVisible();
  await shot(page, '10-importando');
  await page.evaluate(() => (window as unknown as NativeWindow).__native.releaseRead());

  await expect(page.getByText('Não foi possível importar: quebrada.mp3.')).toBeVisible();
  await page.getByRole('button', { name: 'OK' }).click();
  expect(await methods(page)).toContain('releaseFolder');

  await page.reload();
  await library(page, 'faixa');
  await expect(page.locator('tbody tr')).toHaveCount(2);
  await library(page, 'solta');
  await expect(page.locator('tbody tr')).toHaveCount(1);

  await library(page, 'faixa');
  for (const [index, disc] of ['A', 'B'].entries()) {
    await page.locator('tbody tr').nth(index).click();
    await page.getByLabel('Abrir player').getByText('faixa').click();
    await page.getByLabel('Mostrar letras da música').click();
    await expect(page.getByRole('dialog').getByText(`letra do disco ${disc}`)).toBeVisible();
    await page.getByLabel('Fechar letra').click();
    await page.getByLabel('Fechar player').click();
    await library(page, 'faixa');
  }
});

test('importing the same folder again adds nothing', async ({ page }) => {
  await importButton(page).click();
  await page.getByRole('button', { name: 'OK' }).click();
  await page.getByRole('button', { name: /configurações/i }).locator('visible=true').first().click();
  await page.locator('main').getByRole('button', { name: 'Trocar pasta' }).click();
  await page.getByRole('button', { name: 'Confirmar' }).click();
  await page.getByRole('button', { name: 'OK' }).click();
  await library(page, 'a');
  await expect(page.locator('tbody tr')).toHaveCount(3);
});

test('closing the folder picker leaves the app as it was', async ({ page }) => {
  await native(page, { cancelPicker: true });
  await importButton(page).click();
  await expect.poll(() => methods(page)).toContain('releaseFolder');
  await expect(importButton(page)).toBeVisible();
  expect(await methods(page)).not.toContain('readPickedFile');
});

test('an import can be cancelled from any screen', async ({ page }) => {
  await native(page, { holdRead: true });
  await importButton(page).click();
  await expect.poll(() => methods(page)).toContain('readPickedFile');
  await nav(page, 'Buscar');
  await expect(page.getByText(/Importando/)).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await page.evaluate(() => (window as unknown as NativeWindow).__native.releaseRead());
  await expect.poll(() => methods(page)).toContain('releaseFolder');
  expect((await methods(page)).filter(method => method === 'readPickedFile')).toHaveLength(2); // the song and its lyrics
  await library(page, 'faixa');
  await expect(page.locator('tbody tr')).toHaveCount(0);
});
