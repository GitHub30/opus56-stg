import { signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { LIMITS, type AiTask } from '../../shared/ai-tasks.ts';
import { fastening } from '../editor/analysis.ts';
import { Section } from '../editor/panels.tsx';
import type { Player } from '../editor/player.ts';
import { HIDE_KINDS } from '../editor/project.ts';
import { current, rename, tool, undo, type Document } from '../editor/store.ts';
import { app } from '../i18n/app.ts';
import { formatNumber, locale } from '../i18n/index.ts';
import { LOCALE_INFO } from '../i18n/locales.ts';
import type { MediaFile } from '../media/source.ts';
import { Choice, Dialog } from '../ui/controls.tsx';
import { copyText } from '../ui/copy.ts';
import { clock } from '../ui/format.ts';
import { IconCheck, IconCopy, IconHide, IconKey, IconSparkle, IconText, IconUndo } from '../ui/icons.tsx';
import { toast } from '../ui/toast.tsx';
import { captionFor } from './caption.ts';
import { AiError, DEFAULT_MODEL, listModels, ownKey, setOwnKey, type AiProblem } from './connection.ts';
import { closeJob, coverKind, job, loose, outcome, sendJob, startJob, toggleShot, trust, wish } from './job.ts';
import type { Shot } from './shots.ts';

/** Whether the form for a key is open. Other parts of the panel can open it. */
const keyForm = signal(false);
function askForKey() {
  closeJob();
  keyForm.value = true;
}

function Start({ task, document, primary, disabled, children }: { task: AiTask; document: Document; primary?: boolean; disabled?: boolean; children: ComponentChildren }) {
  return <button type="button" class={`btn ${primary ? 'btn--primary' : ''}`} disabled={disabled} onClick={() => void startJob(task, document)}>{children}</button>;
}

function Undo() {
  return <button type="button" class="btn btn--small" onClick={() => { fastening.peek()?.stop(); undo(); outcome.value = null; }}><IconUndo size={16} />{app.value.editor.undo}</button>;
}

/** Shown while covers and marks are being fastened to what moves, and when that was not possible everywhere. */
function Fastening() {
  const t = app.value.ai;
  const now = fastening.value;
  if (now && now.id === null) {
    const label = t.following(formatNumber(now.done, { style: 'percent' }));
    return (
      <>
        <p class="fine">{label}</p>
        <progress value={now.done} aria-label={label} />
        <div class="answer__buttons"><button type="button" class="btn btn--small" onClick={now.stop}>{app.value.editor.follow.stop}</button></div>
      </>
    );
  }
  return loose.value ? <p class="problem" role="alert">{t.loose}</p> : null;
}

function Wish({ document }: { document: Document }) {
  const t = app.value.ai.wish;
  const done = outcome.value?.of === document.media && outcome.value.task === 'edit' ? outcome.value : null;
  const field = useRef<HTMLTextAreaElement>(null);
  const start = () => wish.peek().trim() && void startJob('edit', document);
  return (
    <Section title={t.title}>
      <form
        class="stack"
        onSubmit={(event) => {
          event.preventDefault();
          start();
        }}
      >
        <textarea
          ref={field} class="wish" rows={3} maxLength={LIMITS.wish} aria-label={t.label} placeholder={t.examples[0]} value={wish.value}
          onInput={(event) => (wish.value = event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) start();
          }}
        />
        {!wish.value && (
          <ul class="examples">
            {t.examples.map((text) => <li key={text}><button type="button" onClick={() => { wish.value = text; field.current?.focus(); }}>{text}</button></li>)}
          </ul>
        )}
        <button type="submit" class="btn btn--primary" disabled={!wish.value.trim()}><IconSparkle size={18} />{t.start}</button>
      </form>
      {done && (
        <div class="answer" role="status">
          <p>{done.result === 'nothing-left' ? t.nothingLeft : done.answer || (done.result === 'unchanged' ? t.nothing : '')}</p>
          <Fastening />
          {done.result === 'changed' && <Undo />}
        </div>
      )}
    </Section>
  );
}

