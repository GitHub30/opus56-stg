import { signal, useComputed, useSignalEffect } from '@preact/signals';
import type { TargetedKeyboardEvent, TargetedPointerEvent, TargetedWheelEvent } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { app } from '../i18n/app.ts';
import type { MediaFile } from '../media/source.ts';
import { clock } from '../ui/format.ts';
import { IconArrow, IconFrame, IconHide, IconSpotlight, IconText } from '../ui/icons.tsx';
import { belongsTo, change, kindsOf, markRange } from './actions.ts';
import { activity, idle, thumbs } from './analysis.ts';
import type { Player } from './player.ts';
import type { Overlay } from './project.ts';
import { chosen, edit, endGroup, project, range, tool } from './store.ts';
import { edges, moveEdge, outputDuration, type Edge, type Segments } from './timeline.ts';

/** 1 shows the whole clip. */
export const zoom = signal(1);

/** Room at both ends, so handles there can still be grabbed. */
const PAD = 16;
const STRIP = 56;
const TICK_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
const TICK_ROOM = 60;
const SNAP = 8;
/** Width of one frame at the highest zoom. */
const FRAME_ROOM = 14;
const LANE = 26;

type Drag =
  | { kind: 'scrub' }
  | { kind: 'select'; from: number; x: number; moved: boolean }
  | { kind: 'range'; side: 'start' | 'end'; from: number }
  | { kind: 'edge'; edge: Edge; base: Segments }
  | { kind: 'bar'; id: string; part: 'start' | 'end' | 'move'; from: number; start: number; end: number };

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export const maxZoom = (media: MediaFile, width: number) => Math.max(1, (media.duration * Math.min(60, media.frameRate) * FRAME_ROOM) / Math.max(1, width));

const ICONS: Record<Overlay['kind'], typeof IconHide> = {
  mosaic: IconHide, blur: IconHide, fill: IconHide, text: IconText, arrow: IconArrow, frame: IconFrame, spotlight: IconSpotlight,
};

/** Puts bars that overlap in time below one another. */
export function lanesFor(overlays: readonly Pick<Overlay, 'start' | 'end'>[]): number[] {
  const ends: number[] = [];
  return overlays.map(({ start, end }) => {
    let lane = ends.findIndex((until) => until <= start + 1e-6);
    if (lane < 0) lane = ends.length;
    ends[lane] = end;
    return lane;
  });
}

