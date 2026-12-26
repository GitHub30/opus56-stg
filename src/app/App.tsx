import { useEffect, useState } from 'preact/hooks';
import { Home } from '../home/Home.tsx';
import { page } from '../i18n/index.ts';
import { install, installer } from '../pwa/start.ts';
import { IconDownload, IconGithub } from '../ui/icons.tsx';
import { Toasts } from '../ui/toast.tsx';
import { Header } from './Header.tsx';
import { goHome, launch, studio } from './launch.ts';
import { view } from './state.ts';

export const REPOSITORY = 'https://github.com/GitHub30/opus56-stg';

/** Only there when the browser offers it. */
function InstallButton() {
  if (!installer.value) return null;
  return (
    <button type="button" class="btn btn--small install" onClick={() => void install()}>
      <IconDownload size={18} />{page.value.app.install}
    </button>
  );
}

function Footer() {
  const t = page.value.footer;
  return (
    <footer class="foot">
      <div class="foot__inner">
        <p>KurokoRec {__APP_VERSION__}. {t.made}</p>
        <InstallButton />
        <a href={REPOSITORY} rel="noopener"><IconGithub size={18} />{t.source}</a>
        <a href={`${REPOSITORY}/issues`} rel="noopener">{t.report}</a>
        <a href={`${import.meta.env.BASE_URL}llms.txt`}>{t.llms}</a>
        <a href={`${import.meta.env.BASE_URL}licenses.txt`}>{t.licenses}</a>
      </div>
    </footer>
  );
}

/** Lets a file be dropped or pasted anywhere. */
function DropZone() {
  const [over, setOver] = useState(false);
  useEffect(() => {
    let depth = 0;
    const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;
    const free = () => view.value !== 'record' && !document.querySelector('dialog[open]');
    const enter = (event: DragEvent) => {
      if (!hasFiles(event) || !free()) return;
      depth++;
      setOver(true);
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) setOver(false);
    };
    const hover = (event: DragEvent) => hasFiles(event) && event.preventDefault();
    const drop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setOver(false);
      const files = [...event.dataTransfer!.files];
      if (files.length && free()) launch.open(files);
    };
    const paste = (event: ClipboardEvent) => {
      const files = [...(event.clipboardData?.files ?? [])];
      if (!files.length || !free()) return;
      event.preventDefault();
      launch.open(files);
    };
    addEventListener('dragenter', enter);
    addEventListener('dragleave', leave);
    addEventListener('dragover', hover);
    addEventListener('drop', drop);
    addEventListener('paste', paste);
    return () => {
      removeEventListener('dragenter', enter);
      removeEventListener('dragleave', leave);
      removeEventListener('dragover', hover);
      removeEventListener('drop', drop);
      removeEventListener('paste', paste);
    };
  }, []);
  return over ? <div class="dropzone">{page.value.start.dropNow}</div> : null;
}

/** Shown while the studio loads. It is the recorder's curtain already, in case the screen is about to be captured. */
function Opening() {
  return (
    <div class="curtain">
      <div class="panel" style="display:grid;justify-items:center;gap:16px">
        <div class="spinner" />
        <p>{page.value.app.loading}</p>
      </div>
    </div>
  );
}

export function App() {
  const mode = view.value;
  const Studio = studio.value?.Studio;
  return (
    <>
      {mode === 'home' ? (
        <>
          <a class="skip" href="#main">{page.value.a11y.skip}</a>
          <Header onHome={() => scrollTo({ top: 0, behavior: 'smooth' })}><InstallButton /></Header>
          <main id="main" tabIndex={-1}><Home /></main>
          <Footer />
        </>
      ) : Studio ? <Studio onHome={goHome} /> : <Opening />}
      <DropZone />
      <Toasts />
    </>
  );
}
