import path from 'path';
import { test, expect, type Page } from '@playwright/test';
import {
  ANDROID_UA, COLLECTION_ALBUM, PLAYLIST, collectionPage, installPlugin, nativeState, type NativeWindow,
} from './fixtures/android-plugin-mock';

test.use({ userAgent: ANDROID_UA, isMobile: true, hasTouch: true, viewport: { width: 360, height: 800 } });

const shot = (page: Page, name: string) => (process.env.OPENFY_SHOTS
  ? page.screenshot({ path: path.join(process.env.OPENFY_SHOTS, `${name}.png`) })
  : undefined);

const BIG = { ...PLAYLIST, playlistId: 'PLlistagrande001', name: 'Lista Grande' };
const HUGE = { ...PLAYLIST, playlistId: 'PLlistaenorme001', name: 'Lista Enorme' };
const LINK = `Ouça minha playlist: https://music.youtube.com/playlist?list=${PLAYLIST.playlistId}&si=abc`;
const ORDER = ['Primeira Canção', 'Segunda Canção', 'Terceira Canção', 'Quarta Canção'];

const nav = (page: Page, name: string) =>
  page.locator('.mobile-bottom-nav').getByRole('button', { name }).click();
const native = <T>(page: Page, change: T) => page.evaluate(
  value => { Object.assign((window as unknown as NativeWindow).__native, value); }, change,
);
const release = (page: Page) => page.evaluate(() => (window as unknown as NativeWindow).__native.release());
const calls = async (page: Page, method: string) =>
  (await nativeState(page)).calls.filter(([name]) => name === method).map(([, options]) => options);

async function paste(page: Page, text: string) {
  await nav(page, 'Buscar');
  const input = page.getByPlaceholder('Pesquisar ou colar um endereço');
  if (!await input.isVisible()) await page.getByRole('button', { name: 'Fonte de teste', exact: true }).click();
  await input.fill(text);
  await input.press('Enter');
}

const downloadAll = (page: Page) => page.getByRole('button', { name: /^Baixar tudo/ });
const song = (page: Page, name: string) => page.getByRole('listitem', { name, exact: true });

/** Titles of a playlist of the library, in the order shown. */
async function playlistSongs(page: Page, name: string) {
  await nav(page, 'Sua biblioteca');
  await page.getByText(name, { exact: true }).locator('visible=true').first().click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  await expect(page.locator('tbody tr').first()).toBeVisible();
  // Songs not yet in the library have their own rows.
  return page.locator('tbody tr:not([data-missing]) td:nth-child(2)').allInnerTexts()
    .then(rows => rows.map(text => text.split('\n')[0].trim()));
}
const expectPlaylist = (page: Page, songs: string[], name = PLAYLIST.name) =>
  expect.poll(() => playlistSongs(page, name)).toEqual(songs);

const libraryPlaylists = async (page: Page, name: string) => {
  await nav(page, 'Sua biblioteca');
  return page.getByText(name, { exact: true }).locator('visible=true').count();
};

test.beforeEach(async ({ page }) => {
  await installPlugin(page, {
    pages: [collectionPage(PLAYLIST), collectionPage(COLLECTION_ALBUM), collectionPage(BIG, 300), collectionPage(HUGE, 1000)],
  });
  await page.goto('/');
});

