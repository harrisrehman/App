import { FIGHT_RADIUS, SOLDIER_BODY_GAP, WORLD_H, WORLD_W } from "./config";

export const GRID_CELL = Math.max(FIGHT_RADIUS, SOLDIER_BODY_GAP) * 2;

type Positioned = { x: number; y: number };

/**
 * Uniform spatial hash over soldier positions. Rebuilt once per tick with a
 * counting sort into preallocated typed arrays, so a frame costs no allocation.
 *
 * `queryInto` returns every index in the cells overlapping the query disk. That
 * is a superset of the true neighbours; callers still do their own exact
 * distance test, which they need anyway to build a push or pick a target.
 */
export class SoldierGrid {
  readonly cell: number;
  readonly cols: number;
  readonly rows: number;
  private starts: Int32Array;
  private items: Int32Array;
  private count = 0;

  constructor(cell = GRID_CELL, worldW = WORLD_W, worldH = WORLD_H) {
    this.cell = cell;
    this.cols = Math.max(1, Math.ceil(worldW / cell));
    this.rows = Math.max(1, Math.ceil(worldH / cell));
    this.starts = new Int32Array(this.cols * this.rows + 1);
    this.items = new Int32Array(64);
  }

  private colOf(x: number): number {
    const c = Math.floor(x / this.cell);
    return c < 0 ? 0 : c >= this.cols ? this.cols - 1 : c;
  }

  private rowOf(y: number): number {
    const r = Math.floor(y / this.cell);
    return r < 0 ? 0 : r >= this.rows ? this.rows - 1 : r;
  }

  private cellOf(p: Positioned): number {
    return this.rowOf(p.y) * this.cols + this.colOf(p.x);
  }

  rebuild(pts: readonly Positioned[]): void {
    const n = pts.length;
    this.count = n;
    if (this.items.length < n) {
      let cap = this.items.length;
      while (cap < n) cap *= 2;
      this.items = new Int32Array(cap);
    }
    const starts = this.starts;
    starts.fill(0);
    if (n === 0) return;

    for (let i = 0; i < n; i++) starts[this.cellOf(pts[i]) + 1]++;
    for (let c = 1; c < starts.length; c++) starts[c] += starts[c - 1];

    // starts[c] is now cell c's begin offset; placing advances it to the end,
    // so shifting right afterwards turns the cursors back into begin offsets.
    for (let i = 0; i < n; i++) {
      this.items[starts[this.cellOf(pts[i])]++] = i;
    }
    for (let c = starts.length - 1; c > 0; c--) starts[c] = starts[c - 1];
    starts[0] = 0;
  }

  /** Fills `out` with candidate indices near (x, y); returns how many. */
  queryInto(x: number, y: number, radius: number, out: number[]): number {
    let found = 0;
    if (this.count === 0) return 0;
    const c0 = this.colOf(x - radius);
    const c1 = this.colOf(x + radius);
    const r0 = this.rowOf(y - radius);
    const r1 = this.rowOf(y + radius);
    for (let r = r0; r <= r1; r++) {
      const rowBase = r * this.cols;
      for (let c = c0; c <= c1; c++) {
        const cellIdx = rowBase + c;
        const end = this.starts[cellIdx + 1];
        for (let i = this.starts[cellIdx]; i < end; i++) {
          out[found++] = this.items[i];
        }
      }
    }
    out.length = found;
    return found;
  }
}
