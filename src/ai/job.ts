import { effect, signal } from '@preact/signals';
import { LIMITS, type AiRequest, type AiResults, type AiTask, type Command, type PrivateKind } from '../../shared/ai-tasks.ts';
import { activity, fastening, follow, idle, type Found } from '../editor/analysis.ts';
import type { HideKind, Overlay } from '../editor/project.ts';
import { chosen, edit, project, range, type Document } from '../editor/store.ts';
import { outputDuration, sourceDuration, toOutput } from '../editor/timeline.ts';
import { locale } from '../i18n/index.ts';
import { applyCommands, applyCovers, applySteps, clipFacts, joinFound, placeCover, shotIn, toFollow, type Footage, type Tied } from './apply.ts';
import { setCaption } from './caption.ts';
import { AiError, ask, ownKey, type AiProblem } from './connection.ts';
import { toCovers, type Cover } from './covers.ts';
import { chooseMoments } from './moments.ts';
import { takeShots, type Shot } from './shots.ts';

/**
 * One request to the AI, from the click to the edit. Nothing leaves the browser before the person has seen the very
 * pictures that would be sent and has agreed. The dialog that shows this is modal, so the clip cannot change meanwhile.
 */
export interface Job {
  task: AiTask;
  stage: 'looking' | 'confirm' | 'waiting' | 'failed';
  shots: readonly Shot[];
  /** Pictures the person does not want to send. */
  out: ReadonlySet<Shot>;
  problem?: AiProblem;
}
export const job = signal<Job | null>(null);

/** What came of the last request. */
export type Outcome =
  /** `count` things were found, wherever and however often they can be seen. */
  | { task: 'privacy'; count: number; kinds: PrivateKind[] }
  | { task: 'steps'; count: number }
  | { task: 'describe' }
  | { task: 'edit'; answer: string; result: 'changed' | 'unchanged' | 'nothing-left' };
export const outcome = signal<(Outcome & { of: Document['media'] }) | null>(null);

export const wish = signal('');
export const coverKind = signal<HideKind>('fill');

/** Recordings for which the person does not want to be asked again, and who gets their pictures. */
const trusted = new WeakMap<Document['media'], 'free' | 'own'>();
const receiver = () => (ownKey.peek() ? 'own' : 'free');
export const trust = (document: Document) => void trusted.set(document.media, receiver());

let control: AbortController | null = null;
export function closeJob() {
  control?.abort();
  control = null;
  job.value = null;
}

/** Waits until something is the case, or for so many milliseconds. */
function until(condition: () => boolean, signal: AbortSignal, most = Infinity): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      // The effect may still be running for the first time.
      queueMicrotask(() => stop());
      if (signal.aborted) reject(signal.reason as Error);
      else resolve();
    };
    const timer = most < Infinity ? setTimeout(finish, most) : undefined;
    const stop = effect(() => void (condition() && finish()));
    signal.addEventListener('abort', finish);
  });
}

interface Manner {
  /** Pictures for one task, and longer side of each. Small text has to stay readable when private data is looked for. */
  stills: number;
  side: number;
  /** Pictures in one request. Fewer are looked at more closely, and side by side it takes no longer. */
  together: number;
}
const MANNERS: Record<AiTask, Manner> = {
  privacy: { stills: 24, side: 1600, together: 4 },
  steps: { stills: LIMITS.stills, side: 1024, together: LIMITS.stills },
  describe: { stills: LIMITS.stills, side: 1024, together: LIMITS.stills },
  edit: { stills: LIMITS.stills, side: 1024, together: LIMITS.stills },
};

export async function startJob(task: AiTask, document: Document) {
  closeJob();
  const { signal } = (control = new AbortController());
  job.value = { task, stage: 'looking', shots: [], out: new Set() };
  try {
    // Covers from before have to be in place first, or the pictures would show what is under them.
    await until(() => fastening.value === null, signal);
    // A very long recording is not looked at to the end, but evenly.
    await until(() => activity.value?.complete === true, signal, 20_000);
    const seen = activity.peek()?.complete ? activity.peek() : null;
    const { stills, side, together } = MANNERS[task];
    const moments = chooseMoments(project.peek().segments, seen, stills);
    const shots = await takeShots(document.media, project.peek(), moments, side, together, signal);
    job.value = { task, stage: 'confirm', shots, out: new Set() };
    if (trusted.get(document.media) === receiver()) await sendJob(document);
  } catch (error) {
    if (signal.aborted) return;
    console.warn(error);
    job.value = { ...job.peek()!, stage: 'failed', problem: 'broken' };
  }
}

