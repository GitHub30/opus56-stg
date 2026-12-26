import { TILE, type Tiles } from '../engine/types.ts';
import type { Size } from './frames.ts';

/**
 * Compares a picture with the one before, 16 × 16 pixels at a time, and collects the squares with a difference that
 * counts. The rule is the one in kernel/src/screen.rs: a pixel is drawn when it differs enough from what was last drawn.
 */
const SHADER = /* wgsl */ `
struct Settings { width: u32, height: u32, columns: u32, limit: i32, all: u32 }
struct Found { count: atomic<u32>, places: array<u32> }

@group(0) @binding(0) var<uniform> settings: Settings;
@group(0) @binding(1) var<storage, read_write> drawn: array<u32>;
@group(0) @binding(2) var picture: texture_2d<f32>;
@group(0) @binding(3) var<storage, read_write> found: Found;
@group(0) @binding(4) var<storage, read_write> pixels: array<u32>;

var<workgroup> differs: atomic<u32>;
var<workgroup> slot: u32;

fn parts(color: u32) -> vec3<i32> {
  return vec3<i32>(vec3<u32>(color, color >> 8u, color >> 16u) & vec3<u32>(255u));
}

@compute @workgroup_size(${TILE}, ${TILE})
fn look(
  @builtin(global_invocation_id) at: vec3<u32>,
  @builtin(workgroup_id) tile: vec3<u32>,
  @builtin(local_invocation_index) i: u32,
) {
  var now = 0u;
  if (at.x < settings.width && at.y < settings.height) {
    now = pack4x8unorm(textureLoad(picture, vec2<i32>(at.xy), 0)) | 0xff000000u;
    let place = at.y * settings.width + at.x;
    let d = parts(now) - parts(drawn[place]);
    if (settings.all != 0u || 2 * d.x * d.x + 4 * d.y * d.y + 3 * d.z * d.z > settings.limit) {
      drawn[place] = now;
      atomicStore(&differs, 1u);
    }
  }
  workgroupBarrier();
  let wanted = atomicLoad(&differs) != 0u;
  if (wanted && i == 0u) {
    slot = atomicAdd(&found.count, 1u);
    found.places[slot] = tile.y * settings.columns + tile.x;
  }
  workgroupBarrier();
  if (wanted) {
    pixels[slot * ${TILE * TILE}u + i] = now;
  }
}`;

const TILE_BYTES = TILE * TILE * 4;
/** Pictures that are on their way through the graphics card at the same time. */
const IN_FLIGHT = 4;

interface Slot {
  texture: GPUTexture;
  group: GPUBindGroup;
  found: GPUBuffer;
  pixels: GPUBuffer;
  back: GPUBuffer;
}

/** Finds out on the graphics card what changed, so that only that has to come back from there. */
export class Watcher {
  private readonly free: Slot[] = [];
  private readonly waiting: (() => void)[] = [];
  private readonly settings: GPUBuffer;
  private readonly columns: number;
  private readonly rows: number;
  private readonly tiles: number;
  /** Bytes in front of the pixels on the way back: the number of tiles and where they are. */
  private readonly head: number;
  /** Tiles that come back together with their number. A second trip is only needed for more than that. */
  private readonly firstTrip: number;
  private problem: Error | null = null;

