import { renderToString } from 'preact-render-to-string';
import { App } from './app/App.tsx';
import { LIMITS_CHECKED, SERVICES } from './export/limits.ts';
import { page as en } from './i18n/en/page.ts';
import { page as ja } from './i18n/ja/page.ts';
import { page as ko } from './i18n/ko/page.ts';
import { page as vi } from './i18n/vi/page.ts';
import { page as zh } from './i18n/zh/page.ts';
import { provideMessages } from './i18n/index.ts';
import type { Locale } from './i18n/locales.ts';
import { headFor, type Site } from './seo/head.ts';

export { LOCALE_INFO, LOCALES } from './i18n/locales.ts';
export { LIMITS_CHECKED, SERVICES };

export const messages = { en, ja, zh, ko, vi };

/** One language's page, for the build to write to disk. */
export function renderPage(locale: Locale, site: Site): { head: string; body: string } {
  provideMessages(locale, messages[locale]);
  return { head: headFor(locale, messages[locale], site), body: renderToString(<App />) };
}
