import {
  type Area, type Change, type Delta, type Engine, type GifFrame, type GifSettings, type Grey, type Match, padPalette, type Screen,
  type SharedPalette, type Shift, type Spot, type Tiles,
} from './types.ts';

/** What kernel/src exports. Pointers are plain numbers. */
interface Exports {
  memory: WebAssembly.Memory;
  buffer(slot: number, bytes: number): number;
  screen_new(width: number, height: number): number;
  screen_free(screen: number): void;
  screen_next(screen: number, frame: number, limit: number, x: number, y: number, width: number, height: number): number;
  screen_next_tiles(screen: number, places: number, pixels: number, count: number, limit: number): number;
  screen_pack(screen: number): void;
  screen_result(screen: number): number;
  screen_drawn(screen: number): number;
  screen_apply(screen: number, x: number, y: number, width: number, height: number, colors: number, bits: number): void;
  gif_palette(colors: number, width: number, height: number, max: number): number;
  gif_share(rgb: number, entries: number, exact: number): void;
  gif_frame(
    colors: number, mask: number, width: number, height: number, x: number, y: number, changed: number, maxColors: number, dither: number, lossy: number,
  ): number;
  png_prepare(pixels: number, count: number, step: number, mask: number): void;
  png_filter(pixels: number, width: number, height: number, depth: number, out: number): void;
  vision_grey(rgba: number, count: number, out: number): void;
  vision_change(a: number, b: number, width: number, height: number): number;
  vision_shift(image: number, then: number, width: number, height: number, x: number, y: number, boxWidth: number, boxHeight: number, nearX: number, nearY: number, tends: number): number;
  vision_find(image: number, width: number, height: number, patch: number, patchWidth: number, patchHeight: number, nearX: number, nearY: number): number;
}

type Bytes = Uint8Array | Uint8ClampedArray | Uint32Array;

/** The kernel's memory, as seen from here. Views go stale whenever it grows, so none is ever kept. */
class Memory {
  constructor(readonly wasm: Exports) {}

  /** Copies something in and returns where it is. Each slot holds one thing at a time. */
  put(slot: number, data: Bytes): number {
    const at = this.wasm.buffer(slot, data.byteLength);
    new Uint8Array(this.wasm.memory.buffer, at, data.byteLength).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    return at;
  }

  words(at: number, count: number): Uint32Array {
    return new Uint32Array(this.wasm.memory.buffer, at, count);
  }

  bytes(at: number, count: number): Uint8Array {
    return new Uint8Array(this.wasm.memory.buffer, at, count);
  }
}

/** The kernel returns memory to itself, never to the browser, so this only matters to later screens. */
class KernelScreen implements Screen {
  readonly at: number;
  /** Largest cost that is not worth redrawing. */
  private readonly limit: number;

  constructor(private readonly memory: Memory, readonly width: number, readonly height: number, tolerance: number) {
    this.at = memory.wasm.screen_new(width, height);
    this.limit = Math.floor(9 * tolerance * tolerance);
  }

  private result(): { area: Area; changed: number; colors: number; mask: number } {
    const [x, y, width, height, changed, colors, mask] = this.memory.words(this.memory.wasm.screen_result(this.at), 7);
    return { area: { x, y, width, height }, changed, colors, mask };
  }

  draw(pixels: Uint32Array): Change | null {
    const { memory, width, height } = this;
    return memory.wasm.screen_next(this.at, memory.put(0, pixels), this.limit, 0, 0, width, height) === 0 ? null : this.packed();
  }

  drawTiles({ places, pixels }: Tiles): Change | null {
    const { memory } = this;
    const [at, from] = [memory.put(1, places), memory.put(0, pixels)];
    return memory.wasm.screen_next_tiles(this.at, at, from, places.length, this.limit) === 0 ? null : this.packed();
  }

  private packed(): Change {
    const { memory } = this;
    memory.wasm.screen_pack(this.at);
    const { area, changed, colors, mask } = this.result();
    return {
      ...area,
      colors: memory.words(colors, changed).slice() as Uint32Array<ArrayBuffer>,
      bits: mask ? memory.bytes(mask, (area.width * area.height + 7) >> 3).slice() as Uint8Array<ArrayBuffer> : null,
    };
  }

  apply({ x, y, width, height, colors, bits }: Change): void {
    const { memory } = this;
    const from = memory.put(0, colors);
    memory.wasm.screen_apply(this.at, x, y, width, height, from, bits ? memory.put(1, bits) : 0);
  }

  follow(other: KernelScreen, { x, y, width, height }: Area): Delta | null {
    const { memory } = this;
    if (memory.wasm.screen_next(this.at, memory.wasm.screen_drawn(other.at), this.limit, x, y, width, height) === 0) return null;
    const { area, changed, colors, mask } = this.result();
    const count = area.width * area.height;
    return {
      ...area, changed,
      colors: memory.words(colors, count).slice() as Uint32Array<ArrayBuffer>,
      mask: mask ? memory.bytes(mask, count).slice() as Uint8Array<ArrayBuffer> : null,
    };
  }

