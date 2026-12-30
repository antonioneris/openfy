import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { ANDROID_UA, installPlugin, nativeState, type NativeWindow } from './fixtures/android-plugin-mock';
import { ELECTRON_API_SCRIPT } from './fixtures/electron-mock';
import type { Track } from '../src/shared/types';

// The native player goes on after a reload, without a tap on the new page.
test.use({ launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] } });

const audio = fs.readFileSync(path.join(process.cwd(), 'e2e/fixtures/test-library/test-song-2.mp3'));
const songs: Track[] = ['Uma', 'Duas', 'Três', 'Quatro'].map(title => {
  const fileName = title + '.mp3';
  const id = 'Importado/' + fileName;
  return {
    id, filePath: id, fileName, title, artist: 'Grupo', album: 'Disco', duration: 4,
    audioFile: fileName, lastModified: 1, hasLrcFile: true, lrcContent: '[00:01.00]Verso',
    isFavorite: true, playCount: 3, lastPlayed: 10,
  };
});
const bar = (page: Page) => page.getByRole('region', { name: 'Reprodutor de áudio' });
const player = async (page: Page) => (await nativeState(page)).player!;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function seed(page: Page, tracks: Track[], blobs = false) {
  await page.route('**/fixture-audio.mp3', route => route.fulfill({ body: audio, contentType: 'audio/mpeg' }));
  await page.goto('/');
  await expect(page.getByText('Sua biblioteca está vazia')).toBeVisible();
  await page.evaluate(async ({ tracks, blobs, modulePath }) => {
    const library: typeof import('../src/utils/libraryEngine') = await import(modulePath);
    const state = JSON.parse(localStorage.getItem('mock-native') ?? '{}');
    state.files = tracks.flatMap(track => track.audioFile ?? []);
    localStorage.setItem('mock-native', JSON.stringify(state));
    if (blobs) {
      const blob = await (await fetch('/fixture-audio.mp3')).blob();
      for (const track of tracks) await library.saveTrackOfflineBlob(track.id, blob);
    }
    if (!await library.saveLibraryToCache(tracks, ['Importado'])) throw new Error('Biblioteca não salva');
    await library.savePlaylistsToCache([{ id: 'list', name: 'Lista', trackIds: tracks.map(t => t.id) }]);
  }, { tracks, blobs, modulePath: '/src/utils/libraryEngine.ts' });
  await page.reload();
  await expect(button(page, 'Favoritas')).toBeVisible();
}

async function stored(page: Page) {
  return page.evaluate(async modulePath => {
    const library: typeof import('../src/utils/libraryEngine') = await import(modulePath);
    const tracks = await library.loadCachedLibrary();
    return {
      tracks, folders: await library.loadCachedFolders(), playlists: await library.loadCachedPlaylists(),
      blobs: await Promise.all(tracks.map(async track => !!await library.loadTrackOfflineBlob(track.id))),
      months: await library.getAppSetting('listening.months', {}),
    };
  }, '/src/utils/libraryEngine.ts');
}

async function play(page: Page, title = 'Uma') {
  await button(page, 'Favoritas').click();
  await page.locator('main tbody tr').filter({ hasText: title }).first().click();
  await expect(bar(page).getByText(title, { exact: true })).toBeVisible();
  await expect(bar(page).getByLabel('Pausar')).toBeVisible();
}

