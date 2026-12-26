import type { Page } from '@playwright/test';
import { download, dragPicture, expect, goTo, look, makeFile, openClip, test, tool, withoutDialogs } from './app.ts';

test.use({ allowed: [/Failed to load resource|Drawing again after a failure|The footage is not looked at|The export stopped|error/i] });
test.beforeEach(({ page }) => withoutDialogs(page));

const finish = { timeout: 15_000 };

/** Keeps workers from starting that the export starts in turn. Playwright cannot get between those, so their address is changed. */
async function breakWorkers(page: Page, name: string, most = Infinity) {
  const state = { most };
  await page.route('**/export.worker-*.js', async (route) => {
    if (state.most === 0) return route.continue();
    const original = await route.fetch();
    const patch = `let broken = 0; const Real = self.Worker; self.Worker = class extends Real { constructor(url, options) { super(String(url).includes('${name}') && broken++ < ${state.most} ? 'nowhere.js' : url, options); } };\n`;
    return route.fulfill({ response: original, body: patch.replace('Infinity', '1e9') + (await original.text()) });
  });
  return state;
}

test('a worker that does not start is replaced', async ({ page }) => {
  await breakWorkers(page, 'draw.worker', 2);
  const warnings: string[] = [];
  page.on('console', (message) => warnings.push(message.text()));
  await openClip(page);
  await makeFile(page, { format: 'GIF' });
  expect(warnings.filter((w) => w.includes('Drawing again after a failure')).length).toBeGreaterThan(0);
  const seen = await look(page, (await download(page)).bytes, 'image/gif', [1], [[0.95, 0.25]]);
  expect(seen.duration).toBeCloseTo(4, 1);
});

for (const [what, name] of [['drawing', 'draw.worker'], ['compressing', 'frame.worker'], ['exporting', 'export.worker']]) {
  test(`when ${what} is not possible, it says so, and works again later`, async ({ page }) => {
    const state = name === 'export.worker' ? { most: 1 } : await breakWorkers(page, name);
    if (name === 'export.worker') await page.route('**/export.worker-*.js', (route) => (state.most > 0 ? route.abort() : route.continue()));
    await openClip(page);
    await page.locator('.studio__export').click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('.target', { hasText: 'No limit' }).click();
    await dialog.getByRole('radio', { name: 'GIF', exact: true }).check({ force: true });
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('Something went wrong while exporting. Your edits are still here', finish);
    state.most = 0;
    await dialog.getByRole('button', { name: 'Back to the settings' }).click();
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    await expect(dialog.getByRole('heading', { name: 'Ready' })).toBeVisible(finish);
  });
}

test('without a look at the footage, editing and exporting still work', async ({ page }) => {
  await page.route('**/analyze.worker-*.js', (route) => route.abort());
  await openClip(page);
  await tool(page, 'Hide');
  await goTo(page, 0.5);
  await dragPicture(page, [0.6, 0.6], [0.9, 0.9]);
  await page.getByRole('button', { name: 'Follow what is under it' }).click();
  await expect(page.locator('.toast--error')).toContainText('This area could not be followed.');
  await makeFile(page, { format: 'GIF' });
});

test('a limit that cannot be kept is not broken', async ({ page }) => {
  await openClip(page, 'orders.mp4');
  await page.locator('.studio__export').click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('.target', { hasText: 'Custom' }).click();
  await dialog.getByLabel('Largest file size').fill('0.1');
  await dialog.getByLabel('Largest file size').blur();
  await dialog.getByRole('radio', { name: 'APNG', exact: true }).check({ force: true });
  // A picture this wide does not fit, whatever is done to it.
  await dialog.getByText('Size and frame rate').click();
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Ready' }).or(dialog.getByRole('alert'))).toBeVisible({ timeout: 30_000 });
  if (await dialog.getByRole('alert').isVisible()) await expect(dialog.getByRole('alert')).toContainText('Even the smallest version is larger than the limit.');
  else expect((await download(page)).bytes.length).toBeLessThanOrEqual(100_000);
});
