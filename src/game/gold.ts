import {
  BASE_RADIUS,
  DEFENSE_OUTER_MUL,
  MAP_EDGE_PAD,
  SOLDIER_GAP,
  WORLD_H,
  WORLD_W,
  ringRadius,
} from "./config";
import { dist } from "./geo";
import { HUD_MAX_BASE_CENTER_Y, pointInHudZone } from "./hudZones";
import { mulberry32 } from "./rng";
import { isFaction, type Depot, type Faction, type Point, type Territory } from "./types";

/** Gold mines per map. */
export const DEPOT_COUNT = 4;
export const DEPOT_GOLD_MIN = 50;
export const DEPOT_GOLD_MAX = 250;
/** Mine art units -> world units (rock is ~115 art units across). */
export const MINE_ART_SCALE = 0.62;
/** Rock body radius, world units. Routes and placement keep clear of it. */
export const MINE_ROCK_R = 36;
/** Door center, distance from the depot center along its facing. */
export const MINE_DOOR_OFFSET = 52 * MINE_ART_SCALE;
/** Where miners stand to dig, just in front of the door. */
export const MINE_DIG_OFFSET = 66 * MINE_ART_SCALE;
/** Routes line up this far out in front of the door, then walk straight in. */
export const MINE_APPROACH = MINE_DOOR_OFFSET + 50;
/** Extra room routes keep from anything they steer around, so units do not snag. */
export const ROUTE_CLEARANCE = 12;
/** Uncover every mine for every side at the start (off: mines are found through fog). */
export const MINES_START_REVEALED = false;
/** Radius of ground uncovered around each mine at the start. */
export const MINE_REVEAL_R = 90;
/** Gold one miner carries per trip. */
export const MINE_LOAD = 5;
/** Seconds of digging per load. */
export const MINE_DIG_TIME = 2.6;
/** Miners walk a bit slower than a marching column. */
export const MINER_SPEED_MUL = 0.85;

/** Unit vector the door faces (canvas coords, y down). 270 = down the screen. */
export function facingVec(facing: number): Point {
  const a = (facing * Math.PI) / 180;
  return { x: Math.cos(a), y: -Math.sin(a) };
}

/** Canvas rotation (radians) that turns the art (door pointing down) to `facing`. */
export function facingRotation(facing: number): number {
  return ((270 - facing) * Math.PI) / 180;
}

export function doorPoint(d: Depot): Point {
  const v = facingVec(d.facing);
  return { x: d.x + v.x * MINE_DOOR_OFFSET, y: d.y + v.y * MINE_DOOR_OFFSET };
}

/** Lined up straight in front of the door, clear of the rock and braziers. */
export function approachPoint(d: Depot): Point {
  const v = facingVec(d.facing);
  return { x: d.x + v.x * MINE_APPROACH, y: d.y + v.y * MINE_APPROACH };
}

export function digPoint(d: Depot): Point {
  const v = facingVec(d.facing);
  return { x: d.x + v.x * MINE_DIG_OFFSET, y: d.y + v.y * MINE_DIG_OFFSET };
}

/**
 * 50..250, middle amounts most common, high amounts rarer than low ones:
 * a bell (mean of three rolls) pushed toward the low end.
 */
export function rollDepotGold(rng: () => number): number {
  const bell = (rng() + rng() + rng()) / 3;
  const skew = Math.pow(bell, 1.25);
  return Math.round(DEPOT_GOLD_MIN + skew * (DEPOT_GOLD_MAX - DEPOT_GOLD_MIN));
}

function snap30(deg: number): number {
  const s = Math.round(deg / 30) * 30;
  return ((s % 360) + 360) % 360 || 360;
}

/** Faces roughly toward the open middle of the map, give or take 60 degrees, in 30 degree steps. */
function pickFacing(p: Point, rng: () => number): number {
  const mid = { x: WORLD_W / 2, y: Math.min(WORLD_H, HUD_MAX_BASE_CENTER_Y) / 2 };
  const toMid = Math.atan2(-(mid.y - p.y), mid.x - p.x) * (180 / Math.PI);
  return snap30(toMid + (rng() * 2 - 1) * 60);
}

