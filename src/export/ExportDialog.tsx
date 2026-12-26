import { useEffect, useMemo, useState } from 'preact/hooks';
import { captionFor } from '../ai/caption.ts';
import { fastening } from '../editor/analysis.ts';
import type { Document } from '../editor/store.ts';
import { length, project, rename } from '../editor/store.ts';
import { app } from '../i18n/app.ts';
import { formatMegabytes, formatNumber, page } from '../i18n/index.ts';
import { Choice, Dialog, NumberField } from '../ui/controls.tsx';
import { copyText } from '../ui/copy.ts';
import { clock } from '../ui/format.ts';
import { IconCheck, IconCopy, IconDownload, IconFolder, IconShare } from '../ui/icons.tsx';
import { toast } from '../ui/toast.tsx';
import { type FormatId, isVideo, limitFor, MB, SERVICES } from './limits.ts';
import { ExportRun, makeable, type Outcome } from './run.ts';
import { canPickFile, canPickFolder, chooseFolder, folder, folderReady, forgetFolder, saveAs, saveToFolder } from './save.ts';
import { automatic, byteLimit, choices, choose, DEFAULTS, formatAt, FORMATS, formatsFor, settingsFor, type Target } from './settings.ts';
import { EXTENSION, MIME } from './types.ts';

const FORMAT_NAMES: Record<FormatId, string> = { gif: 'GIF', mp4: 'MP4', webm: 'WebM', webp: 'WebP', apng: 'APNG' };
const WIDTHS = [3840, 2560, 1920, 1280, 960, 800, 640, 480, 320];
const RATES = [60, 50, 30, 25, 20, 15, 12, 10, 8, 5];

/** Megabytes with as many digits as matter next to a limit. */
const megabytes = (bytes: number) => formatMegabytes(bytes, bytes < 100 * MB ? 2 : 0);
/** A limit the way it was given, 10 MB or 0.25 MB. */
const limitText = (bytes: number) => formatMegabytes(bytes, [0, 1].find((digits) => Math.round(bytes) % (MB / 10 ** digits) === 0) ?? 2);

export function ExportDialog({ document: doc, onClose }: { document: Document; onClose: () => void }) {
  const t = app.value.export;
  const [able, setAble] = useState<ReadonlySet<FormatId> | null>(null);
  const [run, setRun] = useState<ExportRun | null>(null);
  const outcome = run?.outcome.value ?? null;

  useEffect(() => {
    void makeable().then(setAble);
  }, []);
  // A choice from last time may not work here: another browser, another target.
  useEffect(() => {
    if (!able) return;
    const { target, format } = choices.peek();
    const works = formatAt(target, format, able);
    // Every browser can make a GIF, but a target for videos only is of no use where none can be made.
    if (!works) choose({ target: DEFAULTS.target, format: DEFAULTS.format });
    else if (works !== format) choose({ format: works });
  }, [able]);
  useEffect(() => () => run?.cancel(), [run]);

  const start = async () => {
    // Access to the folder can only be renewed right after a click, so not once the file is finished.
    if (folder.peek() && !(await folderReady())) await forgetFolder();
    setRun(new ExportRun(doc.files, project.peek(), settingsFor(choices.peek(), project.peek(), doc.media)));
  };
  const back = () => {
    run?.cancel();
    setRun(null);
  };
  const busy = run !== null && outcome === null;
  return (
    <Dialog title={busy ? t.working : outcome?.ok ? t.finished : t.title} onClose={onClose} locked={busy} careful={run !== null} class="export">
      {!run && <Settings doc={doc} able={able} onStart={() => void start()} />}
      {run && busy && <Working run={run} onCancel={back} />}
      {run && outcome && (outcome.ok
        ? <Finished doc={doc} run={run} outcome={outcome} onBack={back} />
        : (
          <div class="export__body">
            <p role="alert">{t.problems[outcome.problem]}</p>
            <div class="dialog__actions"><button type="button" class="btn btn--primary" onClick={back}>{t.back}</button></div>
          </div>
        ))}
    </Dialog>
  );
}

