import './styles/base.css';
import './styles/components.css';
import './styles/home.css';
import { hydrate, render } from 'preact';
import { App } from './app/App.tsx';
import { launch, studio } from './app/launch.ts';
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
  // A recording is not thrown away by a stray press of the back button.
  if (view.value === 'record' && studio.value?.isRecording()) return history.pushState({ kr: 'record' }, '');
  if (view.value === 'record') studio.value?.cancel();
  const { kr, project } = history.state ?? {};
  const isOpen = kr === 'edit' && studio.value?.isOpen(project);
  view.value = isOpen ? 'edit' : 'home';
  if (kr === 'edit' && !isOpen) launch.resume(project);
});

afterStart();