/**
 * Scatter the mines: clear of every base ring (with room to walk around),
 * off the HUD and the rim, apart from each other. Natural, not mirrored, but
 * no faction's start gets every close mine (nearest-mine distance within 1.8x).
 */
export function placeDepots(territories: Territory[], seed: number, count = DEPOT_COUNT): Depot[] {
  const rng = mulberry32((seed ^ 0x601d5eed) >>> 0);
  const ring = ringRadius(BASE_RADIUS);
  const edge = MAP_EDGE_PAD + MINE_ROCK_R + 40;
  const maxY = Math.min(WORLD_H - edge, HUD_MAX_BASE_CENTER_Y);
  const starts = territories.filter((t) => isFaction(t.owner));
  // Crowded map: spacing eases off over the attempts so every map still gets all its mines.
  let ease = 1;
  const clearOfBases = (p: Point): boolean =>
    territories.every((t) => dist(p, t.center) >= Math.max(t.perimeterR, ring) + MINE_ROCK_R + 8 + 62 * ease);
  const sample = (): Point => ({ x: edge + rng() * (WORLD_W - edge * 2), y: edge + rng() * (maxY - edge) });

  const fair = (pts: Point[]): boolean => {
    if (starts.length < 2) return true;
    const near = starts.map((t) => Math.min(...pts.map((p) => dist(p, t.center))));
    return Math.max(...near) <= Math.min(...near) * 1.8 + 1;
  };

  let pts: Point[] = [];
  let best: Point[] = [];
  for (let attempt = 0; attempt < 90; attempt++) {
    ease = attempt < 30 ? 1 : Math.max(0, 1 - (attempt - 29) / 30);
    pts = [];
    for (let k = 0; k < count; k++) {
      for (let i = 0; i < 200; i++) {
        const p = sample();
        if (pointInHudZone(p)) continue;
        if (!clearOfBases(p)) continue;
        if (pts.some((q) => dist(p, q) < 200 + 220 * ease)) continue;
        pts.push(p);
        break;
      }
    }
    if (pts.length > best.length) best = pts;
    if (pts.length === count && fair(pts)) {
      best = pts;
      break;
    }
  }

  return best.map((p, id) => ({
    id,
    x: p.x,
    y: p.y,
    gold: rollDepotGold(rng),
    facing: pickFacing(p, rng),
    seed: Math.floor(rng() * 1e9),
  }));
}

/** Circle the route planner must not cross. */
export type Blocker = { x: number; y: number; r: number };

/**
 * What a gold route from `owner` steers around: every other faction's outer
 * (2nd) perimeter ring, neutral rings, your other forts' art, and other mines.
 */
export function routeBlockers(
  territories: Territory[],
  depots: Depot[],
  owner: Faction,
  fromBaseId: number,
  toDepotId: number,
): Blocker[] {
  const out: Blocker[] = [];
  for (const t of territories) {
    if (t.id === fromBaseId) continue;
    if (isFaction(t.owner) && t.owner !== owner) {
      out.push({ x: t.center.x, y: t.center.y, r: t.perimeterR * DEFENSE_OUTER_MUL + 10 });
    } else if (t.owner === "neutral") {
      out.push({ x: t.center.x, y: t.center.y, r: t.perimeterR + 8 });
    } else {
      out.push({ x: t.center.x, y: t.center.y, r: t.radius * 1.3 });
    }
  }
  for (const d of depots) {
    // The target mine too: routes wrap around its rock to the front, never over it.
    out.push({ x: d.x, y: d.y, r: d.id === toDepotId ? MINE_ROCK_R + 16 : MINE_ROCK_R + 20 });
  }
  return out;
}

const CELL = 24;

function blockedGrid(blockers: Blocker[]): { cols: number; rows: number; cells: Uint8Array } {
  const cols = Math.ceil(WORLD_W / CELL);
  const rows = Math.ceil(WORLD_H / CELL);
  const cells = new Uint8Array(cols * rows);
  for (const b of blockers) {
    const c0 = Math.max(0, Math.floor((b.x - b.r) / CELL));
    const c1 = Math.min(cols - 1, Math.floor((b.x + b.r) / CELL));
    const r0 = Math.max(0, Math.floor((b.y - b.r) / CELL));
    const r1 = Math.min(rows - 1, Math.floor((b.y + b.r) / CELL));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const cx = (c + 0.5) * CELL;
        const cy = (r + 0.5) * CELL;
        if ((cx - b.x) ** 2 + (cy - b.y) ** 2 <= (b.r + CELL * 0.5) ** 2) cells[r * cols + c] = 1;
      }
    }
  }
  return { cols, rows, cells };
}

