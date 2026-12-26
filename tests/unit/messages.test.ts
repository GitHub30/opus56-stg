import { describe, expect, it } from 'vitest';
import { app as en } from '../../src/i18n/en/app.ts';
import { app as ja } from '../../src/i18n/ja/app.ts';
import { app as ko } from '../../src/i18n/ko/app.ts';
import { app as vi } from '../../src/i18n/vi/app.ts';
import { app as zh } from '../../src/i18n/zh/app.ts';
import { page as enPage } from '../../src/i18n/en/page.ts';
import { page as jaPage } from '../../src/i18n/ja/page.ts';
import { page as koPage } from '../../src/i18n/ko/page.ts';
import { page as viPage } from '../../src/i18n/vi/page.ts';
import { page as zhPage } from '../../src/i18n/zh/page.ts';

/** Every text with the path that leads to it. Texts with gaps are filled with the gaps' numbers. */
function texts(value: unknown, path = ''): [string, string][] {
  if (typeof value === 'string') return [[path, value]];
  if (typeof value === 'function') return [[path, String(value(...Array.from({ length: value.length }, (_, i) => `«${i}»`)))]];
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([key, next]) => texts(next, `${path}/${key}`));
  return [];
}

/** The same in every language: names, formats and symbols. */
const SHARED = new Set(['KurokoRec', 'AI', 'MB', 'GIF', 'MP4', 'WebM', 'APNG', 'WebP', 'GitHub', 'Qiita', 'Zenn', 'Camera', 'Video', 'Text', 'Menu', 'Slack', 'Discord', 'Notion', 'X']);

describe.each([['ja', ja, jaPage], ['zh', zh, zhPage], ['ko', ko, koPage], ['vi', vi, viPage]] as const)('texts in %s', (_, app, page) => {
  for (const [name, original, translated] of [['app', en, app], ['page', enPage, page]] as const) {
    const wanted = new Map(texts(original));
    const given = new Map(texts(translated));

    it(`${name}: has every text, and none that is empty`, () => {
      expect([...given.keys()]).toEqual([...wanted.keys()]);
      expect([...given].filter(([, text]) => !text.trim())).toEqual([]);
    });

    it(`${name}: is translated`, () => {
      const same = [...given].filter(([key, text]) => text === wanted.get(key) && /[a-z]{3}/i.test(text) && !SHARED.has(text) && !/^(https?:|[\w.-]+\/|[^\s]+$)/.test(text));
      expect(same).toEqual([]);
    });

    it(`${name}: fills in the same gaps`, () => {
      const gaps = (text: string) => [...new Set(text.match(/«\d»/g))].sort().join();
      const wrong = [...given].filter(([key, text]) => gaps(text) !== gaps(wanted.get(key) ?? ''));
      // "1 part" and "2 parts" are told apart in English only.
      expect(wrong).toEqual([]);
    });
  }
});
