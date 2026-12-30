import { test, expect } from '@playwright/test';
import { ANDROID_UA, installPlugin, nativeState } from './fixtures/android-plugin-mock';

test.use({ userAgent: ANDROID_UA, isMobile: true, hasTouch: true, viewport: { width: 360, height: 800 } });

const COUNT = 300;

test(`${COUNT} songs finished while the app was closed are saved in few writes`, async ({ page }) => {
  test.setTimeout(120_000);
  await installPlugin(page);
  await page.addInitScript(count => {
    (window as unknown as { __writes: number }).__writes = 0;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (key === 'spotify_local_sqlite_db') (window as unknown as { __writes: number }).__writes++;
      return put.call(this, value, key);
    };
    if (localStorage.getItem('mock-native')) return;
    const ids = Array.from({ length: count }, (_, index) => `video${String(index + 1).padStart(6, '0')}`);
    localStorage.setItem('mock-native', JSON.stringify({
      files: ids.map(id => `${id}.mp3`),
      jobs: ids.map((videoId, index) => ({
        request: { videoId, title: `Faixa ${index + 1}`, artist: 'Artista', album: 'Singles', coverUrl: '', duration: 4, allowWebm: true },
        state: 'done', attempts: 0, retryAt: null, bytes: 1, totalBytes: 1, error: null,
        result: {
          audioFile: `${videoId}.mp3`, uri: '', mimeType: 'audio/mpeg', sizeBytes: 1, itag: 140, duration: 4,
          coverUri: `file:///data/covers/${videoId}.gif`, lyrics: null,
        },
      })),
    }));
  }, COUNT);

  const start = Date.now();
  await page.goto('/');
  await expect.poll(async () => (await nativeState(page)).acknowledged.length, { timeout: 100_000, intervals: [100] })
    .toBe(COUNT);
  const writes = await page.evaluate(() => (window as unknown as { __writes: number }).__writes);
  console.log(`${COUNT} songs: ${Date.now() - start} ms, ${writes} database writes`);
  expect(writes).toBeLessThanOrEqual(5);
});
