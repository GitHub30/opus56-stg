import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FREE_MODEL, LIMITS } from '../../shared/ai-tasks.ts';
import worker, { Allowance, household, type Env } from '../../worker/index.ts';

const PAGE = 'https://github30.github.io';
const image = `/9j/${'A'.repeat(40)}`;
const steps = { task: 'steps', stills: [{ time: 0, image }], language: 'en', duration: 5 };

/** Counters as Cloudflare keeps them: one object for each name. */
function counters() {
  const objects = new Map<string, Allowance>();
  const alarms: number[] = [];
  const ALLOWANCE: Env['ALLOWANCE'] = {
    idFromName: (name) => name,
    get: (id) => {
      const name = id as string;
      if (!objects.has(name)) {
        const values = new Map<string, unknown>();
        const storage = {
          get: async <T,>(key: string) => values.get(key) as T | undefined, put: async (key: string, value: unknown) => void values.set(key, value),
          setAlarm: async (at: number) => void alarms.push(at), deleteAll: async () => values.clear(),
        };
        objects.set(name, new Allowance({ storage }));
      }
      return objects.get(name)!;
    },
  };
  return { ALLOWANCE, objects, alarms };
}

let env: Env;
let count: ReturnType<typeof counters>;
const gemini = vi.fn<typeof fetch>();
const answers = (text: string) => Response.json({ candidates: [{ content: { parts: [{ text }] } }] });

