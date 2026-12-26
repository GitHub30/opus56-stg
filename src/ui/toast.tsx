import { signal } from '@preact/signals';
import { page } from '../i18n/index.ts';
import { IconClose } from './icons.tsx';

export interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'error';
  action?: { label: string; run: () => void };
  /** Called when it disappears without the action having been used. */
  unused?: () => void;
}

const toasts = signal<Toast[]>([]);
let nextId = 1;
/** Open dialogs, the topmost last. What is outside of it can neither be used nor heard, so messages appear inside. */
export const dialogs = signal<readonly string[]>([]);

export function dismissToast(id: number, used = false) {
  const gone = toasts.value.find((t) => t.id === id);
  toasts.value = toasts.value.filter((t) => t !== gone);
  if (!used) gone?.unused?.();
}

/** Shows a message. Messages with an action stay until they are used or closed. */
export function toast(text: string, options: Partial<Omit<Toast, 'id' | 'text'>> & { seconds?: number } = {}): number {
  const id = nextId++;
  const { seconds = options.tone === 'error' ? 10 : 5, tone = 'info', action, unused } = options;
  for (const old of toasts.value) if (old.text === text && !old.action) dismissToast(old.id);
  for (const old of toasts.value.slice(0, -2)) dismissToast(old.id);
  toasts.value = [...toasts.value, { id, text, tone, action, unused }];
  if (!action || options.seconds !== undefined) setTimeout(() => dismissToast(id), seconds * 1000);
  return id;
}

/** The messages, once in the page and once in every dialog. */
export function Toasts({ dialog }: { dialog?: string }) {
  if (dialogs.value.at(-1) !== dialog) return null;
  return (
    <div class="toasts" role="status" aria-live="polite">
      {toasts.value.map(({ id, text, tone, action }) => (
        <div key={id} class={`toast toast--${tone}`}>
          <p>{text}</p>
          {action && (
            <button type="button" class="btn btn--small" onClick={() => { dismissToast(id, true); action.run(); }}>{action.label}</button>
          )}
          <button type="button" class="icon-btn icon-btn--small" aria-label={page.value.a11y.close} onClick={() => dismissToast(id)}>
            <IconClose size={16} />
          </button>
        </div>
      ))}
    </div>
  );
}
