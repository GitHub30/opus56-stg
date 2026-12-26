import '../styles/recorder.css';
import '../styles/editor.css';
import { signal } from '@preact/signals';
import { enter, goHome } from '../app/launch.ts';
import { startOptions, view, type RecordSource } from '../app/state.ts';
import { Editor } from '../editor/Editor.tsx';
import { newProject } from '../editor/project.ts';
import { closeDocument, current, forgetSaved, loadSaved, openDocument } from '../editor/store.ts';
import { restoreFolder } from '../export/save.ts';
import { lastProject } from '../home/Launcher.tsx';
import { app, loadAppLocale } from '../i18n/app.ts';
import { formatNumber, locale } from '../i18n/index.ts';
import { LOCALE_INFO } from '../i18n/locales.ts';
import { openMedia, OpenError } from '../media/source.ts';
import { BoardScreen } from '../recorder/BoardScreen.tsx';
import { CameraScreen } from '../recorder/CameraScreen.tsx';
import type { Recording } from '../recorder/engine.ts';
import { RecorderScreen } from '../recorder/RecorderScreen.tsx';
import { Session } from '../recorder/session.ts';
import { readRecording } from '../storage/recordings.ts';
import { toast } from '../ui/toast.tsx';

// Everything that is not needed for the start page. Loaded once, when it is first needed.
await loadAppLocale();
void restoreFolder();

const session = signal<Session | null>(null);

export async function record(source: RecordSource) {
  session.value?.cancel();
  const next = new Session(source, startOptions.peek(), (recording) => void finish(recording));
  session.value = next;
  if (source === 'screen') await next.recordScreen();
  else if (source === 'camera') await next.openCamera();
}

const seconds = (value: number) => `${formatNumber(value, { maximumFractionDigits: 1 })} ${app.peek().editor.sec}`.replace(/ (?=秒)/, '');

async function finish({ file, stored, plan }: Recording) {
  const files = [file];
  try {
    const media = await openMedia(files);
    const start = newProject(media.duration, plan);
    openDocument({ name: nameFor(new Date()), files, stored, media }, start);
    session.value = null;
    enter('edit');
    const t = app.value.editor.opened;
    if (plan.mode === 'mask') toast(t.cover, { seconds: 8 });
    if (plan.mode === 'cut') {
      const cut = plan.ranges.reduce((sum, r) => sum + r.end - r.start, 0);
      toast(plan.why === 'wait' ? t.wait(seconds(cut)) : t.cut(seconds(cut)), { seconds: 8 });
    }
  } catch (error) {
    console.warn(error);
    session.value = null;
    goHome();
    toast(app.value.record.failed, { tone: 'error' });
  }
}

/** A name that sorts by date and works as a file name on every system. */
function nameFor(date: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return app.value.editor.recording(`${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}${two(date.getMinutes())}`);
}

export async function open(files: File[]) {
  // Pictures that belong together are usually numbered.
  const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name, LOCALE_INFO[locale.value].tag, { numeric: true }));
  const pictures = sorted.filter((f) => f.type.startsWith('image/'));
  const chosen = pictures.length === sorted.length ? sorted : [sorted.find((f) => !f.type.startsWith('image/'))!];
  try {
    const media = await openMedia(chosen);
    openDocument({ name: chosen[0].name.replace(/\.[^.]+$/, '') || 'recording', files: chosen, stored: null, media }, newProject(media.duration));
    enter('edit');
  } catch (error) {
    console.warn(error);
    toast(app.value.editor.openFailed[error instanceof OpenError ? error.problem : 'broken'], { tone: 'error' });
  }
}

export async function resume() {
  // Still open from before.
  if (current.value) return enter('edit');
  try {
    const saved = await loadSaved();
    const file = saved?.stored ? await readRecording(saved.stored) : null;
    const files = file ? [file] : saved?.files;
    if (!saved || !files) throw new Error('The recording is gone');
    const media = await openMedia(files);
    openDocument({ name: saved.name, files, stored: saved.stored, media }, saved.project);
    enter('edit');
  } catch (error) {
    console.warn(error);
    await discard();
    toast(app.value.editor.resumeFailed, { tone: 'error' });
  }
}

export async function discard() {
  closeDocument();
  lastProject.value = null;
  await forgetSaved();
}

export const hasProject = () => current.value !== null;
export const isRecording = () => {
  const phase = session.value?.phase.value.name;
  return phase === 'recording' || phase === 'saving';
};
export function cancel() {
  session.value?.cancel();
  session.value = null;
}

export function Studio({ onHome }: { onHome: () => void }) {
  if (view.value === 'edit') return current.value && <Editor key={current.value.media} onHome={onHome} />;
  const now = session.value;
  const leave = () => {
    cancel();
    onHome();
  };
  if (now?.source === 'camera') return <CameraScreen session={now} onCancel={leave} />;
  if (now?.source === 'board') return <BoardScreen session={now} onCancel={leave} />;
  return now ? <RecorderScreen session={now} onCancel={leave} /> : <main class="curtain" />;
}
