import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { download, dragTime, expect, makeFile, media, openClip, resultLength, test, tool, withoutDialogs, work } from './app.ts';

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
    .map(({ name, footage, project, image }): Kept => ({ name, footage, cuts: project?.segments.filter((s: { cut: boolean }) => s.cut).length ?? -1, picture: image?.size > 0 }));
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

/** What a page is given when orders.mp4 is dragged onto it. */
async function dragged(page: Page) {
  const data = (await readFile(media('orders.mp4'))).toString('base64');
  return page.evaluateHandle((data) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], 'orders.mp4', { type: 'video/mp4' }));
    return transfer;
  }, data);
}

test('files can be dropped anywhere, also in place of what is open', async ({ page }) => {
  await openClip(page);
  await tool(page, 'Crop');
  await expect(page.getByLabel('Width')).toHaveValue('320');
  const files = await dragged(page);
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
  await expect(page.locator('.board__rec')).toContainText('0:01');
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
  // What is open in one tab can neither be opened nor deleted in the other.
  await other.bringToFront();
  await other.goBack();
  const elsewhere = other.getByText('This project is open in another tab or window.');
  await listed(other).last().locator('.projects__open').click();
  await expect(elsewhere).toBeVisible();
  await elsewhere.locator('..').getByRole('button', { name: 'Close' }).click();
  await listed(other).last().locator('.icon-btn').click();
  await expect(elsewhere).toBeVisible();
  await expect(listed(other)).toHaveCount(2);
  expect((await storage(other)).projects).toHaveLength(2);
  // One that is back on the start page lets go of it, with everything that was changed until then.
  await page.bringToFront();
  await dragTime(page, 0, 0.5);
  await page.keyboard.press('Delete');
  const after = await resultLength(page);
  expect(after).toBeLessThan(before * 0.6);
  await page.goBack();
  await other.bringToFront();
  await listed(other).last().locator('.projects__open').click();
  await length(other, after);
  await page.bringToFront();
  await page.goForward();
  await expect(page.getByText('This project is open in another tab or window.')).toBeVisible();
});

test('what is being recorded is not on the list, but is found again if the page dies', async ({ page, context }) => {
  await draw(page, false);
  const other = await context.newPage();
  await withoutDialogs(other);
  await other.goto('');
  await expect.poll(async () => (await storage(other)).projects.length).toBe(1);
  // Time for the other tab to look for leftovers.
  await other.waitForTimeout(1200);
  await expect(listed(other)).toHaveCount(0);
  const footage = (await storage(other)).footage;
  expect(footage).toHaveLength(1);
  // As if the computer had run out of memory.
  await Promise.all([page.waitForEvent('crash'), page.goto('chrome://crash').catch(() => undefined)]);
  await other.reload();
  await expect(listed(other)).toHaveCount(1);
  await listed(other).first().locator('.projects__open').click();
  await expect(other.getByText('This recording was cut short by a problem.')).toBeVisible();
  expect(await resultLength(other)).toBeGreaterThan(0.9);
  await makeFile(other, { format: 'GIF' });
  await other.keyboard.press('Escape');
  await saved(other, 0);
  expect((await storage(other)).footage).toEqual(footage);
});

test('a recording that broke off before anything was written is not offered', async ({ page, context }) => {
  const other = await context.newPage();
  await other.goto('');
  await page.bringToFront();
  await page.goto('');
  await page.locator('.tile', { hasText: 'Whiteboard' }).click();
  await page.getByRole('button', { name: 'Start recording' }).click();
  // The first pictures are written after a second.
  await expect.poll(async () => (await storage(other)).projects.length, { intervals: [20] }).toBe(1);
  await Promise.all([page.waitForEvent('crash'), page.goto('chrome://crash').catch(() => undefined)]);
  expect(await storage(other)).toMatchObject({ projects: [{ cuts: -1 }], footage: [expect.stringContaining('.mp4')] });
  await other.reload();
  await expect.poll(() => storage(other)).toEqual({ projects: [], footage: [] });
  await expect(listed(other)).toHaveCount(0);
});

test('a recording that is thrown away leaves nothing behind', async ({ page }) => {
  await draw(page, false);
  await expect.poll(async () => (await storage(page)).projects.length).toBe(1);
  await page.getByRole('button', { name: 'Discard' }).click();
  await expect(page.locator('.launcher')).toBeVisible();
  await expect.poll(() => storage(page)).toEqual({ projects: [], footage: [] });
});

