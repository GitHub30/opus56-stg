import type { Frame } from '../media/source.ts';
import { cropPixels, overlaysOn, placeAt, turnedSize, type Overlay, type Project, type Rect } from './project.ts';

export type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Safari on phones draws nothing at all on canvases with more pixels than this. */
const MOST_PIXELS = 2 ** 24;

/** Scratch surfaces, by what they are for and where they are. One of each per thread is enough, since drawing never overlaps. */
const pads = new Map<string, OffscreenCanvasRenderingContext2D>();
function scratchPad(use: 'cover' | 'picture' | 'half', context: Context2D, width: number, height: number): OffscreenCanvasRenderingContext2D {
  // Pictures take long from the graphics card to the processor and back, so this has to be where the canvas is.
  const { willReadFrequently = false } = (context as CanvasRenderingContext2D).getContextAttributes?.() ?? {};
  const key = `${use} ${willReadFrequently}`;
  let pad = pads.get(key);
  if (!pad) pads.set(key, (pad = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently, alpha: false })!));
  const { canvas } = pad;
  if (canvas.width < width || canvas.height < height) {
    // What was needed before is likely to be needed again.
    const [w, h] = [Math.max(canvas.width, width), Math.max(canvas.height, height)];
    [canvas.width, canvas.height] = w * h > MOST_PIXELS ? [width, height] : [w, h];
  }
  return pad;
}

/**
 * Shrinks a region of `context` to `columns` × `rows`, averaging properly on the way: each step at most halves, because
 * browsers sample only the nearest pixels when they shrink a lot at once, and a mosaic made of samples leaks detail.
 */
function shrink(context: Context2D, x: number, y: number, w: number, h: number, columns: number, rows: number) {
  let width = Math.max(columns, Math.ceil(w / 2));
  let height = Math.max(rows, Math.ceil(h / 2));
  const pad = scratchPad('cover', context, width, height);
  pad.globalCompositeOperation = 'copy';
  pad.imageSmoothingEnabled = true;
  pad.imageSmoothingQuality = 'medium';
  pad.drawImage(context.canvas, x, y, w, h, 0, 0, width, height);
  while (width > columns || height > rows) {
    const nextWidth = Math.max(columns, Math.ceil(width / 2));
    const nextHeight = Math.max(rows, Math.ceil(height / 2));
    pad.drawImage(pad.canvas, 0, 0, width, height, 0, 0, nextWidth, nextHeight);
    width = nextWidth;
    height = nextHeight;
  }
  return pad.canvas;
}

/** Blocks across the shorter side of a hidden area get fewer as `size` grows. */
const blockSize = (size: number, scale: number) => Math.max(4, (6 + size * 4) * scale);

function drawHidden(context: Context2D, overlay: Overlay, box: Box, scale: number) {
  // Whole pixels, grown outwards: a half-covered edge would show what is under it.
  const { width, height } = context.canvas;
  const x = Math.max(0, Math.floor(box.x));
  const y = Math.max(0, Math.floor(box.y));
  const w = Math.min(width, Math.ceil(box.x + box.w)) - x;
  const h = Math.min(height, Math.ceil(box.y + box.h)) - y;
  if (w <= 0 || h <= 0) return;
  if (overlay.kind === 'fill') {
    context.fillStyle = overlay.color;
    context.fillRect(x, y, w, h);
    return;
  }
  const block = blockSize(overlay.size, scale);
  const columns = Math.max(1, Math.round(w / block));
  const rows = Math.max(1, Math.round(h / block));
  const small = shrink(context, x, y, w, h, columns, rows);
  context.save();
  context.beginPath();
  context.rect(x, y, w, h);
  context.clip();
  context.imageSmoothingEnabled = overlay.kind === 'blur';
  context.imageSmoothingQuality = 'high';
  if (overlay.kind === 'mosaic') context.drawImage(small, 0, 0, columns, rows, x, y, w, h);
  else {
    // Stretching past the edges by half a block keeps the border as soft as the middle.
    const px = w / columns / 2;
    const py = h / rows / 2;
    context.drawImage(small, 0, 0, columns, rows, x - px, y - py, w + px * 2, h + py * 2);
  }
  context.restore();
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const FONT = 'system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Yu Gothic UI", "Noto Sans CJK JP", "Noto Sans", sans-serif';

/** Breaks text into lines that fit. Languages written without spaces may break between any two characters. */
export function wrapText(text: string, width: number, measure: (text: string) => number, language: string): string[] {
  const segmenter = new Intl.Segmenter(language, { granularity: 'word' });
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const { segment } of segmenter.segment(paragraph)) {
      const longer = line + segment;
      if (line === '' || measure(longer.trimEnd()) <= width) {
        line = longer;
        continue;
      }
      // Punctuation never starts a line.
      if (/^[\p{P}\s]+$/u.test(segment)) line = longer;
      else {
        lines.push(line.trimEnd());
        line = segment;
      }
    }
    // A single word that is wider than the box is broken by characters.
    lines.push(line.trimEnd());
  }
  return lines.flatMap((line) => {
    if (measure(line) <= width) return [line];
    const parts: string[] = [];
    let part = '';
    for (const { segment } of new Intl.Segmenter(language).segment(line)) {
      if (part !== '' && measure(part + segment) > width) {
        parts.push(part);
        part = '';
      }
      part += segment;
    }
    return [...parts, part];
  });
}

