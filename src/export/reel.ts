import type { Project } from '../editor/project.ts';
import { outputDuration, outputFrames } from '../editor/timeline.ts';
import { type Area, type Change, type Engine, type Screen, weigh } from '../engine/types.ts';
import type { Drawers } from './drawers.ts';
import type { Size } from './frames.ts';
import { stretches } from './stretches.ts';

export interface Picture {
  index: number;
  count: number;
  duration: number;
  /** Everything there is to see at that moment. */
  screen: Screen;
  /** Where it may differ from the picture before, or null when it does not. */
  area: Area | null;
}

/** Bytes of pictures that may be drawn ahead. More would only be wasted when an attempt is given up. */
const MOST_WAITING = 48 * 1024 * 1024;

type Visit = (picture: Picture) => Promise<boolean> | boolean;

/**
 * The frames of the result as pixels. The first time through they are decoded and drawn, and what changes from frame to
 * frame is kept, so that later attempts at the same size start from memory.
 */
export class PictureReel {
  /** Of the finished clip, in seconds. */
  readonly duration: number;
  private changes: (Change | null)[] = [];
  private complete = false;

  constructor(
    private readonly engine: Engine,
    private readonly drawers: Drawers,
    private readonly project: Project,
    /** Frames per second of the source, and moments from which decoding can start. */
    private readonly rate: number,
    private readonly entries: readonly number[],
    readonly size: Size,
    readonly fps: number,
    /** Bytes that the pictures may take up. */
    private readonly memory: number,
  ) {
    this.duration = outputDuration(project.segments);
  }

  async play(visit: Visit): Promise<void> {
    const { width, height } = this.size;
    const frames = outputFrames(this.project.segments, this.fps, this.rate);
    const show = (index: number, area: Area | null) => visit({ index, count: frames.length, duration: frames[index].duration, screen, area });
    const screen = this.engine.screen(width, height, 0);
    try {
      if (this.complete) {
        for (const [index, change] of this.changes.entries()) {
          if (change) screen.apply(change);
          if (!(await show(index, change))) return;
        }
        return;
      }

      this.changes = [];
      let room = this.memory * 0.75;
      let index = 0;
      const plan = stretches(frames.map((frame) => frame.source), this.entries, this.drawers.count);
      for await (const { change, whole } of this.drawers.draw(this.size, this.fps, plan, Math.min(MOST_WAITING, this.memory * 0.25))) {
        // Where two stretches meet, most of the picture is usually the same, and only the rest is worth keeping.
        const news = change && whole ? screen.draw(change.colors) : change;
        if (news && !whole) screen.apply(news);
        room -= weigh(news);
        if (room > 0) this.changes.push(news);
        else this.changes = [];
        if (!(await show(index++, news))) return;
      }
      this.complete = room > 0;
    } finally {
      screen.free();
      if (!this.complete) this.changes = [];
    }
  }
}