function Privacy({ document }: { document: Document }) {
  const t = app.value.ai.privacy;
  const kinds = app.value.editor.kinds;
  const done = outcome.value?.of === document.media && outcome.value.task === 'privacy' ? outcome.value : null;
  const names = done ? new Intl.ListFormat(LOCALE_INFO[locale.value].tag).format(done.kinds.map((k) => t.kinds[k])) : '';
  return (
    <Section title={t.title}>
      <p class="fine">{t.body}</p>
      {ownKey.value ? (
        <>
          <Choice label={t.cover} value={coverKind.value} onChange={(kind) => (coverKind.value = kind)} options={[...HIDE_KINDS].reverse().map((k) => ({ value: k, label: kinds[k] }))} />
          <Start task="privacy" document={document}><IconHide size={18} />{t.start}</Start>
        </>
      ) : (
        <>
          <p class="tip tip--inside">{t.needsKey}</p>
          <button type="button" class="btn" onClick={askForKey}><IconKey size={18} />{app.value.ai.key.use}</button>
        </>
      )}
      {done && (
        <div class="answer" role="status">
          <p>{done.count > 0 ? t.covered(done.count, names) : t.none} {t.check}</p>
          <Fastening />
          {done.count > 0 && <div class="answer__buttons"><button type="button" class="btn btn--small" onClick={() => (tool.value = 'hide')}><IconHide size={16} />{t.show}</button><Undo /></div>}
        </div>
      )}
    </Section>
  );
}

function Steps({ document }: { document: Document }) {
  const t = app.value.ai.steps;
  const done = outcome.value?.of === document.media && outcome.value.task === 'steps' ? outcome.value : null;
  return (
    <Section title={t.title}>
      <p class="fine">{t.body}</p>
      <Start task="steps" document={document}><IconText size={18} />{t.start}</Start>
      {done && (
        <div class="answer" role="status">
          <p>{done.count > 0 ? t.added(done.count) : t.none}</p>
          {done.count > 0 && <div class="answer__buttons"><button type="button" class="btn btn--small" onClick={() => (tool.value = 'mark')}><IconText size={16} />{t.show}</button><Undo /></div>}
        </div>
      )}
    </Section>
  );
}

function Describe({ document }: { document: Document }) {
  const t = app.value.ai.describe;
  const words = captionFor(document);
  const row = (label: string, text: string, more?: ComponentChildren) => text && (
    <div class="words">
      <h4>{label}</h4>
      <p>{text}</p>
      <div>
        <button type="button" class="icon-btn icon-btn--small" aria-label={t.copy(label)} title={t.copy(label)} onClick={() => copyText(text)}><IconCopy size={16} /></button>
        {more}
      </div>
    </div>
  );
  return (
    <Section title={t.title}>
      <p class="fine">{t.body}</p>
      <Start task="describe" document={document}><IconSparkle size={18} />{t.start}</Start>
      {words && (
        <div class="answer" role="status">
          {row(t.heading, words.title)}
          {row(t.name, words.name, <button type="button" class="btn btn--small" onClick={() => toast(t.used(rename(words.name)))}>{t.use}</button>)}
          {row(t.summary, words.summary)}
          {row(t.alt, words.alt)}
        </div>
      )}
    </Section>
  );
}

const PROBLEM = (problem: AiProblem, own: boolean) => {
  const t = app.value.ai.send.problems;
  return problem === 'busy' && !own ? t.busyFree : t[problem];
};