export function toggleShot(shot: Shot) {
  const out = new Set(job.peek()!.out);
  if (!out.delete(shot)) out.add(shot);
  job.value = { ...job.peek()!, out };
}

/** Answers by the first picture of their group. When one of them fails, only that one has to be asked for again. */
const answered = new WeakMap<Shot, { stills: readonly Shot[]; findings: AiResults['privacy']['findings'] }>();

async function findPrivate(all: readonly Shot[], sent: readonly Shot[], signal: AbortSignal) {
  const { together } = MANNERS.privacy;
  const groups = Array.from({ length: Math.ceil(sent.length / together) }, (_, i) => sent.slice(i * together, (i + 1) * together));
  const answers = await Promise.allSettled(groups.map(async (stills) => {
    const known = answered.get(stills[0]);
    if (known && known.stills.length === stills.length && known.stills.every((s, i) => s === stills[i])) return known.findings;
    const { findings } = await ask({ task: 'privacy', stills: stills.map(toStill) }, signal);
    answered.set(stills[0], { stills, findings });
    return findings;
  }));
  return answers.flatMap((answer, g) => {
    if (answer.status === 'rejected') throw answer.reason as Error;
    return answer.value.map((f) => ({ ...f, still: all.indexOf(groups[g][f.still]) }));
  });
}
const toStill = ({ time, image }: Shot) => ({ time, image });

/** Finds what the areas of commands show in the other pictures too, so covers and marks can go along with it. */
async function locate(commands: readonly Command[], sent: readonly Shot[], { shots }: Footage, segments: Parameters<typeof toOutput>[0]) {
  const all: Command[] = [];
  const things = new Map<Command, Cover>();
  for (const command of commands) {
    all.push(command);
    // Words are placed somewhere in the picture, not on something.
    if ((command.do !== 'hide' && command.do !== 'mark') || command.kind === 'text') continue;
    const still = command.still === undefined ? shotIn(shots, command) : shots.indexOf(sent[command.still]);
    if (still < 0) continue;
    const covers = await toCovers([{ still, kind: 'other', box: command.box }], shots.map((s) => s.look));
    for (const cover of covers) {
      if (still >= cover.first && still < cover.first + cover.boxes.length) things.set(command, cover);
      else if (command.do === 'hide') {
        // It comes back at another time.
        const [first, last] = [shots[cover.first], shots[cover.first + cover.boxes.length - 1]];
        const again: Command = { ...command, from: toOutput(segments, first.from), to: toOutput(segments, last.to) };
        all.push(again);
        things.set(again, cover);
      }
    }
  }
  return { all, things };
}

let rounds = 0;

