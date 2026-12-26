import { compare, download, dragPicture, dragTime, expect, look, makeFile, near, openClip, pick, resultLength, test, tool, withoutDialogs, work, type Wish } from './app.ts';

const [RED, GREEN, BLUE, YELLOW] = ['208,32,32', '32,160,64', '32,80,208', '224,192,32'];
const CORNERS: [number, number][] = [[0.95, 0.25], [0.95, 0.75], [0.05, 0.25], [0.05, 0.75]];
const TYPES = { GIF: 'image/gif', WebP: 'image/webp', APNG: 'image/apng', MP4: 'video/mp4', WebM: 'video/webm' };
const EXTENSIONS = { GIF: 'gif', WebP: 'webp', APNG: 'png', MP4: 'mp4', WebM: 'webm' };

test.beforeEach(({ page }, info) => (info.titlePath.includes('saving') ? undefined : withoutDialogs(page)));

for (const format of ['GIF', 'WebP', 'APNG', 'MP4', 'WebM'] as const) {
  test(`${format}: keeps picture, length and sound`, async ({ page }) => {
    await openClip(page);
    await makeFile(page, { format });
    const file = await download(page);
    expect(file.name).toBe(`quarters.${EXTENSIONS[format]}`);
    const seen = await look(page, file.bytes, TYPES[format], [1.02, 3.02], CORNERS);
    expect([seen.width, seen.height]).toEqual([320, 200]);
    expect(seen.duration).toBeGreaterThan(3.9);
    expect(seen.duration).toBeLessThan(4.1);
    // After one second the white bar is at a quarter of the picture, so the corners show the four colours.
    expect(seen.colors[0].map((c, i) => near(c, [GREEN, YELLOW, RED, BLUE][i])), seen.colors[0].join(' | ')).toEqual([true, true, true, true]);
    if (format === 'MP4' || format === 'WebM') expect(seen.tone).toBeCloseTo(440, -1);
  });
}

test('a cut, a crop, a speed and a cover all end up in the file', async ({ page }) => {
  await openClip(page);
  // The first half goes, the rest plays twice as fast.
  await dragTime(page, 0.5, 0);
  await page.keyboard.press('Delete');
  await expect.poll(() => resultLength(page)).toBeCloseTo(2, 1);
  await tool(page, 'Speed');
  await pick(page, '2×');
  await expect.poll(() => resultLength(page)).toBeCloseTo(1, 1);
  // Only the right half stays, and its lower part is covered.
  await tool(page, 'Crop');
  await page.getByLabel('Width').fill('160');
  await page.getByLabel('Width').blur();
  await page.getByLabel('From the left').fill('160');
  await page.getByLabel('From the left').blur();
  await tool(page, 'Hide');
  await pick(page, 'Solid');
  await dragPicture(page, [0.02, 0.55], [0.98, 0.98]);
  await makeFile(page, { format: 'APNG' });
  const seen = await look(page, (await download(page)).bytes, TYPES.APNG, [0.02, 0.9], [[0.5, 0.25], [0.5, 0.75]]);
  expect([seen.width, seen.height]).toEqual([160, 200]);
  expect(seen.duration).toBeCloseTo(1, 1);
  for (const [above, below] of seen.colors) {
    expect(near(above, GREEN), above).toBe(true);
    expect(near(below, '20,20,20'), below).toBe(true);
  }
});

test('frames at odd times all end up in the file, and so do voices in surround sound', async ({ page }) => {
  // Half a second of movement, three seconds without any frames, and again half a second of movement, at 30 fps.
  await openClip(page, 'film.mkv');
  await makeFile(page, { format: 'APNG' });
  await expect(page.locator('.export__size')).toContainText('30 fps');
  const seen = await look(page, (await download(page)).bytes, TYPES.APNG, [], []);
  expect(seen.frames).toBe(30);
  expect(seen.duration).toBeCloseTo(4, 1);
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  for (const format of ['MP4', 'WebM'] as const) {
    await makeFile(page, { format });
    expect((await look(page, (await download(page)).bytes, TYPES[format], [], [])).tone, format).toBeCloseTo(440, -1);
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  }
});

