import type { Page, Route } from '@playwright/test';
import { readAnswer, type AiRequest } from '../../shared/ai-tasks.ts';
import { download, expect, look, makeFile, near, openClip, resultLength, test, tool, withoutDialogs } from './app.ts';

const RELAY = 'https://kurokorec-ai.6j.workers.dev/**';
const GEMINI = 'https://generativelanguage.googleapis.com/**';
const KEY = 'a-key-that-only-exists-in-this-test';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };

type Reply = { status: number; body: unknown } | { says: unknown };
/** Answers in place of the relay, and writes down what was asked. */
async function relay(page: Page, answer: (request: AiRequest, count: number) => Reply | 'offline') {
  const asked: AiRequest[] = [];
  await page.route(RELAY, async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const request = route.request().postDataJSON() as AiRequest;
    asked.push(request);
    const reply = answer(request, asked.length);
    if (reply === 'offline') return route.abort('internetdisconnected');
    if ('says' in reply) return route.fulfill({ headers: CORS, json: { result: readAnswer(request, JSON.stringify(reply.says)) } });
    return route.fulfill({ status: reply.status, headers: CORS, json: reply.body });
  });
  return asked;
}
const says = (answer: unknown): Reply => ({ says: answer });
const wish = async (page: Page, words: string) => {
  await tool(page, 'AI');
  await page.getByLabel('What should be different?').fill(words);
  await page.locator('.side').getByRole('button', { name: 'Edit', exact: true }).click();
};
const consent = (page: Page) => page.getByRole('dialog', { name: 'Send this to Google?' });

test.beforeEach(({ page }) => withoutDialogs(page));

test('nothing is sent before it was shown and agreed to', async ({ page }) => {
  const asked = await relay(page, () => says({ commands: [{ do: 'cut', from: 0, to: 2 }], answer: 'The first two seconds are gone.' }));
  await page.route(GEMINI, (route) => { throw new Error(`Unexpected: ${route.request().url()}`); });
  await openClip(page);
  await wish(page, 'Cut the first two seconds');
  await expect(consent(page)).toBeVisible();
  await expect(consent(page)).toContainText('Google may use them to improve its products, and people may look at them');
  await expect(consent(page)).toContainText('aged 18 and over');
  const pictures = consent(page).locator('.shot');
  const count = await pictures.count();
  expect(count).toBeGreaterThan(1);
  const shown = await pictures.locator('img').evaluateAll((images: HTMLImageElement[]) => images.map((i) => i.src.split(',')[1]));
  // One is left out.
  await pictures.first().click();
  await expect(consent(page)).toContainText(`These ${count - 1} pictures`);
  expect(asked).toEqual([]);
  await consent(page).getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.locator('.answer')).toContainText('The first two seconds are gone.');
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatchObject({ task: 'edit', language: 'en', wish: 'Cut the first two seconds' });
  expect(asked[0].stills.map((s) => s.image)).toEqual(shown.slice(1));
  await expect.poll(() => resultLength(page)).toBeCloseTo(2, 1);
  await page.locator('.answer').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => resultLength(page)).toBeCloseTo(4, 1);
});

test('cancelling sends nothing', async ({ page }) => {
  const asked = await relay(page, () => says({}));
  await openClip(page);
  await wish(page, 'Make it square');
  await consent(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(consent(page)).toBeHidden();
  await tool(page, 'Cut');
  expect(asked).toEqual([]);
});

test('the free mode says why it does not look for private data', async ({ page }) => {
  await openClip(page);
  await tool(page, 'AI');
  await expect(page.getByText('This needs your own Gemini key.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Find private data' })).toHaveCount(0);
});

