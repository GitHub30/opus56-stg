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
    moments: number[];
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

/** Tells when it was, by the clock of the page: a busy computer takes a while from one step of a test to the next. */
const show = (page: Page, scene: Scene) => page.evaluate((scene) => {
  window.screenShows = scene;
  return performance.now();
}, scene);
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
  const away = await show(page, 'other');
  await wait(2);
  const back = await show(page, 'app');
  await wait(0.7);
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.locator('.toast')).toContainText('KurokoRec was in the picture for');
  await expect(page.getByText('KurokoRec in view')).toBeVisible();
  const length = await resultLength(page);
  // A little more than what shows the app is cut, on both sides.
  const wanted = (back - away) / 1000 - 0.42;
  expect(Math.abs(length - wanted), `${length} s instead of ${wanted} s`).toBeLessThan(0.35);
  await makeFile(page, { format: 'APNG' });
  const points: [number, number][] = [[0.02, 0.3], [0.05, 0.3], [0.08, 0.3], [0.5, 0.05], [0.95, 0.5]];
  const seen = await look(page, (await download(page)).bytes, 'image/apng', [0, 0.05, 0.1, length / 2, length - 0.1, length - 0.04], points);
  expect(seen.colors.length).toBe(6);
  for (const colors of seen.colors) for (const color of colors) expect(near(color, '32,80,208', 30), colors.join(' | ')).toBe(true);
  await page.keyboard.press('Escape');
  // Nothing is lost: it is all still there.
  await page.locator('.cuts').getByRole('button', { name: 'Restore' }).click();
  await expect.poll(() => resultLength(page)).toBeGreaterThan(length + 1.6);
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
  await page.evaluate(() => {
    window.screenShows = 'other';
    // When it began, was paused and went on.
    window.moments = [];
    new MutationObserver((_, observer) => {
      if (!document.querySelector('.rec-clock')) return;
      window.moments.push(performance.now());
      observer.disconnect();
    }).observe(document.body, { childList: true, subtree: true });
    document.addEventListener('click', ({ target, timeStamp }) => {
      if (/Pause|Resume/.test((target as Element).closest('button')?.textContent ?? '')) window.moments.push(timeStamp);
    }, true);
  });
  await page.getByLabel('System sound').check();
  await page.locator('.launcher__record').click();
  await expect(page.locator('.rec-clock')).toBeVisible();
  await wait(1);
  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(page.locator('.rec-clock--paused')).toBeVisible();
  await wait(1.5);
  await page.getByRole('button', { name: 'Resume' }).click();
  await wait(1);
  const [began, paused, resumed, ended] = await page.evaluate(() => {
    window.stopSharing();
    return [...window.moments, performance.now()];
  });
  await expect(page.locator('.tl__track')).toBeVisible();
  const wanted = (paused - began + ended - resumed) / 1000;
  expect(wanted).toBeGreaterThan(1.9);
  expect(Math.abs((await resultLength(page)) - wanted), `off from ${wanted} s`).toBeLessThan(0.4);
  await makeFile(page, { format: 'WebM' });
  expect((await look(page, (await download(page)).bytes, 'video/webm', [], [])).tone).toBeCloseTo(440, -1);
});

