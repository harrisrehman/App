function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const WORLD_W = 1920;
const WORLD_H = 1080;
const FIGHT_RADIUS = 16 * 0.8;
const SOLDIER_BODY_GAP = 14 * 0.8;
const GRID_CELL = Math.max(FIGHT_RADIUS, SOLDIER_BODY_GAP) * 2;

/** Mirrors src/game/grid.ts SoldierGrid. */
class SoldierGrid {
  constructor(cell = GRID_CELL, worldW = WORLD_W, worldH = WORLD_H) {
    this.cell = cell;
    this.cols = Math.max(1, Math.ceil(worldW / cell));
    this.rows = Math.max(1, Math.ceil(worldH / cell));
    this.starts = new Int32Array(this.cols * this.rows + 1);
    this.items = new Int32Array(64);
    this.count = 0;
  }

  colOf(x) {
    const c = Math.floor(x / this.cell);
    return c < 0 ? 0 : c >= this.cols ? this.cols - 1 : c;
  }

  rowOf(y) {
    const r = Math.floor(y / this.cell);
    return r < 0 ? 0 : r >= this.rows ? this.rows - 1 : r;
  }

  cellOf(p) {
    return this.rowOf(p.y) * this.cols + this.colOf(p.x);
  }

  rebuild(pts) {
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
    for (let i = 0; i < n; i++) this.items[starts[this.cellOf(pts[i])]++] = i;
    for (let c = starts.length - 1; c > 0; c--) starts[c] = starts[c - 1];
    starts[0] = 0;
  }

  queryInto(x, y, radius, out) {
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
        for (let i = this.starts[cellIdx]; i < end; i++) out[found++] = this.items[i];
      }
    }
    out.length = found;
    return found;
  }
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

const rng = mulberry32(1234);
const pts = [];
for (let i = 0; i < 800; i++) {
  pts.push({ x: rng() * WORLD_W, y: rng() * WORLD_H });
}

const grid = new SoldierGrid();
grid.rebuild(pts);

// Every index appears exactly once across all buckets.
const seen = new Int32Array(pts.length);
let total = 0;
for (let c = 0; c < grid.cols * grid.rows; c++) {
  for (let i = grid.starts[c]; i < grid.starts[c + 1]; i++) {
    seen[grid.items[i]] += 1;
    total += 1;
  }
}
assert(total === pts.length, "every point lands in exactly one bucket");
assert(
  Array.from(seen).every((n) => n === 1),
  "no point is duplicated or dropped by the counting sort",
);

// Buckets hold only points whose own cell matches.
for (let c = 0; c < grid.cols * grid.rows; c++) {
  for (let i = grid.starts[c]; i < grid.starts[c + 1]; i++) {
    assert(grid.cellOf(pts[grid.items[i]]) === c, "bucket contents match their cell");
  }
}

// Query is a superset of brute force for every radius the engine uses.
const out = [];
for (const radius of [SOLDIER_BODY_GAP, FIGHT_RADIUS, FIGHT_RADIUS * 1.5, 90]) {
  for (let i = 0; i < pts.length; i += 17) {
    const p = pts[i];
    const brute = [];
    for (let j = 0; j < pts.length; j++) {
      if (j !== i && dist(p, pts[j]) <= radius) brute.push(j);
    }
    const n = grid.queryInto(p.x, p.y, radius, out);
    const got = new Set(out.slice(0, n));
    assert(
      brute.every((j) => got.has(j)),
      `grid query misses a true neighbour at radius ${radius}`,
    );
  }
}

// Candidate count stays bounded, which is the whole point of the index.
let worst = 0;
for (const p of pts) {
  worst = Math.max(worst, grid.queryInto(p.x, p.y, SOLDIER_BODY_GAP, out));
}
assert(worst < pts.length / 4, "separation query must not scan the whole roster");

// Out-of-bounds coordinates clamp instead of throwing or corrupting buckets.
grid.rebuild([{ x: -500, y: -500 }, { x: WORLD_W + 900, y: WORLD_H + 900 }]);
assert(grid.queryInto(-400, -400, 40, out) === 1, "left-top overflow clamps into the first cell");
assert(grid.queryInto(WORLD_W + 10, WORLD_H + 10, 40, out) === 1, "bottom-right overflow clamps");

grid.rebuild([]);
assert(grid.queryInto(100, 100, 40, out) === 0, "empty roster queries return nothing");

// Rebuild grows the backing store without losing points.
const many = [];
for (let i = 0; i < 4000; i++) many.push({ x: rng() * WORLD_W, y: rng() * WORLD_H });
grid.rebuild(many);
let regrown = 0;
for (let c = 0; c < grid.cols * grid.rows; c++) regrown += grid.starts[c + 1] - grid.starts[c];
assert(regrown === many.length, "grid regrows for a bigger roster");

console.log("grid tests passed");