test('a pasted link opens the playlist and downloads it in order, however it finishes', async ({ page }) => {
  await native(page, { reverse: true, hold: true });
  await paste(page, LINK);
  await expect(page.getByRole('heading', { name: PLAYLIST.name })).toBeVisible();
  await shot(page, '1-playlist');
  await page.getByRole('button', { name: 'Baixar tudo (4)' }).click();
  await expect(song(page, 'Quarta Canção').getByRole('status')).toHaveText('Baixando 50%');
  await expect(song(page, 'Primeira Canção').getByRole('status')).toHaveText('Na fila');
  await shot(page, '2-baixando');

  await page.getByRole('button', { name: /4 downloads/ }).click();
  await expect(page.getByRole('region', { name: PLAYLIST.name }).getByRole('status').first()).toHaveText('0 de 4');
  await shot(page, '3-fila-playlist');
  await release(page);
  await expect(page.getByText(/Nenhum download em andamento/)).toBeVisible();

  await expectPlaylist(page, ORDER);
  const [enqueue] = await calls(page, 'enqueueDownloads');
  expect(enqueue.collection).toMatchObject({
    collectionId: PLAYLIST.playlistId, type: 'PLAYLIST', name: PLAYLIST.name,
    videoIds: ['video000001', 'video000002', 'video000003', 'video000004'],
  });
  expect((await nativeState(page)).forgottenCollections).toEqual([PLAYLIST.playlistId]);
  await page.reload();
  await expectPlaylist(page, ORDER);
  await shot(page, '4-playlist-na-biblioteca');
});

test('search results open playlists and albums; an album makes no playlist', async ({ page }) => {
  await paste(page, 'dream');
  await page.getByRole('button', { name: 'Playlists', exact: true }).click();
  await page.getByText(PLAYLIST.name).click();
  await expect(downloadAll(page)).toHaveText('Baixar tudo (4)');
  await page.getByRole('button', { name: 'Voltar' }).click();
  await page.getByRole('button', { name: 'Álbuns', exact: true }).click();
  await shot(page, '5-busca-albuns');
  await page.getByText(COLLECTION_ALBUM.name).click();
  await native(page, { reverse: true });
  await downloadAll(page).click();
  await expect(page.getByRole('button', { name: 'Tudo no aparelho' })).toBeDisabled();
  await expect.poll(async () => (await nativeState(page)).forgottenCollections).toEqual([COLLECTION_ALBUM.playlistId]);
  expect(await libraryPlaylists(page, COLLECTION_ALBUM.name)).toBe(1); // the album itself, no playlist of that name
  await page.getByText(COLLECTION_ALBUM.name).locator('visible=true').first().click();
  await expect(page.locator('tbody tr td:nth-child(2)')).toContainText(ORDER);
});

test('the number of simultaneous downloads is chosen in the settings and kept', async ({ page }) => {
  const open = async () => {
    await page.getByRole('button', { name: /configurações/i }).locator('visible=true').first().click();
    return page.getByRole('group', { name: 'Downloads simultâneos' });
  };
  let group = await open();
  await expect(group.getByRole('button', { name: '4' })).toHaveAttribute('aria-pressed', 'true');
  await expect(group.getByRole('button')).toHaveText(['1', '2', '4', '5', '8']);
  await group.getByRole('button', { name: '8' }).click();
  await expect(group.getByRole('button', { name: '8' })).toHaveAttribute('aria-pressed', 'true');
  await shot(page, 'downloads-simultaneos');
  await page.reload();
  group = await open();
  await expect(group.getByRole('button', { name: '8' })).toHaveAttribute('aria-pressed', 'true');
});

test('albums of the same name from two bands stay apart in the library', async ({ page }) => {
  await page.evaluate(({ requests }) => {
    (window as unknown as NativeWindow).__native.carDownload(requests as never, undefined as never);
  }, { requests: ['Banda Um', 'Banda Dois'].map((artist, index) => ({
    videoId: `mesmonome0${index}`, title: `Faixa ${index}`, artist, album: 'Mesmo Nome', albumArtist: artist,
    coverUrl: '', duration: 60, allowWebm: true,
  })) });
  await nav(page, 'Sua biblioteca');
  for (const [artist, title] of [['Banda Um', 'Faixa 0'], ['Banda Dois', 'Faixa 1']]) {
    await nav(page, 'Sua biblioteca');
    await page.getByText(`Álbum • ${artist}`).locator('visible=true').first().click();
    await expect(page.getByRole('heading', { name: 'Mesmo Nome', level: 1 })).toBeVisible();
    await expect(page.locator('tbody tr')).toHaveCount(1);
    await expect(page.locator('tbody tr')).toContainText(title);
  }
});