test('the sound has no holes, however busy the page is', async ({ page }) => {
  await fakeScreen(page, { sound: true });
  await page.goto('');
  await page.evaluate(() => (window.screenShows = 'other'));
  await page.getByLabel('System sound').check();
  await page.locator('.launcher__record').click();
  await expect(page.locator('.rec-clock')).toBeVisible();
  const least = await page.evaluate(async () => {
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const began = performance.now();
    for (let i = 0; i < 4; i++) {
      await wait(100);
      for (const until = performance.now() + 300; performance.now() < until;);
    }
    // For the picture to catch up.
    await wait(200);
    window.stopSharing();
    return (performance.now() - began) / 1000;
  });
  await expect(page.locator('.tl__track')).toBeVisible();
  expect(await resultLength(page)).toBeGreaterThan(least - 0.1);
  await makeFile(page, { format: 'WebM' });
  const { tone, silence } = await look(page, (await download(page)).bytes, 'video/webm', [], []);
  expect(tone).toBeCloseTo(440, -1);
  expect(silence).toBeLessThan(0.1);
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
  await expect(page.locator('.rec-clock')).toBeVisible();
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

test('the picture never covers the buttons, whatever the shape of the window', async ({ page }) => {
  for (const tile of ['Camera', 'Whiteboard']) {
    await page.goto('');
    await page.locator('.tile', { hasText: tile }).click();
    if (tile === 'Camera') await expect.poll(() => page.locator('.camera video').evaluate((video: HTMLVideoElement) => video.videoWidth)).toBeGreaterThan(0);
    for (const [width, height] of [[360, 740], [780, 360], [820, 1180], [1280, 720], [1920, 1080], [2560, 1080]]) {
      await page.setViewportSize({ width, height });
      // Only finds out whether a click would arrive.
      for (const name of ['Start recording', 'Back']) await page.getByRole('button', { name }).click({ trial: true, timeout: 3000 });
      await page.getByLabel('Microphone').click({ trial: true, timeout: 3000 });
    }
  }
});

test('asks for the microphone where it can be seen, and before the countdown', async ({ page, context }) => {
  await fakeScreen(page);
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    const { setFocusBehavior } = CaptureController.prototype;
    CaptureController.prototype.setFocusBehavior = function (behavior) {
      seen.push(behavior);
      setFocusBehavior.call(this, behavior);
    };
    // Takes its time to answer, as people do.
    const media = navigator.mediaDevices;
    const getUserMedia = media.getUserMedia.bind(media);
    media.getUserMedia = async (options) => {
      if (options?.audio) await new Promise((resolve) => setTimeout(resolve, 1500));
      return getUserMedia(options);
    };
  });
  const behaviour = () => page.evaluate(() => (window as unknown as { seen: string[] }).seen.splice(0));
  const question = page.getByText('The browser is asking for the microphone.');
  await page.goto('');
  await page.getByLabel('Microphone').check();
  await page.locator('.launcher__record').click();
  await expect(question).toBeVisible();
  await expect(page.locator('.rec-clock')).toBeVisible();
  expect(await behaviour()).toEqual(['no-focus-change']);
  await page.getByRole('button', { name: 'Discard' }).click();
  // Once it is allowed, what is to be recorded comes to the front.
  await context.grantPermissions(['microphone', 'camera']);
  await page.locator('.launcher__record').click();
  await expect(page.locator('.rec-clock')).toBeVisible();
  expect(await behaviour()).toEqual(['focus-captured-surface']);
  await page.getByRole('button', { name: 'Discard' }).click();
  await page.locator('.tile', { hasText: 'Camera' }).click();
  await page.getByRole('button', { name: 'Start recording' }).click();
  await expect(question).toBeVisible();
  await expect(page.locator('.camera__count')).toHaveText('3');
});

test('the board stays as it is when it is changed while the browser asks for the microphone', async ({ page }) => {
  await page.addInitScript(() => {
    const media = navigator.mediaDevices;
    const getUserMedia = media.getUserMedia.bind(media);
    media.getUserMedia = async (options) => {
      await new Promise((resolve) => Object.assign(window, { answer: resolve }));
      return getUserMedia(options);
    };
  });
  await page.goto('');
  await page.locator('.tile', { hasText: 'Whiteboard' }).click();
  await page.getByLabel('Microphone').check();
  await page.getByLabel('Only record while drawing').uncheck();
  await page.getByRole('button', { name: 'Start recording' }).click();
  await expect(page.getByText('The browser is asking for the microphone.')).toBeVisible();
  await page.getByRole('button', { name: 'Dark board' }).click();
  await page.evaluate(() => (window as unknown as { answer(): void }).answer());
  await expect(page.locator('.rec-clock')).toContainText('0:01');
  const paper = () => page.locator('.board__paper').evaluate((canvas: HTMLCanvasElement) => [...canvas.getContext('2d')!.getImageData(9, 9, 1, 1).data.slice(0, 3)].join());
  expect(await paper()).toBe('21,25,26');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.locator('.tl__track')).toBeVisible();
  await makeFile(page, { format: 'APNG' });
  const seen = await look(page, (await download(page)).bytes, 'image/apng', [0, 0.5], [[0.5, 0.5]]);
  for (const [color] of seen.colors) expect(near(color, '21,25,26'), color).toBe(true);
});

