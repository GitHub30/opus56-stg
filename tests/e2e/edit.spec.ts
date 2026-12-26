import type { Page } from '@playwright/test';
import { download, dragPicture, dragTime, expect, goTo, look, makeFile, near, openClip, pick, resultLength, test, tool, withoutDialogs } from './app.ts';

const [RED, GREEN, BLUE, YELLOW] = ['208,32,32', '32,160,64', '32,80,208', '224,192,32'];

/** Colours of the preview at places given as fractions of it. */
const preview = (page: Page, points: [number, number][]) => page.locator('.stage canvas').evaluate((canvas: HTMLCanvasElement, points) => {
  const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d', { willReadFrequently: true })!;
  copy.drawImage(canvas, 0, 0);
  return points.map(([x, y]) => [...copy.getImageData(Math.floor(x * canvas.width), Math.floor(y * canvas.height), 1, 1).data.slice(0, 3)].join());
}, points);
const CORNERS: [number, number][] = [[0.95, 0.05], [0.95, 0.95], [0.05, 0.05], [0.05, 0.95]];
/** Top right, bottom right, top left, bottom left. */
async function expectCorners(page: Page, wanted: string[]) {
  await expect.poll(async () => (await preview(page, CORNERS)).map((c, i) => (near(c, wanted[i], 30) ? 'ok' : c)).join(' | ')).toBe('ok | ok | ok | ok');
}
const playhead = (page: Page) => page.getByRole('slider', { name: 'Playhead' }).getAttribute('aria-valuenow').then(Number);

test.beforeEach(({ page }) => withoutDialogs(page));

test('cutting, keeping and restoring, with undo and redo', async ({ page }) => {
  await openClip(page);
  const length = (seconds: number) => expect.poll(() => resultLength(page)).toBeCloseTo(seconds, 1);
  await length(4);
  await dragTime(page, 0.25, 0.5);
  await page.keyboard.press('Delete');
  await length(3);
  await expect(page.getByText('Cut by hand')).toBeVisible();
  await dragTime(page, 0.6, 0.85);
  await page.getByRole('button', { name: 'Keep only this part' }).click();
  await length(1);
  await page.keyboard.press('Control+z');
  await length(3);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await length(4);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await page.keyboard.press('Control+Shift+z');
  await length(3);
  await page.keyboard.press('Control+y');
  await length(1);
  await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeDisabled();
  // Brings everything back that was cut by hand.
  await page.locator('.cuts').getByRole('button', { name: 'Restore' }).click();
  await length(4);
});

test('the first thing one tries: pulling the ends inwards', async ({ page }) => {
  await openClip(page);
  const strip = (await page.locator('.tl__track').boundingBox())!;
  const y = strip.y + 50;
  const pull = async (from: number, to: number) => {
    await page.mouse.move(from, y);
    await page.mouse.down();
    await page.mouse.move((from + to) / 2, y, { steps: 3 });
    await page.mouse.move(to, y, { steps: 3 });
    await page.mouse.up();
  };
  // The playhead stands at the beginning too, and must not be in the way.
  await pull(strip.x + 6, strip.x + 6 + strip.width * 0.25);
  await expect.poll(() => resultLength(page)).toBeCloseTo(3, 1);
  await pull(strip.x + strip.width - 6, strip.x + strip.width * 0.5 - 6);
  await expect.poll(() => resultLength(page)).toBeCloseTo(1, 1);
});

