import { readFile } from 'node:fs/promises';
import { expect, media, test } from './app.ts';

const LANGUAGES = [
  { tag: 'en-US', path: '', lang: 'en', name: 'English', record: 'Record screen' },
  { tag: 'ja-JP', path: 'ja/', lang: 'ja', name: '日本語', record: '画面を録画' },
  { tag: 'zh-CN', path: 'zh/', lang: 'zh-Hans', name: '简体中文', record: '录制屏幕' },
  { tag: 'ko-KR', path: 'ko/', lang: 'ko', name: '한국어', record: '화면 녹화' },
  { tag: 'vi-VN', path: 'vi/', lang: 'vi', name: 'Tiếng Việt', record: 'Quay màn hình' },
];
const ORIGIN = 'https://github30.github.io/opus56-stg/';

for (const { tag, path, lang, name, record } of LANGUAGES) {
  test.describe(`a browser set to ${tag}`, () => {
    test.use({ locale: tag });
    test('gets its own language', async ({ page, baseURL }) => {
      await page.goto('');
      await expect(page).toHaveURL(baseURL + path);
      await expect(page.locator('html')).toHaveAttribute('lang', lang);
      await expect(page.locator('.lang__button')).toContainText(name);
      await expect(page.locator('.launcher__record strong')).toHaveText(record);
    });
  });
}

test.describe('a browser set to a language that is not there', () => {
  test.use({ locale: 'fr-FR' });
  test('gets English', async ({ page, baseURL }) => {
    await page.goto('');
    await expect(page.locator('.launcher__record strong')).toHaveText('Record screen');
    expect(page.url()).toBe(baseURL);
  });
});

test('the language menu shows five flags, works with the keyboard, and is remembered', async ({ page, baseURL }) => {
  await page.goto('');
  const button = page.locator('.lang__button');
  await button.focus();
  await page.keyboard.press('Enter');
  const links = page.locator('#lang-menu a');
  await expect(links).toHaveCount(5);
  await expect(page.locator('#lang-menu a svg.flag')).toHaveCount(5);
  await expect(links.filter({ hasText: 'English' })).toBeFocused();
  // From English to the next one, whichever that is, and to the last.
  await page.keyboard.press('End');
  await expect(links.last()).toBeFocused();
  await page.keyboard.press('Home');
  await expect(links.first()).toBeFocused();
  await links.filter({ hasText: '한국어' }).click();
  await expect(page.locator('.launcher__record strong')).toHaveText('화면 녹화');
  await expect(page).toHaveURL(`${baseURL}ko/`);
  await expect(page.locator('html')).toHaveAttribute('lang', 'ko');
  await expect(page).toHaveTitle(/KurokoRec/);
  await expect(page.locator('#lang-menu')).toBeHidden();
  // The choice counts more than the language of the browser.
  await page.goto('about:blank');
  await page.goto('');
  await expect(page).toHaveURL(`${baseURL}ko/`);
});

test('light and dark follow the system until one is chosen', async ({ page }) => {
  const back = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('');
  const light = await back();
  await page.emulateMedia({ colorScheme: 'dark' });
  const dark = await back();
  expect(dark).not.toBe(light);
  await page.getByRole('button', { name: 'Switch between light and dark' }).click();
  expect(await back()).toBe(light);
  await page.reload();
  expect(await back()).toBe(light);
});

for (const { path, name } of LANGUAGES) {
  test(`${name}: nothing sticks out at any size`, async ({ page, context }) => {
    await context.addInitScript(() => localStorage.setItem('kr.lang', location.pathname.split('/')[2] || 'en'));
    for (const [width, height] of [[320, 568], [390, 844], [844, 390], [768, 1024], [1024, 768], [1440, 900], [2560, 1440]]) {
      await page.setViewportSize({ width, height });
      await page.goto(path);
      const out = await page.evaluate(() => {
        const wide = document.documentElement.clientWidth;
        const found = [...document.querySelectorAll<HTMLElement>('body *')].filter((e) => {
          const { left, right, width } = e.getBoundingClientRect();
          // Tables may scroll inside their own frame.
          return width > 0 && (right > wide + 1 || left < -1) && !e.closest('.table, .scroll, [popover], .skip, svg, .curtain, .demo');
        });
        return { sideways: document.documentElement.scrollWidth - wide, found: found.slice(0, 3).map((e) => `${e.tagName}.${e.className}`) };
      });
      expect(out, `${width}×${height}`).toEqual({ sideways: 0, found: [] });
      await page.locator('.lang__button').click();
      const menu = (await page.locator('#lang-menu').boundingBox())!;
      expect(menu.x >= 0 && menu.x + menu.width <= width && menu.y >= 0 && menu.y + menu.height <= height, `menu at ${width}×${height}`).toBe(true);
    }
  });
}