test('says so when the microphone cannot be mixed with the system sound', async ({ page }) => {
  await fakeScreen(page, { sound: true });
  // The mixer is the only one that asks for a rate. It never gets going, as on a machine without any sound output.
  await page.addInitScript(() => {
    window.AudioContext = class extends AudioContext {
      private readonly stuck: boolean;
      constructor(options?: AudioContextOptions) {
        super(options);
        this.stuck = options?.sampleRate !== undefined;
      }
      override get state() { return this.stuck ? 'suspended' : super.state; }
      override resume() { return this.stuck ? new Promise<void>(() => {}) : super.resume(); }
    };
  });
  await page.goto('');
  await page.getByLabel('System sound').check();
  await page.getByLabel('Microphone').check();
  await page.locator('.launcher__record').click();
  await expect(page.locator('.rec-clock')).toBeVisible();
  await expect(page.locator('.toast')).toContainText('The microphone could not be used');
  await show(page, 'other');
  await wait(1.5);
  await page.evaluate(() => window.stopSharing());
  await expect(page.locator('.tl__track')).toBeVisible();
  await makeFile(page, { format: 'MP4' });
  expect((await look(page, (await download(page)).bytes, 'video/mp4', [], [])).tone).toBeCloseTo(440, -1);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test('the microphone can be switched on right where a recording starts', async ({ page }) => {
    await page.addInitScript(() => Reflect.deleteProperty(MediaDevices.prototype, 'getDisplayMedia'));
    await page.goto('');
    await expect(page.locator('.launcher__record')).toBeHidden();
    await page.locator('.tile', { hasText: 'Whiteboard' }).click();
    await expect(page.getByLabel('Microphone')).not.toBeChecked();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.locator('.tile', { hasText: 'Camera' }).click();
    await page.getByLabel('Microphone').check();
    await page.getByRole('button', { name: 'Start recording' }).click();
    await expect(page.locator('.rec-clock')).toContainText('0:01');
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Mute the preview' })).toBeVisible();
  });
});

test('what was rubbed out stays blank on any paper, and the picture keeps its shape in any window', async ({ page }) => {
  await page.goto('');
  await page.locator('.tile', { hasText: 'Whiteboard' }).click();
  const paper = page.locator('.board__paper');
  const line = async (from: [number, number], to: [number, number]) => {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 8 });
    await page.mouse.up();
  };
  /** The colour on the screen, not in the canvas. */
  const at = async (x: number, y: number) => {
    const shot = (await page.screenshot({ clip: { x, y, width: 1, height: 1 } })).toString('base64');
    return page.evaluate(async (shot) => {
      const picture = await createImageBitmap(new Blob([Uint8Array.from(atob(shot), (c) => c.charCodeAt(0))]));
      const context = new OffscreenCanvas(1, 1).getContext('2d')!;
      context.drawImage(picture, 0, 0);
      return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)].join();
    }, shot);
  };
  await page.getByRole('button', { name: 'Thick', exact: true }).click();
  await line([200, 200], [1000, 200]);
  await page.getByRole('button', { name: 'Eraser' }).click();
  await line([600, 100], [600, 300]);
  expect(await at(400, 200)).toBe('20,20,20');
  expect(await at(600, 200)).toBe('255,255,255');
  await page.getByRole('button', { name: 'Dark board' }).click();
  await expect.poll(() => at(400, 200)).toBe('255,255,255');
  expect(await at(600, 200)).toBe('21,25,26');
  // Drawing ends up under the pen, whatever has become of the window.
  await page.getByRole('button', { name: 'Eraser' }).click();
  for (const [width, height] of [[700, 800], [1280, 420]]) {
    await page.setViewportSize({ width, height });
    await page.getByRole('button', { name: 'Clear' }).click();
    const box = (await paper.boundingBox())!;
    const [x, y] = [Math.round(box.x + box.width / 2), Math.round(box.y + box.height * 0.6)];
    await line([x - 60, y], [x + 60, y]);
    expect(await at(x + 30, y), `${width}×${height}`).toBe('255,255,255');
    expect(await at(x + 30, y + 16), `${width}×${height}`).toBe('21,25,26');
  }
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