const limits: [Wish['format'], number][] = [['GIF', 0.3], ['WebP', 0.2], ['APNG', 0.5], ['MP4', 0.1], ['WebM', 0.1]];
for (const [format, megabytes] of limits) {
  test(`${format}: stays below ${megabytes} MB and uses it`, async ({ page }) => {
    await openClip(page, 'orders.mp4');
    await makeFile(page, { format, target: megabytes });
    const { bytes } = await download(page);
    expect(bytes.length).toBeLessThanOrEqual(megabytes * 1e6);
    const atBest = await page.getByRole('dialog').getByText('already the best quality').isVisible();
    if (!atBest) expect(bytes.length).toBeGreaterThan(megabytes * 1e6 * 0.85);
    const seen = await look(page, bytes, TYPES[format], [0.1], [[0.1, 0.9]]);
    expect(seen.duration).toBeGreaterThan(8.8);
    expect(seen.duration).toBeLessThan(9.3);
  });
}

test('GitHub with a paid plan: videos may have 100 MB, and GIFs are left to the other preset', async ({ page }) => {
  const dialog = page.getByRole('dialog');
  const radio = (name: string) => dialog.getByRole('radio', { name, exact: true });
  const [free, paid] = [radio('GitHub 10 MB'), radio('GitHub Paid plan 100 MB')];
  const condition = dialog.getByText('in repositories whose owner is on a paid plan');
  await openClip(page);
  await page.locator('.studio__export').click();
  // A GIF is chosen, but this one leads to a video. So its limit is that of videos right away.
  await expect(free).toBeChecked();
  await expect(radio('GIF')).toBeChecked();
  await expect(radio('X 15 MB')).toBeVisible();
  await expect(condition).toHaveCount(0);
  await paid.check({ force: true });
  await expect(radio('MP4')).toBeChecked();
  await expect(radio('GIF')).toHaveCount(0);
  await expect(paid).toHaveAccessibleDescription(/if you are a member or collaborator there or on a paid plan yourself/);
  // Whoever only passes by, such as with the arrow keys, still has a GIF afterwards.
  await page.keyboard.press('ArrowLeft');
  await expect(free).toBeChecked();
  await expect(radio('GIF')).toBeChecked();
  await expect(condition).toHaveCount(0);
  await paid.check({ force: true });
  await radio('WebM').check({ force: true });
  // X takes no WebM, but an MP4, which may be larger there than a GIF.
  await expect(radio('X 512 MB')).toBeVisible();
  await radio('Qiita 10 MB').check({ force: true });
  await expect(radio('GIF')).toBeChecked();
  await free.check({ force: true });
  await expect(radio('WebM')).toBeChecked();
  await paid.check({ force: true });
  await radio('MP4').check({ force: true });

  // The choice is still there the next time.
  await page.goto('about:blank');
  await openClip(page);
  await page.locator('.studio__export').click();
  await expect(paid).toBeChecked();
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Ready' })).toBeVisible(work);
  await expect(dialog.locator('.export__size')).toContainText('of 100 MB');
  // A small clip does not grow to fill the limit.
  await expect(dialog.getByText('already the best quality')).toBeVisible();
  const { name, bytes } = await download(page);
  expect(name).toBe('quarters.mp4');
  expect(bytes.length).toBeLessThan(5e6);
  expect((await look(page, bytes, TYPES.MP4, [], [])).tone).toBeCloseTo(440, -1);
});