test('a private list, an endless one and an unknown address are explained', async ({ page }) => {
  await paste(page, 'https://music.youtube.com/playlist?list=PLprivada0000001');
  await expect(page.getByRole('alert')).toContainText('pode ser privada ou ter sido removida');
  await shot(page, '6-privada');
  await page.getByRole('button', { name: 'Voltar' }).click();
  for (const [link, message] of [
    ['https://music.youtube.com/playlist?list=LM', 'exigem uma conta'],
    ['https://example.com/outra-pagina', 'não é reconhecido pelo plugin'],
  ]) {
    await paste(page, link);
    await expect(page.getByRole('alert')).toContainText(message);
  }
  // Only the private list was asked for.
  expect(new Set((await calls(page, 'getCollection')).map(c => c.playlistId))).toEqual(new Set(['PLprivada0000001']));
  await native(page, { collectionFail: { code: 'INVALID_INPUT' } });
  await paste(page, LINK);
  await expect(page.getByRole('alert')).toContainText('pode não ter fim');
});

test('a failed song does not stop the rest, and can be retried or dismissed', async ({ page }) => {
  await native(page, { failIds: ['video000002'] });
  await paste(page, LINK);
  await downloadAll(page).click();
  await expect(song(page, 'Segunda Canção').getByRole('alert')).toContainText('indisponível');
  await expect(page.getByRole('button', { name: 'Baixar tudo (1)' })).toBeVisible();
  await page.getByRole('button', { name: /1 com erro/ }).click();
  const group = page.getByRole('region', { name: PLAYLIST.name });
  await expect(group.getByRole('status').first()).toHaveText('3 de 4 · 1 com erro');
  await shot(page, '7-falha-parcial');
  expect((await nativeState(page)).forgottenCollections).toEqual([]);
  await expectPlaylist(page, [ORDER[0], ORDER[2], ORDER[3]]);
  // The failed one keeps its place, as still to be downloaded.
  await expect(page.locator('tbody tr').nth(1)).toContainText(ORDER[1]);
  await expect(page.locator('tbody tr[data-missing]')).toContainText('Falta baixar');

  await page.reload();
  await native(page, { failIds: [] });
  await page.getByRole('button', { name: /1 com erro/ }).click();
  await group.getByRole('button', { name: 'Tentar falhas novamente' }).click();
  await expect(page.getByText(/Nenhum download em andamento/)).toBeVisible();
  await expectPlaylist(page, ORDER);
  expect((await nativeState(page)).forgottenCollections).toEqual([PLAYLIST.playlistId]);
});

test('dismissing the failures forgets the collection and keeps the rest', async ({ page }) => {
  await native(page, { failIds: ['video000002'] });
  await paste(page, LINK);
  await downloadAll(page).click();
  await page.getByRole('button', { name: /1 com erro/ }).click();
  await page.getByRole('button', { name: 'Dispensar falhas' }).click();
  await expect(page.getByText(/Nenhum download em andamento/)).toBeVisible();
  await expect.poll(async () => (await nativeState(page)).forgottenCollections).toEqual([PLAYLIST.playlistId]);
  expect((await nativeState(page)).jobs).toEqual([]);
  await expectPlaylist(page, [ORDER[0], ORDER[2], ORDER[3]]);
});

test('closing the app in the middle: the playlist is completed on reopening', async ({ page }) => {
  await paste(page, LINK);
  await native(page, { hold: true });
  await downloadAll(page).click();
  await expect(song(page, 'Primeira Canção').getByRole('status')).toHaveText('Baixando 50%');
  await page.evaluate(() => (window as unknown as NativeWindow).__native.finishSilently());
  await page.reload();
  await expectPlaylist(page, ORDER);
  await expect.poll(async () => (await nativeState(page)).forgottenCollections).toEqual([PLAYLIST.playlistId]);
});

