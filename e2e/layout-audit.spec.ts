import { test, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { ANDROID_UA, type NativeWindow } from './fixtures/android-plugin-mock';
import { MOCK_ONLINE_PLAYLIST } from './fixtures/electron-mock';
import { album, artist, playlist, prepare } from './fixtures/layout';
import type { ActiveView, ViewParams } from '../src/shared/types';

const output = process.env.OPENFY_AUDIT_DIR;
test.skip(!output, 'Defina OPENFY_AUDIT_DIR para executar a auditoria.');

const player = '[aria-label="Reprodutor de áudio"]';
const nav = '.mobile-bottom-nav';
const modal = '.system-modal-container';
const menu = '.track-menu-dropdown';
const submenu = '.add-playlist-submenu';
const options = 'button[title="Opções"]';
const sizes = [
  [360, 740], [412, 915], [800, 360], [768, 1024], [1024, 768],
  [1280, 800], [1920, 1080],
];

type Box = { x: number; y: number; width: number; height: number };
type Target = { selector: string; text: string; rect: Box };
type Issue = Target & { problem: string; other?: Target; detail?: string };
type Finding = Issue & { screen: string; platform: string; size: string; count: number };

// Run in the page so every hit test uses the same layout as its rectangles.
function inspect({ scope, android, player, nav }: {
  scope: string; android: boolean; player: string; nav: string;
}) {
  const layer = document.querySelector<HTMLElement>('dialog.track-menu-dropdown[open]') ??
    document.querySelector<HTMLElement>('.system-modal-overlay') ??
    document.querySelector<HTMLElement>('dialog[aria-label="Letra da música"][open]') ??
    document.querySelector<HTMLElement>('[aria-label="Player"]') ??
    document.querySelector<HTMLElement>('[class*="fullscreenTvContainer"]');
  const selected = scope === 'body' && layer ? layer : document.querySelector<HTMLElement>(scope);
  if (!selected) throw new Error('Área ausente: ' + scope);
  const root = selected;
  const issues: Issue[] = [];
  const viewport = new DOMRect(0, 0, innerWidth, innerHeight);
  const controls = [
    'button', 'a', 'input', 'select', 'textarea', 'summary', '[role="button"]',
    '[role^="menuitem"]', '[role="tab"]', '.add-playlist-item', '.meta-editor-cover',
    '[class*="trackTitle"]:not(button *)', '[class*="trackArt"]:not([class*="trackArtist"], button *)', '[title^="Pular para"]',
    '[class*="mobileLibraryItem"]', '[class*="topTrackItem"]',
    '[class*="gridCards"] > [class*="card"]', '[class*="artistCardLarge"]', 'tr[class*="trackRow"]:not([style*="cursor: default"])',
    '[style*="cursor: pointer"]:not(span)', '[role="menu"] > *',
    '.mini-player-container [role="progressbar"]',
  ].join(',');
  const listItems = [
    'tbody > tr', 'ul > li', '[class*="mobileLibraryItem"]',
    '[class*="gridCards"] > *', '[class*="topTracksList"] > *', '[class*="settingsFolderList"] > *',
    '[class*="lyricsLine"]', '[class*="fullscreenLyricLine"]', '[class*="categoryPillsContainer"] > *',
    '[class*="filterPillsContainer"] > *', '[class*="mobileLibraryFilters"] > *',
    '[class*="ytPillsContainer"] > *', '[role="tablist"] > *', '.track-menu-section > *',
    '.add-playlist-submenu > button', '[class*="Dropdown"] > button', '[role="menu"] > *',
    '[class*="equalizerPresets"] > *', '[class*="equalizerBand"] > input',
    '[class*="settingsStats"] > *', '[class*="developerLinks"] > *',
    '[class*="autocomplete"] [style*="cursor: pointer"]',
  ].join(',');
  const visible = (el: Element) => {
    if (el.closest('[inert]')) return false;
    if (el.closest('.sr-only, [hidden], input[type="hidden"], details:not([open]) > :not(summary)')) return false;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height || getComputedStyle(el).visibility !== 'visible') return false;
    for (let node: Element | null = el; node; node = node.parentElement) {
      // Transparent range inputs are the actual hit areas of the painted sliders.
      if (getComputedStyle(node).opacity === '0' && !node.matches('input[type="range"]')) return false;
    }
    return true;
  };
  const describe = (el: Element, rect = el.getBoundingClientRect(), label?: string): Target => {
    const parts: string[] = [];
    for (let node: Element | null = el; node && node !== document.body; node = node.parentElement) {
      if (node.id) {
        parts.unshift('#' + CSS.escape(node.id));
        break;
      }
      const name = node.localName;
      if (!node.parentElement) break;
      const index = Array.from(node.parentElement.children).filter(sibling => sibling.localName === name).indexOf(node);
      const className = node.classList[0];
      parts.unshift(name + (className ? '.' + CSS.escape(className) : '') + ':nth-of-type(' + (index + 1) + ')');
    }
    const text = label ?? el.getAttribute('aria-label') ?? el.getAttribute('title') ??
      el.getAttribute('placeholder') ?? el.textContent ?? '';
    return {
      selector: parts.join(' > '), text: text.trim().replace(/\s+/g, ' ').slice(0, 180),
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    };
  };
  const report = (problem: string, target: Target, other?: Target, detail?: string) => {
    issues.push({ problem, ...target, other, detail });
  };
  const covers = (a: DOMRect, b: DOMRect) =>
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 &&
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2;
  const scrollers = [root, ...root.querySelectorAll<HTMLElement>('*')].filter(el => {
    const style = getComputedStyle(el);
    return (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1) ||
      (/(auto|scroll)/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1);
  });
  const scroll = (end: boolean) => {
    for (const el of scrollers) {
      const style = getComputedStyle(el);
      const top = /auto|scroll/.test(style.overflowY) && end ? el.scrollHeight : 0;
      const left = /auto|scroll/.test(style.overflowX) && end ? el.scrollWidth : 0;
      el.scrollTo({ top, left, behavior: 'instant' });
    }
  };
  if (root === document.body) {
    for (const el of document.querySelectorAll<HTMLElement>('.app-container, .main-view')) {
      if (getComputedStyle(el).overflowX === 'hidden') el.scrollLeft = 0;
    }
  }
  // scrollIntoView can programmatically scroll overflow:hidden. Restore those
  // offsets so that only scroll ranges available to the user count.
  const reveal = (el: Element, block: ScrollLogicalPosition) => {
    const locked: { node: Element; x: number; y: number }[] = [];
    for (let node = el.parentElement; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (/hidden|clip/.test(style.overflowX + style.overflowY)) {
        locked.push({ node, x: node.scrollLeft, y: node.scrollTop });
      }
    }
    el.scrollIntoView({ block, inline: 'center', behavior: 'instant' });
    for (const { node, x, y } of locked) {
      const style = getComputedStyle(node);
      if (/hidden|clip/.test(style.overflowX)) node.scrollLeft = x;
      if (/hidden|clip/.test(style.overflowY)) node.scrollTop = y;
    }
  };
  const bars = Array.from(root.querySelectorAll<HTMLElement>(player + ',' + nav + ',[class*="fullscreenControlsBar"]'))
    .filter(visible);
  const pageRoot = document.scrollingElement!;
  if (pageRoot.scrollWidth > innerWidth + 1) {
    report('page-overflow-x', describe(pageRoot), undefined, 'scrollWidth=' + pageRoot.scrollWidth);
  }
  // A clipped app shell can hide overflow even with a zero document scroll range.
  for (const el of root.querySelectorAll('.app-container, .main-view')) {
    if (el.scrollWidth > el.clientWidth + 1 && !/(auto|scroll)/.test(getComputedStyle(el).overflowX)) {
      report('container-overflow-x', describe(el), undefined, 'scrollWidth=' + el.scrollWidth + ', clientWidth=' + el.clientWidth);
    }
  }

  function check(el: Element) {
    const rect = el.getBoundingClientRect();
    const target = describe(el, rect);
    const scrollport = scrollers.find(parent => parent.contains(el) &&
      (rect.width > parent.clientWidth + 1 || rect.height > parent.clientHeight + 1));
    if (scrollport && el.matches('tr, li, [class*="mobileLibraryItem"]')) return;
    if (android && (rect.width < 44 || rect.height < 44)) report('touch-target', target);
    if (rect.left < -1 || rect.top < -1 || rect.right > innerWidth + 1 || rect.bottom > innerHeight + 1) {
      report('viewport-clip', target, describe(document.documentElement, viewport));
    }
    let fixed = getComputedStyle(el).position === 'fixed';
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (fixed) {
        fixed = style.transform === 'none' && style.filter === 'none' && style.backdropFilter === 'none' &&
          style.perspective === 'none' && !/paint|layout|strict|content/.test(style.contain);
        if (fixed) continue;
      }
      const bounds = parent.getBoundingClientRect();
      const left = bounds.left + parent.clientLeft;
      const top = bounds.top + parent.clientTop;
      const clipX = /hidden|clip/.test(style.overflowX) &&
        (rect.left < left - 1 || rect.right > left + parent.clientWidth + 1);
      const clipY = /hidden|clip/.test(style.overflowY) &&
        (rect.top < top - 1 || rect.bottom > top + parent.clientHeight + 1);
      if (clipX || clipY) {
        report('container-clip', target, describe(parent), clipX && clipY ? 'xy' : clipX ? 'x' : 'y');
        break;
      }
      fixed = style.position === 'fixed';
    }
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    if (hit && !el.contains(hit)) report('center-covered', target, describe(hit));
    if (!hit && rect.x + rect.width / 2 >= 0 && rect.x + rect.width / 2 < innerWidth &&
      rect.y + rect.height / 2 >= 0 && rect.y + rect.height / 2 < innerHeight) {
      report('center-unreachable', target);
    }
  }

  // Use line fragments, not parent boxes. Ignore the unpainted part of ellipsized text.
  function checkText() {
    const activity = root.querySelector('[data-activity-bar]');
    const barStyle = activity && getComputedStyle(activity);
    const opaqueBar = barStyle?.position === 'sticky' && barStyle.opacity === '1'
      && barStyle.backgroundColor.startsWith('rgb(') ? activity : null;
    const fragments: { el: Element; rect: DOMRect; text: string }[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const el = node.parentElement;
      const text = node.textContent?.trim();
      if (!el || !text || !visible(el) || el.closest('svg, script, style')) continue;
      range.selectNodeContents(node);
      for (const line of Array.from(range.getClientRects())) {
        let { left, right, top, bottom } = line;
        for (let parent: Element | null = el; parent; parent = parent.parentElement) {
          const style = getComputedStyle(parent);
          const box = parent.getBoundingClientRect();
          if (style.overflowX !== 'visible') {
            left = Math.max(left, box.left);
            right = Math.min(right, box.right);
          }
          if (style.overflowY !== 'visible') {
            top = Math.max(top, box.top);
            bottom = Math.min(bottom, box.bottom);
          }
        }
        if (right <= left || bottom <= top) continue;
        const rect = new DOMRect(left, top, right - left, bottom - top);
        if (rect.width > 2 && rect.height > 2 && covers(rect, viewport)) fragments.push({ el, rect, text });
      }
    }
    fragments.sort((a, b) => a.rect.top - b.rect.top);
    for (const [index, a] of fragments.entries()) {
      for (let i = index + 1; i < fragments.length && fragments[i].rect.top < a.rect.bottom - 2; i++) {
        const b = fragments[i];
        if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el) || !covers(a.rect, b.rect)) continue;
        // A sticky opaque bar hides scrolled text. Verify the actual paint order at the overlap.
        if (opaqueBar && opaqueBar.contains(a.el) !== opaqueBar.contains(b.el)) {
          const x = (Math.max(a.rect.left, b.rect.left) + Math.min(a.rect.right, b.rect.right)) / 2;
          const y = (Math.max(a.rect.top, b.rect.top) + Math.min(a.rect.bottom, b.rect.bottom)) / 2;
          if (opaqueBar.contains(document.elementFromPoint(x, y))) continue;
        }
        report('text-overlap', describe(a.el, a.rect, a.text), describe(b.el, b.rect, b.text));
      }
    }
  }

  const targets = Array.from(root.querySelectorAll(controls)).filter(visible);
  if (root.matches(controls) && visible(root)) targets.unshift(root);
  const last = new Map<Element, Element>();
  for (const item of root.querySelectorAll(listItems)) {
    if (visible(item) && item.parentElement) last.set(item.parentElement, item);
  }
  scroll(false);
  checkText();
  let lastScroll = 0;
  const main = document.querySelector('main');
  for (const el of targets) {
    // Center in the real scrollports before checking. A partially visible row at
    // the edge of a carousel or outside the initial viewport is normal.
    reveal(el, 'center');
    check(el);
    if (main && Math.abs(main.scrollTop - lastScroll) > main.clientHeight / 2) {
      checkText();
      lastScroll = main.scrollTop;
    }
  }
  for (const item of last.values()) {
    reveal(item, 'end');
    for (const bar of bars) {
      if (bar.contains(item) || item.contains(bar)) continue;
      const bounds = bar.getBoundingClientRect();
      if (!covers(item.getBoundingClientRect(), bounds)) continue;
      // A list followed by another section can still move up past the bar.
      reveal(item, 'start');
      const best = item.getBoundingClientRect();
      if (covers(best, bar.getBoundingClientRect())) {
        report('last-item-under-bar', describe(item, best), describe(bar));
      }
    }
  }
  scroll(true);
  checkText();
  return { issues, controls: targets.length, lists: last.size, bottomNav: !!document.querySelector(nav)?.getClientRects().length,
    scrolled: scrollers.some(el => el.scrollTop > 0 || el.scrollLeft > 0) };
}

