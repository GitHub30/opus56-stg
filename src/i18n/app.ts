import { computed, signal } from '@preact/signals';
import type { AppMessages } from './en/app.ts';
import { formatNumber, locale, onLocaleChange } from './index.ts';
import type { Locale } from './locales.ts';

// The recorder's and editor's texts. They load with the studio, so the start page does not carry them.
const loaders: Record<Locale, () => Promise<{ app: AppMessages }>> = {
  en: () => import('./en/app.ts'),
  ja: () => import('./ja/app.ts'),
  zh: () => import('./zh/app.ts'),
  ko: () => import('./ko/app.ts'),
  vi: () => import('./vi/app.ts'),
};

const loaded = signal<AppMessages | null>(null);
export const app = computed<AppMessages>(() => loaded.value!);

/** A length of time, such as "7.6 s". */
export const formatSeconds = (value: number) => app.value.editor.seconds(formatNumber(value, { minimumFractionDigits: 1, maximumFractionDigits: 1 }));

export async function loadAppLocale(to: Locale = locale.value): Promise<void> {
  loaded.value = (await loaders[to]()).app;
}
onLocaleChange(loadAppLocale);
