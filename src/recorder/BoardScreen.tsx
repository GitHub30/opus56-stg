import type { TargetedPointerEvent } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { app } from '../i18n/app.ts';
import { IconClose, IconRecord, IconUndo } from '../ui/icons.tsx';
import { MicrophoneSwitch } from '../ui/MicrophoneSwitch.tsx';
import { RecordingControls } from './RecorderScreen.tsx';
import type { Session } from './session.ts';

interface Stroke {
  /** Place in the list of colours, so that it stays readable when the paper changes. Null for the eraser. */
  ink: number | null;
  points: { x: number; y: number; width: number }[];
}

const PAPERS = { white: '#ffffff', black: '#15191a' } as const;
type Paper = keyof typeof PAPERS;
const INKS: Record<Paper, string[]> = { white: ['#141414', '#d9480f', '#007a55', '#1864ab'], black: ['#ffffff', '#ff8a5c', '#5fd3ad', '#74c0fc'] };
const WIDTHS = [4, 9, 20];
/** Recording goes on for this long after the pen is lifted, so letters and words stay in one flow. */
const LINGER = 600;

function drawStroke(context: CanvasRenderingContext2D, { ink, points }: Stroke, paper: Paper, from = 1) {
  context.strokeStyle = context.fillStyle = ink === null ? PAPERS[paper] : INKS[paper][ink];
  context.lineCap = context.lineJoin = 'round';
  if (points.length === 1) {
    context.beginPath();
    context.arc(points[0].x, points[0].y, points[0].width / 2, 0, Math.PI * 2);
    context.fill();
  }
  for (let i = Math.max(1, from); i < points.length; i++) {
    const [a, b, c] = [points[Math.max(0, i - 2)], points[i - 1], points[i]];
    context.beginPath();
    context.lineWidth = b.width;
    context.moveTo((a.x + b.x) / 2, (a.y + b.y) / 2);
    context.quadraticCurveTo(b.x, b.y, (b.x + c.x) / 2, (b.y + c.y) / 2);
    context.stroke();
  }
}