export function Timeline({ player, media }: { player: Player; media: MediaFile }) {
  const scroller = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const film = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | null>(null);
  /** What a drag sticks to. Collected when it begins: the playhead and the ends of parts come along with what is dragged. */
  const magnets = useRef<number[]>([]);
  const pointers = useRef(new Map<number, number>());
  /** What has to stay under the finger or pointer while the zoom changes. */
  const anchor = useRef<{ time: number; x: number } | null>(null);
  const pinch = useRef<{ distance: number; zoom: number } | null>(null);
  const [width, setWidth] = useState(0);
  const [scroll, setScroll] = useState(0);
  const t = app.value.editor;
  const { duration } = media;
  const { segments, overlays } = project.value;
  const active = tool.value;
  const level = clamp(zoom.value, 1, maxZoom(media, width));
  const trackWidth = Math.max(1, width * level - PAD * 2);
  const perSecond = trackWidth / duration;

  useLayoutEffect(() => {
    const element = scroller.current!;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!anchor.current) return;
    const { time, x } = anchor.current;
    anchor.current = null;
    scroller.current!.scrollLeft = PAD + time * perSecond - x;
  }, [level, width]);

  useEffect(() => {
    const canvas = film.current!;
    const density = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(width * density));
    canvas.height = STRIP * density;
    const list = thumbs.value;
    if (!list.length || !width) return;
    const context = canvas.getContext('2d')!;
    context.scale(density, density);
    context.imageSmoothingQuality = 'high';
    context.beginPath();
    context.rect(PAD - scroll, 0, trackWidth, STRIP);
    context.clip();
    const cell = Math.max(8, (STRIP * media.width) / media.height);
    let at = 0;
    for (let i = Math.max(0, Math.floor((scroll - PAD) / cell)); i * cell < trackWidth; i++) {
      const left = PAD + i * cell - scroll;
      if (left > width) break;
      const time = ((i + 0.5) * cell) / perSecond;
      while (at + 1 < list.length && list[at + 1].time <= time) at++;
      context.drawImage(list[at].image, left, 0, cell, STRIP);
    }
  }, [thumbs.value, width, scroll, trackWidth]);

  // Keep the playhead in view while it moves on its own.
  useSignalEffect(() => {
    const x = PAD + player.time.value * perSecond;
    const element = scroller.current;
    if (!element || drag.current || pinch.current || element.scrollWidth <= element.clientWidth) return;
    const { scrollLeft, clientWidth } = element;
    if (x < scrollLeft + 8 || x > scrollLeft + clientWidth - 8) element.scrollLeft = x - clientWidth * (player.playing.peek() ? 0.12 : 0.5);
  });

  const head = useComputed(() => `left:${(player.time.value / duration) * 100}%`);
  const headText = useComputed(() => clock(player.time.value));
  const headValue = useComputed(() => player.time.value.toFixed(1));

  const ticks = useMemo(() => {
    const step = TICK_STEPS.find((s) => s * perSecond >= TICK_ROOM) ?? TICK_STEPS.at(-1)!;
    const from = Math.max(0, Math.floor((scroll - PAD) / perSecond / step));
    const to = Math.min(Math.floor(duration / step + 1e-6), Math.ceil((scroll + width) / perSecond / step));
    return { step, times: Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => (from + i) * step) };
  }, [perSecond, scroll, width, duration]);

  const timeAt = (clientX: number) => {
    const box = track.current!.getBoundingClientRect();
    return clamp(((clientX - box.left) / box.width) * duration, 0, duration);
  };
  const snap = (time: number, own: readonly number[] = []) => {
    let best = time;
    let nearest = SNAP / perSecond;
    for (const s of magnets.current) {
      const distance = Math.abs(s - time);
      if (distance < nearest && !own.some((o) => Math.abs(o - s) < 1e-6)) {
        nearest = distance;
        best = s;
      }
    }
    return best;
  };

  const zoomTo = (next: number, x: number) => {
    const limited = clamp(next, 1, maxZoom(media, width));
    if (limited === level) return;
    anchor.current = { time: clamp((scroller.current!.scrollLeft + x - PAD) / perSecond, 0, duration), x };
    zoom.value = limited;
  };
  const spread = () => {
    const [a, b] = [...pointers.current.values()];
    return { distance: Math.max(20, Math.abs(a - b)), centre: (a + b) / 2 };
  };

  const down = (event: TargetedPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    pointers.current.set(event.pointerId, event.clientX);
    event.currentTarget.setPointerCapture(event.pointerId);
    if (pointers.current.size === 2) {
      // A second finger turns whatever the first one began into a pinch.
      drag.current = null;
      pinch.current = { distance: spread().distance, zoom: level };
      return;
    }
    if (pointers.current.size > 2) return;
    const element = event.target as HTMLElement;
    const { edge, range: side, bar, part, ruler } = element.closest<HTMLElement>('[data-edge],[data-range],[data-bar],[data-ruler]')?.dataset ?? {};
    const time = timeAt(event.clientX);
    magnets.current = [0, duration, player.time.peek(), ...segments.map((s) => s.start)];
    if (edge !== undefined) {
      const found = edges(segments)[Number(edge)];
      drag.current = { kind: 'edge', edge: found, base: segments };
      player.seek(found.at);
    } else if (side === 'start' || side === 'end') drag.current = { kind: 'range', side, from: range.peek()![side] };
    else if (bar) {
      const overlay = overlays.find((o) => o.id === bar)!;
      chosen.value = bar;
      const grabbed = (element.closest<HTMLElement>('[data-part]')?.dataset.part ?? part ?? 'move') as 'start' | 'end' | 'move';
      drag.current = { kind: 'bar', id: bar, part: grabbed, from: time, start: overlay.start, end: overlay.end };
    } else if (ruler !== undefined || element.closest('.tl__head')) {
      drag.current = { kind: 'scrub' };
      player.seek(time);
    } else drag.current = { kind: 'select', from: time, x: event.clientX, moved: false };
  };

  const move = (event: TargetedPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId)) return;
    const before = pointers.current.size === 2 ? spread().centre : 0;
    pointers.current.set(event.pointerId, event.clientX);
    if (pinch.current && pointers.current.size === 2) {
      const { distance, centre } = spread();
      const left = scroller.current!.getBoundingClientRect().left;
      scroller.current!.scrollLeft -= centre - before;
      zoomTo((pinch.current.zoom * distance) / pinch.current.distance, centre - left);
      return;
    }
    const now = drag.current;
    if (!now) return;
    const time = timeAt(event.clientX);
    if (now.kind === 'scrub') player.seek(time);
    else if (now.kind === 'select') {
      if (!now.moved && Math.abs(event.clientX - now.x) < 5) return;
      now.moved = true;
      const [a, b] = [snap(now.from), snap(time)];
      range.value = a === b ? null : { start: Math.min(a, b), end: Math.max(a, b) };
      player.seek(time);
    } else if (now.kind === 'range') {
      const at = snap(time, [now.from]);
      markRange(now.side, at, duration);
      player.seek(at);
    } else if (now.kind === 'edge') {
      const at = snap(time, [now.edge.at]);
      const next = moveEdge(now.base, now.edge, at);
      if (outputDuration(next) >= 0.05) edit((p) => ({ ...p, segments: next }), 'edge');
      player.seek(at);
    } else {
      const shift = time - now.from;
      const least = 1 / media.frameRate;
      let { start, end } = now;
      if (now.part === 'start') start = clamp(snap(start + shift), 0, end - least);
      else if (now.part === 'end') end = clamp(snap(end + shift), start + least, duration);
      else {
        const length = end - start;
        start = clamp(snap(start + shift), 0, duration - length);
        end = start + length;
      }
      if (start !== now.start || end !== now.end) change(now.id, { start, end }, 'time');
    }
  };

  const up = (event: TargetedPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(event.pointerId)) return;
    if (pointers.current.size < 2) pinch.current = null;
    const now = drag.current;
    drag.current = null;
    endGroup();
    if (now?.kind === 'select' && !now.moved && event.type === 'pointerup') {
      range.value = null;
      player.seek(now.from);
    }
  };

  const wheel = (event: TargetedWheelEvent<HTMLDivElement>) => {
    const element = scroller.current!;
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      zoomTo(level * Math.exp(-event.deltaY * 0.004), event.clientX - element.getBoundingClientRect().left);
    } else if (element.scrollWidth > element.clientWidth && Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
      event.preventDefault();
      element.scrollLeft += event.deltaY;
    }
  };

  /** Handles can be moved with the arrow keys, a frame or a second at a time. */
  const nudge = (event: TargetedKeyboardEvent<HTMLElement>, at: number, apply: (to: number) => void) => {
    const direction = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!direction) return;
    event.preventDefault();
    event.stopPropagation();
    apply(clamp(at + direction * (event.shiftKey ? 1 : 1 / media.frameRate), 0, duration));
  };

  const percent = (time: number) => `${(time / duration) * 100}%`;
  const span = (start: number, end: number) => `left:${percent(start)};width:${percent(end - start)}`;
  const selection = range.value;
  const bars = overlays.filter((o) => belongsTo(active, o)).sort((a, b) => a.start - b.start);
  const lanes = lanesFor(bars);
  // One lane is there from the start, so that the picture does not jump when the first bar appears.
  const laneCount = Math.max(kindsOf(active).length ? 1 : 0, ...lanes.map((l) => l + 1));
  const curve = active === 'speed' ? activity.value : null;

  return (
    <div class="tl">
      <div
        class="tl__scroll" ref={scroller} onScroll={(event) => setScroll(event.currentTarget.scrollLeft)} onWheel={wheel}
        role="group" aria-label={t.timeline}
      >
        <div
          class="tl__inner" style={`width:${level * 100}%;--lanes:${laneCount}`}
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        >
          <canvas class="tl__film" ref={film} style={`width:${width}px`} aria-hidden="true" />
          <div class="tl__track" ref={track}>
            <div class="tl__ruler" data-ruler="" aria-hidden="true">
              {ticks.times.map((time) => (
                // The last one has no room for its label.
                <span key={time} style={`left:${percent(time)}`}>{(duration - time) * perSecond > 40 && clock(time, ticks.step < 1 ? 1 : 0)}</span>
              ))}
            </div>
            {curve && <Activity values={curve.values} rate={curve.rate} duration={duration} />}
            {active === 'speed' && idle.value?.map((r) => <i key={r.start} class="tl__idle" style={span(r.start, r.end)} />)}
            {segments.map((s, i) => (
              s.cut
                ? <i key={`c${s.start}`} class={`tl__cut tl__cut--${s.why}`} style={span(s.start, s.end)} title={t.cut.why[s.why ?? 'manual']} />
                : (
                  <i key={`k${s.start}`} class={`tl__keep ${i > 0 && !segments[i - 1].cut ? 'tl__keep--split' : ''}`} style={span(s.start, s.end)}>
                    {s.speed !== 1 && <b>{s.speed}×</b>}
                  </i>
                )
            ))}
            {selection && (
              <div class="tl__range" style={span(selection.start, selection.end)}>
                {(['start', 'end'] as const).map((side) => (
                  <span
                    key={side} class={`tl__grip tl__grip--${side}`} data-range={side} tabIndex={0} role="slider" aria-label={side === 'start' ? t.rangeStart : t.rangeEnd}
                    aria-valuemin={0} aria-valuemax={duration} aria-valuenow={selection[side]} aria-valuetext={clock(selection[side], 2)}
                    onKeyDown={(event) => nudge(event, selection[side], (to) => { markRange(side, to, duration); player.seek(to); })}
                  />
                ))}
              </div>
            )}
            {edges(segments).map((edge, i) => (
              <span
                key={`${i}${edge.cutSide}`} class={`tl__edge tl__edge--${edge.cutSide}`} style={`left:${percent(edge.at)}`} data-edge={i} tabIndex={0} role="slider"
                aria-label={edge.cutSide === 'before' ? t.keepFrom : t.keepUntil} aria-valuemin={0} aria-valuemax={duration} aria-valuenow={edge.at} aria-valuetext={clock(edge.at, 2)}
                onKeyDown={(event) => nudge(event, edge.at, (to) => {
                  const next = moveEdge(segments, edge, to);
                  if (outputDuration(next) >= 0.05) edit((p) => ({ ...p, segments: next }), 'edge-keys');
                  player.seek(to);
                })}
              />
            ))}
            {bars.map((overlay, i) => {
              const Icon = ICONS[overlay.kind];
              return (
                <div
                  key={overlay.id} class={`tl__bar ${chosen.value === overlay.id ? 'tl__bar--on' : ''}`} data-bar={overlay.id}
                  style={`${span(overlay.start, overlay.end)};--lane:${lanes[i]};--lane-height:${LANE}px`}
                >
                  <span class="tl__barend" data-part="start" />
                  <Icon size={14} /><em>{overlay.text || t.kinds[overlay.kind]}</em>
                  <span class="tl__barend tl__barend--right" data-part="end" />
                </div>
              );
            })}
            <div
              class="tl__head" style={head} tabIndex={0} role="slider" aria-label={t.playhead} aria-valuemin={0} aria-valuemax={duration}
              aria-valuenow={headValue as unknown as number} aria-valuetext={headText}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

/** How much moves when, as a curve along the timeline. */
function Activity({ values, rate, duration }: { values: Float32Array; rate: number; duration: number }) {
  const path = useMemo(() => {
    // One peak for every stretch: a clip of an hour has more samples than the screen has pixels.
    const bucket = Math.max(1, Math.ceil(values.length / 800));
    const points: string[] = [];
    for (let i = 0; i < values.length; i += bucket) {
      let most = 0;
      for (let j = i; j < Math.min(values.length, i + bucket); j++) most = Math.max(most, values[j]);
      points.push(`${((i / rate / duration) * 1000).toFixed(1)} ${(100 - Math.min(1, Math.sqrt(most / 90)) * 92).toFixed(1)}`);
    }
    const end = Math.min(1000, (values.length / rate / duration) * 1000).toFixed(1);
    return `M0 100L${points.join('L')}L${end} 100Z`;
  }, [values, rate, duration]);
  return <svg class="tl__activity" viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true"><path d={path} /></svg>;
}
