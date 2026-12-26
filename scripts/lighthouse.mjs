// Runs Lighthouse on the built site and fails unless every score is 100.
// npm run build && npm run lighthouse [-- <url>]. With a URL, that site is measured instead of dist/.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import * as chromeLauncher from 'chrome-launcher';
import lighthouse, { desktopConfig } from 'lighthouse';
import { LOCALE_INFO, LOCALES } from '../src/i18n/locales.ts';
import { serve } from './serve.mjs';

const TIMELESS = ['accessibility', 'best-practices', 'seo', 'agentic-browsing'];

async function measure({ url, form, dark, categories }) {
  const chromePath = existsSync(chromium.executablePath()) ? chromium.executablePath() : undefined;
  const chromeFlags = ['--headless=new', '--no-sandbox', ...(dark ? ['--blink-settings=preferredColorScheme=0'] : [])];
  const chrome = await chromeLauncher.launch({ chromePath, chromeFlags });
  try {
    const { lhr } = await lighthouse(url, { port: chrome.port, onlyCategories: categories, logLevel: 'error' }, form === 'desktop' ? desktopConfig : undefined);
    if (lhr.runtimeError) throw new Error(lhr.runtimeError.message);
    const scores = Object.values(lhr.categories).map((c) => [c.id, c.score === null ? null : Math.round(c.score * 100)]);
    const lost = Object.values(lhr.categories).flatMap((c) => c.auditRefs.filter((r) => r.weight && (lhr.audits[r.id].score ?? 1) < 1).map((r) => `${r.id}: ${lhr.audits[r.id].displayValue ?? lhr.audits[r.id].title}`));
    // Speed is judged on a curve, so a page can reach 100 and still have an audit that is a little below its best.
    const perfect = scores.every(([, score]) => score === 100);
    const speed = ['first-contentful-paint', 'largest-contentful-paint', 'total-blocking-time', 'cumulative-layout-shift', 'speed-index'].flatMap((id) => lhr.audits[id]?.displayValue ?? []);
    console.log(`${new URL(url).pathname} ${form}, ${dark ? 'dark' : 'light'}: ${scores.map(([id, score]) => `${id} ${score}`).join(', ')}${speed.length ? ` (${speed.join(', ')})` : ''}${perfect ? '' : `\n  ${lost.join('\n  ')}`}`);
    return perfect;
  } finally {
    await chrome.kill();
  }
}

/** Lighthouse can only do one thing at a time in a process, so each measurement gets its own. */
async function apart(job) {
  const child = fork(fileURLToPath(import.meta.url), ['--one', JSON.stringify(job)], { execArgv: process.execArgv });
  return (await once(child, 'exit'))[0] === 0;
}

const one = process.argv.indexOf('--one');
if (one > 0) process.exitCode = (await measure(JSON.parse(process.argv[one + 1]))) ? 0 : 1;
else {
  const address = process.argv.slice(2).find((argument) => /^https?:/.test(argument));
  const site = address ? { url: address, close() {} } : await serve(0);
  const results = [];
  try {
    // Timings suffer when something else runs at the same time, so these take turns.
    for (const [path, form] of [['', 'mobile'], ['ja/', 'desktop']]) results.push(await apart({ url: site.url + path, form, dark: false, categories: ['performance', ...TIMELESS] }));
    const rest = LOCALES.flatMap((l) => ['mobile', 'desktop'].map((form, i) => ({ url: site.url + LOCALE_INFO[l].path, form, dark: i === 0, categories: TIMELESS })));
    await Promise.all(Array.from({ length: 3 }, async () => { while (rest.length) results.push(await apart(rest.shift())); }));
  } finally {
    site.close();
  }
  console.log(results.every(Boolean) ? `All ${results.length} runs reached 100 everywhere.` : 'Not everything reached 100.');
  process.exitCode = results.every(Boolean) ? 0 : 1;
}
