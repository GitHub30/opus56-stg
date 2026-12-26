// Draws the icons, the preview images for links and the screenshots into public/. The results are committed.
// npm run build && npm run assets [icons|og|screens]. The previews need fonts for all five languages (fonts-noto-cjk).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { LOCALE_INFO, LOCALES } from '../src/i18n/locales.ts';
import { serve } from './serve.mjs';

const root = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const wanted = process.argv.slice(2);
const HOOD = readFileSync(root('src/ui/Logo.tsx'), 'utf8').match(/HOOD = '([^']+)'/)[1];
const [INK, PERSIMMON, MOSS] = ['#141414', '#f0642d', '#007a55'];
for (const folder of ['icons', 'og', 'screens']) mkdirSync(root(`public/${folder}`), { recursive: true });

const figure = `<path d="${HOOD}" fill="${INK}"/><circle cx="24" cy="21.5" r="5.6" fill="${PERSIMMON}"/>`;
const svg = (inner, size) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"${size ? ` width="${size}" height="${size}" style="display:block"` : ''}>${inner}</svg>`;
const rounded = `<rect width="48" height="48" rx="11" fill="${PERSIMMON}"/>${figure}`;
/** Fills the square, for systems that cut out their own shape. */
const square = `<rect width="48" height="48" fill="${PERSIMMON}"/>${figure}<rect x="5" y="42.4" width="38" height="6" fill="${INK}"/>`;
/** Everything that matters lies within the middle 80 %, and the shoulders run on to the edge. */
const maskable = `<rect width="48" height="48" fill="${PERSIMMON}"/><g transform="translate(24 24) scale(.76) translate(-24 -22)">${figure}<rect x="5" y="42.4" width="38" height="20" fill="${INK}"/></g>`;

async function icons(browser) {
  writeFileSync(root('public/icons/icon.svg'), svg(rounded));
  const draw = async (name, inner, size) => {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(`<style>body{margin:0}</style>${svg(inner, size)}`);
    await page.screenshot({ path: root(`public/icons/${name}`), omitBackground: true });
    await page.close();
  };
  await Promise.all([
    draw('icon-32.png', rounded, 32), draw('icon-192.png', rounded, 192), draw('icon-512.png', rounded, 512),
    draw('maskable-512.png', maskable, 512), draw('apple-touch-icon.png', square, 180),
  ]);
}

/** The curtain drawn to one side: its stripes get narrower the further they are gathered. */
function drawn(from, to) {
  const colors = [MOSS, PERSIMMON, INK];
  let html = '';
  for (let x = from, i = 0; x < to; i++) {
    const width = Math.max(7, 46 * 0.86 ** i);
    html += `<i style="left:${x}px;width:${Math.min(width, to - x) + 0.5}px;background:${colors[i % 3]}"></i>`;
    x += width;
  }
  return html;
}

async function previews(browser) {
  const FONTS = { ja: 'Noto Sans CJK JP', zh: 'Noto Sans CJK SC', ko: 'Noto Sans CJK KR' };
  await Promise.all(LOCALES.map(async (locale) => {
    const { page: text } = await import(`../src/i18n/${locale}/page.ts`);
    const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
    const font = FONTS[locale] ?? 'Inter';
    await page.setContent(`<html lang="${locale}"><style>
      *{box-sizing:border-box;margin:0}body{width:1200px;height:630px;overflow:hidden;position:relative;background:#f4f5f4;color:#161817;font-family:Inter,'${font}',sans-serif}
      .name{position:absolute;left:72px;top:60px;display:flex;align-items:center;gap:18px;font-size:34px;font-weight:700;letter-spacing:-.02em}
      h1{position:absolute;left:72px;top:0;bottom:0;margin:auto 0;height:fit-content;width:690px;padding-top:14px;font-family:${FONTS[locale] ? `'${font}'` : 'Inter'},sans-serif;font-size:${FONTS[locale] ? 74 : 72}px;line-height:1.2;font-weight:${FONTS[locale] ? 900 : 800};letter-spacing:${FONTS[locale] ? '-.01em' : '-.035em'};text-wrap:balance;word-break:${locale === 'ko' ? 'keep-all' : 'normal'}}
      .formats{position:absolute;left:72px;bottom:62px;font-size:27px;font-weight:600;color:#575e5b;display:flex;gap:26px}
      .stage{position:absolute;left:800px;top:0;right:0;bottom:0;overflow:hidden}.stage>i{position:absolute;top:0;bottom:0}
    </style><div class="name">${svg(rounded, 62)}KurokoRec</div><h1>${text.hero.title}</h1>
    <div class="formats"><span>GIF</span><span>MP4</span><span>WebM</span><span>WebP</span><span>APNG</span></div>
    <div class="stage">${drawn(0, 400)}</div></html>`);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: root(`public/og/${locale}.png`) });
    await page.close();
  }));
}

/** The real editor with a made-up recording. */
async function screens(browser) {
  const site = await serve(0);
  const clip = root('tests/media/orders.mp4');
  const start = async (options, path = LOCALE_INFO.en.path) => {
    const context = await browser.newContext({ locale: 'en', colorScheme: 'light', reducedMotion: 'reduce', ...options });
    const page = await context.newPage();
    await page.goto(site.url + path);
    await page.setInputFiles('input[type=file]', clip);
    await page.waitForSelector('.tl__strip canvas, .tl__track');
    return page;
  };
  const tool = (page, name) => page.getByRole('button', { name, exact: true }).click();
  const drag = async (page, from, to) => {
    const box = await page.locator('.stage__fit').boundingBox();
    const at = ([x, y]) => [box.x + (x / 1280) * box.width, box.y + (y / 800) * box.height];
    await page.mouse.move(...at(from));
    await page.mouse.down();
    await page.mouse.move(...at([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]), { steps: 4 });
    await page.mouse.move(...at(to), { steps: 4 });
    await page.mouse.up();
  };
  const arrange = async (page) => {
    await tool(page, 'Speed');
    await page.getByRole('button', { name: 'Cut these parts' }).click();
    await tool(page, 'Hide');
    await page.getByRole('radio', { name: 'Solid' }).click();
    await drag(page, [590, 206], [850, 690]);
    await tool(page, 'Point out');
    await page.getByRole('radio', { name: 'Arrow' }).click();
    await drag(page, [860, 400], [1070, 306]);
  };
  await Promise.all([
    (async () => {
      const page = await start({ viewport: { width: 1280, height: 800 } });
      await arrange(page);
      await page.waitForTimeout(600);
      await page.screenshot({ path: root('public/screens/desktop.png') });
    })(),
    (async () => {
      const page = await start({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
      await arrange(page);
      await page.waitForTimeout(600);
      await page.screenshot({ path: root('public/screens/mobile.png') });
    })(),
  ]);
  site.close();
}

const browser = await chromium.launch();
try {
  const jobs = { icons, og: previews, screens };
  await Promise.all(Object.entries(jobs).filter(([name]) => !wanted.length || wanted.includes(name)).map(([, run]) => run(browser)));
} finally {
  await browser.close();
}
