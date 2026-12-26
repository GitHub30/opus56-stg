import { signal } from '@preact/signals';
import { FREE_MODEL, geminiBody, readAnswer, replyText, type AiRequest, type AiResults } from '../../shared/ai-tasks.ts';

/** Who answers: Gemini directly with a key of the user's own, or the free relay. */

export interface OwnKey {
  key: string;
  model: string;
  /** Whether it stays after the tab is closed. */
  remember: boolean;
}

/** Quick, cheap, and in our measurements the most exact with positions. */
export const DEFAULT_MODEL = FREE_MODEL;
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/models';
const RELAY: string = import.meta.env.VITE_AI_RELAY || 'https://kurokorec-ai.6j.workers.dev';

/**
 * offline: nobody could be reached. busy: too many requests at once, or today's share is used up. region: the free mode
 * is not offered there. key: not accepted. model: not there, or not for this key. refused: Gemini did not want to
 * answer. broken: anything else, such as an answer that makes no sense.
 */
export type AiProblem = 'offline' | 'busy' | 'region' | 'key' | 'model' | 'refused' | 'broken';
const PROBLEMS: readonly AiProblem[] = ['offline', 'busy', 'region', 'key', 'model', 'refused', 'broken'];
export class AiError extends Error {
  constructor(readonly problem: AiProblem, options?: ErrorOptions) {
    super(problem, options);
  }
}

const STORE = 'kr.gemini';

function load(): OwnKey | null {
  for (const remember of [false, true]) {
    try {
      const { key, model } = JSON.parse((remember ? localStorage : sessionStorage).getItem(STORE) ?? 'null') ?? {};
      if (typeof key === 'string' && key) return { key, model: typeof model === 'string' && model ? model : DEFAULT_MODEL, remember };
    } catch {
      // Storage may be off, or hold something else.
    }
  }
  return null;
}

/** The user's key. It is sent to Google and nowhere else. */
export const ownKey = signal<OwnKey | null>(load());

export function setOwnKey(next: OwnKey | null) {
  ownKey.value = next;
  try {
    sessionStorage.removeItem(STORE);
    localStorage.removeItem(STORE);
    if (next) (next.remember ? localStorage : sessionStorage).setItem(STORE, JSON.stringify({ key: next.key, model: next.model }));
  } catch {
    // Without storage it lasts until the page is closed.
  }
}

/** What went wrong, going by the reply of the Gemini API. */
function problemOf(status: number, reply: unknown): AiProblem {
  const text = JSON.stringify(reply ?? '');
  if (status === 429 || status === 503) return 'busy';
  if (status === 401 || status === 403 || /API_KEY_INVALID|API key not valid/i.test(text)) return 'key';
  if (/FAILED_PRECONDITION|location is not supported/i.test(text)) return 'region';
  return status === 404 ? 'model' : 'broken';
}

async function send(url: string, init: RequestInit): Promise<{ status: number; ok: boolean; reply: unknown }> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, referrerPolicy: 'strict-origin', credentials: 'omit', cache: 'no-store' });
  } catch (cause) {
    if (init.signal?.aborted) throw cause;
    throw new AiError('offline', { cause });
  }
  return { status: response.status, ok: response.ok, reply: await response.json().catch(() => null) };
}

const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    reject(signal.reason as Error);
  }, { once: true });
});

const ATTEMPTS = 4;
/** Milliseconds. Whoever has to wait longer than this for a new share of requests is better told so. */
const LONGEST_WAIT = 25_000;

/** How long to wait before asking again, or null when that would not help. Gemini is often busy for just a moment. */
function pauseAfter(status: number, reply: unknown, attempt: number): number | null {
  if (attempt >= ATTEMPTS) return null;
  // Requests that were sent together do not come back together.
  const pause = 700 * 2 ** attempt * (0.7 + Math.random() * 0.6);
  if (status === 500 || status === 503) return pause;
  if (status !== 429) return null;
  const asked = /"retryDelay":"(\d+(?:\.\d+)?)s"/.exec(JSON.stringify(reply ?? ''));
  const longer = asked ? Number(asked[1]) * 1000 + pause : Infinity;
  return longer <= LONGEST_WAIT ? longer : null;
}

async function askGemini(request: AiRequest, { key, model }: OwnKey, signal: AbortSignal): Promise<string> {
  const body = JSON.stringify(geminiBody(request));
  for (let attempt = 1; ; attempt++) {
    const { status, ok, reply } = await send(`${GEMINI}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body,
    });
    if (ok) {
      const text = replyText(reply);
      if (text === null) throw new AiError('refused');
      return text;
    }
    const pause = pauseAfter(status, reply, attempt);
    if (pause === null) throw new AiError(problemOf(status, reply));
    await wait(pause, signal);
  }
}

/** The relay checks the answer with `readAnswer` and sends what is left of it. */
async function askRelay<T extends AiRequest>(request: T, signal: AbortSignal): Promise<AiResults[T['task']]> {
  const { ok, reply } = await send(RELAY, { method: 'POST', signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) });
  const { result, problem } = (reply ?? {}) as { result?: AiResults[T['task']]; problem?: unknown };
  if (ok && result) return result;
  throw new AiError(PROBLEMS.includes(problem as AiProblem) ? (problem as AiProblem) : 'broken');
}

const PATIENCE = 90_000;

/** Asks, and gives back an answer that has been checked. */
export async function ask<T extends AiRequest>(request: T, signal: AbortSignal): Promise<AiResults[T['task']]> {
  const own = ownKey.peek();
  signal.throwIfAborted();
  const limit = new AbortController();
  const stop = () => limit.abort();
  signal.addEventListener('abort', stop);
  const timer = setTimeout(stop, PATIENCE);
  try {
    if (!own) return await askRelay(request, limit.signal);
    const result = readAnswer(request, await askGemini(request, own, limit.signal));
    if (!result) throw new AiError('broken');
    return result;
  } catch (error) {
    if (error instanceof AiError || signal.aborted) throw error;
    // The time is up.
    throw new AiError('busy', { cause: error });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

/** Kinds of models that take pictures but do not answer with text, or are made for something else. */
const OTHER_MODELS = /image|banana|tts|audio|live|robotics|computer|embedding|omni|transcribe|customtools|-latest$/;

/** The models this key can use. Doubles as the check whether the key is right. */
export async function listModels(key: string, signal: AbortSignal): Promise<{ id: string; name: string }[]> {
  const { status, ok, reply } = await send(`${GEMINI}?pageSize=200`, { signal, headers: { 'x-goog-api-key': key } });
  if (!ok) throw new AiError(problemOf(status, reply));
  const { models } = (reply ?? {}) as { models?: { name: string; displayName?: string; supportedGenerationMethods?: string[] }[] };
  return (models ?? [])
    .filter((m) => m.supportedGenerationMethods?.includes('generateContent') && /^models\/gemini-/.test(m.name) && !OTHER_MODELS.test(m.name))
    .map((m) => ({ id: m.name.slice('models/'.length), name: m.displayName ?? m.name.slice('models/'.length) }));
}
