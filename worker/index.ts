import { checkRequest, FREE_MODEL, FREE_TASKS, geminiBody, LIMITS, readAnswer, replyText } from '../shared/ai-tasks.ts';

/**
 * The free mode of KurokoRec: a relay to Gemini that holds the key, so nobody has to bring one.
 *
 * It only answers the app's own pages and only the app's own requests. Prompts are written here, and pictures are passed
 * on without being stored or logged. What goes back is not the answer itself but what the app can use of it, or this
 * would be a way to have Gemini do anything. It runs on an unpaid key, so Google's terms for those apply: nothing that is
 * meant to find private data, and nobody in the EEA, Switzerland or the United Kingdom.
 */

/** The little of Cloudflare's types that is used here. */
interface Namespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(url: string): Promise<Response> };
}
interface Storage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  setAlarm(at: number): Promise<void>;
  deleteAll(): Promise<void>;
}
export interface Env {
  GEMINI_API_KEY: string;
  ALLOWANCE: Namespace;
}

const PAGES = /^(https:\/\/github30\.github\.io|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/;
const MOST_BYTES = LIMITS.all + 200_000;
const PER_MINUTE = 6;
const PER_DAY = 40;
const PATIENCE = 60_000;

/** Outside the EU, but Google asks for a paid key there as well. */
const PAID_ONLY = new Set(['IS', 'LI', 'NO', 'CH', 'GB', 'GG', 'IM', 'JE', 'GI']);
function isServed(cf: { country?: string; isEUCountry?: string | boolean } | undefined): boolean {
  // Tor and unknown places could be anywhere.
  if (!cf?.country || cf.country === 'T1' || cf.country === 'XX') return false;
  return cf.isEUCountry !== '1' && cf.isEUCountry !== true && !PAID_ONLY.has(cf.country);
}

/** One household usually has a whole /64 of IPv6 addresses, so those count as one. */
export function household(address: string): string {
  if (!address.includes(':') || address.includes('.')) return address;
  const [front, back = ''] = address.toLowerCase().split('::');
  const before = front ? front.split(':') : [];
  const after = back ? back.split(':') : [];
  const groups = address.includes('::') ? [...before, ...Array<string>(Math.max(0, 8 - before.length - after.length)).fill('0'), ...after] : before;
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':');
}

/** A name that cannot be traced back to the address and is another one every day. */
async function counterName(address: string, day: number, secret: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${secret}|${day}|${household(address)}`));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Counts what one household asks for in a day, and forgets it afterwards. */
export class Allowance {
  constructor(private readonly state: { storage: Storage }) {}

  async fetch(): Promise<Response> {
    const { storage } = this.state;
    const now = Date.now();
    const recent = ((await storage.get<number[]>('recent')) ?? []).filter((at) => now - at < 60_000);
    const today = (await storage.get<number>('today')) ?? 0;
    if (today >= PER_DAY || recent.length >= PER_MINUTE) return new Response(null, { status: 429 });
    await Promise.all([storage.put('recent', [...recent, now]), storage.put('today', today + 1), today === 0 && storage.setAlarm(now + 26 * 3600_000)]);
    return new Response(null, { status: 204 });
  }

  async alarm() {
    await this.state.storage.deleteAll();
  }
}

/** Reads a body, but gives up as soon as it is larger than anything the app sends. */
async function readBody(request: Request): Promise<string | null> {
  if (Number(request.headers.get('content-length') ?? 0) > MOST_BYTES || !request.body) return null;
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array<ArrayBuffer>>) {
    size += chunk.byteLength;
    if (size > MOST_BYTES) return null;
    chunks.push(chunk);
  }
  return new Blob(chunks).text();
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function askGemini(body: string, key: string): Promise<Response> {
  const signal = AbortSignal.timeout(PATIENCE);
  for (let attempt = 1; ; attempt++) {
    const reply = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${FREE_MODEL}:generateContent`, {
      method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body,
    });
    // Short overloads are common and often gone a moment later.
    if (attempt === 3 || (reply.status !== 500 && reply.status !== 503)) return reply;
    await reply.body?.cancel();
    await wait(attempt * 800);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get('origin') ?? '';
    if (!PAGES.test(origin)) return new Response('KurokoRec uses this for its AI features: https://github30.github.io/opus56-stg/', { status: 403 });
    const headers = { 'access-control-allow-origin': origin, vary: 'origin', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
    const say = (status: number, reply: object) => Response.json(reply, { status, headers });
    if (request.method === 'OPTIONS')
      return new Response(null, { status: 204, headers: { ...headers, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' } });
    if (request.method !== 'POST') return say(405, { problem: 'broken' });
    if (!isServed((request as { cf?: object }).cf)) return say(451, { problem: 'region' });

    const text = await readBody(request);
    let data: unknown = null;
    try {
      data = JSON.parse(text ?? 'null');
    } catch {
      // Handled like any other request that is none.
    }
    const wanted = checkRequest(data);
    if (!wanted) return say(400, { problem: 'broken' });
    if (!FREE_TASKS.includes(wanted.task)) return say(403, { problem: 'key' });

    const counter = await counterName(request.headers.get('cf-connecting-ip') ?? '', Math.floor(Date.now() / 86_400_000), env.GEMINI_API_KEY);
    const allowed = await env.ALLOWANCE.get(env.ALLOWANCE.idFromName(counter)).fetch('https://allowance/');
    if (!allowed.ok) return say(429, { problem: 'busy' });

    try {
      const reply = await askGemini(JSON.stringify(geminiBody(wanted)), env.GEMINI_API_KEY);
      if (!reply.ok) {
        // The status alone says enough. The message could repeat parts of the request.
        console.warn(`Gemini answered ${reply.status}`);
        await reply.body?.cancel();
        return reply.status === 429 || reply.status === 503 ? say(503, { problem: 'busy' }) : say(502, { problem: 'broken' });
      }
      const answer = replyText(await reply.json());
      if (answer === null) return say(422, { problem: 'refused' });
      const result = readAnswer(wanted, answer);
      return result ? say(200, { result }) : say(502, { problem: 'broken' });
    } catch (error) {
      console.warn(error instanceof Error ? error.name : 'Unknown problem');
      return say(504, { problem: 'busy' });
    }
  },
};