test.describe('on a full disk', () => {
  test.use({ allowed: [/QuotaExceeded|quota|Could not save the project|could not be written/i] });

  test('a recording ends there, and everything up to that point can be used', async ({ page, context }) => {
    await page.goto('');
    const browser = await context.newCDPSession(page);
    const { origin } = new URL(page.url());
    await browser.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 2_000_000 });
    await draw(page, false);
    // Something for the encoder to do.
    await page.evaluate(() => {
      const canvas = document.querySelector('canvas')!;
      const context = canvas.getContext('2d')!;
      const paint = () => {
        for (let i = 0; i < 400; i++) {
          context.fillStyle = `hsl(${Math.random() * 360} 80% 50%)`;
          context.fillRect(Math.random() * canvas.width, Math.random() * canvas.height, 60, 60);
        }
        if (canvas.isConnected) requestAnimationFrame(paint);
      };
      paint();
    });
    await expect(page.getByText('The disk is full, so the recording ended here.')).toBeVisible(work);
    await expect(page.locator('.tl__track')).toBeVisible();
    expect(await resultLength(page)).toBeGreaterThan(0.9);
    await makeFile(page, { format: 'GIF' });
  });

  test('a recording that finds no room at all says so', async ({ page, context }) => {
    await page.goto('');
    const browser = await context.newCDPSession(page);
    // With no room for the list of projects either, there would be no file at all, and the recording would stay in memory.
    const usage = () => page.evaluate(async () => (await navigator.storage.estimate()).usage!);
    await expect.poll(usage).toBeGreaterThan(0);
    await browser.send('Storage.overrideQuotaForOrigin', { origin: new URL(page.url()).origin, quotaSize: (await usage()) + 1000 });
    await draw(page, false);
    await expect(page.getByRole('alert')).toHaveText('The disk is full, so nothing could be recorded.');
    await expect(page.getByRole('button', { name: 'Start recording' })).toBeVisible();
  });

  test('projects stay for as long as the page does', async ({ page }) => {
    await page.addInitScript(() => {
      IDBObjectStore.prototype.put = () => { throw new DOMException('No space left', 'QuotaExceededError'); };
    });
    await openClip(page);
    await expect(page.getByText('storage is full or switched off')).toBeVisible();
    await dragTime(page, 0, 0.5);
    await page.keyboard.press('Delete');
    await length(page, 2);
    // Something else takes its place before anything could be saved.
    await page.dispatchEvent('body', 'drop', { dataTransfer: await dragged(page) });
    await length(page, 9);
    await page.goBack();
    await expect(listed(page)).toHaveCount(2);
    await listed(page).filter({ hasText: 'quarters' }).locator('.projects__open').click();
    await length(page, 2);
    await page.goBack();
    // Deleted, and brought back.
    await listed(page).filter({ hasText: 'orders' }).locator('.icon-btn').click();
    await expect(listed(page)).toHaveCount(1);
    await page.getByRole('button', { name: 'Undo' }).click();
    await listed(page).filter({ hasText: 'orders' }).locator('.projects__open').click();
    await length(page, 9);
    await makeFile(page, { format: 'GIF' });
  });
});

test.describe('when the disk fills up', () => {
  test.use({ allowed: [/Could not save the project/] });
  const full = (page: Page) => page.addInitScript(() => {
    const { put } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.put = function (value, key) {
      // Something small may still fit in where something else does not.
      const { full } = window as unknown as { full?: string };
      if (full && value?.name === full) throw new DOMException('No space left', 'QuotaExceededError');
      return put.call(this, value, key);
    };
  });
  const fill = (page: Page, name: string) => page.evaluate((name) => void Object.assign(window, { full: name }), name);
  const warning = 'storage is full or switched off';

  test('changes that could not be saved survive any number of newer projects', async ({ page }) => {
    await full(page);
    await openClip(page);
    await saved(page, 0);
    await fill(page, 'quarters');
    await dragTime(page, 0, 0.5);
    await page.keyboard.press('Delete');
    await expect(page.getByText(warning)).toBeVisible();
    // Another tab has been busy.
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const opening = indexedDB.open('kurokorec', 1);
        opening.onsuccess = () => resolve(opening.result);
      });
      const store = db.transaction('kv', 'readwrite').objectStore('kv');
      for (let i = 0; i < 5; i++) {
        const id = `busy-${i}`;
        store.put({ id, name: id, savedAt: Date.now() + i, footage: `${id}.mp4`, project: { segments: [] }, image: null }, `project:${id}`);
      }
      await new Promise((resolve) => (store.transaction.oncomplete = resolve));
      db.close();
    });
    // Saving something else is when old ones are thrown out.
    await page.dispatchEvent('body', 'drop', { dataTransfer: await dragged(page) });
    await length(page, 9);
    // The latest four of the other tab are left, and the state before the disk was full.
    await expect.poll(async () => (await storage(page)).projects.map(({ name }) => name)).toEqual(['orders', 'busy-4', 'busy-3', 'busy-2', 'busy-1', 'quarters']);
    await page.goBack();
    await listed(page).filter({ hasText: 'quarters' }).locator('.projects__open').click();
    await length(page, 2);
    await makeFile(page, { format: 'GIF' });
  });

  test('whoever went on to something else before it was known hears about it on coming back', async ({ page }) => {
    await full(page);
    // The small picture for the start page is part of what is saved. It takes as long as it is told to.
    await page.addInitScript(() => {
      const { convertToBlob } = OffscreenCanvas.prototype;
      const told = new Promise<void>((resolve) => Object.assign(window, { release: resolve }));
      OffscreenCanvas.prototype.convertToBlob = async function (options) {
        Object.assign(window, { isSaving: true });
        await told;
        return convertToBlob.call(this, options);
      };
    });
    await page.goto('');
    await fill(page, 'quarters');
    await openClip(page);
    await page.waitForFunction(() => (window as unknown as { isSaving?: true }).isSaving);
    await page.dispatchEvent('body', 'drop', { dataTransfer: await dragged(page) });
    await length(page, 9);
    await page.evaluate(() => (window as unknown as { release(): void }).release());
    await saved(page, 0);
    await page.goBack();
    await expect(listed(page)).toHaveCount(2);
    await expect(page.getByText(warning)).toHaveCount(0);
    await listed(page).filter({ hasText: 'quarters' }).locator('.projects__open').click();
    await expect(page.getByText(warning)).toBeVisible();
  });
});

