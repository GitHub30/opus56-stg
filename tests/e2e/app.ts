import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test as base, expect, type Page } from '@playwright/test';

export { expect };

/** Playwright's own words when a test does without the service worker, and what the page makes of it. */
const BLOCKED = /Service Worker registration blocked|No offline copy/;

/** Fails a test when the page logs an error or a warning that the test did not announce. */
export const test = base.extend<{ allowed: RegExp[]; watch: void }>({
  allowed: [[], { option: true }],
  watch: [async ({ context, allowed }, use) => {
    const problems: string[] = [];
    context.on('weberror', (error) => problems.push(String(error.error().stack ?? error.error())));
    context.on('console', (message) => {
      if (['error', 'warning'].includes(message.type()) && ![BLOCKED, ...allowed].some((a) => a.test(message.text()))) problems.push(message.text());
    });
    await use();
    expect(problems).toEqual([]);
  }, { auto: true }],
});

/** For exports, and for whatever goes through all pictures of a clip. A slow computer takes several times as long as a fast one. */
export const work = { timeout: 60_000 };

export const media = (name: string) => fileURLToPath(new URL(`../media/${name}`, import.meta.url));

/** Opens a clip in the editor. quarters.webm: 320×200, 4 s, four colours, a white bar that moves by 75 px a second, a 440 Hz tone. */
export async function openClip(page: Page, name = 'quarters.webm', path = '') {
  if (page.url() === 'about:blank') await page.goto(path);
  await page.setInputFiles('input[type=file]', media(name));
  await expect(page.locator('.tl__track')).toBeVisible();
}

export const tool = (page: Page, name: string) => page.locator('.tools').getByRole('button', { name, exact: true }).click();
export const pick = (page: Page, name: string | RegExp) => page.getByRole('radio', { name, exact: true }).check({ force: true });

/** Drags over the picture. Positions are fractions of it. */
export async function dragPicture(page: Page, from: [number, number], to: [number, number]) {
  const box = (await page.locator('.stage__fit').boundingBox())!;
  const at = ([x, y]: [number, number]) => [box.x + x * box.width, box.y + y * box.height] as const;
  await page.mouse.move(...at(from));
  await page.mouse.down();
  await page.mouse.move(...at([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]), { steps: 3 });
  await page.mouse.move(...at(to), { steps: 3 });
  await page.mouse.up();
}

/** Drags over the timeline. Positions are fractions of its length. */
export async function dragTime(page: Page, from: number, to: number) {
  const box = (await page.locator('.tl__track').boundingBox())!;
  const y = box.y + box.height * 0.75;
  await page.mouse.move(box.x + from * box.width, y);
  await page.mouse.down();
  await page.mouse.move(box.x + ((from + to) / 2) * box.width, y, { steps: 3 });
  await page.mouse.move(box.x + to * box.width, y, { steps: 3 });
  await page.mouse.up();
}

export async function goTo(page: Page, fraction: number) {
  const box = (await page.locator('.tl__ruler').boundingBox())!;
  await page.mouse.click(box.x + fraction * box.width, box.y + 6);
}

/** Length of the result as the editor shows it, in seconds. */
export async function resultLength(page: Page) {
  const text = (await page.locator('.transport__time, .transport').first().innerText()).match(/\/\s*(\d+):([\d.]+)/)!;
  return Number(text[1]) * 60 + Number(text[2]);
}

export interface Wish { target?: string | number; format: 'GIF' | 'MP4' | 'WebM' | 'WebP' | 'APNG'; name?: string; sound?: boolean; width?: number }

/** Goes through the export dialog up to the finished file. */
export async function makeFile(page: Page, { target = 'No limit', format, name, sound, width }: Wish) {
  await page.locator('.studio__export').click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('.target', { hasText: typeof target === 'number' ? 'Custom' : target }).click();
  if (typeof target === 'number') {
    await dialog.getByLabel('Largest file size').fill(String(target));
    await dialog.getByLabel('Largest file size').blur();
  }
  await dialog.getByRole('radio', { name: format, exact: true }).check({ force: true });
  if (name) {
    await dialog.getByLabel('File name').fill(name);
    await dialog.getByLabel('File name').blur();
  }
  if (sound !== undefined) await dialog.getByLabel('Include sound').setChecked(sound);
  if (width) {
    await dialog.getByText('Size and frame rate').click();
    await dialog.getByLabel('Width').selectOption(String(width));
  }
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Ready' })).toBeVisible(work);
}