test('captions and words for a post', async ({ page }) => {
  await relay(page, (request) => request.task === 'steps'
    ? says({ steps: [{ still: 0, text: 'Open the list' }, { still: 1, text: 'Save the order' }] })
    : says({ name: 'Save An Order!', title: 'Saving an order', alt: 'A list of orders. One is saved.', summary: 'An order is saved.' }));
  await openClip(page, 'orders.mp4');
  await tool(page, 'AI');
  await page.getByRole('button', { name: 'Write captions' }).click();
  await consent(page).getByLabel('Do not ask again for this recording').check();
  await consent(page).getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.locator('.answer')).toContainText('2 captions were added.');
  // It was agreed to for this recording.
  await page.getByRole('button', { name: 'Write them' }).click();
  await expect(page.getByText('Saving an order', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Use this name' }).click();
  await expect(page.getByLabel('Name of the recording')).toHaveValue('save-an-order');
  await tool(page, 'Point out');
  await expect(page.locator('.olist')).toContainText('Open the list');
  await expect(page.locator('.olist')).toContainText('Save the order');
});

test.describe('when something goes wrong', () => {
  test.use({ allowed: [/Failed to load resource/] });
  test('it says what, and can be tried again', async ({ page }) => {
    const replies: (Reply | 'offline')[] = [
      { status: 429, body: { problem: 'busy' } }, 'offline', { status: 502, body: { problem: 'broken' } }, { status: 403, body: { problem: 'region' } }, says({ commands: [], answer: 'There is no blue button.' }),
    ];
    const asked = await relay(page, (_, count) => replies[count - 1]);
    await openClip(page);
    await wish(page, 'Point at the blue button');
    await consent(page).getByRole('button', { name: 'Send', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'That did not work' });
    await expect(dialog.getByRole('alert')).toContainText('The free mode is busy');
    await dialog.getByRole('button', { name: 'Try again' }).click();
    await expect(dialog.getByRole('alert')).toContainText('could not be reached');
    await dialog.getByRole('button', { name: 'Try again' }).click();
    await expect(dialog.getByRole('alert')).toContainText('made no sense');
    await dialog.getByRole('button', { name: 'Try again' }).click();
    await expect(dialog.getByRole('alert')).toContainText('not available in your region');
    await expect(dialog.getByRole('button', { name: 'Try again' })).toHaveCount(0);
    // What was written is still there.
    await dialog.getByRole('button', { name: 'Use my own Gemini key' }).click();
    await expect(page.getByLabel('Gemini API key')).toBeFocused();
    await page.locator('.side').getByRole('button', { name: 'Edit', exact: true }).click();
    await consent(page).getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.locator('.answer')).toContainText('There is no blue button.');
    expect(asked).toHaveLength(5);
    await expect.poll(() => resultLength(page)).toBeCloseTo(4, 1);
  });
});