function Settings({ doc, able, onStart }: { doc: Document; able: ReadonlySet<FormatId> | null; onStart: () => void }) {
  const t = app.value.export;
  const now = choices.value;
  const { media } = doc;
  const works = able ? formatsFor(now.target, able) : [now.format];
  const auto = automatic(now.format, project.value, media);
  const limit = byteLimit(now);
  // Until it is known what this browser can make, nothing speaks against any format.
  const formatThere = (target: Target) => formatAt(target, now.format, able ?? new Set(FORMATS));
  const pick = (target: Target) => choose({ target, format: formatThere(target) });
  return (
    <form noValidate
      class="export__body"
      onSubmit={(event) => {
        event.preventDefault();
        onStart();
      }}
    >
      <fieldset class="targets">
        <legend>{t.where}</legend>
        <div class="targets__grid">
          {SERVICES.map((s) => {
            const format = formatThere(s.id);
            return format && (
              <label key={s.id} class="target">
                <input type="radio" name="target" checked={now.target === s.id} aria-describedby={s.paid && now.target === s.id ? 'paid-plan' : undefined} onChange={() => pick(s.id)} />
                <strong>{s.name}</strong>
                <span>{s.paid && `${page.value.limits.paid} `}<span class="nowrap">{formatMegabytes(limitFor(s, format)!)}</span></span>
              </label>
            );
          })}
          <label class="target">
            <input type="radio" name="target" checked={now.target === 'custom'} onChange={() => pick('custom')} />
            <strong>{t.custom}</strong>
            <span>{limitText(now.custom * MB)}</span>
          </label>
          <label class="target">
            <input type="radio" name="target" checked={now.target === 'none'} onChange={() => pick('none')} />
            <strong>{t.noLimit}</strong>
            <span>{t.best}</span>
          </label>
        </div>
      </fieldset>
      {now.target === 'github-paid' && <p id="paid-plan" class="fine">{page.value.limits.github}</p>}
      {now.target === 'custom' && <NumberField label={t.customSize} value={now.custom} min={0.1} max={2000} step={0.1} unit="MB" onCommit={(custom) => choose({ custom })} />}

      <Choice
        label={t.format} value={now.format} onChange={(format) => choose({ format })}
        options={works.map((f) => ({ value: f, label: FORMAT_NAMES[f] }))}
      />
      <p class="fine">{t.formats[now.format]}</p>

      {limit !== null && (
        <Choice
          label={t.priority} value={now.priority} onChange={(priority) => choose({ priority })}
          options={[{ value: 'sharp', label: t.sharp }, { value: 'balanced', label: t.balanced }, { value: 'smooth', label: t.smooth }]}
        />
      )}

      <details class="more">
        <summary>{t.more}</summary>
        <div class="numbers">
          <label class="field">
            <span>{t.width}</span>
            <select value={now.width ?? ''} onChange={(e) => choose({ width: e.currentTarget.value === '' ? null : Number(e.currentTarget.value) })}>
              <option value="">{t.upTo(`${auto.width} px`)}</option>
              {WIDTHS.filter((w) => w <= media.width || w === now.width).map((w) => <option key={w} value={w}>{w} px</option>)}
            </select>
          </label>
          <label class="field">
            <span>{t.fps}</span>
            <select value={now.fps ?? ''} onChange={(e) => choose({ fps: e.currentTarget.value === '' ? null : Number(e.currentTarget.value) })}>
              <option value="">{t.upTo(`${auto.fps} fps`)}</option>
              {RATES.filter((r) => r <= (isVideo(now.format) ? 60 : 50)).map((r) => <option key={r} value={r}>{r} fps</option>)}
            </select>
          </label>
        </div>
      </details>
      {media.audio && isVideo(now.format) && (
        <label class="check"><input type="checkbox" checked={now.sound} onChange={(e) => choose({ sound: e.currentTarget.checked })} />{t.sound}</label>
      )}
      <label class="field">
        <span>{t.fileName}</span>
        <span class="export__name">
          <input type="text" value={doc.name} maxLength={120} spellcheck={false} onChange={(e) => (e.currentTarget.value = rename(e.currentTarget.value))} />
          <span class="muted">.{EXTENSION[now.format]}</span>
        </span>
      </label>
      <FolderChoice />
      {/* Until then something private could show next to its cover. */}
      {fastening.value && <p class="tip tip--inside" role="status">{t.waits(formatNumber(fastening.value.done, { style: 'percent' }))}</p>}
      <div class="dialog__actions">
        <p class="muted">{clock(length.value)}</p>
        <button type="submit" class="btn btn--primary" disabled={!able || fastening.value !== null}><IconDownload size={18} />{t.start}</button>
      </div>
    </form>
  );
}

function FolderChoice() {
  const t = app.value.export;
  if (!canPickFolder()) return null;
  const now = folder.value;
  const pick = () => chooseFolder().catch((error: unknown) => {
    console.warn(error);
    toast(t.saveFailed, { tone: 'error' });
  });
  return (
    <div class="folder">
      <IconFolder />
      <p>{now ? <><strong>{now.name}</strong><span class="muted">{t.folderOn}</span></> : <span class="muted">{t.folderOff}</span>}</p>
      <button type="button" class="btn btn--small" onClick={() => void pick()}>{now ? t.folderChange : t.folderChoose}</button>
      {now && <button type="button" class="btn btn--small btn--quiet" onClick={() => void forgetFolder()}>{t.folderForget}</button>}
    </div>
  );
}

