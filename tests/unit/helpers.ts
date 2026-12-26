import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReference } from '~/engine/reference/index.ts';
import type { Engine } from '~/engine/types.ts';
import { instantiate } from '~/engine/wasm.ts';

export const rgb = (r: number, g: number, b: number) => (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;

export function randomizer(seed: number) {
  let s = seed;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}

/** Something like an application window: flat areas, text-like detail, a gradient, a moving pointer, a scrolling list. */
export function screenFrame(width: number, height: number, t: number, noise = 0): Uint32Array<ArrayBuffer> {
  const out = new Uint32Array(width * height).fill(rgb(255, 255, 255));
  const box = (x: number, y: number, w: number, h: number, color: (dx: number, dy: number) => number) => {
    for (let yy = Math.max(0, y); yy < Math.min(height, y + h); yy++)
      for (let xx = Math.max(0, x); xx < Math.min(width, x + w); xx++) out[yy * width + xx] = color(xx - x, yy - y);
  };
  box(0, 0, width, 28, () => rgb(32, 38, 46));
  box(0, 28, Math.round(width * 0.2), height, () => rgb(244, 246, 248));
  const scroll = Math.round(t * 40);
  for (let line = 0; line < 40; line++) {
    const y = 40 + line * 18 - (scroll % 18);
    const random = randomizer(line + Math.floor(scroll / 18) + 11);
    box(Math.round(width * 0.24), y, Math.round(width * (0.2 + random() * 0.4)), 9, (dx, dy) =>
      (dx * 7 + dy * 13 + line * 5) % 11 < 5 ? rgb(40, 44, 52) : rgb(255, 255, 255));
  }
  box(Math.round(width * 0.72), 60, 160, 100, (dx, dy) => rgb(240 - dy, 90 + dx, 60 + dy));
  box(Math.round(width / 2 + Math.cos(t * 3) * width * 0.3), Math.round(height / 2 + Math.sin(t * 3) * height * 0.3), 12, 18, () => rgb(228, 87, 46));
  if (noise > 0) {
    const random = randomizer(Math.round(t * 1000) + 3);
    for (let i = 0; i < out.length; i++) {
      const n = Math.round((random() * 2 - 1) * noise);
      const c = out[i];
      const clamp = (v: number) => Math.max(0, Math.min(255, v));
      out[i] = rgb(clamp((c & 255) + n), clamp(((c >> 8) & 255) + n), clamp(((c >> 16) & 255) + n));
    }
  }
  return out;
}

/** Decodes with ffmpeg, an implementation that shares nothing with ours. Returns one RGBA buffer per frame. */
export function ffmpegFrames(file: Uint8Array, extension: string, width: number, height: number): Uint32Array[] {
  const dir = mkdtempSync(join(tmpdir(), 'kurokorec-'));
  try {
    const input = join(dir, `in.${extension}`);
    const output = join(dir, 'out.rgba');
    writeFileSync(input, file);
    execFileSync('ffmpeg', ['-v', 'error', '-i', input, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgba', output]);
    const raw = readFileSync(output);
    const size = width * height * 4;
    return Array.from({ length: raw.length / size }, (_, i) => new Uint32Array(raw.buffer.slice(raw.byteOffset + i * size, raw.byteOffset + (i + 1) * size)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function ffprobe(file: Uint8Array, extension: string): { streams: Record<string, string | number>[]; format: Record<string, string> } {
  const dir = mkdtempSync(join(tmpdir(), 'kurokorec-'));
  try {
    const input = join(dir, `in.${extension}`);
    writeFileSync(input, file);
    return JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-count_frames', '-of', 'json', input]).toString());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function psnr(a: Uint32Array, b: Uint32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++)
    for (const shift of [0, 8, 16]) sum += (((a[i] >> shift) & 255) - ((b[i] >> shift) & 255)) ** 2;
  return sum === 0 ? Infinity : 10 * Math.log10((255 * 255) / (sum / a.length / 3));
}

/** Largest per-channel difference. */
export function worst(a: Uint32Array, b: Uint32Array): number {
  let most = 0;
  for (let i = 0; i < a.length; i++)
    for (const shift of [0, 8, 16]) most = Math.max(most, Math.abs(((a[i] >> shift) & 255) - ((b[i] >> shift) & 255)));
  return most;
}

/** Both versions of the engine. The kernel is read from the file that the site ships. */
export async function engines(): Promise<{ kernel: Engine; reference: Engine }> {
  return { kernel: await instantiate(readFileSync(new URL('../../src/engine/kernel.wasm', import.meta.url))), reference: createReference() };
}
