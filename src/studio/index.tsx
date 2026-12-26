import type { RecordSource } from '../app/state.ts';

export async function record(_source: RecordSource) {}
export async function open(_files: File[]) {}
export async function resume() {}
export async function discard() {}
export const cancel = () => {};
export const hasProject = () => false;
export const isRecording = () => false;
export function Studio({ onHome }: { onHome: () => void }) {
  return <button type="button" onClick={onHome}>studio</button>;
}