test('trimming at the playhead and with the handles, splitting', async ({ page }) => {
  await openClip(page);
  const length = (seconds: number) => expect.poll(() => resultLength(page)).toBeCloseTo(seconds, 1);
  await goTo(page, 0.25);
  await page.getByRole('button', { name: 'Cut everything before the playhead' }).click();
  await length(3);
  await goTo(page, 0.75);
  await page.getByRole('button', { name: 'Cut everything after the playhead' }).click();
  await length(2);
  await goTo(page, 0.5);
  await page.keyboard.press('s');
  await goTo(page, 0.6);
  await page.getByRole('button', { name: 'Cut the piece at the playhead' }).click();
  await length(1);
  // The left handle is pulled inwards.
  const handle = page.getByRole('slider', { name: 'Beginning of the part that is kept' }).first();
  const box = (await handle.boundingBox())!;
  const track = (await page.locator('.tl__track').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + track.width * 0.125, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await length(0.5);
});

test('handles are where the pointer is', async ({ page }) => {
  await openClip(page);
  const track = (await page.locator('.tl__track').boundingBox())!;
  const y = track.y + track.height * 0.75;
  /** Pulls a handle in small steps, and tells how far it is from the pointer after each of them, in pixels. */
  const pull = async (name: string, steps: number[]) => {
    const handle = page.getByRole('slider', { name, exact: true }).first();
    const at = async () => (Number(await handle.getAttribute('aria-valuenow')) / 4) * track.width;
    let x = track.x + await at();
    await page.mouse.move(x, y);
    await page.mouse.down();
    const off: number[] = [];
    for (const step of steps) {
      await page.mouse.move((x += step), y);
      off.push(Math.round(track.x + await at() - x));
    }
    await page.mouse.up();
    return off;
  };
  await dragTime(page, 0.3, 0.6);
  // The playhead is at the end of the selection by now, and comes along with whatever is pulled.
  expect(await pull('End of the selection', [3, 3, 3, -4, -2])).toEqual([0, 0, 0, 0, 0]);
  expect(await pull('Start of the selection', [-3, -3, 5])).toEqual([0, 0, 0]);
  await page.keyboard.press('Escape');
  await goTo(page, 0.5);
  // The first pixels are not enough to get away from the end of the clip, to which it would snap back.
  const off = await pull('Beginning of the part that is kept', [12, 3, 3, 3, 3]);
  expect(off).toEqual([0, 0, 0, 0, 0]);
});

test('the keyboard is enough', async ({ page }) => {
  await openClip(page);
  await page.locator('body').click({ position: { x: 640, y: 5 } });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const time = () => playhead(page);
  await expect.poll(time).toBeCloseTo(0, 1);
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(time).toBeCloseTo(1, 1);
  await page.keyboard.press('i');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('o');
  await expect(page.locator('.selection')).toContainText('1');
  await page.keyboard.press('Delete');
  await expect.poll(() => resultLength(page)).toBeCloseTo(3, 1);
  await page.keyboard.press('Home');
  await page.keyboard.press(' ');
  await expect(page.locator('.transport__play')).toHaveAccessibleName('Pause');
  await expect.poll(time).toBeGreaterThan(0.3);
  await page.keyboard.press('k');
  await expect(page.locator('.transport__play')).toHaveAccessibleName('Play');
  await page.keyboard.press('?');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  // Letters in a text field are text.
  await tool(page, 'Point out');
  await page.getByRole('button', { name: 'Add in the middle' }).click();
  await page.locator('.field textarea').fill('');
  await page.locator('.field textarea').pressSequentially('kiosk ?');
  await expect(page.locator('.field textarea')).toHaveValue('kiosk ?');
  await expect.poll(() => resultLength(page)).toBeCloseTo(3, 1);
  await page.keyboard.press('Control+e');
  await expect(page.getByRole('dialog', { name: 'Export' })).toBeVisible();
});

test('playback skips what is cut and stops at the end', async ({ page }) => {
  await openClip(page);
  await dragTime(page, 0.05, 0.9);
  await page.keyboard.press('Delete');
  await page.keyboard.press('Home');
  await page.locator('.transport__play').click();
  await expect(page.locator('.transport__play')).toHaveAccessibleName('Pause');
  await expect(page.locator('.transport__play')).toHaveAccessibleName('Play', { timeout: 4000 });
  expect(await playhead(page)).toBeGreaterThan(3.9);
});

test('cropping, turning and mirroring', async ({ page }) => {
  await openClip(page);
  await goTo(page, 0.25);
  await expectCorners(page, [GREEN, YELLOW, RED, BLUE]);
  await tool(page, 'Crop');
  await page.getByRole('button', { name: 'Rotate' }).click();
  await expectCorners(page, [RED, GREEN, BLUE, YELLOW]);
  await expect(page.getByLabel('Width')).toHaveValue('200');
  await page.getByRole('button', { name: 'Mirror' }).click();
  await expectCorners(page, [BLUE, YELLOW, RED, GREEN]);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await pick(page, '1:1');
  await expect(page.getByLabel('Width')).toHaveValue('200');
  await expect(page.getByLabel('Height')).toHaveValue('200');
  await expect(page.getByLabel('From the left')).toHaveValue('60');
  // A corner is dragged. The shape stays square.
  const corner = (await page.locator('.crop .handle--se').boundingBox())!;
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.move(corner.x - 100, corner.y - 40, { steps: 5 });
  await page.mouse.up();
  const width = Number(await page.getByLabel('Width').inputValue());
  expect(width).toBeLessThan(180);
  expect(Math.abs(Number(await page.getByLabel('Height').inputValue()) - width)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Remove the crop' }).click();
  await expect(page.getByLabel('Width')).toHaveValue('320');
});

test('a crop of a certain shape keeps it, however it is made', async ({ page }) => {
  await openClip(page);
  await tool(page, 'Crop');
  const box = async () => {
    const [left, top, width, height] = await Promise.all(['From the left', 'From the top', 'Width', 'Height'].map((name) => page.getByLabel(name).inputValue().then(Number)));
    return { left, top, width, height, right: left + width, bottom: top + height };
  };
  const about = (value: number, wanted: number) => expect(Math.abs(value - wanted), `${value} instead of ${wanted}`).toBeLessThanOrEqual(2);
  // Drawn across the picture, first downwards and in any shape.
  await dragPicture(page, [0.1, 0.1], [0.6, 0.5]);
  let now = await box();
  about(now.left, 32); about(now.top, 20); about(now.right, 192); about(now.bottom, 100);
  // Now square, upwards and to the left: the corner where it was begun stays.
  await page.getByRole('button', { name: 'Remove the crop' }).click();
  await pick(page, '1:1');
  await page.getByRole('button', { name: 'Remove the crop' }).click();
  await pick(page, '1:1');
  await dragPicture(page, [0.95, 0.95], [0.6, 0.6]);
  now = await box();
  about(now.right, 304); about(now.bottom, 190); about(now.width, 112); about(now.height, now.width);
  // Where there is no room for one side, the other one gives way.
  await dragPicture(page, [0.05, 0.8], [0.55, 0.95]);
  now = await box();
  about(now.left, 16); about(now.top, 160); about(now.width, 40); about(now.height, 40);
  await page.getByLabel('Width').fill('300');
  await page.getByLabel('Width').press('Enter');
  now = await box();
  expect([now.width, now.height, now.top]).toEqual([200, 200, 0]);
  await page.getByLabel('Height').fill('90');
  await page.getByLabel('Height').press('Enter');
  now = await box();
  expect([now.width, now.height]).toEqual([90, 90]);
  // With the keyboard too.
  await page.locator('.crop').focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowLeft');
  now = await box();
  expect(now.width).toBeLessThan(88);
  about(now.height, now.width);
  // The shape turns together with the picture.
  await pick(page, '16:9');
  await page.getByRole('button', { name: 'Rotate' }).click();
  await expect(page.getByRole('radio', { name: '9:16', exact: true })).toBeChecked();
  now = await box();
  about(now.height, (now.width * 16) / 9);
  // Undoing brings back a crop of another shape, which is then left alone.
  await page.keyboard.press('Control+z');
  await expect(page.getByRole('radio', { name: 'Free', exact: true })).toBeChecked();
  await page.keyboard.press('Control+Shift+z');
  await expect(page.getByRole('radio', { name: '9:16', exact: true })).toBeChecked();
  // Whoever has pulled the crop out to the whole picture can draw a new one across it.
  await page.getByRole('button', { name: 'Remove the crop' }).click();
  await page.locator('.crop').focus();
  await page.keyboard.press('ArrowRight');
  await dragPicture(page, [0.3, 0.3], [0.7, 0.6]);
  now = await box();
  about(now.left, 60); about(now.top, 96); about(now.right, 140); about(now.bottom, 192);
});

test('covers and marks can be drawn, moved, changed and removed', async ({ page }) => {
  await openClip(page);
  await goTo(page, 0.25);
  await tool(page, 'Hide');
  await pick(page, 'Solid');
  await dragPicture(page, [0.6, 0.1], [0.9, 0.4]);
  await expect.poll(async () => near((await preview(page, [[0.75, 0.25]]))[0], '20,20,20')).toBe(true);
  // With the arrow keys, down into the yellow part.
  for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowDown');
  await expect.poll(async () => near((await preview(page, [[0.75, 0.25]]))[0], GREEN)).toBe(true);
  // It turns into a mosaic of the place it covers.
  await pick(page, 'Mosaic');
  await expect(page.getByText('For passwords, keys and addresses, choose Solid.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.obox--on')).toHaveCount(0);
  await page.locator('.olist button').click();
  await expect(page.locator('.obox--on')).toHaveCount(1);
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.locator('.obox')).toHaveCount(0);

  await tool(page, 'Point out');
  await pick(page, 'Text');
  await dragPicture(page, [0.1, 0.1], [0.6, 0.35]);
  await page.locator('.field textarea').fill('ここを押す');
  await expect(page.locator('.olist')).toContainText('ここを押す');
  await pick(page, 'Arrow');
  await dragPicture(page, [0.2, 0.9], [0.5, 0.6]);
  await pick(page, 'Frame');
  await dragPicture(page, [0.55, 0.55], [0.9, 0.9]);
  await pick(page, 'Spotlight');
  await dragPicture(page, [0.6, 0.1], [0.8, 0.3]);
  await expect(page.locator('.olist li')).toHaveCount(4);
  await makeFile(page, { format: 'APNG' });
  const seen = await look(page, (await download(page)).bytes, 'image/apng', [1.5], [[0.7, 0.2], [0.05, 0.6]]);
  // Bright inside the spotlight, dark outside.
  expect(near(seen.colors[0][0], GREEN), seen.colors[0][0]).toBe(true);
  expect(near(seen.colors[0][1], BLUE, 40), seen.colors[0][1]).toBe(false);
});

test('a cover is only there for as long as it should be', async ({ page }) => {
  await openClip(page);
  await tool(page, 'Hide');
  await pick(page, 'Solid');
  await goTo(page, 0.5);
  await dragPicture(page, [0.6, 0.1], [0.9, 0.4]);
  await page.getByRole('button', { name: 'From here on' }).click();
  await goTo(page, 0.75);
  await page.getByRole('button', { name: 'Up to here' }).click();
  await makeFile(page, { format: 'APNG' });
  const seen = await look(page, (await download(page)).bytes, 'image/apng', [1, 1.9, 2.1, 2.9, 3.1], [[0.75, 0.25]]);
  expect(seen.colors.map(([c]) => near(c, '20,20,20'))).toEqual([false, false, true, true, false]);
});

test('a picture that is hidden at any moment is hidden in the file', async ({ page }) => {
  await openClip(page);
  await tool(page, 'Hide');
  await pick(page, 'Solid');
  // 25 pictures a second: one is on screen from 2.00 to 2.04, and another from 2.96 to 3.00.
  await goTo(page, 2.03 / 4);
  await page.keyboard.press('i');
  await goTo(page, 2.97 / 4);
  await page.keyboard.press('o');
  await dragPicture(page, [0.6, 0.1], [0.9, 0.4]);
  const isHidden = async () => near((await preview(page, [[0.75, 0.25]]))[0], '20,20,20');
  for (const [time, hidden] of [[1.97, false], [2.01, true], [2.99, true], [3.01, false]] as const) {
    await goTo(page, time / 4);
    await expect.poll(isHidden, `${time} s in the player`).toBe(hidden);
  }
  await makeFile(page, { format: 'APNG' });
  const seen = await look(page, (await download(page)).bytes, 'image/apng', [1.97, 2.01, 2.99, 3.01], [[0.75, 0.25]]);
  expect(seen.colors.map(([c]) => near(c, '20,20,20'))).toEqual([false, true, true, false]);
});

test('hiding begins with the picture on which one notices what has to be hidden', async ({ page }) => {
  // The last thing that moves comes up at 0.47 s, and stays for three seconds.
  await openClip(page, 'film.mkv');
  const from = async (time: number, wanted: string) => {
    await goTo(page, time / 4);
    await page.getByRole('button', { name: 'From here on' }).click();
    await expect(page.getByRole('paragraph').filter({ hasText: ' – 0:0' })).toHaveText(wanted);
  };
  await tool(page, 'Hide');
  await dragPicture(page, [0.6, 0.1], [0.9, 0.4]);
  await from(0.8, '0:00.5 – 0:04.0');
  // Long after that, it is meant to be then.
  await from(2, '0:02.0 – 0:04.0');
  await tool(page, 'Point out');
  await dragPicture(page, [0.2, 0.5], [0.5, 0.7]);
  await from(0.8, '0:00.8 – 0:04.0');
});

test('a cover ends where the playhead is, also while its picture is still being looked for', async ({ page }) => {
  await openClip(page);
  await tool(page, 'Hide');
  await dragPicture(page, [0.6, 0.1], [0.9, 0.4]);
  await goTo(page, 0.75);
  // The white bar has arrived where it is at three seconds.
  await expect.poll(async () => near((await preview(page, [[(75 * 3 + 4) / 320, 0.9]]))[0], '255,255,255', 40)).toBe(true);
  const until = await page.getByRole('button', { name: 'Up to here' }).elementHandle();
  await page.evaluate((button) => {
    // A second back, and at once, before anything can have been decoded.
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }));
    (button as HTMLElement).click();
  }, until);
  await expect(page.getByRole('paragraph').filter({ hasText: ' – 0:0' })).toHaveText('0:00.0 – 0:02.0');
});

