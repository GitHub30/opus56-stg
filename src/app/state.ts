import { signal } from '@preact/signals';

export type View = 'home' | 'record' | 'edit';

export const view = signal<View>('home');

export type RecordSource = 'screen' | 'camera' | 'board';

export interface StartOptions {
  systemAudio: boolean;
  microphone: boolean;
  frameRate: 15 | 30 | 60;
}
export const startOptions = signal<StartOptions>({ systemAudio: false, microphone: false, frameRate: 30 });
export function setOption<K extends keyof StartOptions>(key: K, value: StartOptions[K]) {
  startOptions.value = { ...startOptions.peek(), [key]: value };
}

/** Small preferences that survive a reload. Storage can be off, in which case defaults apply every time. */
export const prefs = {
  read(key: string): string | null {
    try {
      return localStorage.getItem(`kr.${key}`);
    } catch {
      return null;
    }
  },
  write(key: string, value: string | null) {
    try {
      if (value === null) localStorage.removeItem(`kr.${key}`);
      else localStorage.setItem(`kr.${key}`, value);
    } catch {
      // Nothing to do: the setting lasts for this visit.
    }
  },
};

/** Runs `load` once and shares the result. A failed attempt may be repeated. */
export function once<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () =>
    (pending ??= load().catch((error: unknown) => {
      pending = null;
      throw error;
    }));
}
