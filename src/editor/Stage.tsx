import type { TargetedKeyboardEvent, TargetedPointerEvent } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { app } from '../i18n/app.ts';
import type { MediaFile } from '../media/source.ts';
import { addOverlay, belongsTo, change, restore } from './actions.ts';
import type { Player } from './player.ts';
import { cropPixels, isShown, placeAt, turnedSize, type Overlay, type Rect } from './project.ts';
import { chosen, edit, endGroup, project, tool } from './store.ts';
import { segmentAt } from './timeline.ts';

type Handle = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se' | 'move' | 'from' | 'to';
const CORNERS: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const upright = ({ x, y, w, h }: Rect): Rect => ({ x: Math.min(x, x + w), y: Math.min(y, y + h), w: Math.abs(w), h: Math.abs(h) });

/** A rectangle after dragging one of its handles by (dx, dy). `ratio` is width / height in the same units as the rect. */
export function dragRect(rect: Rect, handle: Handle, dx: number, dy: number, ratio: number | null, least: { w: number; h: number }): Rect {
  let { x, y, w, h } = rect;
  if (handle === 'move') return { x: clamp(x + dx, 0, 1 - w), y: clamp(y + dy, 0, 1 - h), w, h };
  const west = handle.includes('w');
  const north = handle.includes('n');
  const right = x + w;
  const bottom = y + h;
  if (west) x = clamp(x + dx, 0, right - least.w);
  if (handle.includes('e')) w = clamp(w + dx, least.w, 1 - x);
  if (north) y = clamp(y + dy, 0, bottom - least.h);
  if (handle.includes('s')) h = clamp(h + dy, least.h, 1 - y);
  if (west) w = right - x;
  if (north) h = bottom - y;
  if (ratio === null) return { x, y, w, h };

  // Follow the side that was pulled, then shrink to what fits from the corner that stays put.
  const across = handle === 'e' || handle === 'w' || (handle.length === 2 && w / ratio >= h);
  if (across) h = w / ratio;
  else w = h * ratio;
  const anchorX = west ? right : handle === 'n' || handle === 's' ? null : x;
  const anchorY = north ? bottom : handle === 'e' || handle === 'w' ? null : y;
  const centreX = rect.x + rect.w / 2;
  const centreY = rect.y + rect.h / 2;
  const roomX = anchorX === null ? 2 * Math.min(centreX, 1 - centreX) : west ? right : 1 - x;
  const roomY = anchorY === null ? 2 * Math.min(centreY, 1 - centreY) : north ? bottom : 1 - y;
  const shrink = Math.min(1, roomX / w, roomY / h);
  w *= shrink;
  h *= shrink;
  return { w, h, x: anchorX === null ? centreX - w / 2 : west ? right - w : x, y: anchorY === null ? centreY - h / 2 : north ? bottom - h : y };
}

interface Drag {
  handle: Handle;
  /** Null while it is not clear yet whether this becomes a drag. */
  id: string | null;
  startX: number;
  startY: number;
  rect: Rect;
  moved: boolean;
  /** Just drawn, and the button is still down. */
  fresh?: boolean;
}

/** Smallest overlay, in CSS pixels on the stage. */
const LEAST = 12;

/** How far the handles of a box may reach into it. Enough has to be left in the middle to move even a flat one. */
const reach = ({ w, h }: Rect) => `;--in-x:${Math.min(20, w / 4)}px;--in-y:${Math.min(20, h / 4)}px`;

