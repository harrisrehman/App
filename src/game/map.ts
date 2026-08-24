import {
  BASE_COUNT_MAX,
  BASE_COUNT_MIN,
  BASE_GAP,
  BASE_RADIUS,
  MAP_EDGE_PAD,
  NEUTRAL_TROOPS,
  RING_GAP,
  START_MIN_DIST,
  START_TROOPS,
  WORLD_H,
  WORLD_W,
  ringRadius,
  rules,
} from "./config";
import { dist } from "./geo";
import { HUD_BASE_PAD, pointInHudZone, pushPointFromHudZones } from "./hudZones";
import { mulberry32, randInt } from "./rng";
import { BOTS, type BaseShape, type BotId, type Difficulty, type Owner, type Point, type Territory } from "./types";

const MIN_GAP = BASE_GAP;
const GAP_FLOOR = 2 * ringRadius(BASE_RADIUS * 0.95) + RING_GAP;

export function ownerShape(owner: Owner): BaseShape {
  if (owner === "player") return "circle";
  if (owner === "ai1") return "triangle";
  if (owner === "ai2") return "square";
  if (owner === "ai3") return "diamond";
  if (owner === "ai4") return "pentagon";
  return "hexagon";
}

function regular(n: number, r: number, twist: number): Point[] {
  return Array.from({ length: n }, (_, i) => {
    const a = twist + (i / n) * Math.PI * 2;
    return { x: Math.cos(a) * r, y: Math.sin(a) * r };
  });
}

export function shapePoly(shape: BaseShape, radius: number): Point[] {
  if (shape === "circle") return regular(24, radius, 0);
  if (shape === "triangle") return regular(3, radius * 1.12, -Math.PI / 2);
  if (shape === "square") return regular(4, radius * 1.05, Math.PI / 4);
  if (shape === "diamond") return regular(4, radius * 1.12, 0);
  if (shape === "pentagon") return regular(5, radius * 1.08, -Math.PI / 2);
  return regular(6, radius, Math.PI / 6);
}

export function applyShape(t: Territory, shape: BaseShape = ownerShape(t.owner)): void {
  t.shape = shape;
  t.localPoly = shapePoly(shape, t.radius);
  t.poly = t.localPoly.map((p) => ({ x: t.center.x + p.x, y: t.center.y + p.y }));
}

function inBounds(): { x0: number; y0: number; w: number; h: number } {
  return { x0: 0, y0: 0, w: WORLD_W, h: WORLD_H };
}

function randPoint(rng: () => number, x0: number, y0: number, w: number, h: number): Point {
  return { x: x0 + rng() * w, y: y0 + rng() * h };
}

function minDist(p: Point, pts: Point[]): number {
  let best = 9999;
  for (const q of pts) {
    const d = dist(p, q);
    if (d < best) best = d;
  }
  return best;
}

function inUiZone(p: Point): boolean {
  return pointInHudZone(p, HUD_BASE_PAD);
}

function clearHudOverlap(list: Territory[]): void {
  const ring = ringRadius(BASE_RADIUS);
  for (let pass = 0; pass < 48; pass++) {
    let moved = false;
    for (const t of list) {
      if (!inUiZone(t.center)) continue;
      moved = true;
      pushPointFromHudZones(t.center, HUD_BASE_PAD);
      clampCenter(t, ring);
      applyShape(t, t.shape);
    }
    if (!moved) break;
  }
}