/** Without the file dialogs of Chrome, files are downloaded, which a test can catch. */
export const withoutDialogs = (page: Page) => page.addInitScript(() => {
  Object.defineProperty(window, 'showSaveFilePicker', { value: undefined });
  Object.defineProperty(window, 'showDirectoryPicker', { value: undefined });
});

export async function download(page: Page) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('dialog').getByRole('button', { name: 'Download' }).click()]);
  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}

/** Shows the picture of a moment. On a busy computer, a video says it is there and still has the one from before. */
async function seek(video: HTMLVideoElement, time: number) {
  const shown = new Promise<void>((resolve) => {
    const check = (_now: number, { mediaTime }: VideoFrameCallbackMetadata) => {
      if (mediaTime < time + 0.002 && mediaTime > time - 0.1) resolve();
      else video.requestVideoFrameCallback(check);
    };
    video.requestVideoFrameCallback(check);
  });
  video.currentTime = time;
  // Without a picture for this moment, whoever asked sees the wrong one and complains.
  await Promise.race([shown, new Promise((resolve) => setTimeout(resolve, 5000))]);
}
/** Makes it known to the page. What is evaluated there cannot refer to anything outside of itself. */
const bringSeek = (page: Page) => page.evaluate(`globalThis.seek = ${seek}`);

/** `tone`: how high the sound is, in hertz. `silence`: for how many seconds there is none. */
export interface Seen { width: number; height: number; duration: number; frames: number | null; colors: string[][]; tone: number | null; silence: number | null }

/** Decodes a file the way a browser does. `at`: moments in seconds, `points`: places as fractions of the picture. */
export async function look(page: Page, bytes: Buffer, type: string, at: number[], points: [number, number][]): Promise<Seen> {
  await bringSeek(page);
  return page.evaluate(async ([data, type, at, points]) => {
    const raw = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const read = (image: CanvasImageSource, width: number, height: number) => {
      [canvas.width, canvas.height] = [width, height];
      context.drawImage(image, 0, 0);
      return points.map(([x, y]) => [...context.getImageData(Math.floor(x * width), Math.floor(y * height), 1, 1).data.slice(0, 3)].join());
    };
    if (type.startsWith('image/')) {
      const decoder = new ImageDecoder({ data: raw, type });
      await decoder.tracks.ready;
      await decoder.completed;
      const { frameCount } = decoder.tracks.selectedTrack!;
      const colors: string[][] = [];
      let [clock, wanted, width, height] = [0, 0, 0, 0];
      for (let i = 0; i < frameCount; i++) {
        const { image } = await decoder.decode({ frameIndex: i });
        [width, height] = [image.displayWidth, image.displayHeight];
        // A still picture stays for good.
        clock += (image.duration ?? Infinity) / 1e6;
        while (wanted < at.length && at[wanted] < clock) {
          colors.push(read(image, width, height));
          wanted++;
        }
        image.close();
      }
      return { width, height, duration: clock, frames: frameCount, colors, tone: null, silence: null };
    }
    const video = document.createElement('video');
    video.muted = true;
    video.src = URL.createObjectURL(new Blob([raw], { type }));
    await new Promise((resolve, reject) => { video.onloadeddata = resolve; video.onerror = () => reject(new Error(video.error!.message)); });
    const colors: string[][] = [];
    for (const time of at) {
      await seek(video, time);
      colors.push(read(video, video.videoWidth, video.videoHeight));
    }
    let [tone, silence]: (number | null)[] = [null, null];
    try {
      const sound = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(raw.buffer.slice(0));
      const wave = sound.getChannelData(0);
      // The median of short pieces, so one hiccup of a busy computer does not count.
      const [piece, found] = [sound.sampleRate / 10, [] as number[]];
      for (let from = 0; from + piece <= wave.length; from += piece) {
        let [first, last, waves] = [-1, -1, -1];
        for (let i = from + 1; i < from + piece; i++) {
          if (wave[i - 1] >= 0 || wave[i] < 0) continue;
          if (first < 0) first = i;
          last = i;
          waves++;
        }
        found.push(waves > 0 ? (waves * sound.sampleRate) / (last - first) : 0);
      }
      tone = found.sort((a, b) => a - b)[Math.floor(found.length / 2)];
      const short = sound.sampleRate / 200;
      silence = 0;
      for (let from = 0; from + short <= wave.length; from += short) {
        if (wave.subarray(from, from + short).every((value) => Math.abs(value) < 0.02)) silence += 1 / 200;
      }
    } catch {
      // No sound in it.
    }
    return { width: video.videoWidth, height: video.videoHeight, duration: video.duration, frames: null, colors, tone, silence };
  }, [bytes.toString('base64'), type, at, points] as const);
}

