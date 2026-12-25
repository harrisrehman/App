import { BASE_ART_FACTOR, SPEAR_BASE_PAD, SOLDIER_BASE_PAD, WORLD_H, WORLD_W } from "./config";
import { dist, nearPoly, pointInPoly } from "./geo";
import type { Point, Territory } from "./types";

export const FLOW_CELL = 24;
export const FLOW_COLS = Math.ceil(WORLD_W / FLOW_CELL);
export const FLOW_ROWS = Math.ceil(WORLD_H / FLOW_CELL);

export type FlowField = {
  destId: number;
  cost: Float32Array;
  dirX: Float32Array;
  dirY: Float32Array;
};

/**
 * 8-connected integration, flattened into typed arrays. The integration and
 * direction passes touch every cell, so tuple destructuring here is measurable.
 */
const NEIGH_DX = Int8Array.from([1, -1, 0, 0, 1, 1, -1, -1]);
const NEIGH_DY = Int8Array.from([0, 0, 1, -1, 1, -1, 1, -1]);
const NEIGH_STEP = Float64Array.from([1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2]);

function strikeR(dest: Territory): number {
  return dest.radius + SPEAR_BASE_PAD;
}

function footprintR(t: Territory, pad = SOLDIER_BASE_PAD): number {
  let polyExt = t.radius;
  for (const p of t.poly) polyExt = Math.max(polyExt, dist(p, t.center));
  const art = (t.radius * BASE_ART_FACTOR) / 2 + pad;
  return Math.max(art, polyExt + pad);
}

function onFootprint(p: Point, t: Territory): boolean {
  if (pointInPoly(p.x, p.y, t.poly)) return true;
  if (nearPoly(p, t.poly, SOLDIER_BASE_PAD)) return true;
  const dx = p.x - t.center.x;
  const dy = p.y - t.center.y;
  const r = footprintR(t);
  return dx * dx + dy * dy <= r * r;
}

function canApproach(p: Point, t: Territory): boolean {
  const d = dist(p, t.center);
  if (d <= strikeR(t)) return true;
  return d <= strikeR(t) + SOLDIER_BASE_PAD;
}

function atStrike(p: Point, dest: Territory): boolean {
  return dist(p, dest.center) <= strikeR(dest);
}

function cellCenter(cx: number, cy: number): Point {
  return { x: cx * FLOW_CELL + FLOW_CELL * 0.5, y: cy * FLOW_CELL + FLOW_CELL * 0.5 };
}

function idx(cx: number, cy: number): number {
  return cy * FLOW_COLS + cx;
}

function clampCol(c: number): number {
  return c < 0 ? 0 : c >= FLOW_COLS ? FLOW_COLS - 1 : c;
}

function clampRow(r: number): number {
  return r < 0 ? 0 : r >= FLOW_ROWS ? FLOW_ROWS - 1 : r;
}

/** Radius that bounds `onFootprint`, so the polygon test can be skipped. */
function footprintBound(t: Territory): number {
  return footprintR(t) + 1;
}

function norm(dx: number, dy: number): Point {
  const d = Math.hypot(dx, dy) || 1;
  return { x: dx / d, y: dy / d };
}

function costAt(cost: Float32Array, cx: number, cy: number): number {
  if (cx < 0 || cy < 0 || cx >= FLOW_COLS || cy >= FLOW_ROWS) return Number.POSITIVE_INFINITY;
  return cost[idx(cx, cy)];
}

