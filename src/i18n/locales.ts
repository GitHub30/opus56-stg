export const LOCALES = ['ja', 'en', 'zh', 'ko', 'vi'] as const;
export type Locale = (typeof LOCALES)[number];

export interface LocaleInfo {
  /** Name in the language itself. */
  name: string;
  /** Value of `lang` and `hreflang`. */
  tag: string;
  /** Value of `og:locale`. */
  og: string;
  /** Folder below the site root. English lives at the root. */
  path: string;
}

export const LOCALE_INFO: Record<Locale, LocaleInfo> = {
  ja: { name: '日本語', tag: 'ja', og: 'ja_JP', path: 'ja/' },
  en: { name: 'English', tag: 'en', og: 'en_US', path: '' },
  zh: { name: '简体中文', tag: 'zh-Hans', og: 'zh_CN', path: 'zh/' },
  ko: { name: '한국어', tag: 'ko', og: 'ko_KR', path: 'ko/' },
  vi: { name: 'Tiếng Việt', tag: 'vi', og: 'vi_VN', path: 'vi/' },
};

export const isLocale = (value: unknown): value is Locale => LOCALES.includes(value as Locale);

/** The first supported language in a browser's preference list. */
export function matchLocale(preferred: readonly string[]): Locale {
  for (const tag of preferred) {
    const primary = tag.toLowerCase().split('-')[0];
    if (isLocale(primary)) return primary;
  }
  return 'en';
}

/** The language a page address stands for. */
export function localeFromPath(pathname: string, base: string): Locale {
  const first = pathname.startsWith(base) ? pathname.slice(base.length).split('/')[0] : '';
  return isLocale(first) ? first : 'en';
}