/** Where requests go, and the form for a key. The models a key can use are asked for once. */
const models = signal<{ key: string; list: { id: string; name: string }[] } | null>(null);
function Connection() {
  const t = app.value.ai.key;
  const own = ownKey.value;
  const open = keyForm.value;
  const [draft, setDraft] = useState('');
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<AiProblem | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const hint = useId();

  useEffect(() => {
    if (!open) return;
    field.current?.scrollIntoView({ block: 'center' });
    field.current?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (!own || models.peek()?.key === own.key) return;
    const control = new AbortController();
    void listModels(own.key, control.signal).then((list) => (models.value = { key: own.key, list }), () => undefined);
    return () => control.abort();
  }, [own?.key]);

  const save = async () => {
    const key = draft.trim();
    if (!key || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const list = await listModels(key, AbortSignal.timeout(20_000));
      models.value = { key, list };
      setOwnKey({ key, remember, model: list.some((m) => m.id === DEFAULT_MODEL) ? DEFAULT_MODEL : (list[0]?.id ?? DEFAULT_MODEL) });
      setDraft('');
      keyForm.value = false;
      toast(t.saved);
    } catch (error) {
      setProblem(error instanceof AiError ? error.problem : 'offline');
    }
    setBusy(false);
  };

  const list = models.value?.key === own?.key ? (models.value?.list ?? []) : [];
  return (
    <Section title={t.title}>
      {own ? (
        <>
          <p class="connection"><IconKey size={18} /><span>{t.own}</span></p>
          <label class="field">
            <span>{t.model}</span>
            <select value={own.model} onChange={(event) => setOwnKey({ ...own, model: event.currentTarget.value })}>
              {(list.some((m) => m.id === own.model) ? list : [{ id: own.model, name: own.model }, ...list]).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </label>
          <button type="button" class="btn btn--small btn--quiet" onClick={() => { setOwnKey(null); models.value = null; }}>{t.remove}</button>
        </>
      ) : (
        <>
          <p class="connection"><IconSparkle size={18} /><span>Gemini 3.5 Flash Lite<span class="muted">{t.free}</span></span></p>
          {!open && <button type="button" class="btn btn--small" onClick={() => (keyForm.value = true)}><IconKey size={16} />{t.use}</button>}
          {open && (
            <form
              class="stack"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <label class="field">
                <span>{t.label}</span>
                <input
                  ref={field} type="password" autocomplete="off" spellcheck={false} value={draft} aria-describedby={hint} aria-invalid={problem === 'key'}
                  onInput={(event) => setDraft(event.currentTarget.value)}
                />
              </label>
              {problem && <p class="problem" role="alert">{PROBLEM(problem, true)}</p>}
              <label class="check"><input type="checkbox" checked={remember} onChange={(event) => setRemember(event.currentTarget.checked)} />{t.remember}</label>
              <button type="submit" class="btn btn--primary" disabled={!draft.trim() || busy}>{busy ? t.checking : <><IconCheck size={18} />{t.save}</>}</button>
              <p class="fine" id={hint}>{t.hint}</p>
              <p class="fine"><a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">{t.get}</a></p>
            </form>
          )}
        </>
      )}
    </Section>
  );
}

function Pictures({ shots, out }: { shots: readonly Shot[]; out: ReadonlySet<Shot> }) {
  const t = app.value.ai.send;
  return (
    <ul class="shots">
      {shots.map((shot) => (
        <li key={shot.at}>
          <label class="shot">
            <input type="checkbox" checked={!out.has(shot)} aria-label={t.picture(clock(shot.time))} onChange={() => toggleShot(shot)} />
            <img src={`data:image/jpeg;base64,${shot.image}`} alt="" />
            <span>{clock(shot.time)}</span>
          </label>
        </li>
      ))}
    </ul>
  );
}

/** Shows exactly what would be sent and asks whether that is all right. */
function SendDialog({ document }: { document: Document }) {
  const t = app.value.ai.send;
  const { task, stage, shots, out, problem } = job.value!;
  const own = ownKey.value !== null;
  const [again, setAgain] = useState(false);
  const sent = shots.length - out.size;
  if (stage === 'failed') {
    const noKey = !own && (problem === 'busy' || problem === 'region' || problem === 'key');
    return (
      <Dialog title={t.failed} onClose={closeJob}>
        <div class="export__body">
          <p role="alert">{PROBLEM(problem!, own)}</p>
          <div class="dialog__actions">
            {noKey && <button type="button" class="btn" onClick={askForKey}><IconKey size={18} />{app.value.ai.key.use}</button>}
            {problem !== 'region' && <button type="button" class="btn btn--primary" onClick={() => (shots.length > 0 ? void sendJob(document) : void startJob(task, document))}>{t.again}</button>}
          </div>
        </div>
      </Dialog>
    );
  }
  const waiting = stage !== 'confirm';
  return (
    <Dialog title={waiting ? (stage === 'looking' ? t.looking : t.waiting) : t.title} onClose={closeJob} class={waiting ? '' : 'send'}>
      {waiting ? (
        <div class="export__body">
          <progress aria-label={stage === 'looking' ? t.looking : t.waiting} />
          <div class="dialog__actions"><button type="button" class="btn" onClick={closeJob}>{t.cancel}</button></div>
        </div>
      ) : (
        <div class="export__body">
          <p>
            {sent > 0 ? t.pictures(sent) : task === 'edit' ? t.onlyWish : ''} {task === 'edit' && sent > 0 && t.wish} <span class="muted">{t.select}</span>
          </p>
          <Pictures shots={shots} out={out} />
          <p class="fine">{own ? t.own : t.free} {t.adults}</p>
          <label class="check"><input type="checkbox" checked={again} onChange={(event) => setAgain(event.currentTarget.checked)} />{t.trust}</label>
          <div class="dialog__actions">
            <button type="button" class="btn btn--quiet" onClick={closeJob}>{t.cancel}</button>
            <button
              type="button" class="btn btn--primary" disabled={sent === 0 && task !== 'edit'}
              onClick={() => {
                if (again) trust(document);
                void sendJob(document);
              }}
            >
              {t.send}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

export function AiPanel(_: { player: Player; media: MediaFile }) {
  const document = current.value!;
  const open = job.value;
  return (
    <>
      <Wish document={document} />
      <Privacy document={document} />
      <Steps document={document} />
      <Describe document={document} />
      <Connection />
      {open && <SendDialog document={document} />}
    </>
  );
}