test('a browser that can make no videos offers no limit that is for videos only', async ({ page }) => {
  await page.addInitScript(() => {
    // As if it had been chosen before an update took the encoders away.
    localStorage.setItem('kr.export', JSON.stringify({ target: 'github-paid', format: 'mp4' }));
    Object.defineProperty(window, 'VideoEncoder', { value: undefined });
  });
  await openClip(page);
  await page.locator('.studio__export').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('radio', { name: 'GitHub 10 MB', exact: true })).toBeChecked();
  await expect(dialog.getByRole('radio', { name: 'GIF', exact: true })).toBeChecked();
  await expect(dialog.getByRole('radio', { name: 'GitHub Paid plan 100 MB', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('radio', { name: 'MP4', exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Ready' })).toBeVisible(work);
  expect((await download(page)).name).toBe('quarters.gif');
});

test('WebM: letters stay sharp below 0.1 MB', async ({ page }) => {
  await openClip(page, 'orders.mp4');
  await makeFile(page, { format: 'WebM', target: 0.1 });
  const { bytes } = await download(page);
  expect((await look(page, bytes, TYPES.WebM, [], [])).width).toBe(1280);
  for (const { time, mean, worst } of await compare(page, bytes, TYPES.WebM, 'orders.mp4', [0.5, 1.9, 5.5, 7.03, 8.7])) {
    expect(mean, `at ${time} s`).toBeLessThan(2);
    expect(worst, `at ${time} s`).toBeLessThan(20);
  }
});

test('WebM: an encoder that pays no attention to quantizers is told a bitrate', async ({ page }) => {
  // Firefox has such encoders, but says that they can be told either. This one makes all pictures as bad as can be.
  const deaf = 'const { encode } = VideoEncoder.prototype; VideoEncoder.prototype.encode = function (frame, options) { encode.call(this, frame, options?.vp9 ? { ...options, vp9: { quantizer: 252 } } : options); };';
  await page.route('**/export.worker-*.js', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: deaf + (await response.text()) });
  });
  await openClip(page, 'orders.mp4');
  await makeFile(page, { format: 'WebM' });
  for (const { time, mean, worst } of await compare(page, (await download(page)).bytes, TYPES.WebM, 'orders.mp4', [0.5, 5.5, 8.7])) {
    expect(mean, `at ${time} s`).toBeLessThan(2);
    expect(worst, `at ${time} s`).toBeLessThan(20);
  }
});

for (const format of ['GIF', 'WebP', 'APNG'] as const) {
  test(`${format}: every part of every picture is where it belongs`, async ({ page }) => {
    await openClip(page, 'orders.mp4');
    await makeFile(page, { format });
    const { bytes } = await download(page);
    // Typing pointer, dimmed row, message, scrolled list: changes of all sizes, at odd and even positions.
    for (const { time, mean, worst } of await compare(page, bytes, TYPES[format], 'orders.mp4', [0.5, 1.9, 5.5, 7.03, 7.43, 8.7])) {
      expect(mean, `at ${time} s`).toBeLessThan(2.5);
      expect(worst, `at ${time} s`).toBeLessThan(format === 'GIF' ? 28 : 20);
    }
  });
}

test.describe('in WebKit on Linux', () => {
  test.use({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15' });
  test('threads take turns with drawing video frames, or they would get each other\'s pictures', async ({ page }) => {
    const strict = `{
      let alone = false;
      const { request } = LockManager.prototype;
      LockManager.prototype.request = function (name, ...rest) {
        const work = rest.pop();
        return request.call(this, name, ...rest, (lock) => {
          alone = name === 'frame';
          try { return work(lock); } finally { alone = false; }
        });
      };
      for (const { prototype } of [globalThis.CanvasRenderingContext2D, OffscreenCanvasRenderingContext2D].filter(Boolean)) {
        const { drawImage } = prototype;
        prototype.drawImage = function (image, ...where) {
          if (image instanceof VideoFrame && !alone) throw new Error('Another thread may be drawing');
          drawImage.call(this, image, ...where);
        };
      }
    }`;
    await page.addInitScript(strict);
    await page.route('**/*.worker-*.js', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: strict + (await response.text()) });
    });
    await openClip(page, 'orders.mp4');
    await makeFile(page, { format: 'MP4' });
    for (const { time, mean, worst } of await compare(page, (await download(page)).bytes, TYPES.MP4, 'orders.mp4', [0.5, 1.9, 5.5, 7.43, 8.7])) {
      expect(mean, `at ${time} s`).toBeLessThan(2);
      expect(worst, `at ${time} s`).toBeLessThan(20);
    }
  });
});

