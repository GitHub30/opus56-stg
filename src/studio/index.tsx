import '../styles/recorder.css';
import '../styles/editor.css';
import { signal } from '@preact/signals';
import { held } from '../app/hold.ts';
import { enter, goHome } from '../app/launch.ts';
import { startOptions, view, type RecordSource } from '../app/state.ts';
import { Editor } from '../editor/Editor.tsx';
import { newProject } from '../editor/project.ts';
import { closeDocument, current, flush, openDocument } from '../editor/store.ts';
import { fileSafe } from '../export/names.ts';
import { restoreFolder } from '../export/save.ts';
import { app, formatSeconds, loadAppLocale } from '../i18n/app.ts';
import { locale } from '../i18n/index.ts';
import { LOCALE_INFO } from '../i18n/locales.ts';
import { openMedia, OpenError } from '../media/source.ts';
import { BoardScreen } from '../recorder/BoardScreen.tsx';
import { CameraScreen } from '../recorder/CameraScreen.tsx';
import type { Recording } from '../recorder/engine.ts';
import { RecorderScreen } from '../recorder/RecorderScreen.tsx';
import { Session } from '../recorder/session.ts';
import { claim, readFootage } from '../storage/footage.ts';
import { loadProject } from '../storage/projects.ts';
import { toast } from '../ui/toast.tsx';

// Everything that is not needed for the start page. Loaded once, when it is first needed.
await loadAppLocale();
void restoreFolder();

const session = signal<Session | null>(null);

export async function record(source: RecordSource) {
  session.value?.cancel();
  const next = new Session(source, startOptions.peek(), finish);
  session.value = next;
  if (source === 'screen') await next.recordScreen();
  else if (source === 'camera') await next.openCamera();
}

async function finish({ file, footage, plan }: Recording) {
  const files = [file];
  try {
    const media = await openMedia(files);
    const start = newProject(media.duration, plan);
    const id = crypto.randomUUID();
    openDocument({ id, name: nameFor(new Date()), files, footage, media }, start);
    session.value = null;
    enter('edit', id);
    const t = app.value.editor.opened;
    if (plan.mode === 'mask') toast(t.cover, { seconds: 8 });
    if (plan.mode === 'cut') {
      const cut = plan.ranges.reduce((sum, r) => sum + r.end - r.start, 0);
      toast(plan.why === 'wait' ? t.wait(formatSeconds(cut)) : t.cut(formatSeconds(cut)), { seconds: 8 });
    }
  } catch (error) {
    console.warn(error);
    footage.release();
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
    const id = crypto.randomUUID();
    openDocument({ id, name: fileSafe(chosen[0].name.replace(/\.[^.]+$/, '')) || 'recording', files: chosen, footage: await claim(), media }, newProject(media.duration));
    enter('edit', id);
  } catch (error) {
    console.warn(error);
    toast(app.value.editor.openFailed[error instanceof OpenError ? error.problem : 'broken'], { tone: 'error' });
  }
}

/** Goes on with a project from an earlier visit, or from before the start page was opened. */
export async function resume(id: string) {
  if (isOpen(id)) return enter('edit', id);
  const t = app.value.editor;
  const saved = await loadProject(id).catch(() => undefined);
  const footage = saved && (await claim(saved.footage));
  const files = footage && (await readFootage(footage.name).catch(() => null));
  if (!files) {
    footage?.release();
    return void toast(t.resumeFailed, { tone: 'error' });
  }
  try {
    const media = await openMedia(files);
    openDocument({ id, name: saved.name, files, footage, media }, saved.project, true);
    enter('edit', id);
  } catch (error) {
    console.warn(error);
    footage.release();
    toast(t.openFailed[error instanceof OpenError ? error.problem : 'broken'], { tone: 'error' });
  }
}

/** Closes a project that is about to be deleted, and waits until nothing is being saved any more. */
export async function abandon(id: string) {
  if (isOpen(id)) closeDocument(false);
  await flush();
}

export const isOpen = (id: string) => current.value?.id === id;
/** Whether something would be lost by going somewhere else now. Says what it is. */
export function stay(): boolean {
  const t = app.peek().stay;
  const why = held('recording') ? t.recording : held('export') ? t.export : held('file') ? t.file : null;
  if (why) toast(why);
  return why !== null;
}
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
