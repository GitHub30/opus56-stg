import { signal } from '@preact/signals';
import { page } from '../i18n/index.ts';
import { toast } from '../ui/toast.tsx';
import { once, view, type RecordSource } from './state.ts';

type StudioModule = typeof import('../studio/index.tsx');

/** The recorder and editor. Loaded on first use, so the start page stays light. */
export const studio = signal<StudioModule | null>(null);

const load = once(async () => (studio.value = await import('../studio/index.tsx')));

/** Fetches the studio ahead of a likely click. */
export const warmUp = () => void load().catch(() => undefined);

/** What the browser remembers about where we are: the view, and which project is open. */
let place: { kr: 'record' | 'edit'; project?: string };

/** Leaves the start page. The browser's back button returns to it. */
export function enter(next: 'record' | 'edit', project?: string) {
  place = { kr: next, project };
  if (history.state?.kr) history.replaceState(place, '');
  else history.pushState(place, '');
  view.value = next;
  scrollTo(0, 0);
}

/** Takes back a step to somewhere else. */
export const stayHere = () => history.pushState(place, '');

async function withStudio(work: (studio: StudioModule) => unknown) {
  try {
    await work(await load());
  } catch (error) {
    console.warn(error);
    if (!studio.value) {
      goHome();
      toast(page.value.app.loadFailed, { tone: 'error' });
    }
  }
}

export function goHome() {
  if (history.state?.kr) history.back();
  else view.value = 'home';
}

export const launch = {
  record(source: RecordSource) {
    // The curtain has to be on screen before the browser grabs its first frame, so it does not wait for the studio.
    enter('record');
    void withStudio((s) => s.record(source));
  },
  open(files: File[]) {
    void withStudio((s) => s.open(files));
  },
  resume(project: string) {
    void withStudio((s) => s.resume(project));
  },
};
