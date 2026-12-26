import './styles/base.css';
import './styles/components.css';
import './styles/home.css';
import { hydrate, render } from 'preact';
import { App } from './app/App.tsx';
import { studio, warmUp } from './app/launch.ts';
import { view } from './app/state.ts';
import { loadPageLocale } from './i18n/index.ts';
import { afterStart } from './pwa/start.ts';

const root = document.getElementById('app')!;

await loadPageLocale();
// The page arrives rendered. Only the development server sends it empty.
if (root.firstElementChild) hydrate(<App />, root);
else {
  root.replaceChildren();
  render(<App />, root);
}

addEventListener('popstate', () => {
  const next = history.state?.kr === 'edit' && studio.value?.hasProject() ? 'edit' : 'home';
  // A recording is not thrown away by a stray press of the back button.
  if (view.value === 'record' && studio.value?.isRecording()) history.pushState({ kr: 'record' }, '');
  else {
    if (view.value === 'record') studio.value?.cancel();
    view.value = next;
  }
});

afterStart(warmUp);
