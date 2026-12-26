import type { ComponentChildren, TargetedKeyboardEvent, TargetedMouseEvent } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { locale, localeHref, page, setLocale } from '../i18n/index.ts';
import { LOCALE_INFO, LOCALES, type Locale } from '../i18n/locales.ts';
import { Flag } from '../ui/flags.tsx';
import { IconCheck, IconDown, IconExpand, IconMoon, IconShrink, IconSun } from '../ui/icons.tsx';
import { Logo } from '../ui/Logo.tsx';
import { toast } from '../ui/toast.tsx';
import { prefs } from './state.ts';

export function LanguageMenu() {
  const menu = useRef<HTMLDivElement>(null);
  const t = page.value.a11y;
  const here = locale.value;

  const focusCurrent = () => menu.current?.querySelector<HTMLElement>('[aria-current]')?.focus();
  // Chrome 113, Safari 16 and older know no popovers. There the menu is an ordinary element that is opened and closed here.
  useEffect(() => {
    if (CSS.supports('selector(:popover-open)')) return;
    const box = menu.current!;
    const button = box.previousElementSibling!;
    const click = ({ target }: MouseEvent) => {
      if (box.toggleAttribute('data-open', button.contains(target as Node) && !box.hasAttribute('data-open'))) focusCurrent();
    };
    const key = ({ key }: KeyboardEvent) => key === 'Escape' && box.removeAttribute('data-open');
    document.addEventListener('click', click);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('click', click);
      document.removeEventListener('keydown', key);
    };
  }, []);

  const choose = (event: TargetedMouseEvent<HTMLAnchorElement>, to: Locale) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    menu.current?.hidePopover?.();
    setLocale(to).catch(() => toast(page.value.app.loadFailed, { tone: 'error' }));
  };
  const move = (event: TargetedKeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const links = [...menu.current!.querySelectorAll('a')];
    const at = links.indexOf(document.activeElement as HTMLAnchorElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? links.length - 1 : (at + step! + links.length) % links.length;
    links[next].focus();
  };

  return (
    <div class="lang">
      <button type="button" class="lang__button" popoverTarget="lang-menu" aria-haspopup="true" aria-label={`${t.language}: ${LOCALE_INFO[here].name}`}>
        <Flag locale={here} />
        <span class="lang__name">{LOCALE_INFO[here].name}</span>
        <IconDown size={16} />
      </button>
      <div
        id="lang-menu" class="menu lang__menu" popover="auto" ref={menu} onKeyDown={move}
        onToggle={(event) => event.newState === 'open' && focusCurrent()}
      >
        <ul>
          {LOCALES.map((to) => (
            <li key={to}>
              <a
                href={localeHref(to)} hreflang={LOCALE_INFO[to].tag} lang={LOCALE_INFO[to].tag}
                aria-current={to === here ? 'true' : undefined} onClick={(event) => choose(event, to)}
              >
                <Flag locale={to} />
                <span>{LOCALE_INFO[to].name}</span>
                {to === here && <IconCheck size={16} />}
              </a>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

const systemDark = () => matchMedia('(prefers-color-scheme: dark)').matches;

/** Keeps the browser's own bars in step with a theme that was picked by hand. */
function applyTheme(theme: 'light' | 'dark') {
  document.documentElement.dataset.theme = theme;
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name=theme-color]'))
    meta.content = theme === 'dark' ? '#101312' : '#f4f5f4';
}

export function ThemeButton() {
  const flip = () => {
    const { theme = systemDark() ? 'dark' : 'light' } = document.documentElement.dataset;
    const next = theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    prefs.write('theme', next === (systemDark() ? 'dark' : 'light') ? null : next);
  };
  return (
    <button type="button" class="icon-btn" aria-label={page.value.a11y.theme} title={page.value.a11y.theme} onClick={flip}>
      <span class="only-light"><IconMoon /></span>
      <span class="only-dark"><IconSun /></span>
    </button>
  );
}

export function FullscreenButton() {
  const [on, setOn] = useState(false);
  const label = page.value.a11y.fullscreen;
  useEffect(() => {
    const update = () => setOn(document.fullscreenElement !== null);
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  const flip = () => {
    const change = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    change.catch(() => undefined);
  };
  return (
    <button type="button" class="icon-btn fullscreen-btn" aria-label={label} title={label} aria-pressed={on} onClick={flip}>
      {on ? <IconShrink /> : <IconExpand />}
    </button>
  );
}

export function Header({ onHome, children }: { onHome?: () => void; children?: ComponentChildren }) {
  const goHome = (event: TargetedMouseEvent<HTMLAnchorElement>) => {
    if (!onHome || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    onHome();
  };
  return (
    <header class="bar">
      <a class="brand" href={localeHref(locale.value)} aria-label={page.value.a11y.home} onClick={goHome}>
        <Logo />
        <span class="brand__name">KurokoRec</span>
      </a>
      <div class="bar__main">{children}</div>
      <div class="bar__tools">
        <FullscreenButton />
        <ThemeButton />
        <LanguageMenu />
      </div>
    </header>
  );
}
