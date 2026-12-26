import { signal } from '@preact/signals';
import type { AiResults } from '../../shared/ai-tasks.ts';
import type { Document } from '../editor/store.ts';

export type Caption = AiResults['describe'];

/** Texts written for a document, as long as it is open. */
const written = signal<{ of: Document['media']; caption: Caption } | null>(null);
export const captionFor = (document: Document): Caption | null => (written.value?.of === document.media ? written.value.caption : null);
export const setCaption = (document: Document, caption: Caption) => void (written.value = { of: document.media, caption });