/** True if the straight segment a-b touches no blocker. */
export function segmentClear(a: Point, b: Point, blockers: readonly Blocker[]): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy || 1;
  for (const o of blockers) {
    const t = Math.max(0, Math.min(1, ((o.x - a.x) * dx + (o.y - a.y) * dy) / len2));
    const px = a.x + dx * t - o.x;
    const py = a.y + dy * t - o.y;
    if (px * px + py * py < o.r * o.r) return false;
  }
  return true;
}

/**
 * Walkable line from `from` to `to` that steers around `blockers`: A* on a
 * coarse grid, then pulled tight so it only bends where it must. Start and
 * goal may sit inside a blocker (a base right next to an enemy ring); the
 * route just leaves it by the shortest way. Falls back to a straight line.
 */
export function planRoute(from: Point, to: Point, blockers: Blocker[], clearance = ROUTE_CLEARANCE): Point[] {
  // Blockers that hold the start or goal would wall them in; drop those.
  // The rest get extra room so the line never hugs an edge.
  const live = blockers
    .filter((b) => dist(from, b) > b.r && dist(to, b) > b.r)
    .map((b) => ({ x: b.x, y: b.y, r: b.r + clearance }))
    .filter((b) => dist(from, b) > b.r && dist(to, b) > b.r);
  if (segmentClear(from, to, live)) return [{ ...from }, { ...to }];
  const g = blockedGrid(live);
  const idx = (p: Point): number => {
    const c = Math.max(0, Math.min(g.cols - 1, Math.floor(p.x / CELL)));
    const r = Math.max(0, Math.min(g.rows - 1, Math.floor(p.y / CELL)));
    return r * g.cols + c;
  };
  const start = idx(from);
  const goal = idx(to);
  const n = g.cols * g.rows;
  const gScore = new Float32Array(n).fill(Infinity);
  const came = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const gc = goal % g.cols;
  const gr = Math.floor(goal / g.cols);
  const h = (i: number): number => {
    const dc = Math.abs((i % g.cols) - gc);
    const dr = Math.abs(Math.floor(i / g.cols) - gr);
    return (Math.max(dc, dr) + 0.4142 * Math.min(dc, dr)) * CELL;
  };
  // Binary heap of [f, index].
  const heapF: number[] = [];
  const heapI: number[] = [];
  const push = (f: number, i: number): void => {
    heapF.push(f);
    heapI.push(i);
    let k = heapF.length - 1;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (heapF[p] <= heapF[k]) break;
      [heapF[p], heapF[k]] = [heapF[k], heapF[p]];
      [heapI[p], heapI[k]] = [heapI[k], heapI[p]];
      k = p;
    }
  };
  const pop = (): number => {
    const top = heapI[0];
    const lf = heapF.pop()!;
    const li = heapI.pop()!;
    if (heapF.length > 0) {
      heapF[0] = lf;
      heapI[0] = li;
      let k = 0;
      for (;;) {
        const l = k * 2 + 1;
        const r = l + 1;
        let m = k;
        if (l < heapF.length && heapF[l] < heapF[m]) m = l;
        if (r < heapF.length && heapF[r] < heapF[m]) m = r;
        if (m === k) break;
        [heapF[m], heapF[k]] = [heapF[k], heapF[m]];
        [heapI[m], heapI[k]] = [heapI[k], heapI[m]];
        k = m;
      }
    }
    return top;
  };
  gScore[start] = 0;
  push(h(start), start);
  let found = false;
  while (heapF.length > 0) {
    const cur = pop();
    if (cur === goal) {
      found = true;
      break;
    }
    if (closed[cur]) continue;
    closed[cur] = 1;
    const cc = cur % g.cols;
    const cr = Math.floor(cur / g.cols);
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        const nc = cc + dc;
        const nr = cr + dr;
        if (nc < 0 || nr < 0 || nc >= g.cols || nr >= g.rows) continue;
        const ni = nr * g.cols + nc;
        if (closed[ni] || (g.cells[ni] && ni !== goal)) continue;
        // No corner cutting past a blocked cell.
        if (dr && dc && (g.cells[cr * g.cols + nc] || g.cells[nr * g.cols + cc])) continue;
        const step = dr && dc ? CELL * 1.4142 : CELL;
        const ng = gScore[cur] + step;
        if (ng >= gScore[ni]) continue;
        gScore[ni] = ng;
        came[ni] = cur;
        push(ng + h(ni), ni);
      }
    }
  }
  if (!found) return [{ ...from }, { ...to }];
  const cells: Point[] = [];
  for (let i = goal; i !== -1 && i !== start; i = came[i]) {
    cells.push({ x: ((i % g.cols) + 0.5) * CELL, y: (Math.floor(i / g.cols) + 0.5) * CELL });
  }
  cells.reverse();
  const raw = [{ ...from }, ...cells.slice(0, -1), { ...to }];
  // Pull tight: from each kept point, jump to the farthest point in clear sight.
  const out: Point[] = [raw[0]];
  let i = 0;
  while (i < raw.length - 1) {
    let j = raw.length - 1;
    while (j > i + 1 && !segmentClear(raw[i], raw[j], live)) j--;
    out.push(raw[j]);
    i = j;
  }
  return out;
}

