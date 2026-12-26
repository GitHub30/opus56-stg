import { LIMITS_CHECKED } from '../export/limits.ts';
import type { PageMessages } from '../i18n/en/page.ts';
import { LOCALE_INFO, LOCALES, type Locale } from '../i18n/locales.ts';

export interface Site {
  /** For example https://example.org */
  origin: string;
  /** For example /app/ */
  base: string;
  version: string;
}

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const REPOSITORY = 'https://github.com/GitHub30/opus56-stg';

function structuredData(locale: Locale, page: PageMessages, site: Site) {
  const root = site.origin + site.base;
  const url = root + LOCALE_INFO[locale].path;
  const inLanguage = LOCALE_INFO[locale].tag;
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite', '@id': `${root}#site`, url: root, name: 'KurokoRec', alternateName: ['クロコレック', 'Kuroko Rec'],
        inLanguage: LOCALES.map((l) => LOCALE_INFO[l].tag),
      },
      {
        '@type': 'WebApplication', '@id': `${root}#app`, name: 'KurokoRec', url, description: page.meta.description, inLanguage,
        applicationCategory: 'MultimediaApplication', operatingSystem: 'Windows, macOS, Linux, ChromeOS, Android, iOS',
        browserRequirements: 'Requires JavaScript and WebCodecs. Screen recording needs a desktop browser.',
        softwareVersion: site.version, isAccessibleForFree: true, offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        featureList: [page.hides.title, page.limits.title, ...page.edit.items.map(([name]) => name), ...page.ai.items.map(([name]) => name)],
        image: `${root}og/${locale}.png`, screenshot: `${root}screens/desktop.png`, sameAs: REPOSITORY, isPartOf: { '@id': `${root}#site` },
        dateModified: LIMITS_CHECKED,
      },
      {
        '@type': 'HowTo', '@id': `${url}#howto`, name: page.steps.title, inLanguage,
        step: page.steps.items.map(([name, text], i) => ({ '@type': 'HowToStep', position: i + 1, name, text, url: `${url}#steps` })),
      },
      {
        '@type': 'FAQPage', '@id': `${url}#questions`, inLanguage,
        mainEntity: page.faq.items.map(([name, text]) => ({ '@type': 'Question', name, acceptedAnswer: { '@type': 'Answer', text } })),
      },
    ],
  };
}

export function headFor(locale: Locale, page: PageMessages, site: Site): string {
  const root = site.origin + site.base;
  const { path, og } = LOCALE_INFO[locale];
  const url = root + path;
  const image = `${root}og/${locale}.png`;
  const { title, description, imageAlt } = page.meta;
  const meta = (attribute: 'name' | 'property', key: string, content: string) => `<meta ${attribute}="${key}" content="${escape(content)}">`;
  return [
    `<title>${escape(title)}</title>`,
    meta('name', 'description', description),
    `<link rel="canonical" href="${url}">`,
    ...LOCALES.map((l) => `<link rel="alternate" hreflang="${LOCALE_INFO[l].tag}" href="${root}${LOCALE_INFO[l].path}">`),
    `<link rel="alternate" hreflang="x-default" href="${root}">`,
    meta('name', 'robots', 'index, follow, max-image-preview:large, max-snippet:-1'),
    meta('name', 'application-name', 'KurokoRec'),
    meta('name', 'color-scheme', 'light dark'),
    '<meta name="theme-color" content="#f4f5f4" media="(prefers-color-scheme: light)">',
    '<meta name="theme-color" content="#101312" media="(prefers-color-scheme: dark)">',
    meta('property', 'og:type', 'website'),
    meta('property', 'og:site_name', 'KurokoRec'),
    meta('property', 'og:title', title),
    meta('property', 'og:description', description),
    meta('property', 'og:url', url),
    meta('property', 'og:image', image),
    meta('property', 'og:image:width', '1200'),
    meta('property', 'og:image:height', '630'),
    meta('property', 'og:image:alt', imageAlt),
    meta('property', 'og:locale', og),
    ...LOCALES.filter((l) => l !== locale).map((l) => meta('property', 'og:locale:alternate', LOCALE_INFO[l].og)),
    meta('name', 'twitter:card', 'summary_large_image'),
    `<link rel="icon" href="${site.base}icons/icon.svg" type="image/svg+xml">`,
    `<link rel="icon" href="${site.base}icons/icon-32.png" sizes="32x32" type="image/png">`,
    `<link rel="apple-touch-icon" href="${site.base}icons/apple-touch-icon.png">`,
    `<link rel="manifest" href="${site.base}manifest.${locale}.webmanifest">`,
    meta('name', 'mobile-web-app-capable', 'yes'),
    meta('name', 'apple-mobile-web-app-status-bar-style', 'default'),
    meta('name', 'apple-mobile-web-app-title', 'KurokoRec'),
    `<link rel="alternate" type="text/markdown" title="Summary for AI assistants" href="${site.base}llms-full.txt">`,
    `<script type="application/ld+json">${JSON.stringify(structuredData(locale, page, site)).replace(/</g, '\\u003c')}</script>`,
  ].join('\n    ');
}
