#!/usr/bin/env node
/**
 * Generates the iPhone icon and splash image from the bolt of public/favicon.svg,
 * using the Chromium that Playwright already installed.
 *
 * Usage: node scripts/renderIosIcons.cjs
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const ASSETS = path.join(ROOT, 'ios', 'App', 'App', 'Assets.xcassets');
const BOLT = fs.readFileSync(path.join(ROOT, 'public', 'favicon.svg'), 'utf8').match(/<path[^>]* d="([^"]+)"/)[1];

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent(`<svg xmlns="http://www.w3.org/2000/svg"><path d="${BOLT}"/></svg>`);
  const box = await page.evaluate(() => {
    const { x, y, width, height } = document.querySelector('path').getBBox();
    return { x, y, width, height };
  });

  /** An opaque square with the bolt in the middle; `share` is how much of it the bolt takes. */
  async function render(file, size, share, background) {
    const side = Math.max(box.width, box.height) / share;
    const view = [box.x + box.width / 2 - side / 2, box.y + box.height / 2 - side / 2, side, side].join(' ');
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>html,body{margin:0;background:${background}}svg{display:block}</style>
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="${view}" width="${size}" height="${size}"><path fill="#1ed760" d="${BOLT}"/></svg>`);
    // iOS refuses an icon with transparency; without omitBackground the image has none.
    await page.screenshot({ path: path.join(ASSETS, file) });
  }

  await render('AppIcon.appiconset/AppIcon-512@2x.png', 1024, 0.56, '#121212');
  for (const name of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) {
    await render(`Splash.imageset/${name}`, 2732, 0.12, '#000000');
  }
  await browser.close();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