test('thin lines are all there in a smaller picture, and none is darker than another', async ({ page }) => {
  /** How dark each line is, 1 being as much as there should be. In the clip they are black, a pixel wide and 16 pixels apart. */
  const darkness = (row: number[]) => {
    const scale = row.length / 1600;
    const between = (n: number) => Math.round((16 * n - 0.5) * scale);
    return Array.from({ length: 98 }, (_, n) => row.slice(between(n + 1), between(n + 2)).reduce((sum, v) => sum + 1 - v / 255, 0) / scale);
  };
  const check = (row: number[]) => {
    const found = darkness(row);
    expect(Math.min(...found), `${row.length} px`).toBeGreaterThan(0.8);
    expect(Math.max(...found), `${row.length} px`).toBeLessThan(1.2);
  };
  await openClip(page, 'lines.mp4');
  // First what the editor shows.
  check(await page.locator('.stage canvas').evaluate(async (canvas: HTMLCanvasElement) => {
    const { width, height } = canvas;
    const context = new OffscreenCanvas(width, 1).getContext('2d', { willReadFrequently: true })!;
    context.drawImage(canvas, 0, -Math.floor(height / 2));
    return [...context.getImageData(0, 0, width, 1).data].filter((_, i) => i % 4 === 0);
  }));
  for (const width of [960, 640]) {
    await makeFile(page, { format: 'APNG', width });
    const across = Array.from({ length: width }, (_, x): [number, number] => [(x + 0.5) / width, 0.5]);
    const seen = await look(page, (await download(page)).bytes, TYPES.APNG, [0], across);
    expect(seen.width).toBe(width);
    check(seen.colors[0].map((c) => Number(c.split(',')[0])));
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  }
});

test('sound can be left out', async ({ page }) => {
  await openClip(page);
  await makeFile(page, { format: 'WebM', sound: false });
  expect((await look(page, (await download(page)).bytes, TYPES.WebM, [], [])).tone).toBeNull();
});

for (const format of ['GIF', 'WebP', 'APNG'] as const)
  test(`${format}: can be opened again, whatever its name`, async ({ page }) => {
    await openClip(page);
    await makeFile(page, { format, name: '注文フォーム 使い方 №1' });
    const { name, bytes } = await download(page);
    expect(name).toBe(`注文フォーム 使い方 №1.${EXTENSIONS[format]}`);
    await page.goto('about:blank');
    await page.goto('');
    await page.setInputFiles('input[type=file]', { name, mimeType: format === 'APNG' ? 'image/png' : TYPES[format], buffer: bytes });
    await expect(page.locator('.tl__track')).toBeVisible();
    await expect(page.getByLabel('Name of the recording')).toHaveValue('注文フォーム 使い方 №1');
    await expect.poll(() => resultLength(page)).toBeCloseTo(4, 1);
    // It is still the same moving picture.
    await makeFile(page, { format: 'APNG' });
    const seen = await look(page, (await download(page)).bytes, TYPES.APNG, [1.02], CORNERS);
    expect(seen.colors[0].map((c, i) => near(c, [GREEN, YELLOW, RED, BLUE][i])), seen.colors[0].join(' | ')).toEqual([true, true, true, true]);
  });