test.describe('without scripts', () => {
  test.use({ javaScriptEnabled: false });
  test('search engines, link previews and assistants find what they need', async ({ page, request, baseURL }) => {
    const local = (url: string) => url.replace(ORIGIN, baseURL!);
    for (const { path, lang } of LANGUAGES) {
      await page.goto(path);
      const head = await page.evaluate(() => ({
        lang: document.documentElement.lang,
        title: document.title,
        description: document.querySelector<HTMLMetaElement>('meta[name=description]')!.content,
        canonical: document.querySelector<HTMLLinkElement>('link[rel=canonical]')!.href,
        alternates: [...document.querySelectorAll<HTMLLinkElement>('link[rel=alternate][hreflang]')].map((l) => l.hreflang),
        image: document.querySelector<HTMLMetaElement>('meta[property="og:image"]')!.content,
        manifest: document.querySelector('link[rel=manifest]')!.getAttribute('href')!,
        data: document.querySelector('script[type="application/ld+json"]')!.textContent!,
        headings: [...document.querySelectorAll('h1')].length,
        words: document.body.innerText.length,
      }));
      expect(head.lang).toBe(lang);
      expect(head.canonical).toBe(ORIGIN + path);
      expect(head.alternates.sort()).toEqual(['en', 'ja', 'ko', 'vi', 'x-default', 'zh-Hans']);
      expect(head.headings).toBe(1);
      // The text is in the page itself, for everyone who does not run scripts.
      expect(head.words).toBeGreaterThan(1500);
      expect(JSON.parse(head.data)['@graph'].map((item: { '@type': string }) => item['@type'])).toEqual(['WebSite', 'WebApplication', 'HowTo', 'FAQPage']);
      const image = await request.get(local(head.image));
      expect(image.headers()['content-type']).toBe('image/png');
      const bytes = await image.body();
      expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1200, 630]);
      const manifest = await (await request.get(head.manifest)).json();
      expect(manifest).toMatchObject({ display: 'fullscreen', lang });
      for (const icon of manifest.icons) expect((await request.get(new URL(icon.src, baseURL).href)).ok(), icon.src).toBe(true);
    }
    const map = await (await request.get('sitemap.xml')).text();
    for (const { path } of LANGUAGES) expect(map).toContain(`<loc>${ORIGIN}${path}</loc>`);
    expect(await (await request.get('robots.txt')).text()).toContain(`Sitemap: ${ORIGIN}sitemap.xml`);
    const words = await (await request.get('llms.txt')).text();
    expect(words).toMatch(/^# KurokoRec\n/);
    for (const [, link] of words.matchAll(/\]\((https?:[^)]+)\)/g)) if (link.startsWith(ORIGIN)) expect((await request.get(local(link))).ok(), link).toBe(true);
  });
});

test('with reduced motion nothing moves by itself', async ({ page }) => {
  const moving = () => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length);
  await page.goto('');
  expect(await moving()).toBeGreaterThan(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(moving).toBe(0);
});

test('devices that cannot record the screen get what works there', async ({ page }) => {
  await page.addInitScript(() => Reflect.deleteProperty(MediaDevices.prototype, 'getDisplayMedia'));
  await page.goto('');
  await expect(page.locator('.launcher__record')).toBeHidden();
  await expect(page.locator('.launcher__note')).toBeVisible();
  await page.setInputFiles('input[type=file]', media('quarters.webm'));
  await expect(page.locator('.tl__track')).toBeVisible();
});

test('the app can be installed when the browser offers it', async ({ page }) => {
  await page.goto('');
  const button = page.getByRole('button', { name: 'Install app' });
  await expect(button).toHaveCount(0);
  const asked = await page.evaluateHandle(() => {
    const times: number[] = [];
    const prompt = async () => void times.push(performance.now());
    dispatchEvent(Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt }));
    return times;
  });
  await button.click();
  expect(await asked.evaluate((times) => times.length)).toBe(1);
  // An offer can only be used once.
  await expect(button).toHaveCount(0);
});

test.describe('files that cannot be opened', () => {
  test.use({ allowed: [/unsupported|broken|empty/] });
  test('are turned down kindly', async ({ page }) => {
    await page.goto('');
    const refused = async (name: string, mimeType: string, buffer: Buffer) => {
      await page.setInputFiles('input[type=file]', { name, mimeType, buffer });
      await expect(page.locator('.toast--error').last()).toHaveText(/cannot be opened|may be damaged|no picture in this file/);
      await page.locator('.toast--error').getByRole('button', { name: 'Close' }).click();
      await expect(page.locator('.launcher__record')).toBeVisible();
    };
    await refused('notes.mp4', 'video/mp4', Buffer.from('just text'));
    await refused('broken.gif', 'image/gif', Buffer.from('GIF89a and then nothing that makes sense'));
    await refused('empty.png', 'image/png', Buffer.alloc(0));
    // Half a file, as after an interrupted download.
    const whole = await readFile(media('orders.mp4'));
    await refused('half.mp4', 'video/mp4', whole.subarray(0, 3000));
  });
});
