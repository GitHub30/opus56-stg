import { describe, expect, it } from 'vitest';
import { limitFor, MB, service, SERVICES } from '~/export/limits.ts';
import { byteLimit, type Choices, DEFAULTS, formatAt, FORMATS, workable } from '~/export/settings.ts';

const all = new Set(FORMATS);
/** What every browser can make. */
const images = new Set(['gif', 'apng'] as const);

describe('what the services accept', () => {
  it('has a limit for every format that is offered', () => {
    expect(new Set(SERVICES.map((s) => s.id)).size).toBe(SERVICES.length);
    for (const s of SERVICES) {
      expect(s.formats.length, s.id).toBeGreaterThan(0);
      for (const format of s.formats) expect(limitFor(s, format), `${s.id}, ${format}`).toBeGreaterThan(0);
    }
  });

  it('can be told apart where a service is there twice', () => {
    const names = SERVICES.map((s) => `${s.name} ${s.paid ? 'paid' : 'free'}`);
    expect(new Set(names).size).toBe(names.length);
  });

  it('is 100 MB on GitHub with a paid plan, for videos only', () => {
    const [free, paid] = [service('github'), service('github-paid')];
    expect([limitFor(free, 'gif'), limitFor(free, 'mp4'), limitFor(free, 'webm')]).toEqual([10 * MB, 10 * MB, 10 * MB]);
    expect([limitFor(paid, 'gif'), limitFor(paid, 'mp4'), limitFor(paid, 'webm')]).toEqual([null, 100 * MB, 100 * MB]);
  });
});

describe('the format that a target gets', () => {
  it('stays as it is where it works, and is the best one elsewhere', () => {
    expect(formatAt('github', 'webm', all)).toBe('webm');
    expect(formatAt('github-paid', 'webm', all)).toBe('webm');
    expect(formatAt('github-paid', 'gif', all)).toBe('mp4');
    expect(formatAt('qiita', 'mp4', all)).toBe('gif');
    expect(formatAt('none', 'apng', all)).toBe('apng');
  });

  it('is one that the browser can make', () => {
    expect(formatAt('github-paid', 'gif', new Set(['gif', 'apng', 'webm']))).toBe('webm');
    expect(formatAt('github-paid', 'mp4', images)).toBeUndefined();
  });

  it('does not depend on what was looked at before', () => {
    const chosen: Choices = { ...DEFAULTS, format: 'webm' };
    expect(['github', 'qiita', 'github-paid', 'x', 'github'].map((target) => workable({ ...chosen, target: target as Choices['target'] }, all).format)).toEqual(['webm', 'gif', 'webm', 'mp4', 'webm']);
  });

  it('is there even where the target is of no use', () => {
    expect(workable({ ...DEFAULTS, target: 'github-paid', format: 'mp4' }, images)).toEqual({ ...DEFAULTS, target: 'github', format: 'gif' });
    expect(workable({ ...DEFAULTS, target: 'github-paid', format: 'apng' }, images)).toEqual({ ...DEFAULTS, target: 'github', format: 'apng' });
    for (const target of [...SERVICES.map((s) => s.id), 'custom', 'none'] as const)
      for (const format of FORMATS) expect(images.has(workable({ ...DEFAULTS, target, format }, images).format as 'gif'), `${target}, ${format}`).toBe(true);
  });

  it('decides about the limit', () => {
    expect(byteLimit({ ...DEFAULTS, target: 'github-paid', format: 'mp4' })).toBe(100_000_000);
    expect(byteLimit({ ...DEFAULTS, target: 'x', format: 'gif' })).toBe(15_000_000);
    expect(byteLimit({ ...DEFAULTS, target: 'custom', custom: 2.5 })).toBe(2_500_000);
    expect(byteLimit({ ...DEFAULTS, target: 'none' })).toBeNull();
  });
});
