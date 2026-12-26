import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { dragTime, expect, makeFile, media, openClip, resultLength, test, tool, withoutDialogs } from './app.ts';

test.beforeEach(({ page }) => withoutDialogs(page));

const length = (page: Page, seconds: number) => expect.poll(() => resultLength(page)).toBeCloseTo(seconds, 1);
/** Projects are saved a moment after the last change. */
const saved = (page: Page, cuts: number) => expect.poll(() => page.evaluate(() => new Promise<number>((resolve) => {
  const opening = indexedDB.open('kurokorec', 1);
  opening.onsuccess = () => {
    const request = opening.result.transaction('kv').objectStore('kv').get('project');
    request.onsuccess = () => {
      opening.result.close();
      resolve(request.result?.project.segments.filter((s: { cut: boolean }) => s.cut).length ?? -1);
    };
  };
}))).toBe(cuts);

test('a reload brings everything back', async ({ page }) => {
  await openClip(page);
  await dragTime(page, 0, 0.25);
  await page.keyboard.press('Delete');
  await length(page, 3);
  await saved(page, 1);
  await page.reload();
  await expect(page.locator('.tl__track')).toBeVisible();
  await length(page, 3);
  await expect(page.getByLabel('Name of the recording')).toHaveValue('quarters');
});

test('the start page offers the last project, and forgets it when asked to', async ({ page }) => {
  await openClip(page);
  await dragTime(page, 0, 0.5);
  await page.keyboard.press('Delete');
  await saved(page, 1);
  await page.goBack();
  await expect(page.locator('.launcher__record')).toBeVisible();
  await expect(page.locator('.resume')).toContainText('quarters');
  await expect(page.locator('.resume img')).toBeVisible();
  await page.goForward();
  await length(page, 2);
  await page.getByRole('link', { name: 'KurokoRec home' }).click();
  // In a new visit, as if the browser had been closed.
  await page.goto('about:blank');
  await page.goto('');
  await page.locator('.resume').getByRole('button', { name: 'Open' }).click();
  await length(page, 2);
  await page.goBack();
  await page.locator('.resume').getByRole('button', { name: 'Discard' }).click();
  await expect(page.locator('.resume')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.launcher__record')).toBeVisible();
  await saved(page, -1);
  await expect(page.locator('.resume')).toHaveCount(0);
});

test('files can be dropped anywhere, also in place of what is open', async ({ page }) => {
  await openClip(page);
  await tool(page, 'Crop');
  await expect(page.getByLabel('Width')).toHaveValue('320');
  const data = (await readFile(media('orders.mp4'))).toString('base64');
  const files = await page.evaluateHandle((data) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], 'orders.mp4', { type: 'video/mp4' }));
    return transfer;
  }, data);
  await page.dispatchEvent('body', 'dragenter', { dataTransfer: files });
  await expect(page.getByText('Drop to open')).toBeVisible();
  await page.dispatchEvent('body', 'drop', { dataTransfer: files });
  await expect(page.getByText('Drop to open')).toBeHidden();
  await expect(page.getByLabel('Name of the recording')).toHaveValue('orders');
  await length(page, 9);
});

test.describe('two tabs', () => {
  test('do not delete each other’s recordings', async ({ page, context }) => {
    const record = async (tab: Page) => {
      await tab.goto('');
      await tab.locator('.tile', { hasText: 'Whiteboard' }).click();
      await tab.getByLabel('Only record while drawing').uncheck();
      await tab.getByRole('button', { name: 'Start recording' }).click();
      await tab.mouse.move(300, 300);
      await tab.mouse.down();
      await tab.mouse.move(700, 400, { steps: 20 });
      await tab.mouse.up();
      await tab.getByRole('button', { name: 'Stop', exact: true }).click();
      await expect(tab.locator('.tl__track')).toBeVisible();
      await saved(tab, 0);
    };
    await record(page);
    const other = await context.newPage();
    await withoutDialogs(other);
    await record(other);
    const names = await other.evaluate(async () => {
      const found: string[] = [];
      for await (const name of (await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings')).keys()) found.push(name);
      return found;
    });
    expect(names).toHaveLength(2);
    // The first tab can still read its own.
    await page.bringToFront();
    await makeFile(page, { format: 'GIF' });
  });
});

test.describe('with the service worker', () => {
  test.use({ serviceWorkers: 'allow' });
  const installed = (page: Page) => page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    // The first page takes over once the worker claims it.
    while (!navigator.serviceWorker.controller) await new Promise((resolve) => setTimeout(resolve, 50));
  });

  test('everything works without a connection, in every language', async ({ page, context }) => {
    await page.goto('');
    await installed(page);
    await context.setOffline(true);
    await page.reload();
    await openClip(page);
    await makeFile(page, { format: 'WebP' });
    await page.keyboard.press('Escape');
    await page.goto('vi/');
    await expect(page.locator('.launcher__record strong')).toHaveText('Quay màn hình');
    await page.locator('.lang__button').click();
    await page.locator('#lang-menu a', { hasText: '日本語' }).click();
    await expect(page.locator('.launcher__record strong')).toHaveText('画面を録画');
  });

  test('takes files from the share sheet of other apps', async ({ page }) => {
    await page.goto('');
    await installed(page);
    const data = (await readFile(media('quarters.webm'))).toString('base64');
    const received = await page.evaluate(async (data) => {
      const form = new FormData();
      form.append('files', new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], 'von unterwegs 旅.webm', { type: 'video/webm' }));
      return (await fetch('share', { method: 'POST', body: form, redirect: 'manual' })).type;
    }, data);
    expect(received).toBe('opaqueredirect');
    // A real share opens the address it is redirected to.
    await page.goto('about:blank');
    await page.goto('?start=shared');
    await expect(page.locator('.tl__track')).toBeVisible();
    await expect(page.getByLabel('Name of the recording')).toHaveValue('von unterwegs 旅');
    expect(page.url()).not.toContain('start=');
  });

  test('shortcuts lead straight to the whiteboard', async ({ page }) => {
    await page.goto('?start=board');
    await expect(page.locator('main.board')).toBeVisible();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page.locator('.launcher__record')).toBeVisible();
  });
});
