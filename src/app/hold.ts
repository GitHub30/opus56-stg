/**
 * What would be lost if the page were closed now. An export is something that runs, a file is something that was made
 * and is not saved yet. Homeless are projects that the browser has no room for.
 */
export type Reason = 'recording' | 'export' | 'file' | 'unsaved' | 'homeless';

const reasons = new Set<Reason>();
const ask = (event: BeforeUnloadEvent) => event.preventDefault();

/** Has the browser ask before the page is closed. Only listens while it matters, since listening slows down going back. */
export function hold(reason: Reason, on: boolean) {
  if (on) reasons.add(reason);
  else reasons.delete(reason);
  if (reasons.size > 0) addEventListener('beforeunload', ask);
  else removeEventListener('beforeunload', ask);
}

export const held = (reason: Reason) => reasons.has(reason);