test.describe('Player nativo', () => {
  test.use({ userAgent: ANDROID_UA, isMobile: true, hasTouch: true, viewport: { width: 412, height: 915 } });
  test.beforeEach(async ({ page }) => {
    await installPlugin(page, { keepPlaying: true });
  });

  test('reabre a faixa e a fila sem reenviar a fila ou reiniciar o áudio', async ({ page }) => {
    await seed(page, songs);
    await play(page);
    const before = await player(page);
    const writes = (await nativeState(page)).calls.filter(([name]) => name === 'setQueue').length;
    await page.reload();
    await expect(bar(page).getByText('Uma')).toBeVisible();
    await expect(bar(page).getByLabel('Pausar')).toBeVisible();
    const after = await player(page);
    expect(after.items).toEqual(before.items);
    expect(after.starts).toBe(before.starts);
    expect((await nativeState(page)).calls.filter(([name]) => name === 'setQueue')).toHaveLength(writes);
    await bar(page).getByLabel('Abrir player').click();
    await button(page, 'Mostrar fila de reprodução').click();
    await expect(page.locator('main tbody tr')).toHaveCount(songs.length);
  });

  test('recupera o avanço silencioso e ignora um evento antigo da mesma revisão', async ({ page }) => {
    await seed(page, songs);
    await play(page);
    const before = await player(page);
    await page.evaluate(async event => {
      const native = (window as unknown as NativeWindow).__native;
      native.silent = true;
      await native.end();
      native.silent = false;
      document.dispatchEvent(new Event('visibilitychange'));
      setTimeout(() => native.emitState({ ...event, playing: false }), 300);
    }, before);
    await expect(bar(page).getByText(before.items[before.index + 1].title)).toBeVisible();
    await expect(bar(page).getByLabel('Pausar')).toBeVisible();
    await expect.poll(async () => (await player(page)).index).toBe(before.index + 1);
    await page.evaluate(event => (window as unknown as NativeWindow).__native.emitState(event), before);
    await expect(bar(page).getByText(before.items[before.index + 1].title)).toBeVisible();
  });

  test('embaralha e reordena sem trocar a entrada nem cortar o som', async ({ page }) => {
    await seed(page, songs);
    await play(page);
    const before = await player(page);
    await bar(page).getByLabel('Abrir player').click();
    await button(page, 'Alternar ordem aleatória').click();
    await expect.poll(async () => (await player(page)).shuffle).toBe(true);
    await button(page, 'Mostrar fila de reprodução').click();
    const shuffled = await player(page);
    await page.getByRole('button', { name: /Mover .* para baixo/ }).first().click();
    await expect.poll(async () => (await player(page)).revision).toBeGreaterThan(shuffled.revision);
    const after = await player(page);
    expect(after.itemId).toBe(before.itemId);
    expect(after.starts).toBe(before.starts);
    expect(after.items.map(t => t.itemId).sort()).toEqual(before.items.map(t => t.itemId).sort());
    expect(after.items[1]).toEqual(shuffled.items[2]);
  });

  test('o nativo assume as sugestões ao terminar a fila', async ({ page }) => {
    await seed(page, songs);
    await play(page, 'Quatro');
    await expect.poll(async () => (await player(page)).upNext.length).toBeGreaterThan(0);
    const before = await player(page);
    await page.evaluate(() => (window as unknown as NativeWindow).__native.end());
    await expect(bar(page).getByText(before.upNext[0].title)).toBeVisible();
    expect((await player(page)).items).toEqual(before.upNext);
  });

  test('timer no fim da música pausa e não avança', async ({ page }) => {
    await seed(page, songs);
    await play(page);
    await bar(page).getByLabel('Abrir player').click();
    await button(page, 'Timer para dormir').click();
    await button(page, 'Fim da música').click();
    await expect.poll(async () => (await player(page)).sleep).toBe('end');
    const before = await player(page);
    await page.evaluate(() => (window as unknown as NativeWindow).__native.end());
    await expect(button(page, 'Tocar')).toBeVisible();
    expect(await player(page)).toMatchObject({ itemId: before.itemId, playing: false, sleep: null });
  });

  test('modo guitarrista repete um trecho e muda o tom', async ({ page }) => {
    await seed(page, songs);
    await play(page);
    await bar(page).getByLabel('Pausar').click();
    await bar(page).getByLabel('Abrir player').click();
    const controls = page.getByRole('group', { name: 'Modo guitarrista' });
    await expect(button(page, 'Fechar player')).toBeVisible();
    await expect(controls).toHaveCount(0);
    await button(page, 'Fechar player').click();

    await page.getByRole('button', { name: /Abrir configurações/ }).first().click();
    await page.getByRole('tab', { name: 'Integrações' }).click();
    const mode = page.getByRole('switch', { name: 'Ativar modo guitarrista' });
    await expect(mode).toHaveAttribute('aria-checked', 'false');
    await mode.click();
    await expect(mode).toHaveAttribute('aria-checked', 'true');

    await bar(page).getByLabel('Abrir player').click();
    const seek = (seconds: number) => page.getByLabel('Posição da música').fill(String(seconds));
    await seek(1);
    await controls.getByText('Marcar A').click();
    await expect(controls.getByLabel('Ponto A 0:01,0')).toBeVisible();
    await seek(2);
    await controls.getByText('Marcar B').click();
    await expect(controls.getByLabel('Ponto B 0:02,0')).toBeVisible();
    await expect(page.locator('[data-loop]')).toHaveAttribute('style', /left: 25%; width: 25%/);
    await controls.getByLabel('Atrasar o ponto B').click();
    await expect(controls.getByLabel('Ponto B 0:02,1')).toBeVisible();
    await controls.getByLabel('Adiantar o ponto A').click();
    await expect(controls.getByLabel('Ponto A 0:00,9')).toBeVisible();

    for (let i = 1; i <= 3; i++) {
      await controls.getByLabel('Subir meio tom').click();
      await expect(controls.getByText('+' + i, { exact: true })).toBeVisible();
    }
    expect((await player(page)).options.pitch).toBe(3);
    // Everything still fits on the first screen.
    const list = (await button(page, 'Mostrar fila de reprodução').boundingBox())!;
    expect(list.y + list.height).toBeLessThanOrEqual(page.viewportSize()!.height);

    await controls.getByText('Desligar A-B').click();
    await expect(page.locator('[data-loop]')).toHaveCount(0);
    await controls.getByLabel('Tom +3. Voltar ao original').click();
    await expect.poll(async () => (await player(page)).options.pitch).toBe(0);
  });

  test('confirma escutas após reabrir sem somar novamente', async ({ page }) => {
    await seed(page, songs);
    const at = new Date(2025, 2, 20).getTime();
    await page.evaluate(entry => {
      const native = (window as unknown as NativeWindow).__native;
      native.failAck = true;
      native.listen(entry);
      window.dispatchEvent(new Event('pageshow'));
    }, { entryId: 'escuta-1', trackId: songs[0].id, at, seconds: 61, plays: 1 });
    await expect.poll(async () => (await nativeState(page)).calls.some(([method]) => method === 'acknowledgeListening')).toBe(true);
    expect((await nativeState(page)).listening).toHaveLength(1);
    await page.reload();
    await expect.poll(async () => (await nativeState(page)).listening).toEqual([]);
    const data = await stored(page);
    expect(data.tracks[0]).toMatchObject({ playCount: 4, lastPlayed: at });
    expect(data.months).toEqual({ '2025-03': [{ id: songs[0].id, plays: 1, seconds: 61 }] });
  });

  test('oferece baixar novamente o áudio perdido e volta a tocar', async ({ page }) => {
    const download = { ...songs[0], videoId: 'video000001', audioFile: 'video000001.mp3' };
    await seed(page, [download]);
    await page.evaluate(() => {
      const state = JSON.parse(localStorage.getItem('mock-native')!);
      state.files = [];
      localStorage.setItem('mock-native', JSON.stringify(state));
    });
    await button(page, 'Favoritas').click();
    await page.locator('main tbody tr').first().click();
    await expect(page.getByText(/Deseja baixar novamente/)).toBeVisible();
    await button(page, 'Confirmar').click();
    await expect(bar(page).getByLabel('Pausar')).toBeVisible();
    expect((await nativeState(page)).files).toEqual([download.audioFile]);
    expect((await stored(page)).tracks).toHaveLength(1);
  });

  const imports = songs.slice(0, 2).map(track => ({ ...track, audioFile: undefined }));

  test('migra os Blobs preservando a biblioteca e compartilhando o mesmo arquivo', async ({ page }) => {
    await seed(page, imports, true);
    await expect.poll(async () => (await stored(page)).blobs).toEqual([false, false]);
    const data = await stored(page);
    expect(data.tracks[0].audioFile).toBeTruthy();
    expect(data.tracks[1].audioFile).toBe(data.tracks[0].audioFile);
    expect(data.tracks).toMatchObject(imports.map(track => ({
      ...track, audioFile: expect.any(String),
    })));
    expect(data.playlists[0].trackIds).toEqual(imports.map(t => t.id));
    expect(data.folders).toEqual(['Importado']);
    expect((await nativeState(page)).files).toHaveLength(1);
    await play(page);
  });

  for (const failure of ['INTERRUPTED', 'NO_SPACE']) {
    test('preserva os Blobs e retoma na abertura após ' + failure, async ({ page }) => {
      await page.addInitScript(code => {
        if (!sessionStorage.getItem('retried')) sessionStorage.setItem('mock-copy-failure', code);
      }, failure);
      await seed(page, imports, true);
      const attempts = async () => (await nativeState(page)).calls.filter(([method]) => method === 'appendAudioCopy').length;
      await expect.poll(attempts).toBe(failure === 'NO_SPACE' ? 1 : 2);
      if (failure === 'NO_SPACE') await expect(page.getByText('Sem espaço', { exact: true })).toHaveCount(1);
      expect((await stored(page)).blobs).toEqual([true, true]);
      await page.evaluate(() => {
        sessionStorage.setItem('retried', '1');
        sessionStorage.removeItem('mock-copy-failure');
      });
      await page.reload();
      await expect.poll(async () => (await stored(page)).blobs).toEqual([false, false]);
    });
  }

  test('recupera a interrupção entre persistir o SQLite e apagar o Blob', async ({ page }) => {
    await page.addInitScript(() => {
      const remove = IDBObjectStore.prototype.delete;
      IDBObjectStore.prototype.delete = function (key) {
        if (String(key).startsWith('spotify_local_blob_') && !sessionStorage.getItem('retried')) {
          throw new Error('Interrupção antes de apagar o Blob');
        }
        return remove.call(this, key);
      };
    });
    await seed(page, imports.slice(0, 1), true);
    await expect.poll(async () => (await stored(page)).tracks[0]?.audioFile).toBeTruthy();
    expect((await stored(page)).blobs).toEqual([true]);
    await page.evaluate(() => sessionStorage.setItem('retried', '1'));
    await page.reload();
    await expect.poll(async () => (await stored(page)).blobs).toEqual([false]);
    expect((await nativeState(page)).calls.filter(([method]) => method === 'finishAudioCopy')).toHaveLength(1);
  });
});

for (const platform of ['Electron', 'navegador']) {
  test(platform + ' mantém o áudio do WebView sem chamar o player nativo', async ({ page }) => {
    await installPlugin(page);
    if (platform === 'Electron') await page.addInitScript(ELECTRON_API_SCRIPT);
    await page.goto('/');
    await expect(page.getByText('Sua biblioteca está vazia')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as NativeWindow).__players.length)).toBeGreaterThan(0);
    const calls = (await nativeState(page)).calls;
    expect(calls.filter(([method, args]) => /Player|Queue|UpNext|Listening|Playback|TrackCover|playerCommand/.test(method)
      || String(args.eventName).startsWith('player'))).toEqual([]);
  });
}
