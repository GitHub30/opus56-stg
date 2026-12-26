/** What would be lost if the page were closed now. */
const reasons = new Set<string>();
const ask = (event: BeforeUnloadEvent) => event.preventDefault();

/** Has the browser ask before the page is closed. Only listens while it matters, since listening slows down going back. */
export function hold(reason: 'recording' | 'export' | 'unsaved', on: boolean) {
  if (on) reasons.add(reason);
  else reasons.delete(reason);
  if (reasons.size > 0) addEventListener('beforeunload', ask);
  else removeEventListener('beforeunload', ask);
}