export function Stage({ player, media, ratio }: {
  player: Player;
  media: MediaFile;
  /** Width divided by height that the crop has to keep, in pixels. Null when it is free. */
  ratio: number | null;
}) {
  const outer = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [room, setRoom] = useState<{ width: number; height: number } | null>(null);
  const t = app.value.editor;

  useLayoutEffect(() => {
    const element = outer.current!;
    const measure = () => {
      const style = getComputedStyle(element);
      setRoom({
        width: element.clientWidth - Number.parseFloat(style.paddingLeft) * 2,
        height: element.clientHeight - Number.parseFloat(style.paddingTop) * 2,
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);

  const p = project.value;
  const crop = p.crop ?? { x: 0, y: 0, w: 1, h: 1 };
  const isWhole = crop.w > 0.9999 && crop.h > 0.9999;
  const active = tool.value;
  const cropping = active === 'crop';
  const turned = turnedSize(p, media.width, media.height);
  const view = cropping ? { x: 0, y: 0, ...turned } : cropPixels(p, media.width, media.height);
  const scale = room ? Math.max(0.01, Math.min(room.width / view.width, room.height / view.height, 2)) : 0;
  const width = Math.round(view.width * scale);
  const height = Math.round(view.height * scale);
  const density = Math.min(devicePixelRatio || 1, 1 / Math.max(scale, 1e-6));
  const pixels = { width: Math.max(1, Math.round(width * density)), height: Math.max(1, Math.round(height * density)) };

  const attach = useCallback((element: HTMLCanvasElement | null) => player.attach(element), [player]);
  // Changing the size of a canvas clears it.
  useLayoutEffect(() => player.paint(), [player, pixels.width, pixels.height]);

  const time = player.time.value;
  const segment = p.segments[segmentAt(p.segments, time)];
  const visible = p.overlays.filter((o) => belongsTo(active, o) && (isShown(o, time) || o.id === chosen.value));

  // Between fractions of the whole turned frame, in which everything is stored, and pixels on the stage.
  const toStage = (rect: Rect): Rect => ({
    x: (rect.x * turned.width - view.x) * scale, y: (rect.y * turned.height - view.y) * scale, w: rect.w * turned.width * scale, h: rect.h * turned.height * scale,
  });
  const perPixel = { x: 1 / (turned.width * scale), y: 1 / (turned.height * scale) };
  const place = (event: PointerEvent) => {
    const box = layer.current!.getBoundingClientRect();
    return {
      x: clamp((event.clientX - box.left) * perPixel.x + view.x / turned.width, 0, 1),
      y: clamp((event.clientY - box.top) * perPixel.y + view.y / turned.height, 0, 1),
    };
  };

  /** The size at which a short word fills the box that was drawn for it. */
  const textSize = (rect: Rect) => {
    const unit = Math.max(view.height, view.width * 0.45) / 100;
    const letters = Math.min((rect.h * turned.height) / 1.75, (rect.w * turned.width) / 4.8);
    return clamp(Math.round((letters / unit - 2.2) / 0.9), 1, 10);
  };

  const down = (event: TargetedPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    const element = event.target as HTMLElement;
    const handle = element.closest<HTMLElement>('[data-handle]')?.dataset.handle as Handle | undefined;
    const id = element.closest<HTMLElement>('[data-id]')?.dataset.id ?? null;
    if (active !== 'hide' && active !== 'mark' && !cropping) return void player.toggle();
    event.currentTarget.setPointerCapture(event.pointerId);
    player.pause();
    const at = place(event);
    if (cropping) {
      // The whole picture cannot be moved, so whoever drags across it wants to draw.
      const held = isWhole && handle === 'move' ? undefined : handle;
      drag.current = { handle: held ?? 'se', id: held ? 'crop' : null, startX: at.x, startY: at.y, rect: held ? crop : { ...at, w: 0, h: 0 }, moved: false };
      return;
    }
    const overlay = p.overlays.find((o) => o.id === id);
    if (overlay) {
      chosen.value = overlay.id;
      const { x, y, w, h } = overlay;
      drag.current = { handle: handle ?? 'move', id, startX: at.x, startY: at.y, rect: { x, y, w, h }, moved: false };
    } else drag.current = { handle: 'to', id: null, startX: at.x, startY: at.y, rect: { ...at, w: 0, h: 0 }, moved: false };
  };

  // Proportions are given in pixels, the rectangle in fractions of a frame that is rarely square.
  const shape = ratio === null ? null : (ratio * turned.height) / turned.width;

  const move = (event: TargetedPointerEvent<HTMLDivElement>) => {
    const now = drag.current;
    if (!now || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const at = place(event);
    const [dx, dy] = [at.x - now.startX, at.y - now.startY];
    if (!now.moved) {
      if (Math.hypot(dx / perPixel.x, dy / perPixel.y) < 5) return;
      now.moved = true;
    }
    const least = { w: LEAST * perPixel.x, h: LEAST * perPixel.y };
    if (cropping) {
      // A new one grows out of the point where it was begun, in whichever direction.
      const rect = now.id === null
        ? dragRect(now.rect, `${dy < 0 ? 'n' : 's'}${dx < 0 ? 'w' : 'e'}`, dx, dy, shape, { w: 0, h: 0 })
        : dragRect(now.rect, now.handle, dx, dy, shape, least);
      if (rect.w >= least.w && rect.h >= least.h) edit((q) => ({ ...q, crop: rect }), 'crop');
      return;
    }
    if (now.id === null) {
      const kind = active as 'hide' | 'mark';
      now.id = addOverlay(kind, { x: now.startX, y: now.startY, w: dx, h: dy }, time, media.duration);
      now.fresh = true;
    }
    const overlay = project.peek().overlays.find((o) => o.id === now.id);
    if (!overlay) return;
    if (now.handle === 'to' || now.handle === 'from') {
      const { x, y, w, h } = now.rect;
      const rect = now.handle === 'to' ? { x, y, w: w + dx, h: h + dy } : { x: x + dx, y: y + dy, w: w - dx, h: h - dy };
      const shown = overlay.kind === 'arrow' ? rect : upright(rect);
      const size = now.fresh && overlay.kind === 'text' ? { size: textSize(shown) } : {};
      change(overlay.id, overlay.kind === 'arrow' ? shown : { ...shown, w: Math.max(shown.w, least.w), h: Math.max(shown.h, least.h), ...size }, 'place');
    } else if (overlay.kind === 'arrow' || overlay.path) {
      const { x, y } = now.rect;
      if (now.handle === 'move') change(overlay.id, { x: x + dx, y: y + dy }, 'place');
      else change(overlay.id, dragRect(now.rect, now.handle, dx, dy, null, least), 'place');
    } else change(overlay.id, dragRect(now.rect, now.handle, dx, dy, null, least), 'place');
  };

  const up = (event: TargetedPointerEvent<HTMLDivElement>) => {
    const now = drag.current;
    drag.current = null;
    if (!now) return;
    if (!now.moved && now.id === null && !cropping) {
      if (chosen.peek()) chosen.value = null;
      else if (event.type === 'pointerup') {
        // A tap puts something of a sensible size there.
        const w = active === 'mark' ? 0.3 : 0.24;
        const h = active === 'mark' ? 0.16 : 0.12;
        addDefault(now.startX, now.startY, w * (view.width / turned.width), h * (view.height / turned.height));
      }
    }
    endGroup();
  };
  const addDefault = (x: number, y: number, w: number, h: number) => {
    const kind = active as 'hide' | 'mark';
    addOverlay(kind, { x: clamp(x - w / 2, 0, 1 - w), y: clamp(y - h / 2, 0, 1 - h), w, h }, time, media.duration);
  };

  /** Arrow keys move what has the focus, with Shift they resize it. */
  const nudge = (event: TargetedKeyboardEvent<HTMLElement>, rect: Rect, shape: number | null, apply: (rect: Rect) => void) => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!step) return;
    event.preventDefault();
    event.stopPropagation();
    const size = event.altKey ? 1 : 8;
    const [dx, dy] = [step[0] * size * perPixel.x, step[1] * size * perPixel.y];
    apply(dragRect(rect, !event.shiftKey ? 'move' : dx ? 'e' : 's', dx, dy, shape, { w: LEAST * perPixel.x, h: LEAST * perPixel.y }));
  };

  const px = (r: Rect) => `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px`;

  return (
    <div class={`stage stage--${active}`} ref={outer}>
      {room && (
        <div class="stage__fit" style={`width:${width}px;height:${height}px`}>
          <canvas ref={attach} width={pixels.width} height={pixels.height} role="img" aria-label={t.preview} />
          <div class="stage__layer" ref={layer} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
            {cropping && (
              <>
                <div class="crop__shade"><i style={px(toStage(crop))} /></div>
                <div class={`crop ${isWhole ? 'crop--whole' : ''}`} style={px(toStage(crop)) + reach(toStage(crop))} data-handle="move" data-id="crop" tabIndex={0} role="group" aria-label={t.crop.area}
                  onKeyDown={(event) => nudge(event, crop, shape, (rect) => edit((q) => ({ ...q, crop: rect }), 'crop-keys'))}
                >
                  <i /><i />
                  {CORNERS.map((c) => <span key={c} class={`handle handle--${c}`} data-handle={c} />)}
                </div>
              </>
            )}
            {!cropping && visible.map((overlay) => (
              <OverlayBox key={overlay.id} overlay={overlay} time={time} toStage={toStage} onKeyDown={(event) => {
                nudge(event, overlay, null, (rect) => change(overlay.id, rect, 'keys'));
              }} />
            ))}
          </div>
          {segment?.cut && !cropping && (
            <div class="stage__cut">
              <span>{t.cutHere}</span>
              <button type="button" class="btn btn--small" onClick={() => restore(segment)}>{t.restore}</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function OverlayBox({ overlay, time, toStage, onKeyDown }: {
  overlay: Overlay; time: number; toStage: (rect: Rect) => Rect; onKeyDown: (event: TargetedKeyboardEvent<HTMLElement>) => void;
}) {
  const on = chosen.value === overlay.id;
  const t = app.value.editor;
  const box = toStage(placeAt(overlay, time));
  const element = useRef<HTMLDivElement>(null);
  // A new one gets the focus, so it can be moved with the arrow keys and removed with Delete straight away.
  useEffect(() => {
    if (on) element.current?.focus({ preventScroll: true });
  }, [on]);
  const shared = {
    ref: element, 'data-id': overlay.id, tabIndex: 0, role: 'button', 'aria-pressed': on, 'aria-label': t.kinds[overlay.kind], onKeyDown,
    onFocus: () => void (chosen.value = overlay.id),
  } as const;
  if (overlay.kind === 'arrow') {
    const length = Math.hypot(box.w, box.h);
    const angle = Math.atan2(box.h, box.w);
    return (
      <div class={`obox obox--line ${on ? 'obox--on' : ''}`} style={`left:${box.x}px;top:${box.y}px;width:${length}px;transform:rotate(${angle}rad)${reach({ ...box, w: length, h: 80 })}`} {...shared}>
        {on && <><span class="handle handle--w" data-handle="from" /><span class="handle handle--e" data-handle="to" /></>}
      </div>
    );
  }
  return (
    <div class={`obox ${on ? 'obox--on' : ''}`} style={`left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px${reach(box)}`} {...shared}>
      {on && CORNERS.map((c) => <span key={c} class={`handle handle--${c}`} data-handle={c} />)}
    </div>
  );
}