export function BoardScreen({ session, onCancel }: { session: Session; onCancel: () => void }) {
  const t = app.value.board;
  const phase = session.phase.value;
  const canvas = useRef<HTMLCanvasElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const strokes = useRef<Stroke[]>([]);
  const lifted = useRef(0);
  const [paper, setPaper] = useState<Paper>('white');
  /** The paper as it is now, for whoever has been waiting for something. */
  const look = useRef(paper);
  look.current = paper;
  const [ink, setInk] = useState(0);
  const [width, setWidth] = useState(WIDTHS[1]);
  const [erasing, setErasing] = useState(false);
  const [onlyDrawing, setOnlyDrawing] = useState(true);
  const recorder = phase.name === 'recording' ? phase.recorder : null;

  const repaint = () => {
    const paper = look.current;
    const context = canvas.current!.getContext('2d')!;
    context.fillStyle = PAPERS[paper];
    context.fillRect(0, 0, canvas.current!.width, canvas.current!.height);
    for (const stroke of strokes.current) drawStroke(context, stroke, paper);
  };

  useEffect(() => {
    // The size is settled once: a video cannot change its shape halfway through.
    const box = canvas.current!.getBoundingClientRect();
    const scale = Math.min(2, Math.max(1, devicePixelRatio), 1920 / box.width);
    canvas.current!.width = Math.round((box.width * scale) / 2) * 2;
    canvas.current!.height = Math.round((box.height * scale) / 2) * 2;
    // There is less in the bar once the recording has begun, which would leave a gap beside the paper.
    bar.current!.style.minHeight = `${bar.current!.offsetHeight}px`;
  }, []);
  useEffect(repaint, [paper]);

  const pointFor = (event: PointerEvent) => {
    // Like the picture on the screen: as large as the place for it allows, and in the middle.
    const paper = canvas.current!;
    const box = paper.getBoundingClientRect();
    const scale = Math.max(paper.width / box.width, paper.height / box.height);
    const pressure = event.pointerType === 'pen' ? 0.35 + event.pressure * 1.3 : 1;
    return {
      x: paper.width / 2 + (event.clientX - box.left - box.width / 2) * scale,
      y: paper.height / 2 + (event.clientY - box.top - box.height / 2) * scale,
      width: width * scale * (erasing ? 3 : pressure),
    };
  };
  const down = (event: TargetedPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    clearTimeout(lifted.current);
    if (recorder && onlyDrawing) recorder.resume();
    strokes.current.push({ ink: erasing ? null : ink, points: [pointFor(event)] });
    drawStroke(canvas.current!.getContext('2d')!, strokes.current.at(-1)!, paper);
  };
  const move = (event: TargetedPointerEvent<HTMLCanvasElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const stroke = strokes.current.at(-1)!;
    const from = stroke.points.length;
    const events = event.getCoalescedEvents?.() ?? [];
    for (const e of events.length ? events : [event]) stroke.points.push(pointFor(e));
    drawStroke(canvas.current!.getContext('2d')!, stroke, paper, from);
  };
  const up = () => {
    if (recorder && onlyDrawing) lifted.current = setTimeout(() => recorder.pause(), LINGER) as unknown as number;
  };
  useEffect(() => () => clearTimeout(lifted.current), []);

  const start = async () => {
    await session.recordStream(canvas.current!.captureStream(), 0);
    const now = session.phase.value;
    if (now.name !== 'recording') return;
    if (onlyDrawing) now.recorder.pause();
    // A canvas is only captured when it is painted, and the empty board is part of the recording.
    else repaint();
  };

  return (
    <main class={`board board--${paper}`}>
      <h1 class="visually-hidden">{t.title}</h1>
      <canvas
        ref={canvas} class="board__paper" aria-label={t.canvas} role="img"
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      />
      <div class="board__bar" ref={bar}>
        <div class="board__tools" role="group" aria-label={t.pen}>
          {INKS[paper].map((color, i) => (
            <button
              key={color} type="button" class="swatch" style={`--color:${color}`} aria-pressed={!erasing && ink === i}
              aria-label={t.inks[i]} onClick={() => { setInk(i); setErasing(false); }}
            />
          ))}
          {WIDTHS.map((w, i) => (
            <button key={w} type="button" class="nib" style={`--nib:${[5, 10, 18][i]}px`} aria-pressed={width === w} aria-label={t.widths[i]} onClick={() => setWidth(w)} />
          ))}
          <button type="button" class="btn btn--small" aria-pressed={erasing} onClick={() => setErasing(!erasing)}>{t.eraser}</button>
          <button type="button" class="icon-btn" aria-label={t.undo} title={t.undo} onClick={() => { strokes.current.pop(); repaint(); }}><IconUndo /></button>
          <button type="button" class="icon-btn" aria-label={t.clear} title={t.clear} onClick={() => { strokes.current = []; repaint(); }}><IconClose /></button>
          <button type="button" class="btn btn--small" onClick={() => setPaper(paper === 'white' ? 'black' : 'white')}>{paper === 'white' ? t.black : t.white}</button>
        </div>
        <div class="board__rec">
          {recorder && <RecordingControls session={session} recorder={recorder} onCancel={onCancel} />}
          {phase.name === 'saving' && <p role="status">{app.value.record.saving}</p>}
          {phase.name === 'asking' && <p>{app.value.record.askingMicrophone}</p>}
          {phase.name === 'idle' && (
            <>
              <MicrophoneSwitch />
              <label class="check">
                <input type="checkbox" checked={onlyDrawing} onChange={(e) => setOnlyDrawing(e.currentTarget.checked)} />{t.onlyDrawing}
              </label>
              <button type="button" class="btn btn--primary" onClick={() => void start()}><IconRecord />{app.value.record.start}</button>
              <button type="button" class="btn btn--quiet" onClick={onCancel}>{app.value.record.back}</button>
              {phase.problem && <p role="alert">{phase.problem}</p>}
            </>
          )}
        </div>
      </div>
    </main>
  );
}