function valueNoise(x: number, y: number, seed: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const tx = x - x0;
  const ty = y - y0;
  const a = hash2(x0, y0, seed);
  const b = hash2(x0 + 1, y0, seed);
  const c = hash2(x0, y0 + 1, seed);
  const d = hash2(x0 + 1, y0 + 1, seed);
  const ux = tx * tx * (3 - 2 * tx);
  const uy = ty * ty * (3 - 2 * ty);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function hash2(x: number, y: number, seed: number): number {
  let h = seed + x * 374761393 + y * 668265263;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function fertility(p: Point, seed: number): number {
  const n1 = valueNoise(p.x * 0.0021, p.y * 0.0021, seed);
  const n2 = valueNoise(p.x * 0.0054 + 90, p.y * 0.0054 - 40, seed + 17);
  return n1 * 0.62 + n2 * 0.38;
}

function localGap(p: Point, baseGap: number, seed: number): number {
  const n = valueNoise(p.x * 0.0034 + seed * 0.01, p.y * 0.0034, seed + 3);
  return baseGap * (0.76 + n * 0.48);
}

function pickSpread(candidates: Point[], rng: () => number, n: number): Point[] {
  if (candidates.length <= n) return candidates.slice();
  const picked = [candidates[Math.floor(rng() * candidates.length)]];
  while (picked.length < n) {
    let best = candidates[0];
    let bestScore = -1;
    for (const c of candidates) {
      if (picked.includes(c)) continue;
      let score = Infinity;
      for (const q of picked) score = Math.min(score, dist(c, q));
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    picked.push(best);
  }
  return picked;
}

function poissonCenters(rng: () => number, n: number, gap: number, seed: number): Point[] {
  const { x0, y0, w, h } = inBounds();
  const edge = ringRadius(BASE_RADIUS) + MAP_EDGE_PAD;
  const minX = x0 + edge;
  const minY = y0 + edge;
  const maxX = x0 + w - edge;
  const maxY = y0 + h - edge;
  if (maxX <= minX || maxY <= minY) return [];

  const cell = gap / Math.SQRT2;
  const cols = Math.max(1, Math.ceil((maxX - minX) / cell));
  const rows = Math.max(1, Math.ceil((maxY - minY) / cell));
  const grid: (Point | null)[][] = Array.from({ length: cols }, () => Array.from({ length: rows }, () => null));

  const gridAt = (p: Point): { gx: number; gy: number } => ({
    gx: Math.min(cols - 1, Math.max(0, Math.floor((p.x - minX) / cell))),
    gy: Math.min(rows - 1, Math.max(0, Math.floor((p.y - minY) / cell))),
  });

  const farEnough = (p: Point): boolean => {
    if (inUiZone(p)) return false;
    if (fertility(p, seed) < 0.24) return false;
    const { gx, gy } = gridAt(p);
    const need = localGap(p, gap, seed);
    for (let ix = Math.max(0, gx - 2); ix <= Math.min(cols - 1, gx + 2); ix++) {
      for (let iy = Math.max(0, gy - 2); iy <= Math.min(rows - 1, gy + 2); iy++) {
        const q = grid[ix][iy];
        if (!q) continue;
        const sep = (localGap(p, gap, seed) + localGap(q, gap, seed)) * 0.5;
        if (dist(p, q) < sep) return false;
      }
    }
    return true;
  };

  const pts: Point[] = [];
  const active: Point[] = [];
  for (let attempt = 0; attempt < 48 && pts.length === 0; attempt++) {
    const p = {
      x: minX + rng() * (maxX - minX),
      y: minY + rng() * (maxY - minY),
    };
    if (!farEnough(p)) continue;
    pts.push(p);
    active.push(p);
    const g = gridAt(p);
    grid[g.gx][g.gy] = p;
  }
  if (pts.length === 0) return [];

  let tries = 0;
  while (active.length > 0 && pts.length < n * 8 && tries < 12000) {
    tries++;
    const idx = Math.floor(rng() * active.length);
    const center = active[idx];
    const need = localGap(center, gap, seed);
    let placed = false;
    for (let k = 0; k < 14; k++) {
      const a = rng() * Math.PI * 2;
      const r = need * (0.95 + rng() * 1.05);
      const p = { x: center.x + Math.cos(a) * r, y: center.y + Math.sin(a) * r };
      if (p.x < minX || p.x > maxX || p.y < minY || p.y > maxY) continue;
      if (!farEnough(p)) continue;
      pts.push(p);
      active.push(p);
      const g = gridAt(p);
      grid[g.gx][g.gy] = p;
      placed = true;
      break;
    }
    if (!placed) active.splice(idx, 1);
  }

  return pickSpread(pts, rng, n);
}

function tryPlace(rng: () => number, n: number, gap: number, seed: number): Point[] {
  const pts = poissonCenters(rng, n, gap, seed);
  if (pts.length >= n) return pts.slice(0, n);

  const { x0, y0, w, h } = inBounds();
  for (let i = 0; i < n * 220 && pts.length < n; i++) {
    const p = randPoint(rng, x0, y0, w, h);
    if (inUiZone(p)) continue;
    if (fertility(p, seed) < 0.2) continue;
    if (minDist(p, pts) >= gap * 0.82) pts.push(p);
  }
  return pts;
}

function placeCenters(rng: () => number, n: number, seed: number): Point[] {
  let gap = MIN_GAP;
  for (let pass = 0; pass < 8; pass++) {
    const pts = tryPlace(rng, n, gap, seed);
    if (pts.length >= n) return jitterCenters(pts.slice(0, n), rng);
    gap = Math.max(GAP_FLOOR, gap - 6);
  }
  const packed = tryPlace(rng, n, GAP_FLOOR, seed);
  return jitterCenters(packed.length >= 2 ? packed : tryPlace(rng, Math.max(2, n), GAP_FLOOR, seed), rng);
}

function jitterCenters(pts: Point[], rng: () => number): Point[] {
  return pts.map((p) => ({
    x: p.x + (rng() - 0.5) * 10,
    y: p.y + (rng() - 0.5) * 10,
  }));
}


function clampCenter(t: Territory, extra: number): void {
  const { x0, y0, w, h } = inBounds();
  t.center.x = Math.min(x0 + w - extra, Math.max(x0 + extra, t.center.x));
  t.center.y = Math.min(y0 + h - extra, Math.max(y0 + extra, t.center.y));
}

function separateBases(list: Territory[]): void {
  const rings = list.map((t) => ringRadius(t.radius));
  for (let iter = 0; iter < 64; iter++) {
    let moved = false;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        const need = rings[i] + rings[j] + RING_GAP;
        const d = dist(a.center, b.center);
        if (d >= need) continue;
        const nx = d < 0.001 ? 1 : (b.center.x - a.center.x) / d;
        const ny = d < 0.001 ? 0 : (b.center.y - a.center.y) / d;
        const push = (need - Math.max(d, 0.001)) / 2 + 0.6;
        a.center.x -= nx * push;
        a.center.y -= ny * push;
        b.center.x += nx * push;
        b.center.y += ny * push;
        moved = true;
      }
    }
    for (let i = 0; i < list.length; i++) clampCenter(list[i], rings[i]);
    if (!moved) break;
  }
  for (const t of list) {
    t.poly = t.localPoly.map((p) => ({ x: t.center.x + p.x, y: t.center.y + p.y }));
  }
}

function nearestIds(index: number, centers: Point[], k: number): number[] {
  return centers
    .map((p, id) => ({ id, d: dist(p, centers[index]) }))
    .filter((x) => x.id !== index)
    .sort((a, b) => a.d - b.d)
    .slice(0, k)
    .map((x) => x.id);
}

function pickStarts(centers: Point[], rng: () => number, count: number): number[] {
  const n = centers.length;
  const need = Math.min(Math.max(2, count), n);
  const picked = [Math.floor(rng() * n)];
  while (picked.length < need) {
    let best = -1;
    let bestScore = -1;
    for (let i = 0; i < n; i++) {
      if (picked.includes(i)) continue;
      let minD = 9999;
      for (const p of picked) minD = Math.min(minD, dist(centers[i], centers[p]));
      if (minD > bestScore) {
        bestScore = minD;
        best = i;
      }
    }
    if (best < 0) break;
    picked.push(best);
  }
  if (picked.length >= 2 && dist(centers[picked[0]], centers[picked[1]]) < START_MIN_DIST * 0.55) {
    let far = picked[1];
    let farD = -1;
    for (let i = 0; i < n; i++) {
      if (i === picked[0]) continue;
      const d = dist(centers[picked[0]], centers[i]);
      if (d > farD) {
        farD = d;
        far = i;
      }
    }
    picked[1] = far;
  }
  return picked;
}

function baseCountRange(difficulty: Difficulty): { min: number; max: number } {
  if (difficulty === "easy") return { min: 12, max: 16 };
  if (difficulty === "hard") return { min: 24, max: 30 };
  return { min: BASE_COUNT_MIN, max: BASE_COUNT_MAX };
}

export function createMap(seed = 20260815, bots = 1, difficulty: Difficulty = "medium"): Territory[] {
  const rng = mulberry32(seed);
  const { min, max } = baseCountRange(difficulty);
  const n = randInt(rng, min, max);
  const centers = placeCenters(rng, n, seed);

  const territories: Territory[] = centers.map((c, id) => {
    const t: Territory = {
      id,
      shape: "hexagon",
      poly: [],
      localPoly: [],
      center: { x: c.x, y: c.y },
      radius: BASE_RADIUS,
      owner: "neutral",
      troops: NEUTRAL_TROOPS,
      health: rules.baseHealth,
      spawnAcc: 0,
      neighbors: [],
    };
    applyShape(t);
    return t;
  });

  separateBases(territories);
  clearHudOverlap(territories);
  separateBases(territories);
  clearHudOverlap(territories);
  const placed = territories.map((t) => t.center);
  for (const t of territories) t.neighbors = nearestIds(t.id, placed, 4);

  const starts = pickStarts(placed, rng, bots + 1);
  let playerId = starts[0];
  if (inUiZone(placed[playerId])) {
    let alt = playerId;
    let bestY = -1;
    for (let i = 0; i < placed.length; i++) {
      if (starts.includes(i)) continue;
      if (inUiZone(placed[i])) continue;
      if (placed[i].y > bestY) {
        bestY = placed[i].y;
        alt = i;
      }
    }
    if (alt !== playerId) {
      const swap = starts.indexOf(alt);
      if (swap >= 0) starts[swap] = playerId;
      else starts[0] = alt;
      playerId = starts[0];
    }
  }
  territories[playerId].owner = "player";
  territories[playerId].troops = START_TROOPS;
  territories[playerId].health = rules.baseHealth;
  applyShape(territories[playerId]);
  for (let i = 1; i < starts.length; i++) {
    const bot: BotId = BOTS[i - 1] ?? "ai1";
    const id = starts[i];
    territories[id].owner = bot;
    territories[id].troops = START_TROOPS;
    territories[id].health = rules.baseHealth;
    applyShape(territories[id]);
  }

  return territories;
}