/** How far the pictures of a file are from those of the clip it was made of: all in all, and in the worst 8×8 pixels. */
export async function compare(page: Page, bytes: Buffer, type: string, clip: string, times: number[]) {
  const original = (await readFile(media(clip))).toString('base64');
  await bringSeek(page);
  return page.evaluate(async ([data, original, type, times]) => {
    const raw = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    const open = async (text: string, type: string) => {
      const video = document.createElement('video');
      video.muted = true;
      video.src = URL.createObjectURL(new Blob([raw(text)], { type }));
      await new Promise((resolve, reject) => { video.onloadeddata = resolve; video.onerror = () => reject(new Error(video.error!.message)); });
      return video;
    };
    const video = await open(original, 'video/mp4');
    const { videoWidth: width, videoHeight: height } = video;
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const pixels = (image: CanvasImageSource) => {
      context.clearRect(0, 0, width, height);
      context.drawImage(image, 0, 0, width, height);
      return context.getImageData(0, 0, width, height).data;
    };
    const found: { time: number; mean: number; worst: number }[] = [];
    const judge = async (time: number, got: Uint8ClampedArray) => {
      await seek(video, time);
      const wanted = pixels(video);
      const blocks = new Float64Array(Math.ceil(width / 8) * Math.ceil(height / 8));
      let sum = 0;
      for (let p = 0; p < got.length; p += 4) {
        const off = (Math.abs(got[p] - wanted[p]) + Math.abs(got[p + 1] - wanted[p + 1]) + Math.abs(got[p + 2] - wanted[p + 2]) + Math.abs(got[p + 3] - 255)) / 3;
        const at = p / 4;
        blocks[Math.floor(Math.floor(at / width) / 8) * Math.ceil(width / 8) + Math.floor((at % width) / 8)] += off / 64;
        sum += off;
      }
      found.push({ time, mean: sum / (width * height), worst: Math.max(...blocks) });
    };
    if (type.startsWith('video/')) {
      const made = await open(data, type);
      for (const time of times) {
        await seek(made, time);
        await judge(time, pixels(made));
      }
      return found;
    }
    const decoder = new ImageDecoder({ data: raw(data), type });
    await decoder.tracks.ready;
    await decoder.completed;
    const { frameCount } = decoder.tracks.selectedTrack!;
    let clock = 0;
    for (let i = 0; i < frameCount && found.length < times.length; i++) {
      const { image } = await decoder.decode({ frameIndex: i });
      clock += image.duration! / 1e6;
      while (found.length < times.length && times[found.length] < clock) await judge(times[found.length], pixels(image));
      image.close();
    }
    return found;
  }, [bytes.toString('base64'), original, type, times] as const);
}

/** Whether two colours, written as "r,g,b", are about the same. */
export const near = (a: string, b: string, most = 24) => {
  const [p, q] = [a, b].map((c) => c.split(',').map(Number));
  return p.every((v, i) => Math.abs(v - q[i]) <= most);
};