  private constructor(private readonly device: GPUDevice, private readonly pipeline: GPUComputePipeline, readonly size: Size, private readonly limit: number) {
    const { width, height } = size;
    this.columns = Math.ceil(width / TILE);
    this.rows = Math.ceil(height / TILE);
    const tiles = this.columns * this.rows;
    this.tiles = tiles;
    this.head = (tiles + 1) * 4;
    this.firstTrip = Math.min(tiles, 16 + Math.ceil(tiles / 6));

    this.settings = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const drawn = device.createBuffer({ size: width * height * 4, usage: GPUBufferUsage.STORAGE });
    const output = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    for (let i = 0; i < IN_FLIGHT; i++) {
      const texture = device.createTexture({
        size: [width, height], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const found = device.createBuffer({ size: this.head, usage: output });
      const pixels = device.createBuffer({ size: tiles * TILE_BYTES, usage: output });
      const resources = [{ buffer: this.settings }, { buffer: drawn }, texture.createView(), { buffer: found }, { buffer: pixels }];
      this.free.push({
        texture, found, pixels,
        group: device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: resources.map((resource, binding) => ({ binding, resource })) }),
        back: device.createBuffer({ size: this.head + tiles * TILE_BYTES, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }),
      });
    }
    const stop = (message: string) => (this.problem ??= new Error(message));
    device.addEventListener('uncapturederror', ({ error }) => stop(error.message));
    void device.lost.then(({ message }) => stop(message || 'The graphics card was lost'));
  }

  /** Null when there is no graphics card to use. Software that pretends to be one only counts when it is insisted on. */
  static async create(size: Size, tolerance: number, insist = false): Promise<Watcher | null> {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter || (adapter.info.isFallbackAdapter && !insist)) return null;
    const { maxTextureDimension2D, maxStorageBufferBindingSize } = adapter.limits;
    if (Math.max(size.width, size.height) > maxTextureDimension2D || (size.width + TILE) * (size.height + TILE) * 4 > maxStorageBufferBindingSize) return null;
    const device = await adapter.requestDevice({ requiredLimits: { maxTextureDimension2D, maxStorageBufferBindingSize } });
    const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: device.createShaderModule({ code: SHADER }) } });
    return new Watcher(device, pipeline, size, Math.floor(9 * tolerance * tolerance));
  }

  /** Waits until another picture may be shown. */
  async room(): Promise<void> {
    if (this.free.length === 0) await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  /**
   * Takes what is on the canvas right now, and resolves with the tiles that changed, or with all of them. Their memory
   * is only there until `done` is called. Call `room` first.
   */
  async look(canvas: OffscreenCanvas, all: boolean): Promise<Tiles & { done: () => void }> {
    const { device, head, size, tiles } = this;
    const slot = this.free.shift()!;
    const { texture, group, found, pixels, back } = slot;
    const done = () => {
      if (back.mapState === 'mapped') back.unmap();
      this.free.push(slot);
      this.waiting.shift()?.();
    };
    try {
      device.queue.copyExternalImageToTexture({ source: canvas }, { texture }, [size.width, size.height]);
      device.queue.writeBuffer(this.settings, 0, Uint32Array.of(size.width, size.height, this.columns, this.limit, all ? 1 : 0));
      const work = device.createCommandEncoder();
      work.clearBuffer(found, 0, 4);
      const pass = work.beginComputePass();
      pass.setPipeline(this.pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(this.columns, this.rows);
      pass.end();
      work.copyBufferToBuffer(found, 0, back, 0, head);
      let fetched = all ? tiles : this.firstTrip;
      work.copyBufferToBuffer(pixels, 0, back, head, fetched * TILE_BYTES);
      device.queue.submit([work.finish()]);

      for (;;) {
        const length = head + fetched * TILE_BYTES;
        await back.mapAsync(GPUMapMode.READ, 0, length);
        if (this.problem) throw this.problem;
        const memory = back.getMappedRange(0, length);
        const count = Math.min(tiles, new Uint32Array(memory, 0, 1)[0]);
        if (count <= fetched) return { places: new Uint32Array(memory, 4, count), pixels: new Uint32Array(memory, head, count * TILE * TILE), done };
        back.unmap();
        const more = device.createCommandEncoder();
        more.copyBufferToBuffer(pixels, fetched * TILE_BYTES, back, length, (count - fetched) * TILE_BYTES);
        device.queue.submit([more.finish()]);
        fetched = count;
      }
    } catch (error) {
      done();
      throw this.problem ?? error;
    }
  }

  close() {
    this.device.destroy();
  }
}