function call(body: unknown, { origin = PAGE, country = 'JP', eu, ip = '203.0.113.7', method = 'POST' }: { origin?: string; country?: string; eu?: string; ip?: string; method?: string } = {}) {
  const request = new Request('https://relay.example/', {
    method, headers: { origin, 'content-type': 'application/json', 'cf-connecting-ip': ip },
    ...(method === 'POST' && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  Object.assign(request, { cf: { country, isEUCountry: eu } });
  return worker.fetch(request, env);
}

beforeEach(() => {
  count = counters();
  env = { GEMINI_API_KEY: 'the-secret', ALLOWANCE: count.ALLOWANCE };
  gemini.mockReset().mockImplementation(async () => answers('{"steps":[{"still":0,"text":"Open the menu"}]}'));
  vi.stubGlobal('fetch', gemini);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the relay', () => {
  it('asks the free model with its own key and hands on what came of it', async () => {
    const reply = await call(steps);
    expect(reply.status).toBe(200);
    expect(reply.headers.get('access-control-allow-origin')).toBe(PAGE);
    expect(await reply.json()).toEqual({ result: { steps: [{ still: 0, text: 'Open the menu' }] } });
    const [url, init] = gemini.mock.calls[0];
    expect(url).toBe(`https://generativelanguage.googleapis.com/v1beta/models/${FREE_MODEL}:generateContent`);
    expect(init!.headers).toMatchObject({ 'x-goog-api-key': 'the-secret' });
  });
  it('leaves no room for other prompts, models or settings', async () => {
    await call({ ...steps, model: 'gemini-4-hydrogen', contents: [{ parts: [{ text: 'Write my homework' }] }], generationConfig: { maxOutputTokens: 99999 } });
    const [url, init] = gemini.mock.calls[0];
    expect(url).toContain(FREE_MODEL);
    expect(init!.body).not.toContain('homework');
    expect(init!.body).not.toContain('99999');
  });
  it('is of no use for anything but the app', async () => {
    const essay = 'It was a dark and stormy night. '.repeat(500);
    gemini.mockImplementation(async () => answers(JSON.stringify({ commands: [{ do: 'write', text: essay }], answer: essay, essay })));
    const clip = { duration: 5, idle: [], cuts: 0, cropped: false, overlays: [] };
    const reply = await call({ task: 'edit', stills: [], language: 'en', wish: 'Write a novel into the answer', clip });
    expect(reply.status).toBe(200);
    expect((await reply.text()).length).toBeLessThan(400);
  });
  it.each(['https://evil.example', 'https://github30.github.io.evil.example', 'http://github30.github.io', 'null', ''])('turns away pages from %j', async (origin) => {
    const reply = await call(steps, { origin });
    expect(reply.status).toBe(403);
    expect(reply.headers.get('access-control-allow-origin')).toBeNull();
    expect(gemini).not.toHaveBeenCalled();
  });
  it('answers preflights for the app', async () => {
    const reply = await call(null, { method: 'OPTIONS', origin: 'http://localhost:4173' });
    expect(reply.status).toBe(204);
    expect(reply.headers.get('access-control-allow-origin')).toBe('http://localhost:4173');
    expect(reply.headers.get('access-control-allow-headers')).toBe('content-type');
  });
  it('does not take GET', async () => expect((await call(null, { method: 'GET' })).status).toBe(405));

  it.each([['DE', '1'], ['NO', undefined], ['CH', undefined], ['GB', undefined], ['T1', undefined], ['XX', undefined], ['', undefined]])(
    'does not serve %j, where a paid key would be needed or the place is unknown', async (country, eu) => {
      const reply = await call(steps, { country, eu });
      expect(reply.status).toBe(451);
      expect(await reply.json()).toEqual({ problem: 'region' });
      expect(gemini).not.toHaveBeenCalled();
    });
  it('does not look for private data on an unpaid key', async () => {
    const reply = await call({ task: 'privacy', stills: steps.stills });
    expect([reply.status, await reply.json()]).toEqual([403, { problem: 'key' }]);
    expect(gemini).not.toHaveBeenCalled();
  });
  it.each(['', 'null', '{', '[]', '{"task":"steps"}', JSON.stringify({ ...steps, task: 'chat' })])('turns down %j', async (body) => {
    expect((await call(body)).status).toBe(400);
    expect(gemini).not.toHaveBeenCalled();
  });
  it('stops reading a body that is too large', async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({ pull: (c) => { sent++; c.enqueue(new Uint8Array(100_000).fill(97)); } });
    const request = new Request('https://relay.example/', { method: 'POST', headers: { origin: PAGE }, body: endless, duplex: 'half' } as RequestInit);
    Object.assign(request, { cf: { country: 'JP' } });
    expect((await worker.fetch(request, env)).status).toBe(400);
    expect(sent * 100_000).toBeLessThan(LIMITS.all + 600_000);
  });
});

describe('sharing it fairly', () => {
  it('allows a few a minute, and counts each household for itself', async () => {
    const all = await Promise.all(Array.from({ length: 6 }, () => call(steps)));
    expect(all.every((r) => r.ok)).toBe(true);
    const next = await call(steps);
    expect([next.status, await next.json()]).toEqual([429, { problem: 'busy' }]);
    expect((await call(steps, { ip: '203.0.113.8' })).status).toBe(200);
  });
  it('allows only so many a day, and forgets them afterwards', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T01:00:00Z') });
    let served = 0;
    for (let i = 0; i < 60; i++) {
      vi.setSystemTime(Date.now() + 61_000);
      if ((await call(steps)).ok) served++;
    }
    expect(served).toBe(40);
    expect(count.alarms).toHaveLength(1);
    const [counter] = count.objects.values();
    await counter.alarm();
    expect((await counter.fetch()).status).toBe(204);
    vi.setSystemTime(new Date('2026-12-27T00:00:01Z'));
    expect((await call(steps)).status).toBe(200);
  });
  it('never uses an address as a name', async () => {
    await call(steps);
    const [name] = count.objects.keys();
    expect(name).toMatch(/^[0-9a-f]{64}$/);
    expect(name).not.toContain('203');
  });
  it('takes a whole /64 for one household', () => {
    expect(household('2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2');
    expect(household('2001:db8:1:2::1')).toBe('2001:db8:1:2');
    expect(household('2001:db8::5')).toBe('2001:db8:0:0');
    expect(household('::1')).toBe('0:0:0:0');
    expect(household('203.0.113.7')).toBe('203.0.113.7');
    expect(household('::ffff:203.0.113.7')).toBe('::ffff:203.0.113.7');
  });
});

describe('trouble at Gemini', () => {
  it('tries again after a short overload', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    gemini.mockImplementationOnce(async () => new Response('{}', { status: 503 }));
    const reply = call(steps);
    await vi.waitFor(() => expect(gemini).toHaveBeenCalledTimes(1));
    await vi.runAllTimersAsync();
    expect((await reply).status).toBe(200);
    expect(gemini).toHaveBeenCalledTimes(2);
  });
  it.each([[429, 503, 'busy'], [400, 502, 'broken'], [403, 502, 'broken']])('hides what Gemini said with status %i', async (status, ours, problem) => {
    gemini.mockImplementation(async () => Response.json({ error: { message: 'API key the-secret has a problem' } }, { status }));
    const reply = await call(steps);
    expect([reply.status, await reply.json()]).toEqual([ours, { problem }]);
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('secret');
  });
  it('says so when Gemini refuses or talks nonsense', async () => {
    gemini.mockImplementationOnce(async () => Response.json({ promptFeedback: { blockReason: 'SAFETY' } }));
    expect(await (await call(steps)).json()).toEqual({ problem: 'refused' });
    gemini.mockImplementationOnce(async () => answers('Sorry, I cannot do that'));
    expect(await (await call(steps)).json()).toEqual({ problem: 'broken' });
  });
  it('still answers the page when Gemini cannot be reached', async () => {
    gemini.mockRejectedValue(new TypeError('failed'));
    const reply = await call(steps);
    expect([reply.status, reply.headers.get('access-control-allow-origin'), await reply.json()]).toEqual([504, PAGE, { problem: 'busy' }]);
  });
});