/** Black or white, whichever reads better on the colour. */
export function readableOn(color: string): string {
  const value = Number.parseInt(color.slice(1), 16);
  const [r, g, b] = [value >> 16, (value >> 8) & 255, value & 255].map((c) => (c / 255) ** 2.2);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.32 ? '#141414' : '#ffffff';
}

function drawText(context: Context2D, overlay: Overlay, box: Box, unit: number) {
  if (!overlay.text?.trim()) return;
  const size = (2.2 + overlay.size * 0.9) * unit;
  const padding = size * 0.4;
  context.font = `650 ${size}px ${FONT}`;
  context.textBaseline = 'alphabetic';
  const lines = wrapText(overlay.text.trim(), Math.max(size, box.w - padding * 2), (t) => context.measureText(t).width, 'und');
  const leading = size * 1.35;
  const width = Math.max(...lines.map((line) => context.measureText(line).width)) + padding * 2;
  const height = lines.length * leading + padding;
  const x = box.x + (box.w - width) / 2;
  const y = box.y + (box.h - height) / 2;
  context.fillStyle = overlay.color;
  context.beginPath();
  context.roundRect(x, y, width, height, size * 0.3);
  context.fill();
  context.fillStyle = readableOn(overlay.color);
  context.textAlign = 'center';
  lines.forEach((line, i) => context.fillText(line, x + width / 2, y + padding / 2 + leading * i + size * 1.02));
}

function drawArrow(context: Context2D, overlay: Overlay, box: Box, unit: number) {
  const width = (0.25 + overlay.size * 0.13) * unit;
  const [x2, y2] = [box.x + box.w, box.y + box.h];
  const length = Math.hypot(box.w, box.h);
  if (length < 1) return;
  const angle = Math.atan2(box.h, box.w);
  const head = Math.min(width * 4.2, length * 0.6);
  context.lineCap = context.lineJoin = 'round';
  const shape = () => {
    context.beginPath();
    context.moveTo(box.x, box.y);
    context.lineTo(x2 - Math.cos(angle) * head * 0.7, y2 - Math.sin(angle) * head * 0.7);
    context.stroke();
    context.beginPath();
    context.moveTo(x2, y2);
    for (const side of [-0.45, 0.45]) context.lineTo(x2 - Math.cos(angle + side) * head, y2 - Math.sin(angle + side) * head);
    context.closePath();
    context.fill();
    context.stroke();
  };
  // A light edge keeps it visible on any background.
  context.strokeStyle = context.fillStyle = 'rgb(255 255 255 / 85%)';
  context.lineWidth = width * 1.9;
  shape();
  context.strokeStyle = context.fillStyle = overlay.color;
  context.lineWidth = width;
  shape();
}

function drawFrame(context: Context2D, overlay: Overlay, box: Box, unit: number) {
  const width = (0.2 + overlay.size * 0.1) * unit;
  const radius = Math.min(1.2 * unit, Math.abs(box.w) / 3, Math.abs(box.h) / 3);
  for (const [color, line] of [['rgb(255 255 255 / 85%)', width * 1.8], [overlay.color, width]] as const) {
    context.strokeStyle = color;
    context.lineWidth = line;
    context.beginPath();
    context.roundRect(box.x, box.y, box.w, box.h, radius);
    context.stroke();
  }
}