test.describe('with a key of one’s own', () => {
  test.use({ allowed: [/Failed to load resource/] });

  /** Gemini with one model. `find` tells what it sees in the picture of a moment. */
  async function gemini(page: Page, find: (time: number) => object | null) {
    const asked: { url: string; key: string | undefined; pictures: number }[] = [];
    await page.route(RELAY, (route) => { throw new Error(`Unexpected: ${route.request().url()}`); });
    await page.route(GEMINI, async (route: Route) => {
      const request = route.request();
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      const key = request.headers()['x-goog-api-key'];
      if (key !== KEY) return route.fulfill({ status: 400, headers: CORS, json: { error: { message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } } });
      if (request.method() === 'GET')
        return route.fulfill({ headers: CORS, json: { models: [
          { name: 'models/gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash Lite', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-3.5-flash-image', displayName: 'Pictures', supportedGenerationMethods: ['generateContent'] },
        ] } });
      const { contents } = request.postDataJSON() as { contents: { parts: { text?: string }[] }[] };
      const times = contents[0].parts.flatMap((p) => p.text?.match(/^Picture \d+ at ([\d.]+) s:$/)?.[1] ?? []).map(Number);
      asked.push({ url: request.url(), key, pictures: times.length });
      const findings = times.flatMap((time, still) => (find(time) ? [{ still, ...find(time) }] : []));
      return route.fulfill({ headers: CORS, json: { candidates: [{ content: { parts: [{ text: JSON.stringify({ findings }) }] } }] } });
    });
    return asked;
  }
  async function enterKey(page: Page, key: string) {
    await tool(page, 'AI');
    if (!(await page.getByLabel('Gemini API key').isVisible())) await page.locator('.side').getByRole('button', { name: 'Use my own Gemini key' }).last().click();
    await page.getByLabel('Gemini API key').fill(key);
    await page.getByRole('button', { name: 'Check and use' }).click();
  }

  test('it goes to Google only, and is gone with the tab unless it should stay', async ({ page, context }) => {
    await gemini(page, () => null);
    await openClip(page);
    await enterKey(page, 'wrong');
    await expect(page.getByRole('alert')).toContainText('Google did not accept this key.');
    await enterKey(page, KEY);
    await expect(page.getByText('Your own key')).toBeVisible();
    await expect(page.getByLabel('Model').locator('option')).toHaveText(['Gemini 3.5 Flash Lite']);
    const stores = () => page.evaluate(() => [JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })]);
    expect((await stores())[0]).not.toContain(KEY);
    expect((await stores())[1]).toContain(KEY);
    // Another tab does not know it.
    const other = await context.newPage();
    await other.goto(page.url());
    expect(await other.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }))).not.toContain(KEY);
    await other.close();
    await page.getByRole('button', { name: 'Remove the key' }).click();
    expect((await stores()).join()).not.toContain(KEY);
    await page.locator('.side').getByRole('button', { name: 'Use my own Gemini key' }).last().click();
    await page.getByLabel('Remember it on this device').check();
    await enterKey(page, KEY);
    await expect(page.getByText('Your own key')).toBeVisible();
    expect((await stores())[0]).toContain(KEY);
  });

  test('nothing is exported before covers are fastened, and stopping that is pointed out', async ({ page }) => {
    // Holds back the search for where things go, which otherwise takes a fraction of a second.
    await page.addInitScript(() => {
      const send = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (this: Worker, message: { type?: string }, ...rest: []) {
        if (message?.type !== 'track') send.call(this, message, ...rest);
      };
    });
    await gemini(page, (time) => (time < 6.7 ? { kind: 'email', box_2d: [737, 467, 768, 620] } : null));
    await openClip(page, 'orders.mp4');
    await enterKey(page, KEY);
    await page.getByRole('button', { name: 'Find private data' }).click();
    await consent(page).getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.locator('.answer')).toContainText('1 area is covered');
    await page.locator('.studio__export').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Covers are still being fastened to what moves')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
    await page.keyboard.press('Escape');
    await page.locator('.answer__buttons').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('alert')).toContainText('covers may slip off things that move');
    await makeFile(page, { format: 'GIF' });
  });

  test('private data stays covered while the page scrolls', async ({ page }) => {
    // An address in the list. The list scrolls by 184.5 px at about seven seconds, and nobody says where it is meanwhile.
    const [WIDTH, HEIGHT, LEFT, RIGHT, TOP, BOTTOM, SCROLL] = [1280, 800, 598, 794, 590, 614, 184.5];
    const box = (up: number) => [(TOP - up) / HEIGHT, LEFT / WIDTH, (BOTTOM - up) / HEIGHT, RIGHT / WIDTH].map((v) => Math.round(v * 1000));
    const asked = await gemini(page, (time) => (time > 6.7 && time < 8.1 ? null : { kind: 'email', box_2d: box(time < 7 ? 0 : SCROLL) }));
    await openClip(page, 'orders.mp4');
    await enterKey(page, KEY);
    await page.getByRole('button', { name: 'Find private data' }).click();
    await expect(consent(page)).toContainText('straight from your browser to Google');
    await consent(page).getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.locator('.answer')).toContainText('1 area is covered: email addresses.');
    expect(asked.length).toBeGreaterThan(0);
    for (const { url, pictures } of asked) {
      expect(url).toContain('/models/gemini-3.5-flash-lite:generateContent');
      expect(url).not.toContain(KEY);
      expect(pictures).toBeLessThanOrEqual(4);
    }
    // The export waits until the cover is fastened to every frame.
    await makeFile(page, { format: 'APNG' });
    const { bytes } = await download(page);
    const places = (up: number): [number, number][] => [0.05, 0.3, 0.6, 0.95].flatMap((x) => [0.1, 0.5, 0.9].map((y): [number, number] =>
      [(LEFT + x * (RIGHT - LEFT)) / WIDTH, (TOP - up + y * (BOTTOM - TOP)) / HEIGHT]));
    const covered = (colors: string[]) => colors.filter((c) => near(c, '20,20,20', 12)).length;
    const [before, after] = [await look(page, bytes, 'image/apng', [0.1, 2, 4, 6.5], places(0)), await look(page, bytes, 'image/apng', [8.2, 8.9], places(SCROLL))];
    for (const colors of [...before.colors, ...after.colors]) expect(covered(colors), colors.join(' | ')).toBe(12);
    // On the way there is one cover in this column, about as tall as the line, and the other addresses can be read.
    const column = Array.from({ length: HEIGHT }, (_, y): [number, number] => [620 / WIDTH, y / HEIGHT]);
    for (const colors of (await look(page, bytes, 'image/apng', [6.9, 7.1, 7.3, 7.5, 7.7, 7.9], column)).colors) {
      expect(covered(colors.slice(0, 720))).toBeGreaterThanOrEqual(BOTTOM - TOP);
      expect(covered(colors.slice(0, 720))).toBeLessThan(90);
    }
  });
});
