import { computed, signal } from '@preact/signals';
import type { PageMessages } from './en/page.ts';
import { isLocale, LOCALE_INFO, localeFromPath, matchLocale, type Locale } from './locales.ts';

const loaders: Record<Locale, () => Promise<{ page: PageMessages }>> = {
  en: () => import('./en/page.ts'),
  ja: () => import('./ja/page.ts'),
  zh: () => import('./zh/page.ts'),
  ko: () => import('./ko/page.ts'),
  vi: () => import('./vi/page.ts'),
};

const current = signal<{ locale: Locale; page: PageMessages } | null>(null);

export const locale = computed<Locale>(() => current.value?.locale ?? 'en');
export const page = computed<PageMessages>(() => current.value!.page);

const STORAGE_KEY = 'kr.lang';
const base = import.meta.env.BASE_URL;

export const localeHref = (to: Locale) => base + LOCALE_INFO[to].path;

/** Sets the messages directly. Used once per page before the first render. */
export function provideMessages(to: Locale, messages: PageMessages) {
  current.value = { locale: to, page: messages };
}

export async function loadPageLocale(): Promise<void> {
  const wanted = localeFromPath(location.pathname, base);
  const { page } = await loaders[wanted]();
  provideMessages(wanted, page);
}

const listeners = new Set<(to: Locale) => Promise<unknown>>();
/** Other message bundles, such as the editor's, load alongside the page's when the language changes. */
export const onLocaleChange = (load: (to: Locale) => Promise<unknown>) => void listeners.add(load);

/** Switches the language in place, so a recording that is being edited stays open. */
export async function setLocale(to: Locale): Promise<void> {
  const [{ page }] = await Promise.all([loaders[to](), ...[...listeners].map((load) => load(to))]);
  provideMessages(to, page);
  try {
    localStorage.setItem(STORAGE_KEY, to);
  } catch {
    // Private windows may refuse storage. The choice then lasts for this visit.
  }
  document.documentElement.lang = LOCALE_INFO[to].tag;
  document.title = page.meta.title;
  document.querySelector('meta[name=description]')?.setAttribute('content', page.meta.description);
  document.querySelector('link[rel=manifest]')?.setAttribute('href', `${base}manifest.${to}.webmanifest`);
  document.querySelector('link[rel=canonical]')?.setAttribute('href', location.origin + localeHref(to));
  history.replaceState(history.state, '', localeHref(to) + location.search + location.hash);
}

/** The language to use when the address does not say: a stored choice, then the browser's. */
export function preferredLocale(): Locale {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(STORAGE_KEY);
  } catch {
    // As above.
  }
  return isLocale(stored) ? stored : matchLocale(navigator.languages);
}

export const formatNumber = (value: number, options?: Intl.NumberFormatOptions) =>
  new Intl.NumberFormat(LOCALE_INFO[locale.value].tag, options).format(value);

export const formatDate = (date: Date) =>
  new Intl.DateTimeFormat(LOCALE_INFO[locale.value].tag, { dateStyle: 'long', timeZone: 'UTC' }).format(date);

/** A day and time in the person's own time zone. */
export const formatMoment = (date: Date) =>
  new Intl.DateTimeFormat(LOCALE_INFO[locale.value].tag, { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date);

/** A size in decimal megabytes, which is how the services state their limits. */
export const formatMegabytes = (bytes: number, digits = 0) =>
  `${formatNumber(bytes / 1_000_000, { minimumFractionDigits: digits, maximumFractionDigits: digits })} MB`;