function drawSpotlight(context: Context2D, overlay: Overlay, box: Box, unit: number) {
  const { width, height } = context.canvas;
  context.fillStyle = `rgb(0 0 0 / ${25 + overlay.size * 5.5}%)`;
  context.beginPath();
  context.rect(0, 0, width, height);
  context.roundRect(box.x, box.y, box.w, box.h, Math.min(1.5 * unit, box.w / 3, box.h / 3));
  context.fill('evenodd');
}

/** Smaller than this, a picture that is drawn at once lacks thin lines, and letters are thick here and thin there. */
const PLAIN = 0.75;

/** Draws one finished picture: turned, cropped, scaled to the canvas, with everything that covers it at that moment. */
export function renderFrame(
  context: Context2D, frame: Frame, project: Project, source: { width: number; height: number; frameRate: number },
  /** `quick` is for pictures nobody looks at for long. */
  options: { cropped?: boolean; time?: number; quick?: boolean } = {},
): void {
  const { cropped = true, time = frame.time, quick = false } = options;
  const { width, height } = context.canvas;
  const turned = turnedSize(project, source.width, source.height);
  const view = cropped ? cropPixels(project, source.width, source.height) : { x: 0, y: 0, ...turned };
  const sx = width / view.width;
  const sy = height / view.height;

  // Browsers leave out pixels of a video frame that they draw smaller. When something is halved, they take the average of
  // all pixels, so the frame is drawn about as large as it is, at two or four times the size of the result, and then halved.
  let times = 1;
  if (!quick) while (sx * times < PLAIN && width * height * (times * 2) ** 2 <= MOST_PIXELS) times *= 2;
  let use: 'picture' | 'half' = 'picture';
  let picture: Context2D = times > 1 ? scratchPad(use, context, width * times, height * times) : context;
  picture.save();
  picture.imageSmoothingEnabled = true;
  picture.imageSmoothingQuality = 'high';
  picture.setTransform(sx * times, 0, 0, sy * times, -view.x * sx * times, -view.y * sy * times);
  if (project.flip) picture.transform(-1, 0, 0, 1, turned.width, 0);
  if (project.turns === 1) picture.transform(0, 1, -1, 0, source.height, 0);
  if (project.turns === 2) picture.transform(-1, 0, 0, -1, source.width, source.height);
  if (project.turns === 3) picture.transform(0, -1, 1, 0, 0, source.width);
  frame.draw(picture, source.width, source.height);
  picture.restore();
  for (; times > 1; times /= 2) {
    const [w, h] = [(width * times) / 2, (height * times) / 2];
    use = use === 'half' ? 'picture' : 'half';
    const smaller: Context2D = times > 2 ? scratchPad(use, context, w, h) : context;
    smaller.imageSmoothingEnabled = true;
    smaller.drawImage(picture.canvas, 0, 0, w * 2, h * 2, 0, 0, w, h);
    picture = smaller;
  }

  // One unit is a hundredth of the finished picture's height, but not so small on wide ones that text cannot be read.
  const result = cropPixels(project, source.width, source.height);
  const unit = (Math.max(result.height, result.width * 0.45) / 100) * sx;
  const detail = sx * (Math.min(turned.width, turned.height) / 1080);
  for (const overlay of overlaysOn(project, frame.time, time, source.frameRate)) {
    // A followed area is known for each frame, not for the moments in between, at which exports may ask for it.
    const place = placeAt(overlay, overlay.path ? frame.time : time);
    const box = toCanvas(place, turned, view, sx, sy);
    context.save();
    if (overlay.kind === 'mosaic' || overlay.kind === 'blur' || overlay.kind === 'fill') drawHidden(context, overlay, box, detail);
    else if (overlay.kind === 'text') drawText(context, overlay, box, unit);
    else if (overlay.kind === 'arrow') drawArrow(context, overlay, box, unit);
    else if (overlay.kind === 'frame') drawFrame(context, overlay, box, unit);
    else drawSpotlight(context, overlay, box, unit);
    context.restore();
  }
}

function toCanvas(rect: Rect, turned: { width: number; height: number }, view: { x: number; y: number }, sx: number, sy: number): Box {
  return { x: (rect.x * turned.width - view.x) * sx, y: (rect.y * turned.height - view.y) * sy, w: rect.w * turned.width * sx, h: rect.h * turned.height * sy };
}