test('a cover follows what is under it', async ({ page }) => {
  await openClip(page, 'orders.mp4');
  await tool(page, 'Hide');
  await pick(page, 'Solid');
  // The list scrolls up by 184.5 px at about seven seconds. The cover sits on one of its rows before that.
  await goTo(page, 6 / 9);
  const [x, y, w, h] = [0.2, 0.62, 0.25, 0.05];
  await dragPicture(page, [x, y], [x + w, y + h]);
  await page.getByRole('button', { name: 'Follow what is under it' }).click();
  await expect(page.locator('.toast')).toContainText(/moves along|only found in/, { timeout: 20_000 });
  const top = async () => (await page.locator('.obox').boundingBox())!.y - (await page.locator('.stage__fit').boundingBox())!.y;
  const before = await top();
  await goTo(page, 8.7 / 9);
  const height = (await page.locator('.stage__fit').boundingBox())!.height;
  await expect.poll(async () => ((before - (await top())) / height) * 800).toBeCloseTo(184.5, -1);
});

test.describe('while what is under a cover is looked for', () => {
  test.beforeEach(async ({ page }) => {
    // It takes long enough to do something else meanwhile.
    await page.addInitScript(() => {
      const { get, set } = Object.getOwnPropertyDescriptor(Worker.prototype, 'onmessage')!;
      Object.defineProperty(Worker.prototype, 'onmessage', {
        get, configurable: true,
        set(handler: (event: MessageEvent) => void) {
          set!.call(this, (event: MessageEvent) => setTimeout(() => handler.call(this, event), event.data?.type === 'paths' ? 1200 : 0));
        },
      });
    });
    await openClip(page, 'orders.mp4');
    await tool(page, 'Hide');
    await pick(page, 'Solid');
  });
  const found = (page: Page) => expect(page.locator('.toast')).toContainText(/moves along|only found in/, { timeout: 20_000 });
  /** Where the cover is at a moment, as if the picture were 1280 × 800, or 800 × 1280 once it is turned. */
  const place = async (page: Page, seconds: number) => {
    await goTo(page, seconds / 9);
    await page.waitForTimeout(150);
    const [cover, stage] = [(await page.locator('.obox').boundingBox())!, (await page.locator('.stage__fit').boundingBox())!];
    const scale = Math.max(stage.width, stage.height) / 1280;
    return { x: (cover.x - stage.x) / scale, y: (cover.y - stage.y) / scale };
  };

  test('the picture can be turned', async ({ page }) => {
    await goTo(page, 6 / 9);
    await dragPicture(page, [0.2, 0.62], [0.45, 0.67]);
    await page.getByRole('button', { name: 'Follow what is under it' }).click();
    await tool(page, 'Crop');
    await page.getByRole('button', { name: 'Rotate' }).click();
    await tool(page, 'Hide');
    await found(page);
    const [before, after] = [await place(page, 6), await place(page, 8.7)];
    // What went up now goes to the right.
    expect(after.x - before.x).toBeCloseTo(184.5, -1);
    expect(Math.abs(after.y - before.y)).toBeLessThan(5);
    expect(before.x).toBeCloseTo((1 - 0.67) * 800, -1);
  });

  test('the cover can be moved to something else', async ({ page }) => {
    // On something that does not move at first.
    await dragPicture(page, [0.02, 0.02], [0.2, 0.06]);
    await page.getByRole('button', { name: 'Follow what is under it' }).click();
    await goTo(page, 8.7 / 9);
    await dragPicture(page, [0.1, 0.04], [0.32, 0.4]);
    await found(page);
    const [before, after] = [await place(page, 6), await place(page, 8.7)];
    expect(before.y - after.y).toBeCloseTo(184.5, -1);
    // It was dropped here.
    expect(after.y).toBeCloseTo((0.02 + 0.36) * 800, -1);
    // Without the cover there is nothing left to look for, and exporting does not wait for it.
    await page.getByRole('button', { name: 'Follow again from here' }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await makeFile(page, { format: 'GIF' });
  });
});

test('finds the waiting and cuts it', async ({ page }) => {
  await openClip(page, 'orders.mp4');
  await tool(page, 'Speed');
  await expect(page.getByText(/Nothing happens in \d parts?/)).toBeVisible({ timeout: 15_000 });
  const before = await resultLength(page);
  await page.getByRole('button', { name: 'Cut these parts' }).click();
  await expect.poll(() => resultLength(page)).toBeLessThan(before - 2);
  await expect(page.getByText('All of them are taken care of.')).toBeVisible();
  await page.locator('.side').getByRole('button', { name: 'Restore' }).click();
  await expect.poll(() => resultLength(page)).toBeCloseTo(before, 1);
  await page.getByRole('button', { name: 'Play them 8× faster' }).click();
  await expect.poll(() => resultLength(page)).toBeLessThan(before - 2);
});

test('several pictures become one clip, in the order of their numbers', async ({ page }) => {
  await page.goto('');
  const make = (color: string) => page.evaluate(async (color) => {
    const canvas = new OffscreenCanvas(200, 120);
    const context = canvas.getContext('2d')!;
    context.fillStyle = color;
    context.fillRect(0, 0, 200, 120);
    const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
    return btoa(String.fromCharCode(...bytes));
  }, color);
  const files = await Promise.all([['shot10.png', '#0000ff'], ['shot2.png', '#00ff00'], ['shot1.png', '#ff0000']]
    .map(async ([name, color]) => ({ name, mimeType: 'image/png', buffer: Buffer.from(await make(color), 'base64') })));
  await page.setInputFiles('input[type=file]', files);
  await expect(page.locator('.tl__track')).toBeVisible();
  await makeFile(page, { format: 'GIF' });
  const seen = await look(page, (await download(page)).bytes, 'image/gif', [0.5, 1.5, 2.5], [[0.5, 0.5]]);
  expect(seen.colors.map(([c]) => c)).toEqual(['255,0,0', '0,255,0', '0,0,255']);
  expect(seen.duration).toBeCloseTo(3, 1);
});

const SCREENS = [['small phone', 320, 568], ['phone', 360, 640], ['phone on its side', 740, 360], ['tablet', 768, 1024], ['small laptop', 1024, 700]] as const;
for (const [name, width, height] of SCREENS) {
  test.describe(`on a ${name}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true });
    // Every system has its own font, and some take up a quarter more room than others.
    for (const wide of [false, true]) test(`everything can be reached${wide ? ' with a wide font' : ''}`, async ({ page }) => {
      await openClip(page);
      if (wide) await page.addStyleTag({ content: '* { letter-spacing: 0.1em !important; }' });
      const stage = (await page.locator('.stage__fit').boundingBox())!;
      expect(stage.width).toBeGreaterThan(120);
      expect(stage.height).toBeGreaterThan(75);
      for (const name of ['Crop', 'Hide', 'Point out', 'Speed', 'AI', 'Cut']) {
        await page.locator('.tools').getByRole('button', { name, exact: true }).tap();
        const out = await page.evaluate(() => {
          const wide = document.documentElement.clientWidth;
          const found = [...document.querySelectorAll<HTMLElement>('.studio *')].filter((e) => {
            const { left, right, width } = e.getBoundingClientRect();
            return width > 0 && (right > wide + 1 || left < -1) && !e.closest('.tl, .stage, svg, [popover], .tools, .choice__row');
          });
          const covered = [...document.querySelectorAll('.studio > .bar :is(a, button)')].filter((e) => {
            const { x, y, width, height } = e.getBoundingClientRect();
            return width > 0 && !e.contains(document.elementFromPoint(x + width / 2, y + height / 2));
          });
          const names = (elements: Element[]) => elements.slice(0, 3).map((e) => `${e.tagName}.${e.getAttribute('class')}`);
          return { sideways: document.documentElement.scrollWidth - wide, found: names(found), covered: names(covered) };
        });
        expect(out, name).toEqual({ sideways: 0, found: [], covered: [] });
        // The last button of the panel can be scrolled to and is not under anything.
        const last = page.locator('.side button:enabled:visible').last();
        if (await last.count()) await last.click({ trial: true });
      }
      await page.locator('.studio__export').tap();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Export', exact: true }).click({ trial: true });
      const box = (await dialog.boundingBox())!;
      expect(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= height).toBe(true);
    });
  });
}