/** Integration field from destination strike disk; flow uses cost gradient. */
export function buildBaseFlowField(territories: Territory[], destId: number): FlowField {
  const dest = territories[destId];
  const size = FLOW_COLS * FLOW_ROWS;
  const cost = new Float32Array(size);
  cost.fill(Number.POSITIVE_INFINITY);
  const queue = new Int32Array(size);
  let tail = 0;

  // Only cells inside a base's bounding box can be blocked, so the sweep runs
  // per base instead of testing every cell against every base.
  const walk = new Uint8Array(size).fill(1);
  const probe = { x: 0, y: 0 };
  for (const t of territories) {
    const r = footprintBound(t);
    const c0 = clampCol(Math.floor((t.center.x - r) / FLOW_CELL));
    const c1 = clampCol(Math.floor((t.center.x + r) / FLOW_CELL));
    const r0 = clampRow(Math.floor((t.center.y - r) / FLOW_CELL));
    const r1 = clampRow(Math.floor((t.center.y + r) / FLOW_CELL));
    for (let cy = r0; cy <= r1; cy++) {
      probe.y = cy * FLOW_CELL + FLOW_CELL * 0.5;
      for (let cx = c0; cx <= c1; cx++) {
        const i = idx(cx, cy);
        if (walk[i] === 0) continue;
        probe.x = cx * FLOW_CELL + FLOW_CELL * 0.5;
        if (!onFootprint(probe, t)) continue;
        if (t.id === destId && canApproach(probe, t)) continue;
        walk[i] = 0;
      }
    }
  }

  const seedR = strikeR(dest);
  const sc0 = clampCol(Math.floor((dest.center.x - seedR) / FLOW_CELL));
  const sc1 = clampCol(Math.floor((dest.center.x + seedR) / FLOW_CELL));
  const sr0 = clampRow(Math.floor((dest.center.y - seedR) / FLOW_CELL));
  const sr1 = clampRow(Math.floor((dest.center.y + seedR) / FLOW_CELL));
  for (let cy = sr0; cy <= sr1; cy++) {
    probe.y = cy * FLOW_CELL + FLOW_CELL * 0.5;
    for (let cx = sc0; cx <= sc1; cx++) {
      const i = idx(cx, cy);
      if (walk[i] === 0) continue;
      probe.x = cx * FLOW_CELL + FLOW_CELL * 0.5;
      if (!atStrike(probe, dest)) continue;
      cost[i] = 0;
      queue[tail++] = i;
    }
  }

  if (tail === 0) {
    const cx = Math.max(0, Math.min(FLOW_COLS - 1, Math.floor(dest.center.x / FLOW_CELL)));
    const cy = Math.max(0, Math.min(FLOW_ROWS - 1, Math.floor(dest.center.y / FLOW_CELL)));
    const i = idx(cx, cy);
    cost[i] = 0;
    queue[tail++] = i;
  }

  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    const cx = i % FLOW_COLS;
    const cy = (i / FLOW_COLS) | 0;
    const base = cost[i];
    for (let k = 0; k < 8; k++) {
      const nx = cx + NEIGH_DX[k];
      const ny = cy + NEIGH_DY[k];
      if (nx < 0 || ny < 0 || nx >= FLOW_COLS || ny >= FLOW_ROWS) continue;
      const ni = idx(nx, ny);
      if (cost[ni] !== Number.POSITIVE_INFINITY) continue;
      if (walk[ni] === 0) continue;
      cost[ni] = base + NEIGH_STEP[k];
      queue[tail++] = ni;
    }
  }

  const dirX = new Float32Array(size);
  const dirY = new Float32Array(size);
  const cxc = dest.center.x;
  const cyc = dest.center.y;
  for (let cy = 0; cy < FLOW_ROWS; cy++) {
    const py = cy * FLOW_CELL + FLOW_CELL * 0.5;
    for (let cx = 0; cx < FLOW_COLS; cx++) {
      const i = idx(cx, cy);
      const c = cost[i];
      let fx = 0;
      let fy = 0;
      if (c > 0 && Number.isFinite(c)) {
        let best = c;
        for (let k = 0; k < 8; k++) {
          const nc = costAt(cost, cx + NEIGH_DX[k], cy + NEIGH_DY[k]);
          if (!Number.isFinite(nc) || nc >= best) continue;
          best = nc;
          fx = NEIGH_DX[k];
          fy = NEIGH_DY[k];
        }
      }
      if (fx === 0 && fy === 0) {
        fx = cxc - (cx * FLOW_CELL + FLOW_CELL * 0.5);
        fy = cyc - py;
      }
      const d = Math.hypot(fx, fy) || 1;
      dirX[i] = fx / d;
      dirY[i] = fy / d;
    }
  }

  return { destId, cost, dirX, dirY };
}

/**
 * Obstacle-free field aimed straight at the base. Stands in for a tick or two
 * when the per-tick build budget is spent, so a capture cannot stall the frame.
 */
export function buildDirectFlowField(dest: Territory, destId: number): FlowField {
  const size = FLOW_COLS * FLOW_ROWS;
  const cost = new Float32Array(size);
  const dirX = new Float32Array(size);
  const dirY = new Float32Array(size);
  for (let cy = 0; cy < FLOW_ROWS; cy++) {
    const py = cy * FLOW_CELL + FLOW_CELL * 0.5;
    for (let cx = 0; cx < FLOW_COLS; cx++) {
      const i = idx(cx, cy);
      const dx = dest.center.x - (cx * FLOW_CELL + FLOW_CELL * 0.5);
      const dy = dest.center.y - py;
      const d = Math.hypot(dx, dy) || 1;
      cost[i] = d;
      dirX[i] = dx / d;
      dirY[i] = dy / d;
    }
  }
  return { destId, cost, dirX, dirY };
}

function dirAt(field: FlowField, cx: number, cy: number, dest: Territory, fallback: Point): Point {
  if (cx < 0 || cy < 0 || cx >= FLOW_COLS || cy >= FLOW_ROWS) {
    return norm(fallback.x - cx * FLOW_CELL, fallback.y - cy * FLOW_CELL);
  }
  const i = idx(cx, cy);
  const fx = field.dirX[i];
  const fy = field.dirY[i];
  if (Math.abs(fx) + Math.abs(fy) > 0.001) return { x: fx, y: fy };
  return norm(fallback.x - cellCenter(cx, cy).x, fallback.y - cellCenter(cx, cy).y);
}

/** Single-cell flow sample — avoids bilinear arcs between grid directions. */
export function sampleFlow(
  field: FlowField,
  x: number,
  y: number,
  fallback: Point,
  dest: Territory,
): Point {
  const cx = Math.floor(x / FLOW_CELL - 0.5);
  const cy = Math.floor(y / FLOW_CELL - 0.5);
  return dirAt(field, cx, cy, dest, fallback);
}