test('nothing but its own button ends an export, or loses a file that is not saved yet', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'launchQueue', { value: { setConsumer: (take: unknown) => Object.assign(window, { deliver: take }) } });
  });
  /** What happens when someone opens a file with the installed app. */
  const openFromOutside = () => page.evaluate(async () => {
    const file = await (await navigator.storage.getDirectory()).getFileHandle('other.gif', { create: true });
    await (window as unknown as { deliver(params: unknown): Promise<void> }).deliver({ files: [file] });
  });
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/export.worker-*.js', async (route) => {
    await held;
    await route.continue();
  });
  await openClip(page);
  await page.locator('.studio__export').click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('.target', { hasText: 'No limit' }).click();
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  const working = dialog.getByRole('heading', { name: 'Exporting' });
  await expect(working).toBeVisible();
  const escape = async () => {
    for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
    await expect(working).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  };
  await escape();
  // Older browsers do not know this attribute, and close dialogs on the second Escape whatever the page says.
  await dialog.evaluate((element) => element.removeAttribute('closedby'));
  await escape();
  // Messages are inside of the dialog, since nothing else can be used or is read out.
  const running = dialog.getByText('The export is not finished yet.');
  await page.goBack();
  await expect(running).toBeVisible();
  await dialog.locator('.toast').getByRole('button').click();
  await expect(running).toHaveCount(0);
  await openFromOutside();
  await expect(running).toBeVisible();
  await expect(working).toBeVisible();

  release();
  const ready = dialog.getByRole('heading', { name: 'Ready' });
  await expect(ready).toBeVisible(work);
  await page.mouse.click(5, 5);
  await page.goBack();
  await expect(dialog.getByText('The file has not been saved yet.')).toBeVisible();
  await expect(ready).toBeVisible();
  // Once it is saved, nothing is in the way any more.
  expect((await download(page)).name).toBe('quarters.gif');
  await page.goBack();
  await expect(page.locator('.launcher')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test.describe('without WebAssembly', () => {
  test.use({ allowed: [/wasm|WebAssembly|Failed to load resource|kernel/i] });
  test('the files are the same, byte for byte', async ({ page }) => {
    let [blocking, blocked] = [false, 0];
    await page.route('**/*.wasm', (route) => {
      if (!blocking) return route.continue();
      blocked++;
      return route.abort();
    });
    const make = async () => {
      await openClip(page);
      await makeFile(page, { format: 'GIF' });
      return (await download(page)).bytes;
    };
    const first = await make();
    // By way of an empty page, since a reload would bring the project back.
    await page.goto('about:blank');
    blocking = true;
    const second = await make();
    expect(blocked).toBeGreaterThan(0);
    expect(second.equals(first)).toBe(true);
  });
});

test.describe('saving', () => {
  test('goes into a chosen folder by itself and never replaces a file', async ({ page }) => {
    // The browser's private folder stands in for one on the disk. It has the same interface.
    await page.addInitScript(() => {
      Object.defineProperty(window, 'showDirectoryPicker', { value: async () => (await navigator.storage.getDirectory()).getDirectoryHandle('Pictures', { create: true }) });
    });
    await openClip(page);
    await page.locator('.studio__export').click();
    await page.getByRole('button', { name: 'Choose folder' }).click();
    await expect(page.getByText('Files are saved here when they are ready.')).toBeVisible();
    await page.keyboard.press('Escape');
    await makeFile(page, { format: 'GIF', name: 'demo' });
    await expect(page.getByText('Saved as Pictures/demo.gif')).toBeVisible();
    await page.getByRole('button', { name: 'Change the settings' }).click();
    await page.keyboard.press('Escape');
    await makeFile(page, { format: 'GIF' });
    await expect(page.getByText('Saved as Pictures/demo (2).gif')).toBeVisible();
    const files = await page.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Pictures');
      const found: Record<string, string> = {};
      for await (const [name, handle] of dir.entries()) found[name] = await (await (handle as FileSystemFileHandle).getFile()).slice(0, 6).text();
      return found;
    });
    expect(files).toEqual({ 'demo.gif': 'GIF89a', 'demo (2).gif': 'GIF89a' });
  });

  test.describe('into a folder that refuses', () => {
    test.use({ allowed: [/Name is not allowed/] });
    test('ends with a message, and with another way to save', async ({ page }) => {
      await page.addInitScript(() => {
        const refuse = async () => { throw new TypeError('Name is not allowed.'); };
        const folder = { name: 'Strict', queryPermission: async () => 'granted', getFileHandle: refuse };
        Object.defineProperty(window, 'showDirectoryPicker', { value: async () => folder });
      });
      await openClip(page);
      await page.locator('.studio__export').click();
      await page.getByRole('button', { name: 'Choose folder' }).click();
      await page.keyboard.press('Escape');
      await makeFile(page, { format: 'GIF' });
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByText('The file could not be saved.')).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Save as…' })).toBeVisible();
    });
  });

  test('the Markdown points to the file, whatever its name is', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', { value: async (text: string) => void (document.documentElement.dataset.copied = text) });
    });
    await openClip(page);
    await makeFile(page, { format: 'GIF', name: 'Issue #12 [new] (1' });
    await page.getByRole('button', { name: 'Copy Markdown' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-copied', '![Issue #12 \\[new\\] (1](Issue%20%2312%20%5Bnew%5D%20%281.gif)');
  });

  test('asks for a place with the file dialog', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'showSaveFilePicker', { value: async (options: { suggestedName: string }) => (await navigator.storage.getDirectory()).getFileHandle(options.suggestedName, { create: true }) });
    });
    await openClip(page);
    await makeFile(page, { format: 'WebM', name: 'デモ' });
    await page.getByRole('button', { name: 'Save as…' }).click();
    await expect(page.getByText('Saved as デモ.webm')).toBeVisible();
    expect(await page.evaluate(async () => (await (await (await navigator.storage.getDirectory()).getFileHandle('デモ.webm')).getFile()).size)).toBeGreaterThan(1000);
  });
});
