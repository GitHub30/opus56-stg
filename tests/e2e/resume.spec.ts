import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { download, dragTime, expect, makeFile, media, openClip, resultLength, test, tool, withoutDialogs } from './app.ts';

test.beforeEach(({ page }) => withoutDialogs(page));

const length = (page: Page, seconds: number) => expect.poll(() => resultLength(page)).toBeCloseTo(seconds, 1);

interface Kept { name: string; cuts: number; footage: string; picture: boolean }
/** What would still be there on the next visit, the latest project first, and the footage in both kinds of storage. */
const storage = (page: Page) => page.evaluate(async () => {
  const db = await new Promise<IDBDatabase>((resolve) => {
    const opening = indexedDB.open('kurokorec', 1);
    opening.onsuccess = () => resolve(opening.result);
  });
  const store = db.transaction('kv').objectStore('kv');
  const [keys, values] = await Promise.all([store.getAllKeys(), store.getAll()].map((request) => new Promise<any[]>((resolve) => (request.onsuccess = () => resolve(request.result)))));
  db.close();
  const projects = values.filter((_, i) => keys[i].startsWith('project:')).sort((a, b) => b.savedAt - a.savedAt)
    .map(({ name, footage, project, image }): Kept => ({ name, footage, cuts: project.segments.filter((s: { cut: boolean }) => s.cut).length, picture: image?.size > 0 }));
  const footage = keys.filter((key) => key.startsWith('files:'));
  try {
    for await (const name of (await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings')).keys()) footage.push(name);
  } catch {
    // Nothing has been recorded.
  }
  return { projects, footage };
});
/** Projects are saved a moment after the last change. */
const saved = (page: Page, cuts: number) => expect.poll(async () => (await storage(page)).projects[0]?.cuts).toBe(cuts);
const listed = (page: Page) => page.locator('.projects li');
/** As if the browser had been closed in between. */
const visitAgain = async (page: Page) => {
  await page.goto('about:blank');
  await page.goto('');
};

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

test('the start page leads back to earlier projects', async ({ page }) => {
  await openClip(page);
  await dragTime(page, 0, 0.5);
  await page.keyboard.press('Delete');
  await saved(page, 1);
  await page.goBack();
  await expect(page.locator('.launcher__record')).toBeVisible();
  await expect(listed(page)).toContainText('quarters');
  await expect(listed(page).locator('img')).toBeVisible();
  await page.goForward();
  await length(page, 2);
  await page.getByRole('link', { name: 'KurokoRec home' }).click();
  await openClip(page, 'orders.mp4');
  await saved(page, 0);
  await visitAgain(page);
  await expect(listed(page)).toHaveCount(2);
  await expect(listed(page).first()).toContainText('orders');
  await listed(page).nth(1).getByRole('button').first().click();
  await length(page, 2);
  // Opening one is no edit: it stays where it was.
  await page.goBack();
  await expect(listed(page).first()).toContainText('orders');
  // Forward also works when the page has been loaded anew.
  await page.reload();
  await page.goForward();
  await length(page, 2);
});

test('what was changed right before leaving the editor is kept', async ({ page }) => {
  await openClip(page);
  await dragTime(page, 0, 0.5);
  await page.keyboard.press('Delete');
  await page.goBack();
  await saved(page, 1);
  await visitAgain(page);
  expect((await storage(page)).projects).toMatchObject([{ cuts: 1, picture: true }]);
  await listed(page).getByRole('button').first().click();
  await length(page, 2);
});

test('deleted projects can be brought back for a moment, then nothing is left of them', async ({ page }) => {
  await openClip(page);
  await saved(page, 0);
  await page.goBack();
  const remove = page.getByRole('button', { name: 'Delete quarters' });
  await remove.click();
  await expect(listed(page)).toHaveCount(0);
  await expect(page.getByText('quarters was deleted.')).toBeVisible();
  // Closing the tab now would not bring it back.
  expect((await storage(page)).projects).toHaveLength(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await listed(page).getByRole('button').first().click();
  await length(page, 4);
  await page.goBack();
  await remove.click();
  await page.getByRole('status').getByRole('button', { name: 'Close' }).click();
  await expect.poll(() => storage(page)).toEqual({ projects: [], footage: [] });
  await page.goForward();
  await expect(page.getByText('This project is no longer there.')).toBeVisible();
  await expect(page.locator('.launcher__record')).toBeVisible();
});

test('the oldest project makes room for the sixth, together with its footage', async ({ page }) => {
  for (const name of ['one', 'two', 'three', 'four', 'five', 'six']) {
    await openClip(page);
    await page.getByLabel('Name of the recording').fill(name);
    await page.getByLabel('Name of the recording').blur();
    await page.goBack();
    await expect(listed(page).first()).toContainText(name);
  }
  await expect(listed(page)).toHaveCount(5);
  await expect(listed(page).last()).toContainText('two');
  await expect.poll(async () => (await storage(page)).footage.length).toBe(5);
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

/** Records a line on the whiteboard. */
async function draw(page: Page, stop = true) {
  await page.goto('');
  await page.locator('.tile', { hasText: 'Whiteboard' }).click();
  await page.getByLabel('Only record while drawing').uncheck();
  await page.getByRole('button', { name: 'Start recording' }).click();
  await page.mouse.move(300, 300);
  await page.mouse.down();
  await page.mouse.move(700, 400, { steps: 20 });
  await page.mouse.up();
  if (!stop) return;
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.locator('.tl__track')).toBeVisible();
  await saved(page, 0);
}

test('two tabs do not get in each other’s way', async ({ page, context }) => {
  await draw(page);
  const other = await context.newPage();
  await withoutDialogs(other);
  await draw(other);
  expect((await storage(other)).footage).toHaveLength(2);
  // Each comes back to its own project.
  await dragTime(other, 0, 0.5);
  await other.keyboard.press('Delete');
  await saved(other, 1);
  await page.bringToFront();
  const before = await resultLength(page);
  await page.reload();
  await length(page, before);
  // Even one that is deleted elsewhere can be finished.
  await other.bringToFront();
  await other.goBack();
  await listed(other).last().locator('.icon-btn').click();
  await other.getByRole('status').getByRole('button', { name: 'Close' }).click();
  await expect.poll(async () => (await storage(other)).projects.length).toBe(1);
  await page.bringToFront();
  await makeFile(page, { format: 'GIF' });
});

test.describe('closing the page', () => {
  /** Whether the browser asks before the page goes away. */
  const asks = async (page: Page) => {
    let asked = false;
    page.once('dialog', (dialog) => {
      asked = dialog.type() === 'beforeunload';
      void dialog.dismiss();
    });
    // The page stays when the answer is no, which Playwright regards as a failure.
    await page.evaluate(() => setTimeout(() => location.reload(), 0));
    await page.waitForTimeout(500);
    page.removeAllListeners('dialog');
    return asked;
  };

  test('asks while something is recorded, and not once it is saved', async ({ page }) => {
    await draw(page, false);
    expect(await asks(page)).toBe(true);
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(page.locator('.tl__track')).toBeVisible();
    expect(await asks(page)).toBe(true);
    await saved(page, 0);
    expect(await asks(page)).toBe(false);
  });

  test.describe('without storage', () => {
    test.use({ allowed: [/Could not save the project/] });
    test('everything works, but it asks and says why', async ({ page }) => {
      // What Chrome does for sites that may not keep anything on the device.
      await page.addInitScript(() => {
        const refuse = () => { throw new DOMException('Access is denied', 'SecurityError'); };
        for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(window, name, { get: refuse });
        IDBFactory.prototype.open = refuse;
        StorageManager.prototype.getDirectory = async () => refuse();
        LockManager.prototype.request = LockManager.prototype.query = async () => refuse();
      });
      await openClip(page);
      await expect(page.getByText('storage is full or switched off')).toBeVisible();
      expect(await asks(page)).toBe(true);
      await makeFile(page, { format: 'GIF' });
      expect((await download(page)).bytes.length).toBeGreaterThan(1000);
      await page.keyboard.press('Escape');
      await page.goBack();
      await page.locator('.tile', { hasText: 'Whiteboard' }).click();
      await page.getByLabel('Only record while drawing').uncheck();
      await page.getByRole('button', { name: 'Start recording' }).click();
      await page.waitForTimeout(700);
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await expect(page.locator('.tl__track')).toBeVisible();
    });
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
