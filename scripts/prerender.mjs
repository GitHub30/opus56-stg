// Turns the client build into finished pages: one per language, with styles inlined, plus everything that crawlers,
// assistants and installers read (manifests, sitemap, llms.txt, service worker).
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { llmsFull, llmsIndex } from './llms.mjs';
import { manifestFor } from './manifest.mjs';
import { BASE, ORIGIN } from './site.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const site = { origin: ORIGIN, base: BASE, version };

const { LOCALE_INFO, LOCALES, messages, renderPage, SERVICES, LIMITS_CHECKED } = await import(join(root, 'dist-ssr/entry-server.js'));
const template = await readFile(join(dist, 'index.html'), 'utf8');
const assets = JSON.parse(await readFile(join(dist, '.vite/manifest.json'), 'utf8'));

const write = async (path, content) => {
  const file = join(dist, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
};
const replaceOnce = (text, what, by) => {
  const parts = text.split(what);
  if (parts.length !== 2) throw new Error(`Expected exactly one ${what} in the page template, found ${parts.length - 1}`);
  return parts[0] + by + parts[1];
};

// Runs before the first paint: theme, whether the screen can be recorded here, and the visitor's language.
const early = (locale) => `(function(){var d=document.documentElement,s=null;try{s=localStorage}catch(e){}
var g=function(k){try{return s&&s.getItem(k)}catch(e){return null}},t=g('kr.theme');
if(t==='light'||t==='dark')d.dataset.theme=t;
if(!navigator.mediaDevices||!navigator.mediaDevices.getDisplayMedia)d.dataset.noCapture='';
${locale === 'en' ? `var k=${JSON.stringify(LOCALES)},l=g('kr.lang'),n=navigator.languages||[],i=0;
for(;k.indexOf(l)<0&&i<n.length;i++)l=n[i].toLowerCase().split('-')[0];
if(l&&l!=='en'&&k.indexOf(l)>=0)location.replace(${JSON.stringify(BASE)}+l+'/'+location.search+location.hash);` : ''}})()`;

const sha256 = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
const AI_RELAY = process.env.VITE_AI_RELAY ?? 'https://kurokorec-ai.6j.workers.dev';
const policy = (script) =>
  [
    "default-src 'none'",
    `script-src 'self' ${sha256(script)}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "media-src 'self' blob:",
    `connect-src 'self' blob: https://generativelanguage.googleapis.com ${new URL(AI_RELAY).origin}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');

const stylesheet = /\s*<link rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/;
const cssPath = stylesheet.exec(template)?.[1];
if (!cssPath) throw new Error('The client build has no stylesheet to inline');
const css = await readFile(join(dist, cssPath.slice(BASE.length)), 'utf8');

for (const locale of LOCALES) {
  const { head, body } = renderPage(locale, site);
  const script = early(locale);
  const chunk = assets[`src/i18n/${locale}/page.ts`].file;
  let html = template.replace(stylesheet, '');
  html = replaceOnce(html, '<html lang="en">', `<html lang="${LOCALE_INFO[locale].tag}">`);
  html = replaceOnce(
    html, '<!--app-head-->',
    `<meta http-equiv="Content-Security-Policy" content="${policy(script)}">\n    <script>${script}</script>\n    ${head}\n    <link rel="modulepreload" href="${BASE}${chunk}">\n    <style>${css}</style>`,
  );
  html = replaceOnce(html, '<!--app-html-->', body);
  await write(`${LOCALE_INFO[locale].path}index.html`, html);
  await write(`manifest.${locale}.webmanifest`, JSON.stringify(manifestFor(locale, messages[locale], LOCALE_INFO[locale], BASE), null, 1));
}

const alternates = LOCALES.map((l) => `    <xhtml:link rel="alternate" hreflang="${LOCALE_INFO[l].tag}" href="${ORIGIN}${BASE}${LOCALE_INFO[l].path}"/>`).join('\n');
await write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${LOCALES.map((l) => `  <url>\n    <loc>${ORIGIN}${BASE}${LOCALE_INFO[l].path}</loc>\n    <lastmod>${LIMITS_CHECKED}</lastmod>\n${alternates}\n    <xhtml:link rel="alternate" hreflang="x-default" href="${ORIGIN}${BASE}"/>\n  </url>`).join('\n')}
</urlset>
`);
await write('robots.txt', `User-agent: *\nAllow: /\n\nSitemap: ${ORIGIN}${BASE}sitemap.xml\n`);
await write('llms.txt', llmsIndex({ messages, LOCALES, LOCALE_INFO, root: ORIGIN + BASE }));
await write('llms-full.txt', llmsFull({ messages, SERVICES, LIMITS_CHECKED, root: ORIGIN + BASE }));
await write('.nojekyll', '');
await write('404.html', `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self'">
    <title>Page not found | KurokoRec</title>
    <style>:root{color-scheme:light dark;font:1.0625rem/1.6 system-ui,sans-serif;background:light-dark(#f4f5f4,#101312);color:light-dark(#161817,#eef1ef)}body{display:grid;place-content:center;min-height:100dvh;margin:0;padding:24px;gap:8px;text-align:center}h1{margin:0;font-size:1.75rem;line-height:1.3}p{margin:0}a{color:inherit;display:inline-block;padding:10px}img{margin:0 auto}</style>
  </head>
  <body>
    <img src="${BASE}icons/icon.svg" alt="" width="72" height="72">
    <h1>There is nothing here</h1>
    <p>The page may have moved.</p>
    <p>${LOCALES.map((l) => `<a href="${BASE}${LOCALE_INFO[l].path}" lang="${LOCALE_INFO[l].tag}" hreflang="${LOCALE_INFO[l].tag}">${LOCALE_INFO[l].name}</a>`).join('')}</p>
  </body>
</html>
`);

// Its licence wants people to know where the source of this library is.
const licenses = await readFile(join(dist, 'licenses.txt'), 'utf8');
const explained = licenses.replace(/^## mediabunny .*$/m, '$&\n\nUsed unchanged. Source code: https://github.com/Vanilagy/mediabunny');
if (explained === licenses) throw new Error('The licence of mediabunny is missing');
await write('licenses.txt', explained);

await rm(join(dist, '.vite'), { recursive: true });
await rm(join(dist, cssPath.slice(BASE.length)));

// The service worker keeps the whole app, so the list of files is part of it and a new build is a new worker.
const listed = async (dir) =>
  (await Promise.all((await readdir(dir, { withFileTypes: true })).map((entry) => (entry.isDirectory() ? listed(join(dir, entry.name)) : join(dir, entry.name))))).flat();
const offline = (await listed(dist))
  .map((file) => relative(dist, file))
  .filter((file) => !/^(og|screens|article)\/|^(sw\.js|404\.html|robots\.txt|sitemap\.xml|llms.*|licenses\.txt|\.nojekyll)$/.test(file))
  .map((file) => file.replace(/(^|\/)index\.html$/, '$1'))
  .sort();
const digest = createHash('sha256');
for (const file of offline) digest.update(file).update(await readFile(join(dist, file === '' || file.endsWith('/') ? `${file}index.html` : file)));
const worker = await readFile(join(root, 'src/pwa/sw.js'), 'utf8');
await write('sw.js', worker.replace("'__BUILD__'", JSON.stringify(digest.digest('hex').slice(0, 12))).replace("['__FILES__']", JSON.stringify(offline)));

console.log(`Wrote ${LOCALES.length} pages and an offline list of ${offline.length} files for ${ORIGIN}${BASE}`);
