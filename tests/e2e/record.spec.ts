import type { Page } from '@playwright/test';
import { CURTAIN } from '../../src/recorder/curtain.ts';
import { download, expect, look, makeFile, near, resultLength, test, withoutDialogs } from './app.ts';

type Scene = 'app' | 'other' | 'both';
declare global {
  interface Window {
    screenShows: Scene;
    /** What a click on "Stop sharing" does. */
    stopSharing(): void;
    asked: DisplayMediaStreamOptions[];
  }
}

/** Puts a drawn screen in place of the one the browser would share: this app in a window, another program, or both side by side. */
const fakeScreen = (page: Page, { sound = false, refuse = 0 } = {}) => page.addInitScript(({ curtain, sound, refuse }) => {
  window.screenShows = 'app';
  window.asked = [];
  navigator.mediaDevices.getDisplayMedia = async (options = {}) => {
    window.asked.push(options);
    if (window.asked.length <= refuse) throw new DOMException('Permission denied', 'NotAllowedError');
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [1280, 720];
    const context = canvas.getContext('2d')!;
    const app = (left: number, width: number) => {
      context.fillStyle = '#dee1e6';
      context.fillRect(left, 0, width, 88);
      for (let x = 0; x < width; x += curtain.stripe) {
        context.fillStyle = [curtain.ink, curtain.persimmon, curtain.moss][(x / curtain.stripe) % 3];
        context.fillRect(left + x, 88, Math.min(curtain.stripe, width - x), 632);
      }
      context.fillStyle = '#ffffff';
      context.fillRect(left + width / 2 - 100, 300, 200, 200);
    };
    const other = (left: number, width: number) => {
      context.fillStyle = '#2050d0';
      context.fillRect(left, 0, width, 720);
      context.fillStyle = '#ffffff';
      context.fillRect(left + ((performance.now() / 5) % (width - 80)), 600, 80, 40);
    };
    const draw = () => {
      if (window.screenShows === 'both') {
        app(0, 640);
        other(640, 640);
      } else if (window.screenShows === 'app') app(0, 1280);
      else other(0, 1280);
    };
    draw();
    setInterval(draw, 1000 / 30);
    const stream = canvas.captureStream(30);
    const [track] = stream.getVideoTracks();
    window.stopSharing = () => {
      track.stop();
      track.dispatchEvent(new Event('ended'));
    };
    if (sound && options.audio) {
      const audio = new AudioContext();
      const tone = new OscillatorNode(audio, { frequency: 440 });
      const out = audio.createMediaStreamDestination();
      tone.connect(new GainNode(audio, { gain: 0.3 })).connect(out);
      tone.start();
      stream.addTrack(out.stream.getAudioTracks()[0]);
    }
    return stream;
  };
}, { curtain: CURTAIN, sound, refuse });

const show = (page: Page, scene: Scene) => page.evaluate((scene) => void (window.screenShows = scene), scene);
const wait = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
const stored = (page: Page) => page.evaluate(async () => {
  const names: string[] = [];
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('recordings', { create: true });
  // Chrome writes to a file of its own beside the real one until that is closed.
  for await (const name of dir.keys()) if (!name.endsWith('.crswap')) names.push(name);
  return names;
});

test.beforeEach(({ page }) => withoutDialogs(page));

test('cuts itself out of a recording of the whole screen', async ({ page }) => {
  await fakeScreen(page);
  await page.goto('');
  await page.locator('.launcher__record').click();
  await expect(page.locator('main.curtain')).toBeVisible();
  await expect(page.locator('.rec-clock')).toBeVisible();
  await wait(1);
  await show(page, 'other');
  await wait(2);
  await show(page, 'app');
  await wait(0.7);
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.locator('.toast')).toContainText('KurokoRec was in the picture for');
  await expect(page.getByText('KurokoRec in view')).toBeVisible();
  const length = await resultLength(page);
  expect(length).toBeGreaterThan(1.2);
  expect(length).toBeLessThan(2.1);
  await makeFile(page, { format: 'APNG' });
  const points: [number, number][] = [[0.02, 0.3], [0.05, 0.3], [0.08, 0.3], [0.5, 0.05], [0.95, 0.5]];
  const seen = await look(page, (await download(page)).bytes, 'image/apng', [0, 0.05, 0.1, length / 2, length - 0.1, length - 0.04], points);
  expect(seen.colors.length).toBe(6);
  for (const colors of seen.colors) for (const color of colors) expect(near(color, '32,80,208', 30), colors.join(' | ')).toBe(true);
  await page.keyboard.press('Escape');
  // Nothing is lost: it is all still there.
  await page.locator('.cuts').getByRole('button', { name: 'Restore' }).click();
  await expect.poll(() => resultLength(page)).toBeGreaterThan(3.3);
  // The page itself asks the browser not to offer this very tab.
  expect(await page.evaluate(() => window.asked)).toMatchObject([{ selfBrowserSurface: 'exclude', audio: false }]);
});

