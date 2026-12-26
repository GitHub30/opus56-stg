import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ask, listModels, setOwnKey } from '../../src/ai/connection.ts';

const request = { task: 'privacy' as const, stills: [{ time: 0, image: '/9j/AAAA' }] };
const answer = { candidates: [{ content: { parts: [{ text: '{"findings":[{"still":0,"kind":"email","box_2d":[0,0,100,100]}]}' }] } }] };
const busy = [503, { error: { code: 503, status: 'UNAVAILABLE' } }] as const;
const quota = (delay?: string) => [429, { error: { code: 429, details: delay ? [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: delay }] : [] } }] as const;

const calls: { url: string; init: RequestInit }[] = [];
function replies(...list: (readonly [number, unknown] | 'offline')[]) {
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    init.signal?.throwIfAborted();
    const next = list.length > 1 ? list.shift()! : list[0];
    if (next === 'offline') throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify(next[1]), { status: next[0] });
  });
}
/** The outcome, and how long it took on the clock. */
async function run(signal = new AbortController().signal) {
  const start = Date.now();
  const result = ask(request, signal).then((r) => r.findings.length, (e: { problem?: string; name: string }) => e.problem ?? e.name);
  await vi.runAllTimersAsync();
  return { result: await result, seconds: (Date.now() - start) / 1000, asked: calls.length };
}

beforeEach(() => {
  vi.useFakeTimers();
  calls.length = 0;
  setOwnKey({ key: 'mine', model: 'gemini-x/../y', remember: false });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setOwnKey(null);
});

describe('asking Gemini with a key of one’s own', () => {
  it('sends the key in a header, to Google only', async () => {
    replies([200, answer]);
    expect(await run()).toMatchObject({ result: 1, asked: 1 });
    expect(calls[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-x%2F..%2Fy:generateContent');
    expect(new Headers(calls[0].init.headers).get('x-goog-api-key')).toBe('mine');
    expect(calls[0].init).toMatchObject({ credentials: 'omit' });
  });
  it('tries again when Gemini is busy for a moment', async () => {
    replies(busy, busy, [500, {}], [200, answer]);
    const { result, seconds, asked } = await run();
    expect([result, asked]).toEqual([1, 4]);
    expect(seconds).toBeLessThan(14);
  });
  it('gives up when it stays busy', async () => {
    replies(busy);
    expect(await run()).toMatchObject({ result: 'busy', asked: 4 });
  });
  it('waits for a new share when that is near, and says so when it is not', async () => {
    replies(quota('8s'), [200, answer]);
    const { result, seconds } = await run();
    expect(result).toBe(1);
    expect(seconds).toBeGreaterThan(8);
    calls.length = 0;
    replies(quota('55s'), [200, answer]);
    expect(await run()).toMatchObject({ result: 'busy', asked: 1 });
    calls.length = 0;
    replies(quota(), [200, answer]);
    expect(await run()).toMatchObject({ result: 'busy', asked: 1 });
  });
  it.each([
    ['key', [400, { error: { status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.' } }]],
    ['region', [400, { error: { status: 'FAILED_PRECONDITION', message: 'User location is not supported for the API use.' } }]],
    ['model', [404, { error: { status: 'NOT_FOUND' } }]], ['refused', [200, { promptFeedback: { blockReason: 'SAFETY' } }]],
    ['broken', [200, { candidates: [{ content: { parts: [{ text: 'Sure!' }] } }] }]], ['offline', 'offline'],
  ] as const)('does not insist when the problem is: %s', async (problem, reply) => {
    replies(reply);
    expect(await run()).toMatchObject({ result: problem, asked: 1 });
  });
  it('stops waiting when nobody wants the answer any more', async () => {
    replies(busy);
    const control = new AbortController();
    setTimeout(() => control.abort(), 1000);
    const { result, asked } = await run(control.signal);
    expect(result).toBe('AbortError');
    expect(asked).toBeLessThan(3);
  });
  it('offers only models that can look at pictures and answer in words', async () => {
    const model = (name: string, ...supportedGenerationMethods: string[]) => ({ name: `models/${name}`, displayName: name.toUpperCase(), supportedGenerationMethods });
    replies([200, { models: [model('gemini-3.5-flash-lite', 'generateContent'), model('gemini-3-image', 'generateContent'), model('gemini-x-tts', 'generateContent'), model('gemma-9', 'generateContent'), model('gemini-embed', 'embedContent')] }]);
    expect(await listModels('mine', new AbortController().signal)).toEqual([{ id: 'gemini-3.5-flash-lite', name: 'GEMINI-3.5-FLASH-LITE' }]);
  });
});