/** Attempts as bars against the limit. */
function Attempts({ run }: { run: ExportRun }) {
  const { limit } = run.settings;
  const list = run.attempts.value;
  if (limit === null || list.length === 0) return null;
  const outcome = run.outcome.value;
  const best = outcome?.ok ? outcome.result.number : 0;
  const scale = Math.max(limit * 1.5, ...list.map((a) => Math.min(a.bytes, limit * 3)));
  const t = app.value.export;
  return (
    <div class="search export__search" style={`--limit:${(limit / scale) * 100}%`}>
      {list.map((a) => (
        <div key={a.number} class={`search__try ${a.fits ? '' : 'search__try--over'} ${a.number === best ? 'search__try--best' : ''}`}>
          <i style={`--size:${Math.min(1, a.bytes / scale)}`} />
          <span>{a.fits ? '' : '≈ '}{megabytes(a.bytes)}<small>{a.width}×{a.height}, {formatNumber(a.fps, { maximumFractionDigits: 1 })} fps</small></span>
        </div>
      ))}
      <span class="search__limit">{t.limit} {limitText(limit)}</span>
    </div>
  );
}

function Working({ run, onCancel }: { run: ExportRun; onCancel: () => void }) {
  const t = app.value.export;
  const { number, done } = run.progress.value;
  const last = run.attempts.value.at(-1);
  return (
    <div class="export__body">
      <p role="status">{run.settings.limit === null ? t.encoding : last ? t.attemptAfter(number, last.fits) : t.attemptFirst}</p>
      <progress value={done} aria-label={t.working} />
      <Attempts run={run} />
      <p class="fine">{t.keepOpen}</p>
      <div class="dialog__actions"><button type="button" class="btn" onClick={onCancel}>{t.cancel}</button></div>
    </div>
  );
}

function Finished({ doc, run, outcome, onBack }: { doc: Document; run: ExportRun; outcome: Extract<Outcome, { ok: true }>; onBack: () => void }) {
  const t = app.value.export;
  const { blob, result, note } = outcome;
  const { format, limit } = run.settings;
  const url = useMemo(() => URL.createObjectURL(blob), [blob]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  const [saved, setSaved] = useState<string | null>(null);
  const done = (where: string) => {
    run.saved();
    setSaved(where);
  };
  const alt = captionFor(doc)?.alt || doc.name;
  const file = useMemo(() => new File([blob], `${doc.name}.${EXTENSION[format]}`, { type: MIME[format] }), [blob, doc.name]);
  const shareable = typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });

  const guard = (work: () => Promise<unknown>) => work().catch((error: unknown) => {
    console.warn(error);
    toast(t.saveFailed, { tone: 'error' });
  });
  const intoFolder = () => guard(async () => {
    if (!(await folderReady())) return;
    done(`${folder.peek()!.name}/${await saveToFolder(blob, doc.name, format)}`);
  });
  useEffect(() => {
    if (folder.peek()) void intoFolder();
  }, []);

  return (
    <div class="export__body">
      <div class="export__result">
        {isVideo(format) ? <video src={url} controls loop muted autoPlay playsInline /> : <img src={url} alt={alt} />}
      </div>
      <p class="export__size" role="status">
        <strong>{megabytes(result.bytes)}</strong>{' '}
        {limit !== null && <span>{t.share(formatNumber(Math.floor((result.bytes / limit) * 1000) / 1000, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 }), limitText(limit))}</span>}
        <span class="muted">{result.width} × {result.height} px, {formatNumber(result.fps, { maximumFractionDigits: 1 })} fps, {clock(outcome.duration)}</span>
      </p>
      {limit !== null && result.quality >= 1 && result.bytes < limit * 0.9 && <p class="fine">{t.roomLeft}</p>}
      {note === 'opus-in-mp4' && <p class="fine">{t.opus}</p>}
      {saved && <p class="saved"><IconCheck size={18} />{t.saved(saved)}</p>}
      <div class="export__buttons">
        {folder.value && !saved && <button type="button" class="btn btn--primary" onClick={() => void intoFolder()}><IconFolder size={18} />{t.saveTo(folder.value.name)}</button>}
        <button
          type="button" class={`btn ${folder.value ? '' : 'btn--primary'}`}
          onClick={() => void guard(async () => {
            const name = await saveAs(blob, doc.name, format);
            if (name) done(name);
          })}
        >
          <IconDownload size={18} />{canPickFile() ? t.saveAs : t.download}
        </button>
        {shareable && <button type="button" class="btn" onClick={() => void navigator.share({ files: [file] }).then(() => run.saved(), () => undefined)}><IconShare size={18} />{t.shareFile}</button>}
        <button
          type="button" class="btn"
          onClick={() => copyText(`![${alt.replace(/[[\]\\]/g, '\\$&')}](${encodeURIComponent(file.name).replace(/\(/g, '%28').replace(/\)/g, '%29')})`)}
        >
          <IconCopy size={18} />{t.copyMarkdown}
        </button>
      </div>
      {limit !== null && <details class="more"><summary>{t.attempts(run.attempts.value.length)}</summary><Attempts run={run} /></details>}
      <div class="dialog__actions"><button type="button" class="btn btn--quiet" onClick={onBack}>{t.again}</button></div>
    </div>
  );
}