test('songs already on the phone are reused, and downloading again keeps what the user changed', async ({ page }) => {
  await paste(page, LINK);
  await song(page, 'Terceira Canção').getByRole('button', { name: 'Baixar Terceira Canção' }).click();
  await expect(song(page, 'Terceira Canção').getByRole('img', { name: 'No aparelho' })).toBeVisible();
  await expect(page.getByText('1 já no aparelho')).toBeVisible();
  await page.getByRole('button', { name: 'Baixar tudo (3)' }).click();
  await expect(page.getByRole('button', { name: 'Atualizar playlist na biblioteca' })).toBeVisible();
  const enqueued = await calls(page, 'enqueueDownloads');
  expect((enqueued[1].requests as { videoId: string }[]).map(r => r.videoId)).toEqual(['video000001', 'video000002', 'video000004']);

  // The user renames the playlist; songs they add are covered by the unit test.
  await expectPlaylist(page, ORDER);
  await page.getByTitle('Editar playlist').click();
  await page.locator('input.system-modal-input').first().fill('Meu Nome');
  await page.getByRole('button', { name: /salvar/i }).click();
  await expect(page.getByRole('heading', { name: 'Meu Nome', level: 1 })).toBeVisible();

  await paste(page, LINK);
  await page.getByRole('button', { name: 'Atualizar playlist na biblioteca' }).click();
  await expectPlaylist(page, ORDER, 'Meu Nome');
  expect(await libraryPlaylists(page, PLAYLIST.name)).toBe(0);
  expect(await libraryPlaylists(page, 'Meu Nome')).toBe(1);
  expect(await calls(page, 'enqueueDownloads')).toHaveLength(2);
});

test('a playlist deleted during the download stays deleted', async ({ page }) => {
  await paste(page, LINK);
  await song(page, 'Primeira Canção').getByRole('button', { name: 'Baixar Primeira Canção' }).click();
  await expect(song(page, 'Primeira Canção').getByRole('img', { name: 'No aparelho' })).toBeVisible();
  await native(page, { hold: true });
  await page.getByRole('button', { name: 'Baixar tudo (3)' }).click();
  await expect(song(page, 'Segunda Canção').getByRole('status')).toHaveText('Baixando 50%');
  expect(await libraryPlaylists(page, PLAYLIST.name)).toBe(1);
  await page.getByRole('button', { name: 'Opções de ' + PLAYLIST.name }).click();
  await page.getByTitle('Excluir playlist').click();
  await page.getByRole('button', { name: 'Confirmar' }).click();
  await release(page);
  await expect.poll(async () => (await nativeState(page)).acknowledged).toHaveLength(4);
  expect(await libraryPlaylists(page, PLAYLIST.name)).toBe(0);
  await page.reload();
  expect(await libraryPlaylists(page, PLAYLIST.name)).toBe(0);
});

test('cancel all keeps what arrived and removes the rest', async ({ page }) => {
  await paste(page, LINK);
  await song(page, 'Primeira Canção').getByRole('button', { name: 'Baixar Primeira Canção' }).click();
  await expect(song(page, 'Primeira Canção').getByRole('img', { name: 'No aparelho' })).toBeVisible();
  await native(page, { hold: true });
  await page.getByRole('button', { name: 'Baixar tudo (3)' }).click();
  await page.getByRole('button', { name: /3 downloads/ }).click();
  await page.getByRole('button', { name: 'Cancelar tudo' }).click();
  await page.getByRole('button', { name: 'Confirmar' }).click();
  await expect(page.getByText(/Nenhum download em andamento/)).toBeVisible();
  await expect.poll(async () => (await nativeState(page)).forgottenCollections).toEqual([PLAYLIST.playlistId]);
  expect((await nativeState(page)).jobs).toEqual([]);
  await expectPlaylist(page, [ORDER[0]]);
});

