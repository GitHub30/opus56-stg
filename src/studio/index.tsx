import '../styles/recorder.css';
import '../styles/editor.css';
import { signal } from '@preact/signals';
import { held } from '../app/hold.ts';
import { enter, goHome } from '../app/launch.ts';
import { view, type RecordSource } from '../app/state.ts';
import { Editor } from '../editor/Editor.tsx';
import { newProject, type Project } from '../editor/project.ts';
import { closeDocument, current, type Document, flush, openDocument } from '../editor/store.ts';
import { fileSafe } from '../export/names.ts';
import { restoreFolder } from '../export/save.ts';
import { app, formatSeconds, loadAppLocale } from '../i18n/app.ts';
import { locale, page } from '../i18n/index.ts';
import { LOCALE_INFO } from '../i18n/locales.ts';
import { openMedia, OpenError } from '../media/source.ts';
import { BoardScreen } from '../recorder/BoardScreen.tsx';
import { CameraScreen } from '../recorder/CameraScreen.tsx';
import type { Recording } from '../recorder/engine.ts';
import { RecorderScreen } from '../recorder/RecorderScreen.tsx';
import { Session } from '../recorder/session.ts';
import { claimNew, onWanted } from '../storage/footage.ts';
import { isHomeless, takeProject } from '../storage/projects.ts';
import { dismissToast, toast } from '../ui/toast.tsx';

// Everything that is not needed for the start page. Loaded once, when it is first needed.
await loadAppLocale();
void restoreFolder();

const session = signal<Session | null>(null);

/** Counts what was asked for. Opening something can take a while, and by then something else may be wanted. */
let wishes = 0;
let message = 0;
let timer = 0;
/** The project that is being opened. */
let pending: string | null = null;
function answered() {
  clearTimeout(timer);
  dismissToast(message);
  pending = null;
}
/** Replaces whatever was asked for before, and says so if it takes long. What it returns tells whether it is still wanted. */
function wish(): () => boolean {
  const mine = ++wishes;
  answered();
  timer = window.setTimeout(() => (message = toast(page.peek().app.loading, { seconds: 3600 })), 400);
  return () => mine === wishes;
}

export async function record(source: RecordSource) {
  wishes++;
  answered();
  session.value?.cancel();
  const next = new Session(source, finish);
  session.value = next;
  if (source === 'screen') await next.recordScreen();
  else if (source === 'camera') await next.openCamera();
}

/** Puts a project on the screen, in place of whatever was there. */
function show(document: Document, start: Project, isSaved = false) {
  answered();
  session.value?.cancel();
  session.value = null;
  openDocument(document, start, isSaved);
  enter('edit', document.id);
}

async function finish({ file, footage, plan, problem }: Recording, { id, name }: Session) {
  const files = [file];
  try {
    const media = await openMedia(files);
    show({ id, name, files, footage, media }, newProject(media.duration, plan));
    const t = app.value.editor.opened;
    if (problem) toast(problem === 'full' ? app.value.record.diskFull : app.value.record.cutShort, { tone: 'error', seconds: 15 });
    if (plan.mode === 'mask') toast(t.cover, { seconds: 8 });
    if (plan.mode === 'cut') {
      const cut = plan.ranges.reduce((sum, r) => sum + r.end - r.start, 0);
      toast(plan.why === 'wait' ? t.wait(formatSeconds(cut)) : t.cut(formatSeconds(cut)), { seconds: 8 });
    }
  } catch (error) {
    // It stays on the start page, in case it is not the file that is to blame.
    console.warn(error);
    footage.release();
    session.value = null;
    goHome();
    toast(app.value.record.failed, { tone: 'error' });
  }
}

function openFailed(error: unknown) {
  console.warn(error);
  answered();
  toast(app.value.editor.openFailed[error instanceof OpenError ? error.problem : 'broken'], { tone: 'error' });
}

export async function open(files: File[]) {
  const isWanted = wish();
  // Pictures that belong together are usually numbered.
  const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name, LOCALE_INFO[locale.value].tag, { numeric: true }));
  const pictures = sorted.filter((f) => f.type.startsWith('image/'));
  const chosen = pictures.length === sorted.length ? sorted : [sorted.find((f) => !f.type.startsWith('image/'))!];
  try {
    const media = await openMedia(chosen);
    const footage = await claimNew();
    if (isWanted()) {
      const name = fileSafe(chosen[0].name.replace(/\.[^.]+$/, '')) || 'recording';
      show({ id: crypto.randomUUID(), name, files: chosen, footage, media }, newProject(media.duration));
    } else {
      media.dispose();
      footage.release();
    }
  } catch (error) {
    if (isWanted()) openFailed(error);
  }
}

/** Goes on with a project from an earlier visit, or from before the start page was opened. */
export async function resume(id: string) {
  // The second half of a double click.
  if (id === pending) return;
  const isWanted = wish();
  if (isOpen(id)) {
    answered();
    return enter('edit', id);
  }
  pending = id;
  // It may have been open here until a moment ago.
  await flush();
  const found = await takeProject(id);
  if (typeof found === 'string') {
    if (!isWanted()) return;
    answered();
    return void toast(found === 'gone' ? app.value.editor.resumeFailed : page.value.start.elsewhere, { tone: 'error' });
  }
  const { saved: { name, project }, files, footage } = found;
  try {
    const media = await openMedia(files);
    if (isWanted()) {
      show({ id, name, files, footage, media }, project ?? newProject(media.duration), project !== null && !isHomeless(id));
      if (!project) toast(app.value.record.cutShort, { seconds: 15 });
      return;
    }
    media.dispose();
  } catch (error) {
    if (isWanted()) openFailed(error);
  }
  if (!isHomeless(id)) footage.release();
}

// Another tab wants to go on with what was open here.
onWanted((footage) => {
  if (current.peek()?.footage.name === footage && view.peek() !== 'edit') closeDocument();
});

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