test('what was asked for last wins, however long the rest takes', async ({ page }) => {
  // A picture that only arrives when it is told to.
  await page.addInitScript(() => {
    const { arrayBuffer } = Blob.prototype;
    const held = new Promise<void>((resolve) => Object.assign(window, { release: resolve }));
    Blob.prototype.arrayBuffer = async function () {
      if (this instanceof File) await held;
      return arrayBuffer.call(this);
    };
  });
  const release = () => page.evaluate(() => (window as unknown as { release(): void }).release());
  await page.goto('');
  await page.setInputFiles('input[type=file]', { name: 'slow.gif', mimeType: 'image/gif', buffer: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64') });
  const opening = page.getByText('Opening…');
  await expect(opening).toBeVisible();
  await page.locator('.tile', { hasText: 'Whiteboard' }).click();
  await expect(opening).toHaveCount(0);
  await page.getByLabel('Only record while drawing').uncheck();
  await page.getByRole('button', { name: 'Start recording' }).click();
  await release();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByLabel('Name of the recording')).toHaveValue(/^Recording /);
});

test('a double click opens a project once, however long it takes', async ({ page }) => {
  await openClip(page);
  await saved(page, 0);
  await page.goBack();
  await openClip(page, 'orders.mp4');
  await saved(page, 0);
  await page.goBack();
  // Longer than anyone waits for another tab to let go of a project.
  await page.evaluate(() => {
    const { slice } = Blob.prototype;
    const start = performance.now();
    Blob.prototype.slice = function (...range) {
      const part = slice.apply(this, range);
      const { arrayBuffer, stream } = Blob.prototype;
      const late = () => new Promise((resolve) => setTimeout(resolve, start + 2500 - performance.now()));
      part.arrayBuffer = () => late().then(() => arrayBuffer.call(part));
      part.stream = () => new ReadableStream({ start: async (controller) => {
        await late();
        for await (const chunk of stream.call(part) as unknown as AsyncIterable<Uint8Array>) controller.enqueue(chunk);
        controller.close();
      } });
      return part;
    };
  });
  await listed(page).filter({ hasText: 'quarters' }).locator('.projects__open').dblclick();
  await expect(page.getByText('Opening…')).toBeVisible();
  await expect(page.getByLabel('Name of the recording')).toHaveValue('quarters');
  await expect(page.locator('.toast')).toHaveCount(0);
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

  test('a new version leaves windows alone that still show the old one', async ({ page, context, baseURL }) => {
    // The site as it is, until there is a new version, which does without one of the old files.
    let released = false;
    const server = createServer(async (request, response) => {
      const answer = await fetch(new URL(request.url!, baseURL));
      let [status, body] = [answer.status, Buffer.from(await answer.arrayBuffer())];
      if (released && request.url!.includes('export.worker')) [status, body] = [404, Buffer.from('')];
      if (released && request.url!.endsWith('/sw.js')) body = Buffer.from(body.toString().replace(/BUILD = "[^"]*"/, 'BUILD = "next"').replace(/"[^"]*export\.worker[^"]*",?/, ''));
      response.writeHead(status, { 'content-type': answer.headers.get('content-type') ?? '' }).end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = `http://localhost:${(server.address() as AddressInfo).port}${new URL(baseURL!).pathname}`;
      const versions = () => page.evaluate(async () => (await caches.keys()).filter((key) => key !== 'kurokorec-shared'));
      await page.goto(address);
      await installed(page);
      const [before] = await versions();
      const other = await context.newPage();
      await other.goto(address);
      released = true;
      await other.evaluate(async () => (await navigator.serviceWorker.ready).update());
      await Promise.all([other.waitForEvent('load'), other.getByRole('button', { name: 'Reload' }).click()]);
      expect((await versions()).sort()).toEqual([before, 'kurokorec-next'].sort());
      // The old window only asks for that file now.
      await openClip(page);
      await makeFile(page, { format: 'GIF' });
      await page.keyboard.press('Escape');
      await saved(page, 0);
      // Once nobody needs the old files any more, they go.
      await other.close();
      await page.reload();
      await expect.poll(versions).toEqual(['kurokorec-next']);
    } finally {
      server.close();
      server.closeAllConnections();
    }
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
