import { compare, download, dragPicture, dragTime, expect, look, makeFile, near, openClip, pick, resultLength, test, tool, withoutDialogs, type Wish } from './app.ts';

const [RED, GREEN, BLUE, YELLOW, WHITE] = ['208,32,32', '32,160,64', '32,80,208', '224,192,32', '255,255,255'];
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