// Only for views with no entry point in the current layout. Never change CSS
// to expose a hidden button. React 19 keeps the provider value on an ancestor.
async function openView(page: Page, view: ActiveView, params: ViewParams = {}) {
  await page.evaluate(({ view, params }) => {
    type Fiber = {
      return: Fiber | null;
      memoizedProps?: { value?: { setView?: (view: ActiveView, params: ViewParams) => void; playTrack?: unknown } };
    };
    const app = document.querySelector('.app-container')!;
    const key = Object.keys(app).find(name => name.startsWith('__reactFiber$'));
    let node = key ? (app as unknown as Record<string, Fiber>)[key] : null;
    while (node) {
      const value = node.memoizedProps?.value;
      if (value?.setView && value.playTrack) {
        value.setView(view, params);
        return;
      }
      node = node.return;
    }
    throw new Error('MediaLibraryContext indisponível');
  }, { view, params });
}

for (const [width, height] of sizes) {
  for (const android of width === 1024 ? [true, false] : [width < 1024]) {
    const platform = android ? 'android' : 'electron';
    const size = width + 'x' + height;
    const id = platform + '-' + size;
    test.describe(id, () => {
      test.use({
        viewport: { width, height }, isMobile: android, hasTouch: android,
        userAgent: android ? ANDROID_UA : undefined,
        deviceScaleFactor: 1,
      });
      test('auditoria de layout', async ({ page }) => {
        test.setTimeout(300000);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        page.setDefaultTimeout(3500);
        const dir = path.resolve(output!, id);
        fs.mkdirSync(dir, { recursive: true });
        const screens: object[] = [];
        const findings: Finding[] = [];
        const errors: { screen: string; detail: string }[] = [];
        const seen = new Map<string, Finding>();
        const save = () => fs.writeFileSync(path.join(dir, 'report.json'),
          JSON.stringify({ platform, size, screens, findings, errors }, null, 2));
        const step = async (screen: string, run: () => Promise<void>) => {
          try {
            await run();
          } catch (error) {
            errors.push({ screen, detail: String(error) });
          } finally {
            save();
          }
        };
        const main = page.locator('main');
        const button = (name: string) => main.getByRole('button', { name, exact: true });
        const title = (name: string) => page.getByTitle(name, { exact: true }).filter({ visible: true }).first();
        const click = async (locator: Locator) => {
          // Geometry is checked separately. A blocked trigger must not prevent
          // inspection of the view or overlay it would have opened.
          await locator.evaluate(el => {
            // Only a user-scrollable ancestor may move when positioning a trigger.
            for (let parent = el.parentElement; parent; parent = parent.parentElement) {
              if (!/auto|scroll/.test(getComputedStyle(parent).overflowY)) continue;
              const rect = el.getBoundingClientRect();
              const bounds = parent.getBoundingClientRect();
              parent.scrollBy({ top: rect.y + rect.height / 2 - bounds.y - bounds.height / 2, behavior: 'instant' });
            }
            (el as HTMLElement).click();
          });
        };
        const settle = () => page.evaluate(async () => {
          await document.fonts.ready;
          await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        });
        const measure = async (screen: string, scope = 'body', capture = true) => {
          await page.locator(scope).first().waitFor({ state: 'visible' });
          await settle();
          const screenshot = capture ? screen + '.png' : undefined;
          const take = (file: string) => page.screenshot({ path: path.join(dir, file), animations: 'disabled', timeout: 8000 });
          if (screenshot) {
            await page.locator(scope).first().evaluate(root => {
              for (const el of [root, ...root.querySelectorAll('*')]) {
                if (el.scrollTop || el.scrollLeft) el.scrollTo({ top: 0, left: 0, behavior: 'instant' });
              }
            });
            await take(screenshot);
          }
          const result = await page.evaluate(inspect, { scope, android, player, nav });
          const endScreenshot = screenshot && result.scrolled ? screen + '-fim.png' : undefined;
          screens.push({ screen, screenshot, endScreenshot, controls: result.controls, lists: result.lists, bottomNav: result.bottomNav });
          const group = (selector?: string) => selector?.replace(/:nth-of-type\(\d+\)/g, '');
          for (const issue of result.issues) {
            // The notice and the search suggestions open over the screen on purpose, for a moment.
            const passing = /player-toast|utocomplete|uggestion/;
            if (!passing.test(scope) && passing.test(issue.selector + issue.other?.selector)) continue;
            const key = JSON.stringify([screen, issue.problem, group(issue.selector), group(issue.other?.selector), issue.detail]);
            const existing = seen.get(key);
            if (existing) {
              existing.count++;
              continue;
            }
            const finding = { screen, platform, size, ...issue, count: 1 };
            seen.set(key, finding);
            findings.push(finding);
          }
          if (endScreenshot) await take(endScreenshot);
        };
        const hover = async (screen: string, target: Locator, scope: string) => {
          await step(screen, async () => {
            await target.first().hover();
            try {
              await measure(screen, scope);
            } finally {
              await page.mouse.move(0, 0);
            }
          });
        };
        const closeModal = async () => {
          const close = page.locator(modal).locator('.system-modal-btn.secondary, [aria-label="Fechar seleção de dispositivo"], .system-modal-btn.primary').first();
          await click(close);
          await page.locator(modal).waitFor({ state: 'hidden' });
        };
        const dialog = (screen: string, trigger: Locator) => step(screen, async () => {
          await click(trigger);
          try {
            await measure(screen, modal);
          } finally {
            if (await page.locator(modal).count()) await closeModal();
          }
        });
        const trackMenus = async (screen: string, triggers = main.locator(options)) => {
          const trigger = triggers.first();
          const name = screen + '-opcoes-1';
          await step(name, async () => {
            await click(trigger);
            try {
              await measure(name, menu);
              const add = page.locator(menu).getByText('Adicionar à playlist', { exact: true });
              await click(add);
              await measure(name + '-playlist', menu);
              await dialog(screen + '-editar-musica', page.locator(menu).getByText('Editar metadados'));
              await click(trigger);
              await dialog(screen + '-excluir-musica', page.locator(menu).getByText('Excluir música'));
              await click(trigger);
              await click(add);
              await click(page.locator(submenu).getByTitle(/^Adicionar a /).first());
              await measure(screen + '-adicionar', '.player-toast');
            } finally {
              if (await page.locator(modal).count()) await closeModal();
              if (await page.locator(submenu).count()) await page.keyboard.press('Escape');
              if (await page.locator(menu).count()) await page.keyboard.press('Escape');
            }
          });
        };
        const createMenu = async (screen: string, trigger: Locator, scope: string) => {
          await click(trigger);
          await measure(screen, scope);
          await dialog(screen + '-criar', page.locator(scope).getByText('Criar Playlist', { exact: true }));
        };
        const exportDialog = async (screen: string, label: string) => {
          await click(button(label));
          try {
            await measure(screen + '-exportando', modal);
          } finally {
            await page.evaluate(() => window.dispatchEvent(new Event('audit-export-complete')));
          }
          await page.getByText('Exportação Concluída').waitFor();
          await measure(screen + '-exportado', modal);
          await closeModal();
        };
        const navigate = async (view: ActiveView, target: Locator, params?: ViewParams) => {
          if (await target.isVisible()) await click(target);
          else await openView(page, view, params);
          await settle();
        };

        try {
          const seed = await prepare(page, android);
          await step('inicio-vazio', () => measure('inicio-vazio'));
          if (android) {
            await step('inicio-importar', () => dialog('inicio-importar', button('Importar pasta')));
          }
          await seed();
          await step('inicio', async () => {
            if (!android) await title('Baixar recomendação').waitFor();
            await measure('inicio');
            if (!android) {
              await hover('inicio-hover', main.locator('[class*="gridCards"] [class*="cardImgContainer"]').first(), 'main [class*="gridCards"] > [class*="card"]');
              await dialog('inicio-baixar', main.getByText('Primeira Canção', { exact: true }).first());
              await click(main.getByRole('region', { name: 'Playlists recomendadas para você' }).getByRole('button').first());
              await main.getByRole('heading', { name: 'Playlist online' }).waitFor();
              await main.locator('tbody tr').first().waitFor();
              await measure('inicio-playlist-recomendada');
              await click(button('Voltar'));
              await button('Tudo').waitFor();
            }
            for (const category of ['Playlists', 'Álbuns', 'Artistas', 'Gêneros', 'Mais tocadas', 'Recentes']) {
              await click(button(category));
              await measure('inicio-' + category.toLowerCase().replace(' ', '-'));
            }
          });
          await step('biblioteca', async () => {
            await navigate('library', page.locator('aside, ' + nav).getByRole('button', { name: 'Sua biblioteca', exact: true }).filter({ visible: true }).first());
            await main.getByText(playlist, { exact: true }).waitFor();
            await measure('biblioteca');
            await click(main.getByTitle('Buscar', { exact: true }));
            await measure('biblioteca-busca');
            await click(main.locator('.clear-btn'));
            await createMenu('biblioteca-adicionar', title('Adicionar'), '[class*="libraryPlusDropdown"]');
            await click(main.getByRole('button', { name: 'Opções de ' + playlist }));
            await measure('biblioteca-opcoes', '.openfy-sheet');
            await dialog('biblioteca-excluir', page.getByTitle('Excluir playlist'));
          });
          if (!android) {
            await step('lateral', async () => {
              await createMenu('lateral-adicionar', page.locator('aside button[title^="Criar playlist"]'), '[class*="createDropdown"]');
              const more = page.locator('aside').getByRole('button', { name: 'Opções de ' + playlist });
              await hover('lateral-hover', more, 'aside [class*="mobileLibraryItem"]:has(button[aria-label^="Opções de"])');
              await click(more);
              await dialog('lateral-excluir', page.getByTitle('Excluir playlist'));
            });
          }
          await step('busca-local', async () => {
            await navigate('search', page.locator('aside, ' + nav).getByRole('button', { name: 'Buscar', exact: true }).filter({ visible: true }).first());
            await page.getByPlaceholder(/O que você quer/).fill('Faixa');
            await main.locator('tbody tr').first().waitFor();
            await click(main.locator('tbody tr').filter({ hasText: /Faixa 1 —/ }));
            await page.locator(player).getByText(/Faixa 1 —/).waitFor();
            await measure('busca-local');
            await trackMenus('busca-local');
          });
          await step('busca-online', async () => {
            await click(button('Fonte de teste'));
            const input = main.getByPlaceholder(android ? /colar um endereço/i : /Pesquisar (músicas|ou colar um endereço)/i);
            await input.focus();
            await input.fill('Viagem');
            if (!android) {
              await page.getByText('Viagem de verão', { exact: true }).waitFor();
              await measure('busca-sugestoes', 'main [class*="autocomplete"]');
              await input.fill('https://example.com/playlist/' + MOCK_ONLINE_PLAYLIST.id);
              await page.getByText('Playlist Detectada').waitFor();
              await measure('busca-endereco', 'main [class*="autocomplete"]');
              await input.fill('Viagem');
            }
            await input.press('Enter');
            await main.getByText('Primeira Canção', { exact: true }).first().waitFor();
            await input.evaluate(el => el.blur());
            await page.locator('main [class*="autocomplete"]').waitFor({ state: 'hidden' });
            await measure('busca-online');
            await dialog('busca-baixar', main.getByText('Primeira Canção', { exact: true }).first());
            for (const category of ['Artistas', 'Músicas', 'Álbuns', 'Playlists']) {
              await click(button(category));
              await measure('busca-' + category.toLowerCase());
              if (category === 'Artistas' && android) {
                await click(main.getByText('Dream Evil', { exact: true }));
                await main.getByRole('heading', { name: 'Dream Evil' }).waitFor();
                await measure('busca-artista-online');
                await click(button('Músicas'));
                await input.fill('Viagem');
                await input.press('Enter');
                await main.getByText('Quarta Canção').waitFor();
              }
              if (category === 'Álbuns' || category === 'Playlists') {
                await click(main.locator('[class*="gridCards"] > [class*="card"]').first());
                await main.locator(android ? 'ol > li' : 'tbody tr').first().waitFor();
                await measure(category === 'Álbuns' ? 'album-online' : 'playlist-online');
                await click(button('Voltar'));
                await input.waitFor();
              }
            }
          });
          if (!android) {
            await step('playlist-endereco', async () => {
              await navigate('search', page.locator('aside').getByRole('button', { name: 'Buscar', exact: true }));
              const input = main.getByPlaceholder(/Pesquisar (músicas|ou colar um endereço)/i);
              if (!await input.isVisible()) await click(button('Fonte de teste'));
              await input.fill('https://example.com/playlist/' + MOCK_ONLINE_PLAYLIST.id);
              await input.press('Enter');
              await main.getByText('Música Teste 1', { exact: true }).waitFor();
              await measure('playlist-endereco');
            });
          }
          await step('downloads', async () => {
            if (android) {
              await page.evaluate(() => {
                const native = (window as unknown as NativeWindow).__native;
                native.fail = { code: 'EXTRACTOR_OUTDATED' };
              });
              if (!await button('Músicas').isVisible()) {
                await navigate('search', page.locator('aside, ' + nav).getByRole('button', { name: 'Buscar', exact: true }).filter({ visible: true }).first());
                const input = main.getByPlaceholder(/colar um endereço/i);
                if (!await input.isVisible()) await click(button('Fonte de teste'));
                await input.fill('Viagem');
                await input.press('Enter');
              }
              await click(button('Músicas'));
              const failed = main.getByRole('row', { name: /Segunda Canção/ });
              await click(failed.getByTitle('Baixar música'));
              await failed.locator('summary').waitFor();
              await click(failed.locator('summary'));
              await measure('busca-erro-download');
              await page.evaluate(() => { (window as unknown as NativeWindow).__native.hold = true; });
              // Each click takes a button away, so the list is read again.
              while (await main.getByTitle('Baixar música').count()) await click(main.getByTitle('Baixar música').first());
              await click(main.locator('[data-activity-bar]').getByRole('button', { name: /\d+ downloads?.*com erro/i }));
              await main.getByRole('heading', { name: 'Downloads' }).waitFor();
              await click(main.getByRole('listitem', { name: 'Segunda Canção' }).locator('summary'));
              await measure('downloads');
            } else {
              await button('Baixar Playlist Completa').waitFor();
              await dialog('playlist-online-download', button('Baixar Playlist Completa'));
              await measure('downloads-lateral', 'aside .download-queue-panel');
            }
          });
          for (const [view, name, label] of [
            ['album', album, 'album'], ['artist', artist, 'artista'], ['playlist', playlist, 'playlist'],
          ] as const) {
            await step(label, async () => {
              await navigate('library', page.locator('aside, ' + nav).getByRole('button', { name: 'Sua biblioteca', exact: true }).filter({ visible: true }).first());
              await main.getByText(playlist, { exact: true }).waitFor();
              await click(main.getByText(name.split('/').pop()!, { exact: true }).first());
              await main.locator(options).first().waitFor();
              await measure(label);
              if (view === 'playlist') {
                if (!android) await hover('playlist-hover', main.getByTitle('Opções').first(), 'main tbody tr');
                await dialog('playlist-editar', title('Editar playlist'));
                if (!android) await dialog('playlist-sincronizar', button('Sincronizar'));
              }
              if (view === 'album') await dialog('album-excluir', button('Excluir Álbum'));
              if (!android && (view === 'playlist' || view === 'album')) {
                await step(label + '-exportar', () => exportDialog(label, view === 'playlist' ? 'Exportar Playlist' : 'Exportar Álbum'));
              }
              await trackMenus(label);
            });
          }
          await step('curtidas', async () => {
            await navigate('home', page.locator('aside, ' + nav).getByRole('button', { name: 'Início', exact: true }).filter({ visible: true }).first());
            await button('Favoritas').waitFor();
            await click(button('Favoritas'));
            await main.locator('tbody tr').first().waitFor();
            await measure('curtidas');
          });
          await step('configuracoes', async () => {
            await navigate('settings', page.getByTitle(/Configurações/).filter({ visible: true }).first());
            await main.getByRole('tab').first().waitFor();
            await measure('configuracoes-biblioteca');
            await dialog('configuracoes-remover-pasta', main.getByTitle('Remover pasta').first());
            for (const tab of ['Reprodução', 'Integrações', 'Aplicativo']) {
              await click(main.getByRole('tab', { name: tab }));
              await measure('configuracoes-' + tab.toLowerCase());
            }
          });
          const mobilePlayer = width <= 768 || height <= 500;
          const openPlayer = width <= 768 ? page.getByLabel('Abrir player') : title('Tela cheia');
          await step('fila', async () => {
            if (width <= 768) {
              await click(openPlayer);
              await click(page.getByLabel('Mostrar fila de reprodução'));
            } else {
              await navigate('queue', title('Fila de reprodução'));
            }
            await main.getByRole('heading', { name: 'Fila de reprodução' }).waitFor();
            await measure('fila');
          });
          await step('letra', async () => {
            if (mobilePlayer) {
              await click(openPlayer);
              await click(page.getByRole('button', { name: 'Mostrar letras da música' }));
              await measure('letra', 'dialog[aria-label="Letra da música"]');
              await click(page.getByLabel('Fechar letra', { exact: true }));
              await click(page.getByLabel('Fechar player'));
            } else {
              await navigate('lyrics', page.locator(player + ' [class*="trackTitle"]'));
              await title('Fechar letras').waitFor();
              await measure('letra');
            }
          });
          if (!android || width > 768) {
            await step('player', () => trackMenus('player', page.locator('[title="Opções da música atual"]')));
          }
          if (!android) {
            await step('transmissao', () => dialog('transmissao', title('Transmitir para TV / Dispositivo')));
          }
          await step('tela-cheia', async () => {
            await click(openPlayer);
            const close = page.getByLabel(mobilePlayer ? 'Fechar player' : 'Sair da tela cheia');
            await close.waitFor();
            await measure('tela-cheia');
            if (android && width <= 768) {
              await trackMenus('player', page.getByRole('region', { name: 'Player' }).getByTitle('Opções da música atual'));
            }
            await click(close);
          });
          if (!android) {
            await step('mini-player', async () => {
              await click(title('Minimizar para Mini Player'));
              await measure('mini-player', '.mini-player-container');
              await hover('mini-player-restaurar', page.locator('[class*="coverWrapper"]'), '.mini-player-container');
            });
          }
        } catch (error) {
          errors.push({ screen: 'preparacao', detail: String(error) });
        } finally {
          save();
        }
        if (errors.length || findings.length) {
          throw new Error(id + ' — ' + errors.length + ' falhas de cobertura e ' + findings.length +
            ' problemas de layout. Consulte ' + path.join(dir, 'report.json'));
        }
      });
    });
  }
}