  pixels(): Uint32Array<ArrayBuffer> {
    return this.memory.words(this.memory.wasm.screen_drawn(this.at), this.width * this.height).slice() as Uint32Array<ArrayBuffer>;
  }

  free(): void {
    this.memory.wasm.screen_free(this.at);
  }
}

class Kernel implements Engine {
  private readonly wasm: Exports;
  private readonly memory: Memory;

  constructor(readonly module: WebAssembly.Module, instance: WebAssembly.Instance) {
    this.wasm = instance.exports as unknown as Exports;
    this.memory = new Memory(this.wasm);
  }

  screen(width: number, height: number, tolerance: number): KernelScreen {
    return new KernelScreen(this.memory, width, height, tolerance);
  }

  palette(screen: KernelScreen, colors: number): SharedPalette {
    const { wasm, memory } = this;
    const [entries, exact, rgb] = memory.words(wasm.gif_palette(wasm.screen_drawn(screen.at), screen.width, screen.height, colors), 3);
    return { rgb: memory.bytes(rgb, entries * 3).slice() as Uint8Array<ArrayBuffer>, exact: exact === 1 };
  }

  share(palette: SharedPalette | null): void {
    const rgb = palette?.rgb ?? new Uint8Array(0);
    this.wasm.gif_share(this.memory.put(0, rgb), rgb.length / 3, palette?.exact ? 1 : 0);
  }

  gif({ colors, mask, width, height, x, y, changed }: Delta, { colors: most, dither, lossy }: GifSettings): GifFrame {
    const { wasm, memory } = this;
    const from = memory.put(0, colors);
    const holes = mask ? memory.put(1, mask) : 0;
    const [entries, local, rgb, image, length] = memory.words(wasm.gif_frame(from, holes, width, height, x, y, changed, most, dither, lossy), 5);
    return {
      palette: local ? padPalette(memory.bytes(rgb, entries * 3), entries + (mask ? 1 : 0)) : null,
      transparent: mask ? entries : -1,
      image: memory.bytes(image, length).slice() as Uint8Array<ArrayBuffer>,
    };
  }

  png({ colors, mask, width, height }: Delta, step: number): Uint8Array<ArrayBuffer> {
    const { wasm, memory } = this;
    const length = (width * 4 + 1) * height;
    const from = memory.put(0, colors);
    const holes = mask ? memory.put(1, mask) : 0;
    const out = wasm.buffer(2, length);
    wasm.png_prepare(from, colors.length, step, holes);
    wasm.png_filter(from, width, height, 4, out);
    return memory.bytes(out, length).slice() as Uint8Array<ArrayBuffer>;
  }

  grey(rgba: Uint8ClampedArray, width: number, height: number): Grey {
    const from = this.memory.put(0, rgba);
    const out = this.wasm.buffer(1, width * height);
    this.wasm.vision_grey(from, width * height, out);
    return { width, height, data: this.memory.bytes(out, width * height).slice() as Uint8Array<ArrayBuffer> };
  }

  change(a: Grey, b: Grey): number {
    return this.wasm.vision_change(this.memory.put(0, a.data), this.memory.put(1, b.data), a.width, a.height) / 64;
  }

  find(image: Grey, patch: Grey, near: Spot): Match {
    const { wasm, memory } = this;
    const at = wasm.vision_find(memory.put(0, image.data), image.width, image.height, memory.put(1, patch.data), patch.width, patch.height, near.x, near.y);
    const [x, y, error] = new Float64Array(wasm.memory.buffer, at, 3);
    return { x, y, error };
  }

  shift(image: Grey, then: Grey, { x: left, y: top, width, height }: Area, near: Spot, tends: number): Shift {
    const { wasm, memory } = this;
    const [now, before] = [memory.put(0, image.data), memory.put(1, then.data)];
    const at = wasm.vision_shift(now, before, image.width, image.height, left, top, width, height, near.x, near.y, tends);
    const [x, y, share, went] = new Float64Array(wasm.memory.buffer, at, 4);
    return { x, y, share, went };
  }
}

/** Starts the kernel from its download, its bytes, or what another worker has compiled. */
export async function instantiate(source: Promise<Response> | BufferSource | WebAssembly.Module): Promise<Engine> {
  if (source instanceof WebAssembly.Module) return new Kernel(source, await WebAssembly.instantiate(source));
  let made: WebAssembly.WebAssemblyInstantiatedSource;
  if (source instanceof Promise) {
    const response = await source;
    if (!response.ok) throw new Error(`The kernel could not be fetched: ${response.status}`);
    // Compiling while it downloads only works when the server names the type correctly.
    const streaming = response.headers.get('content-type')?.startsWith('application/wasm');
    made = streaming ? await WebAssembly.instantiateStreaming(response) : await WebAssembly.instantiate(await response.arrayBuffer());
  } else made = await WebAssembly.instantiate(source);
  return new Kernel(made.module, made.instance);
}