test('covers itself when it is in the picture all the time', async ({ page }) => {
  await fakeScreen(page);
  await page.goto('');
  await page.evaluate(() => void (window.screenShows = 'both'));
  await page.locator('.launcher__record').click();
  await expect(page.locator('.rec-clock')).toBeVisible();
  await wait(1.5);
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.locator('.toast')).toContainText('so it is covered up');
  await expect.poll(() => resultLength(page)).toBeGreaterThan(1.2);
  await makeFile(page, { format: 'APNG' });
  // Along the middle of the stripes on the left, and in the other program on the right.
  const points: [number, number][] = [[0.0125, 0.3], [0.0375, 0.3], [0.0625, 0.5], [0.4, 0.9], [0.75, 0.3]];
  const seen = await look(page, (await download(page)).bytes, 'image/apng', [0.1, 1], points);
  for (const colors of seen.colors) {
    for (const color of colors.slice(0, 4)) expect(near(color, colors[0], 8), colors.join(' | ')).toBe(true);
    expect(near(colors[4], '32,80,208', 30), colors[4]).toBe(true);
  }
});

test('records system sound, can be paused, and ends with the button of the browser', async ({ page }) => {
  await fakeScreen(page, { sound: true });
  await page.goto('');
  await page.evaluate(() => void (window.screenShows = 'other'));
  await page.getByLabel('System sound').check();
  await page.locator('.launcher__record').click();
  await expect(page.locator('.rec-clock')).toBeVisible();
  await wait(1);
  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(page.locator('.rec-clock--paused')).toBeVisible();
  await wait(1.5);
  await page.getByRole('button', { name: 'Resume' }).click();
  await wait(1);
  await page.evaluate(() => window.stopSharing());
  await expect(page.locator('.tl__track')).toBeVisible();
  const length = await resultLength(page);
  expect(length).toBeGreaterThan(1.6);
  expect(length).toBeLessThan(2.9);
  await makeFile(page, { format: 'WebM' });
  expect((await look(page, (await download(page)).bytes, 'video/webm', [], [])).tone).toBeCloseTo(440, -1);
});

test('asks again when nothing was chosen, and says so when there is no sound', async ({ page }) => {
  await fakeScreen(page, { refuse: 1 });
  await page.goto('');
  await page.getByLabel('System sound').check();
  await page.locator('.launcher__record').click();
  await expect(page.getByRole('alert')).toHaveText('Nothing was chosen, so nothing is being recorded.');
  await page.getByRole('button', { name: 'Choose what to record' }).click();
  await expect(page.locator('.rec-clock')).toBeVisible();
  await expect(page.locator('.toast')).toContainText('without system sound');
  // A stray press of the back button does not end the recording.
  await page.goBack();
  await expect(page.locator('.rec-clock')).toBeVisible();
  expect(await stored(page)).toHaveLength(1);
  await page.getByRole('button', { name: 'Discard' }).click();
  await expect(page.locator('.launcher__record')).toBeVisible();
  await expect.poll(() => stored(page)).toEqual([]);
});

test('records the camera and the microphone', async ({ page }) => {
  await page.goto('');
  await page.getByLabel('Microphone').check();
  await page.locator('.tile', { hasText: 'Camera' }).click();
  await expect.poll(() => page.locator('.camera video').evaluate((video: HTMLVideoElement) => video.videoWidth)).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Start recording' }).click();
  await expect(page.locator('.camera__count')).toHaveText('3');
  await expect(page.locator('.rec-clock')).toBeVisible({ timeout: 6000 });
  await wait(1.5);
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.locator('.tl__track')).toBeVisible();
  const length = await resultLength(page);
  expect(length).toBeGreaterThan(1);
  expect(length).toBeLessThan(2.6);
  await expect(page.getByRole('button', { name: 'Mute the preview' })).toBeVisible();
  await makeFile(page, { format: 'MP4' });
  expect((await look(page, (await download(page)).bytes, 'video/mp4', [], [])).tone).not.toBeNull();
});

test('records the whiteboard, and only while something is drawn', async ({ page }) => {
  await page.goto('');
  await page.locator('.tile', { hasText: 'Whiteboard' }).click();
  await page.getByRole('button', { name: 'Green', exact: true }).click();
  await page.getByRole('button', { name: 'Thick', exact: true }).click();
  await expect(page.getByLabel('Only record while drawing')).toBeChecked();
  await page.getByRole('button', { name: 'Start recording' }).click();
  await expect(page.locator('.rec-clock--paused')).toBeVisible();
  const paper = (await page.locator('.board__paper').boundingBox())!;
  const line = async (y: number) => {
    await page.mouse.move(paper.x + paper.width * 0.2, paper.y + paper.height * y);
    await page.mouse.down();
    await page.mouse.move(paper.x + paper.width * 0.8, paper.y + paper.height * y, { steps: 30 });
    await page.mouse.up();
  };
  await line(0.3);
  // Thinking about what comes next is not recorded.
  await expect(page.locator('.rec-clock--paused')).toBeVisible();
  await wait(1.5);
  await line(0.6);
  await expect(page.locator('.rec-clock--paused')).toBeVisible();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.locator('.tl__track')).toBeVisible();
  const length = await resultLength(page);
  expect(length).toBeGreaterThan(0.6);
  expect(length).toBeLessThan(3);
  await makeFile(page, { format: 'APNG' });
  const seen = await look(page, (await download(page)).bytes, 'image/apng', [0, length - 0.05], [[0.5, 0.3], [0.5, 0.6], [0.5, 0.45]]);
  expect(seen.colors[1].map((color, i) => near(color, ['0,122,85', '0,122,85', '255,255,255'][i], 30)), seen.colors[1].join(' | ')).toEqual([true, true, true]);
});
