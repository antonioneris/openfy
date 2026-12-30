import fs from 'fs';
import path from 'path';
import { test, expect } from '@playwright/test';
import { ELECTRON_API_SCRIPT } from './fixtures/electron-mock';

// Regression (v1.3.0): the logo in "Sobre" used "/favicon.svg", which works on a
// server but not in the packaged app, opened from a file. The built app is served
// here from a subfolder, so any absolute path fails the same way.
const DIST = path.join(process.cwd(), 'dist');
const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { version: string };
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };

test('o app compilado mostra a logo, a versão e as novidades, sem arquivo faltando', async ({ page }) => {
  expect(fs.existsSync(path.join(DIST, 'index.html')), 'rode "npm run build" antes').toBe(true);
  const missing: string[] = [];
  await page.route('http://openfy.test/**', route => {
    const { pathname } = new URL(route.request().url());
    const file = path.join(DIST, pathname.replace(/^\/app\//, ''));
    if (pathname.startsWith('/app/') && fs.existsSync(file)) {
      return route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(file)] ?? 'application/octet-stream' });
    }
    missing.push(pathname);
    return route.fulfill({ status: 404 });
  });
  await page.addInitScript(ELECTRON_API_SCRIPT);
  // As in the real app, Electron hands over the database engine.
  const wasm = fs.readFileSync(path.join(process.cwd(), 'node_modules/sql.js/dist/sql-wasm.wasm')).toString('base64');
  await page.addInitScript(data => {
    window.electronAPI!.getWasmBinary = (() => Uint8Array.from(atob(data), char => char.charCodeAt(0)).buffer) as never;
  }, wasm);
  await page.goto('http://openfy.test/app/index.html');
  await page.getByRole('button', { name: /configurações/i }).first().click();
  await page.getByRole('tab', { name: 'Aplicativo' }).click();
  await expect(page.getByText(`Versão ${version}`)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Novidades desta versão' })).toBeVisible();
  await expect.poll(() => page.locator('main img').evaluateAll(images => images.map(image => (image as HTMLImageElement).naturalWidth > 0))).toEqual([true]);
  expect(missing).toEqual([]);
});
