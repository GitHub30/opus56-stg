import { effect, signal } from '@preact/signals';
import { launch, studio } from '../app/launch.ts';
import { view } from '../app/state.ts';
import { projects } from '../home/Projects.tsx';
import { page } from '../i18n/index.ts';
import { listProjects, revision, tidy } from '../storage/projects.ts';
import { toast } from '../ui/toast.tsx';

const BASE = import.meta.env.BASE_URL;
/** Filled by the service worker when another app shares files with this one. */
const SHARED = 'kurokorec-shared';
const HOUR = 3_600_000;

interface LaunchParams {
  files?: readonly FileSystemFileHandle[];
  targetURL?: string;
}
declare global {
  interface Window {
    launchQueue?: { setConsumer(consumer: (params: LaunchParams) => void): void };
  }
}

/** The browser's offer to install the app, once it has made one. It can be taken up a single time. */
export const installer = signal<BeforeInstallPromptEvent | null>(null);

export async function install() {
  const offer = installer.peek();
  installer.value = null;
  await offer?.prompt();
}

async function sharedFiles(): Promise<File[]> {
  const cache = await caches.open(SHARED);
  const files: File[] = [];
  for (const request of await cache.keys()) {
    const response = (await cache.match(request))!;
    const name = decodeURIComponent(response.headers.get('x-name') ?? '') || 'shared';
    files.push(new File([await response.blob()], name, { type: response.headers.get('content-type') ?? '' }));
    await cache.delete(request);
  }
  return files;
}

/** Does what a shortcut or another app asked for in the address. */
async function follow(address: URL) {
  if (studio.peek()?.stay()) return;
  const start = address.searchParams.get('start');
  if (start === 'board' || start === 'camera') launch.record(start);
  else if (start === 'shared') {
    const files = await sharedFiles();
    if (files.length) launch.open(files);
  }
  // Browsers only open their screen picker after a click, so the button is as far as this can go.
  else if (start === 'screen') document.querySelector<HTMLElement>('.launcher__record')?.focus();
}

/** Shows the projects from earlier visits whenever the start page is shown. */
function rememberProjects() {
  let pictures: string[] = [];
  const show = (picture: Blob) => {
    const url = URL.createObjectURL(picture);
    pictures.push(url);
    return url;
  };
  effect(() => {
    void revision.value;
    if (view.value !== 'home') return;
    listProjects().then((all) => {
      const before = pictures;
      pictures = [];
      projects.value = all.map(({ id, name, savedAt, image }) => ({ id, name, savedAt, image: image && show(image) }));
      before.forEach(URL.revokeObjectURL);
    }, () => undefined);
  });
}

async function keepOffline() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  const { serviceWorker } = navigator;
  // The new version only takes over when asked to: an open recording must not lose its code.
  let agreed = false;
  serviceWorker.addEventListener('controllerchange', () => agreed && location.reload());
  const offer = (worker: ServiceWorker) => {
    const { updated, reload } = page.peek().app;
    toast(updated, { action: { label: reload, run: () => { agreed = true; worker.postMessage('activate'); } } });
  };
  const registration = await serviceWorker.register(`${BASE}sw.js`, { scope: BASE });
  if (registration.waiting && serviceWorker.controller) offer(registration.waiting);
  serviceWorker.controller?.postMessage('tidy');
  registration.addEventListener('updatefound', () => {
    const worker = registration.installing;
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed' && serviceWorker.controller) offer(worker);
    });
  });
  // An installed app can stay open for weeks.
  let checked = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || Date.now() - checked < HOUR) return;
    checked = Date.now();
    registration.update().catch(() => undefined);
  });
}

/** Everything that can wait until the page is there. */
export function afterStart() {
  addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installer.value = event;
  });
  addEventListener('appinstalled', () => (installer.value = null));
  rememberProjects();

  const opened = new URL(location.href);
  const reloaded: string | null = history.state?.kr === 'edit' ? history.state.project : null;
  history.replaceState(null, '', opened.pathname + opened.hash);
  if (opened.searchParams.has('start')) void follow(opened);
  // Someone who reloads the editor wants to go on with what was in it.
  else if (reloaded) launch.resume(reloaded);

  let first: string | null = opened.href;
  window.launchQueue?.setConsumer(async ({ files = [], targetURL }) => {
    const known = targetURL === first;
    first = null;
    if (files.length) {
      if (!studio.peek()?.stay()) launch.open(await Promise.all(files.map((file) => file.getFile())));
    } else if (targetURL && !known) void follow(new URL(targetURL));
  });

  const quiet = () => (window.requestIdleCallback ?? setTimeout)(() => {
    keepOffline().catch((error: unknown) => console.warn('No offline copy', error));
    // What a tab leaves behind when it is closed too early.
    tidy().catch(() => undefined);
  });
  if (document.readyState === 'complete') quiet();
  else addEventListener('load', quiet, { once: true });
}