test('300 songs: asks first, stays light and makes one ordered playlist', async ({ page }) => {
  test.setTimeout(150_000);
  await native(page, { hold: true });
  await paste(page, `https://music.youtube.com/playlist?list=${BIG.playlistId}`);
  await expect(page.locator('ol > li')).toHaveCount(100);
  await page.getByRole('button', { name: 'Baixar tudo (300)' }).click();
  await expect(page.getByText('Serão baixadas 300 músicas')).toBeVisible();
  await page.getByRole('button', { name: 'Confirmar' }).click();
  await page.getByRole('button', { name: /300 downloads/ }).click();
  await expect(page.getByRole('region', { name: BIG.name }).getByRole('listitem')).toHaveCount(20);
  await expect(page.getByRole('button', { name: 'Mostrar mais (280)' })).toBeVisible();
  await shot(page, '8-fila-300');
  await release(page);
  await expect(page.getByText(/Nenhum download em andamento/)).toBeVisible({ timeout: 120_000 });
  const songs = await playlistSongs(page, BIG.name);
  expect(songs).toHaveLength(300);
  expect(songs.slice(0, 5)).toEqual([...ORDER, 'Faixa 5']);
  expect(songs.at(-1)).toBe('Faixa 300');
});

test('1000 queued songs: few rows are drawn and progress stays fluid', async ({ page }) => {
  await native(page, { hold: true });
  await paste(page, `https://music.youtube.com/playlist?list=${HUGE.playlistId}`);
  await downloadAll(page).click();
  await page.getByRole('button', { name: 'Confirmar' }).click();
  await page.getByRole('button', { name: /1000 downloads/ }).click();
  await expect(page.getByRole('listitem')).toHaveCount(20);
  const ms = await page.evaluate(() => (window as unknown as NativeWindow).__native.progress(120));
  console.log(`1000 queued: 120 progress events, one per frame, in ${Math.round(ms)} ms`);
  expect(ms).toBeLessThan(6000); // 2 s at 60 fps
  await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', /9\d/);
});

test('a song waiting to be tried again shows the countdown', async ({ page }) => {
  await page.addInitScript(() => {
    // The page that is leaving may have recorded calls of its own.
    if (JSON.parse(localStorage.getItem('mock-native') || '{}').jobs?.length) return;
    localStorage.setItem('mock-native', JSON.stringify({ jobs: [{
      request: { videoId: 'video000001', title: 'Primeira Canção', artist: 'a', album: 'Singles', coverUrl: '', duration: 4 },
      state: 'queued', attempts: 1, retryAt: Date.now() + 90_000, bytes: 0, totalBytes: null, result: null, error: null,
    }] }));
  });
  await page.evaluate(() => localStorage.removeItem('mock-native'));
  await page.reload();
  await page.getByRole('button', { name: /1 download/ }).click();
  await expect(page.getByText(/Nova tentativa em \d+ s \(1 já feita\)/)).toBeVisible();
  await shot(page, '9-nova-tentativa');
});

test('a queue without a plugin says it is waiting, with no progress, and leads to the plugins', async ({ page }) => {
  await native(page, { hold: true });
  await paste(page, LINK);
  await downloadAll(page).click();
  await page.locator('.mobile-bottom-nav').getByRole('button', { name: 'Início' }).click();
  await page.getByRole('button', { name: /configurações/i }).locator('visible=true').first().click();
  await page.getByRole('tab', { name: 'Plugins' }).click();
  await page.getByRole('switch', { name: 'Ligar Fonte de teste' }).click();

  const bar = page.locator('[data-activity-bar]');
  await expect(bar).toContainText('Esperando um plugin · 4 músicas');
  await expect(bar).not.toContainText('download');
  await page.locator('.mobile-bottom-nav').getByRole('button', { name: 'Início' }).click();
  await bar.getByRole('button', { name: /Esperando um plugin/ }).click();
  await expect(page.getByRole('tab', { name: 'Plugins' })).toHaveAttribute('aria-selected', 'true');
});
