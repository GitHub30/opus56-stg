import { signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { app } from '../i18n/app.ts';
import { formatNumber } from '../i18n/index.ts';
import type { MediaFile } from '../media/source.ts';
import { Choice, NumberField, Slider, Swatches } from '../ui/controls.tsx';
import { clock } from '../ui/format.ts';
import {
  IconArrow, IconBlur, IconClose, IconCut, IconEnd, IconFill, IconFlip, IconFrame, IconHide, IconPlus, IconRange, IconRestore, IconSpeed, IconSplit,
  IconSpotlight, IconStart, IconTarget, IconText, IconTrash, IconTurn,
} from '../ui/icons.tsx';
import { toast } from '../ui/toast.tsx';
import {
  addOverlay, belongsTo, change, cutAll, cutTarget, editSegments, endGroup, keepOnly, removeChosen, speedUp, split, trimEnd, trimStart,
} from './actions.ts';
import { activity, follow, idle, idleMinimum, stillness, untouched } from './analysis.ts';
import type { Player } from './player.ts';
import {
  cropPixels, cropToRatio, flipProject, HIDE_KINDS, isHiding, MARK_KINDS, placeAt, RATIOS, turnedSize, turnProject, type HideKind, type MarkKind, type Overlay,
  type Ratio,
} from './project.ts';
import { chosen, chosenOverlay, cropRatio, edit, hideKind, keptCount, length, markKind, project, range, target } from './store.ts';
import { kept, restoreReason, setSpeed, sourceDuration, type CutReason } from './timeline.ts';

interface PanelProps {
  player: Player;
  media: MediaFile;
}

export function Section({ title, children }: { title?: string; children: ComponentChildren }) {
  return <section class="sec">{title && <h3>{title}</h3>}{children}</section>;
}

const seconds = (value: number) => `${formatNumber(value, { maximumFractionDigits: 1, minimumFractionDigits: 1 })} ${app.value.editor.sec}`;

function Selection() {
  const t = app.value.editor;
  const now = range.value;
  if (!now) return null;
  return (
    <p class="selection">
      <span><strong>{clock(now.start)} – {clock(now.end)}</strong> <span class="muted">{seconds(now.end - now.start)}</span></span>
      <button type="button" class="icon-btn icon-btn--small" aria-label={t.clearSelection} title={t.clearSelection} onClick={() => (range.value = null)}><IconClose size={16} /></button>
    </p>
  );
}

const REASONS: CutReason[] = ['app', 'idle', 'ai', 'manual'];

export function CutPanel({ player, media }: PanelProps) {
  const t = app.value.editor;
  const { segments } = project.value;
  const now = range.value;
  const pieces = keptCount.value;
  const cuts = REASONS.map((why) => {
    const list = segments.filter((s) => s.cut && (s.why ?? 'manual') === why);
    return { why, list, sum: list.reduce((sum, s) => sum + s.end - s.start, 0) };
  }).filter((c) => c.list.length > 0);
  const here = () => player.time.peek();
  return (
    <>
      <Section>
        <p class="result"><strong>{clock(length.value)}</strong> <span class="muted">{t.cut.of(clock(sourceDuration(segments)))}</span></p>
      </Section>
      <Section title={now ? t.cut.selected : t.cut.title}>
        {now ? (
          <>
            <Selection />
            <div class="stack">
              <button type="button" class="btn btn--primary" onClick={() => cutTarget(here())}><IconCut />{t.cut.remove}</button>
              <button type="button" class="btn" onClick={() => keepOnly(now)}><IconRange />{t.cut.keepOnly}</button>
            </div>
          </>
        ) : (
          <>
            <p class="fine">{t.cut.hint}</p>
            <div class="stack">
              <button type="button" class="btn" onClick={() => trimStart(here())}><IconStart />{t.cut.before}</button>
              <button type="button" class="btn" onClick={() => trimEnd(here(), media.duration)}><IconEnd />{t.cut.after}</button>
              <button type="button" class="btn" onClick={() => split(here())}><IconSplit />{t.split}</button>
              {pieces > 1 && <button type="button" class="btn" onClick={() => cutTarget(here())}><IconCut />{t.cut.removePiece}</button>}
            </div>
          </>
        )}
      </Section>
      {cuts.length > 0 && (
        <Section title={t.cut.cuts}>
          <ul class="cuts">
            {cuts.map(({ why, list, sum }) => (
              <li key={why}>
                <span><strong>{t.cut.why[why]}</strong><span class="muted">{t.cut.parts(list.length, seconds(sum))}</span></span>
                <button
                  type="button" class="btn btn--small"
                  onClick={() => editSegments((s) => (why === 'manual' ? list.reduce((all, c) => restoreReasonOf(all, c.start), s) : restoreReason(s, why)))}
                >
                  <IconRestore size={16} />{t.restore}
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}
const restoreReasonOf = (segments: Parameters<typeof restoreReason>[0], start: number) =>
  segments.some((s) => s.start === start && s.cut) ? restoreReason(segments, 'manual') : segments;

export function CropPanel({ media }: PanelProps) {
  const t = app.value.editor;
  const p = project.value;
  const turned = turnedSize(p, media.width, media.height);
  const box = cropPixels(p, media.width, media.height);
  const shape = ratioOf(cropRatio.value, turned);
  const set = (next: { x: number; y: number; width: number; height: number }) =>
    edit((q) => ({
      ...q,
      crop: {
        x: Math.min(next.x, turned.width - 1) / turned.width, y: Math.min(next.y, turned.height - 1) / turned.height,
        w: Math.min(next.width, turned.width - next.x) / turned.width, h: Math.min(next.height, turned.height - next.y) / turned.height,
      },
    }));
  const choose = (value: Ratio | 'free' | 'source') => {
    cropRatio.value = value;
    const wanted = ratioOf(value, turned);
    if (wanted === null) return;
    const centre = p.crop ? { x: p.crop.x + p.crop.w / 2, y: p.crop.y + p.crop.h / 2 } : undefined;
    edit((q) => ({ ...q, crop: value === 'source' ? null : cropToRatio(wanted, turned.width, turned.height, centre) }));
  };
  return (
    <>
      <Section>
        <Choice
          label={t.crop.ratio} value={cropRatio.value} onChange={choose}
          options={[{ value: 'free', label: t.crop.free }, { value: 'source', label: t.crop.source }, ...RATIOS.map((r) => ({ value: r, label: r }))]}
        />
      </Section>
      <Section title={t.crop.size}>
        <div class="numbers">
          <NumberField
            label={t.crop.width} value={box.width} min={16} max={turned.width} unit="px"
            onCommit={(width) => set({ ...box, x: Math.min(box.x, turned.width - width), width, height: shape ? Math.min(turned.height - box.y, Math.round(width / shape)) : box.height })}
          />
          <NumberField
            label={t.crop.height} value={box.height} min={16} max={turned.height} unit="px"
            onCommit={(height) => set({ ...box, y: Math.min(box.y, turned.height - height), height, width: shape ? Math.min(turned.width - box.x, Math.round(height * shape)) : box.width })}
          />
          <NumberField label={t.crop.left} value={box.x} min={0} max={turned.width - box.width} unit="px" onCommit={(x) => set({ ...box, x })} />
          <NumberField label={t.crop.top} value={box.y} min={0} max={turned.height - box.height} unit="px" onCommit={(y) => set({ ...box, y })} />
        </div>
      </Section>
      <Section title={t.crop.orientation}>
        <div class="pair">
          <button type="button" class="btn" onClick={() => edit(turnProject)}><IconTurn />{t.crop.turn}</button>
          <button type="button" class="btn" onClick={() => edit(flipProject)}><IconFlip />{t.crop.flip}</button>
        </div>
      </Section>
      {p.crop && (
        <Section>
          <button type="button" class="btn btn--quiet" onClick={() => { cropRatio.value = 'free'; edit((q) => ({ ...q, crop: null })); }}><IconRestore />{t.crop.reset}</button>
        </Section>
      )}
    </>
  );
}

export function ratioOf(value: Ratio | 'free' | 'source', turned: { width: number; height: number }): number | null {
  if (value === 'free') return null;
  if (value === 'source') return turned.width / turned.height;
  const [w, h] = value.split(':').map(Number);
  return w / h;
}

const KIND_ICONS: Record<Overlay['kind'], typeof IconHide> = {
  mosaic: IconHide, blur: IconBlur, fill: IconFill, text: IconText, arrow: IconArrow, frame: IconFrame, spotlight: IconSpotlight,
};

/** An area that is being followed right now. */
const following = signal<{ id: string; done: number; stop: () => void } | null>(null);

export async function followOverlay(overlay: Overlay, time: number): Promise<number | null> {
  following.peek()?.stop();
  const control = new AbortController();
  const at = Math.min(Math.max(time, overlay.start), Math.max(overlay.start, overlay.end - 0.01));
  const rect = placeAt(overlay, at);
  following.value = { id: overlay.id, done: 0, stop: () => control.abort() };
  const found = await follow(project.peek(), rect, at, overlay.start, overlay.end, (done) => {
    if (following.peek()?.id === overlay.id) following.value = { ...following.peek()!, done };
  }, control.signal);
  if (following.peek()?.id === overlay.id) following.value = null;
  if (control.signal.aborted) return null;
  if (!found) {
    toast(app.value.editor.follow.failed, { tone: 'error' });
    return null;
  }
  // The offsets are counted from where the area was when the search began.
  change(overlay.id, { x: rect.x, y: rect.y, path: found.path });
  return found.seen;
}

function TimeRange({ overlay, player, media }: PanelProps & { overlay: Overlay }) {
  const t = app.value.editor;
  const here = () => player.time.peek();
  const least = 1 / Math.max(1, media.frameRate);
  const whole = overlay.start <= 0 && overlay.end >= media.duration;
  return (
    <Section title={t.when.title}>
      <p>{whole ? t.when.whole : `${clock(overlay.start)} – ${clock(overlay.end)}`}</p>
      <div class="pair">
        <button type="button" class="btn btn--small" onClick={() => change(overlay.id, { start: here(), end: Math.max(overlay.end, here() + least) })}>{t.when.from}</button>
        <button type="button" class="btn btn--small" onClick={() => change(overlay.id, { end: Math.max(here(), least), start: Math.min(overlay.start, Math.max(0, here() - least)) })}>{t.when.until}</button>
      </div>
      {!whole && <button type="button" class="btn btn--small btn--quiet" onClick={() => change(overlay.id, { start: 0, end: media.duration })}>{t.when.all}</button>}
    </Section>
  );
}

function Follow({ overlay, player }: { overlay: Overlay; player: Player }) {
  const t = app.value.editor.follow;
  const now = following.value?.id === overlay.id ? following.value : null;
  if (now)
    return (
      <div class="stack" role="status">
        <p class="fine">{t.working(formatNumber(now.done, { style: 'percent' }))}</p>
        <progress value={now.done} />
        <button type="button" class="btn btn--small" onClick={now.stop}>{t.stop}</button>
      </div>
    );
  return (
    <div class="stack">
      <button
        type="button" class="btn"
        onClick={async () => {
          const seen = await followOverlay(overlay, player.time.peek());
          if (seen !== null) toast(seen > 0.995 ? t.done : t.partly(formatNumber(seen, { style: 'percent' })));
        }}
      >
        <IconTarget />{overlay.path ? t.again : t.start}
      </button>
      {overlay.path && <button type="button" class="btn btn--small btn--quiet" onClick={() => change(overlay.id, { path: undefined })}>{t.off}</button>}
    </div>
  );
}

/** Everything about the overlays of one tool: which kind, the settings of the selected one, and a list of all. */
function Overlays({ player, media, mode }: PanelProps & { mode: 'hide' | 'mark' }) {
  const t = app.value.editor;
  const found = chosenOverlay.value;
  const overlay = found && belongsTo(mode, found) ? found : null;
  const kinds: readonly Overlay['kind'][] = mode === 'hide' ? HIDE_KINDS : MARK_KINDS;
  const all = project.value.overlays.filter((o) => belongsTo(mode, o));
  const kind = overlay?.kind ?? (mode === 'hide' ? hideKind.value : markKind.value);
  const choose = (next: Overlay['kind']) => {
    if (isHiding(next)) hideKind.value = next as HideKind;
    else markKind.value = next as MarkKind;
    // An arrow and a text have little in common, so only things that hide change into one another.
    if (overlay && mode === 'hide') change(overlay.id, { kind: next });
    else chosen.value = null;
  };
  const add = () => {
    const crop = project.peek().crop ?? { x: 0, y: 0, w: 1, h: 1 };
    const [w, h] = mode === 'hide' ? [0.3, 0.16] : [0.36, 0.2];
    addOverlay(mode, { x: crop.x + (crop.w * (1 - w)) / 2, y: crop.y + (crop.h * (1 - h)) / 2, w: crop.w * w, h: crop.h * h }, player.time.peek(), media.duration);
  };
  return (
    <>
      <Section>
        <Choice
          label={t[mode].kind} value={kind} onChange={choose}
          options={kinds.map((k) => {
            const Icon = KIND_ICONS[k];
            return { value: k, label: <><Icon size={18} />{t.kinds[k]}</> };
          })}
        />
        {!overlay && (
          <>
            <p class="fine">{t[mode].hint}</p>
            <button type="button" class="btn" onClick={add}><IconPlus />{t.add}</button>
          </>
        )}
      </Section>
      {overlay && (
        <>
          <Section>
            {overlay.kind === 'text' && (
              <label class="field">
                <span>{t.mark.text}</span>
                <textarea rows={3} maxLength={300} value={overlay.text} onInput={(event) => change(overlay.id, { text: event.currentTarget.value }, 'text')} onBlur={endGroup} />
              </label>
            )}
            {overlay.kind !== 'mosaic' && overlay.kind !== 'blur' && overlay.kind !== 'spotlight' && (
              <Swatches label={t.color} names={t.colors} value={overlay.color} onChange={(color) => change(overlay.id, { color }, 'color')} />
            )}
            {overlay.kind !== 'fill' && (
              <Slider
                label={t.sizes[overlay.kind]} value={overlay.size} min={1} max={10}
                onInput={(size) => change(overlay.id, { size }, 'size')} onDone={endGroup}
              />
            )}
            <Follow overlay={overlay} player={player} />
          </Section>
          <TimeRange overlay={overlay} player={player} media={media} />
          <Section>
            <button type="button" class="btn btn--danger" onClick={removeChosen}><IconTrash />{t.remove}</button>
          </Section>
        </>
      )}
      {mode === 'hide' && (kind === 'mosaic' || kind === 'blur') && <p class="tip">{t.hide.tip}</p>}
      {all.length > 0 && (
        <Section title={t[mode].list}>
          <ul class="olist">
            {all.map((o) => {
              const Icon = KIND_ICONS[o.kind];
              return (
                <li key={o.id}>
                  <button
                    type="button" aria-pressed={o.id === overlay?.id}
                    onClick={() => {
                      chosen.value = o.id;
                      const time = player.time.peek();
                      if (time < o.start || time >= o.end) player.seek(o.start);
                    }}
                  >
                    <Icon size={18} />
                    <span>{o.text || (o.by === 'app' ? 'KurokoRec' : t.kinds[o.kind])}</span>
                    <span class="muted">{o.start <= 0 && o.end >= media.duration ? t.when.whole : `${clock(o.start)} – ${clock(o.end)}`}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </Section>
      )}
    </>
  );
}
export const HidePanel = (props: PanelProps) => <Overlays {...props} mode="hide" />;
export const MarkPanel = (props: PanelProps) => <Overlays {...props} mode="mark" />;

const SPEEDS = [0.5, 1, 1.5, 2, 4, 8];
const FAST = 8;

export function SpeedPanel({ player }: PanelProps) {
  const t = app.value.editor;
  const { segments } = project.value;
  const ranges = idle.value;
  const left = ranges ? untouched(segments, ranges) : 0;
  const applied = segments.some((s) => s.cut && s.why === 'idle');
  // Follows the playhead, but only as far as the part it is in.
  const part = target(player.time.value);
  const inside = segments.filter((s) => !s.cut && s.start < part.end - 1e-6 && s.end > part.start + 1e-6);
  const speed = inside.length > 0 && inside.every((s) => s.speed === inside[0].speed) ? inside[0].speed : null;
  return (
    <>
      <Section title={t.speed.idle}>
        {ranges === null
          ? <p class="fine" role="status">{activity.value ? t.speed.looking : t.speed.looking}</p>
          : <p>{left > 0.05 ? t.speed.found(ranges.length, seconds(left)) : applied ? t.speed.done : t.speed.none}</p>}
        <Choice
          label={t.speed.counts} value={stillness.value} onChange={(value) => (stillness.value = value)}
          options={[{ value: 'frozen', label: t.speed.frozen }, { value: 'pointer', label: t.speed.pointer }]}
        />
        <Slider
          label={t.speed.longer} value={idleMinimum.value} min={0.5} max={5} step={0.5} show={seconds(idleMinimum.value)}
          onInput={(value) => (idleMinimum.value = value)}
        />
        <div class="stack">
          <button type="button" class="btn btn--primary" disabled={left <= 0.05} onClick={() => cutAll(ranges!, 'idle')}><IconCut />{t.speed.cut}</button>
          <button type="button" class="btn" disabled={left <= 0.05} onClick={() => speedUp(ranges!, FAST)}><IconSpeed />{t.speed.fast(FAST)}</button>
          {applied && <button type="button" class="btn btn--small btn--quiet" onClick={() => editSegments((s) => restoreReason(s, 'idle'))}><IconRestore size={16} />{t.restore}</button>}
        </div>
      </Section>
      <Section title={t.speed.part}>
        {range.value ? <Selection /> : <p class="fine">{kept(segments).length > 1 ? t.speed.hintPiece : t.speed.hintAll}</p>}
        <Choice
          label={t.speed.part} hideLabel value={speed} onChange={(value) => editSegments((s) => setSpeed(s, part, value))}
          options={SPEEDS.map((value) => ({ value, label: `${formatNumber(value)}×` }))}
        />
        <p class="fine">{t.speed.sound}</p>
      </Section>
    </>
  );
}
