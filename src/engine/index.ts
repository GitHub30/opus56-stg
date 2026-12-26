import kernelUrl from './kernel.wasm?url';
import type { Engine } from './types.ts';

export type * from './types.ts';

/**
 * The engine for this worker. Workers that are started by another one get the kernel it has compiled, or null if it has
 * to do without.
 *
 * The TypeScript version steps in where WebAssembly is switched off, as Lockdown Mode does. It is only fetched then.
 */
export async function loadEngine(compiled?: WebAssembly.Module | null): Promise<Engine> {
  if (compiled !== null)
    try {
      const { instantiate } = await import('./wasm.ts');
      return await instantiate(compiled ?? fetch(kernelUrl));
    } catch (error) {
      console.warn('Working without WebAssembly, which is slower.', error);
    }
  return (await import('./reference/index.ts')).createReference();
}
