/**
 * Starts an audio context. Resolves to false when it does not get going: Firefox waits forever on a machine without
 * any sound output, and others do so until the page has been clicked.
 */
export async function running(context: AudioContext, patience = 2000): Promise<boolean> {
  let timer = 0;
  const late = new Promise<void>((resolve) => (timer = window.setTimeout(resolve, patience)));
  await Promise.race([context.resume().catch(() => undefined), late]);
  window.clearTimeout(timer);
  return context.state === 'running';
}