export async function sendJob(document: Document) {
  const now = job.peek();
  if (!now || !control) return;
  const { signal } = control;
  const { task, shots } = now;
  const { media } = document;
  const sent = shots.filter((s) => !now.out.has(s));
  const before = project.peek();
  const footage: Footage = { width: media.width, height: media.height, shots, slack: 0.5 / (activity.peek()?.rate ?? 10) + 0.001 };
  const about = { stills: sent.map(toStill), language: locale.peek(), duration: outputDuration(before.segments) };
  job.value = { ...now, stage: 'waiting' };
  try {
    let done: Outcome;
    let tied: Tied[] = [];
    const group = `ai-${++rounds}`;
    if (task === 'privacy') {
      const covers = await toCovers(await findPrivate(shots, sent, signal), shots.map((s) => s.look));
      signal.throwIfAborted();
      const result = applyCovers(before, footage, covers, coverKind.peek());
      if (covers.length > 0) edit(() => result.project, group);
      tied = result.tied;
      done = { task, count: new Set(covers.map((c) => c.thing)).size, kinds: [...new Set(covers.flatMap((c) => c.kinds))] };
    } else if (task === 'steps') {
      const { steps } = await ask({ task, ...about }, signal);
      if (steps.length > 0) edit((p) => applySteps(p, media, steps, sent), group);
      done = { task, count: steps.length };
    } else if (task === 'describe') {
      setCaption(document, await ask({ task, ...about }, signal));
      done = { task };
    } else {
      const request = { task, stills: about.stills, language: about.language, wish: wish.peek().trim().slice(0, LIMITS.wish), clip: clipFacts(before, idle.peek()) } satisfies AiRequest;
      const { commands, answer }: AiResults['edit'] = await ask(request, signal);
      const { all, things } = await locate(commands, sent, footage, before.segments);
      signal.throwIfAborted();
      const result = applyCommands(before, footage, all, idle.peek(), things);
      if (result && result.project !== before) edit(() => result.project, group);
      if (result) ({ tied } = result);
      done = { task, answer, result: !result ? 'nothing-left' : result.project === before ? 'unchanged' : 'changed' };
      if (done.result === 'changed') wish.value = '';
    }
    chosen.value = null;
    range.value = null;
    outcome.value = { ...done, of: media };
    closeJob();
    void fasten(tied, footage, group);
  } catch (error) {
    if (signal.aborted) return;
    if (!(error instanceof AiError)) console.warn(error);
    job.value = { ...now, stage: 'failed', problem: error instanceof AiError ? error.problem : 'broken' };
  }
}

/** Whether something kept covers from being fastened everywhere, so that they may be off where things move. */
export const loose = signal(false);

const inPlace = (a: Overlay, b?: Overlay) => b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h && a.start === b.start && a.end === b.end && a.path === b.path;

/** Follows what the overlays are tied to through every single frame. Until then they only fit in the pictures that were looked at. */
async function fasten(tied: readonly Tied[], footage: Footage, group: string) {
  loose.value = false;
  const rounds = toFollow(tied, footage, activity.peek());
  if (rounds.length === 0) return;
  const control = new AbortController();
  const stop = () => control.abort();
  const duration = sourceDuration(project.peek().segments);
  const found = new Map<Tied, (Found | null)[]>(tied.map((t) => [t, []]));
  const latest = new Map<Tied, Overlay | undefined>(tied.map((t) => [t, project.peek().overlays.find((o) => o.id === t.id)]));
  const progress = (round: number, part: number) => void (fastening.value = { id: null, done: (round + part) / rounds.length, stop });
  const { turns, flip } = project.peek();
  let whole = true;
  for (const [i, { number, inside, spans }] of rounds.entries()) {
    progress(i, 0);
    const rects = inside.map(({ cover, places }) => places[number - cover.first]);
    const parts: Found[][] = [];
    for (const [k, span] of spans.entries()) {
      const part = await follow(project.peek(), rects, span, (done) => progress(i, (k + done) / spans.length), control.signal);
      if (part) parts.push(part);
    }
    // Once the picture has been turned, the places are not right any more.
    if (project.peek().turns !== turns || project.peek().flip !== flip) stop();
    if (control.signal.aborted) break;
    if (parts.length < spans.length) {
      whole = false;
      continue;
    }
    const updates = new Map<string, Overlay>();
    for (const [k, t] of inside.entries()) {
      const pieces = found.get(t)!;
      pieces[number - t.cover.first] = joinFound(parts.map((part) => part[k]));
      // Whoever has moved or removed it in the meantime knows better.
      const now = project.peek().overlays.find((o) => o.id === t.id);
      if (!now || !inPlace(now, latest.get(t))) continue;
      const next = { ...now, ...t.shape(placeCover(t.cover, t.places, footage, duration, pieces)) };
      latest.set(t, next);
      updates.set(t.id, next);
    }
    if (updates.size > 0) edit((p) => ({ ...p, overlays: p.overlays.map((o) => updates.get(o.id) ?? o) }), group);
  }
  loose.value = !whole || control.signal.aborted;
  fastening.value = null;
}

/** When the editor closes. */
export function stopAi() {
  closeJob();
  fastening.peek()?.stop();
  outcome.value = null;
}
