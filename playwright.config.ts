import { existsSync } from 'node:fs';
import { chromium, defineConfig } from '@playwright/test';

const PORT = 4180;
/** Where images with a ready-made browser keep it. Otherwise Playwright's own download is used. */
const READY = '/opt/pw-browsers/chromium';

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  // An export keeps several cores busy by itself, and the machines of GitHub have only a few, of varying speed.
  workers: process.env.CI ? 2 : 4,
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}/opus56-stg/`,
    locale: 'en-US',
    viewport: { width: 1280, height: 800 },
    // Only the tests that are about it use the service worker. Requests it answers cannot be watched or changed.
    serviceWorkers: 'block',
    launchOptions: {
      // Without it, a browser on a bare server gives up on file names like 使い方.gif.
      env: { ...(process.env as Record<string, string>), LC_ALL: 'C.UTF-8' },
      executablePath: !existsSync(chromium.executablePath()) && existsSync(READY) ? READY : undefined,
      // A camera and a microphone that are not there, and that nobody has to allow.
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    },
  },
  webServer: { command: 'node scripts/serve.mjs', env: { PORT: String(PORT) }, port: PORT, reuseExistingServer: !process.env.CI },
});
