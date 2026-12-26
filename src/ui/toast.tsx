import { signal } from '@preact/signals';
import { page } from '../i18n/index.ts';
import { IconClose } from './icons.tsx';

export interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'error';
  action?: { label: string; run: () => void };
}

const toasts = signal<Toast[]>([]);
let nextId = 1;

export function dismissToast(id: number) {
  toasts.value = toasts.value.filter((t) => t.id !== id);
}

/** Shows a message. Messages with an action stay until they are used or closed. */
export function toast(text: string, options: Partial<Omit<Toast, 'id' | 'text'>> & { seconds?: number } = {}): number {
  const id = nextId++;
  const { seconds = options.tone === 'error' ? 10 : 5, tone = 'info', action } = options;
  toasts.value = [...toasts.value.slice(-2), { id, text, tone, action }];
  if (!action || options.seconds !== undefined) setTimeout(() => dismissToast(id), seconds * 1000);
  return id;
}

export function Toasts() {
  return (
    <div class="toasts" role="status" aria-live="polite">
      {toasts.value.map(({ id, text, tone, action }) => (
        <div key={id} class={`toast toast--${tone}`}>
          <p>{text}</p>
          {action && (
            <button type="button" class="btn btn--small" onClick={() => { dismissToast(id); action.run(); }}>{action.label}</button>
          )}
          <button type="button" class="icon-btn icon-btn--small" aria-label={page.value.a11y.close} onClick={() => dismissToast(id)}>
            <IconClose size={16} />
          </button>
        </div>
      ))}
    </div>
  );
}
