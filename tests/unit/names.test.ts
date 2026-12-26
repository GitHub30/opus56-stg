import { describe, expect, it } from 'vitest';
import { fileSafe } from '~/export/names.ts';

const bytes = (text: string) => new TextEncoder().encode(text).length;

describe('names for files', () => {
  it('stay as they are where every system accepts them', () => {
    for (const name of ['注文フォーム 使い方 №1', 'Order 1043, v2.1 (final)', 'Đơn hàng', '주문 양식', '使用说明 😀', 'console', '.5 times'.slice(1)]) expect(fileSafe(name)).toBe(name);
  });

  it('lose what Windows or a browser refuses', () => {
    expect(fileSafe('a/b\\c:d*e?f"g<h>i|j')).toBe('a b c d e f g h i j');
    expect(fileSafe('two\r\nlines\u2028and\ttabs')).toBe('two lines and tabs');
    expect(fileSafe('  .hidden. . ')).toBe('hidden');
    expect(fileSafe('REPORT~1')).toBe('REPORT-1');
    // Invisible: one that turns the direction of writing, a joiner, half a character, one that will never exist.
    expect(fileSafe('demo\u202Efig\u200D\uD800\uFFFF')).toBe('demofig');
    expect(['CON', 'nul.2026', 'lpt1'].map(fileSafe)).toEqual(['_CON', '_nul.2026', '_lpt1']);
    expect(['', ' \u200B.. ', '???'].map(fileSafe)).toEqual(['', '', '']);
  });

  it('are written the same way on a Mac as elsewhere', () => {
    expect(fileSafe('ガイド'.normalize('NFD'))).toBe('ガイド');
  });

  it('fit on a disk that counts bytes', () => {
    expect(fileSafe('x'.repeat(500))).toBe('x'.repeat(230));
    expect(fileSafe('録画'.repeat(100))).toBe('録画'.repeat(38));
    const faces = fileSafe('😀'.repeat(100));
    expect(faces).toBe('😀'.repeat(57));
    expect(bytes(faces)).toBeLessThanOrEqual(230);
  });
});