/** Half the gap between the two lanes of a route (each side of the drawn line). */
export const LANE_HALF = SOLDIER_GAP * 0.75;

/** Lane each way: out to the mine keeps to one side, back home keeps to the other. */
export type Lane = "out" | "back";

/**
 * Point `i` of a route shifted onto a lane. Each lane keeps to the right of
 * its own direction of travel, so miners going out and coming back pass each
 * other instead of colliding. Corners use the averaged side (mitered so the
 * lane stays the same width). Lanes narrow on the point in front of the door
 * and go through the doorway as two files, one in, one out.
 */
export function lanePoint(path: readonly Point[], i: number, lane: Lane): Point {
  const p = path[i];
  const last = path.length - 1;
  if (path.length < 2) return { x: p.x, y: p.y };
  const side = (a: Point, b: Point): Point => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const d = Math.hypot(dx, dy) || 1;
    // Right of a->b on screen (y down).
    return { x: -dy / d, y: dx / d };
  };
  const nIn = i > 0 ? side(path[i - 1], p) : null;
  const nOut = i < last ? side(p, path[i + 1]) : (nIn ?? { x: 0, y: 0 });
  let nx = nOut.x;
  let ny = nOut.y;
  if (nIn) {
    nx = nIn.x + nOut.x;
    ny = nIn.y + nOut.y;
    const len = Math.hypot(nx, ny);
    if (len < 0.2) {
      nx = nOut.x;
      ny = nOut.y;
    } else {
      // Miter: keep the lane its full width at a bend (capped on sharp turns).
      const cosHalf = len / 2;
      const scale = Math.min(2, 1 / Math.max(0.5, cosHalf));
      nx = (nx / len) * scale;
      ny = (ny / len) * scale;
    }
  }
  const sign = lane === "out" ? 1 : -1;
  // Doorway fits two files side by side, but only just.
  const w = LANE_HALF * (i === last ? 0.42 : i === last - 1 ? 0.6 : 1) * sign;
  return { x: p.x + nx * w, y: p.y + ny * w };
}

/** Split long legs so an edited route has handles to drag along its whole length. */
export function subdivide(path: Point[], maxLeg = 140): Point[] {
  const out: Point[] = [{ ...path[0] }];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const n = Math.max(1, Math.ceil(dist(a, b) / maxLeg));
    for (let k = 1; k <= n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  return out;
}

/** Distance from p to the polyline, and the nearest leg index. */
export function nearestOnPath(path: readonly Point[], p: Point): { d: number; leg: number; at: Point } {
  let best = { d: Infinity, leg: 0, at: path[0] };
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
    const at = { x: a.x + dx * t, y: a.y + dy * t };
    const d = dist(p, at);
    if (d < best.d) best = { d, leg: i, at };
  }
  return best;
}
