import {
  BASE_COUNT_MAX,
  BASE_COUNT_MIN,
  BASE_GAP,
  BASE_RADIUS,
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
  if (p.y > WORLD_H - 120) return true;
  if (p.x < 250 && p.y > WORLD_H - 380) return true;
  if (Math.abs(p.x - WORLD_W * 0.5) < 200 && p.y > WORLD_H - 150) return true;
  return false;
}

function pushFromUiZones(list: Territory[]): void {
  for (const t of list) {
    let { x, y } = t.center;
    if (x < 250 && y > WORLD_H - 380) {
      y -= 36;
      x += 24;
    }
    if (Math.abs(x - WORLD_W * 0.5) < 200 && y > WORLD_H - 150) {
      y -= 44;
    }
    if (y > WORLD_H - 110) {
      y -= (y - (WORLD_H - 110)) * 0.65 + 8;
    }
    t.center.x = x;
    t.center.y = y;
    clampCenter(t, ringRadius(t.radius));
    applyShape(t, t.shape);
  }
}

function tryPlace(rng: () => number, n: number, gap: number): Point[] {
  const { x0, y0, w, h } = inBounds();
  const pts: Point[] = [];
  const quads = [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ];
  for (let i = quads.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [quads[i], quads[j]] = [quads[j], quads[i]];
  }
  for (const [qx, qy] of quads) {
    if (pts.length >= n) break;
    let placed: Point | null = null;
    for (let s = 0; s < 40; s++) {
      const p = randPoint(rng, x0 + qx * w * 0.5, y0 + qy * h * 0.5, w * 0.5, h * 0.5);
      if (inUiZone(p)) continue;
      if (pts.length === 0 || minDist(p, pts) >= gap) {
        placed = p;
        break;
      }
    }
    if (placed) pts.push(placed);
  }

  for (let i = 0; i < n * 220 && pts.length < n; i++) {
    const p = randPoint(rng, x0, y0, w, h);
    if (inUiZone(p)) continue;
    if (minDist(p, pts) >= gap) pts.push(p);
  }
  return pts;
}

function placeCenters(rng: () => number, n: number): Point[] {
  let gap = MIN_GAP;
  for (let pass = 0; pass < 8; pass++) {
    const pts = tryPlace(rng, n, gap);
    if (pts.length >= n) return pts.slice(0, n);
    gap = Math.max(GAP_FLOOR, gap - 6);
  }
  const packed = tryPlace(rng, n, GAP_FLOOR);
  return packed.length >= 2 ? packed : tryPlace(rng, Math.max(2, n), GAP_FLOOR);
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
  if (difficulty === "easy") return { min: 8, max: 10 };
  if (difficulty === "hard") return { min: 16, max: 20 };
  return { min: BASE_COUNT_MIN, max: BASE_COUNT_MAX };
}

export function createMap(seed = 20260815, bots = 1, difficulty: Difficulty = "medium"): Territory[] {
  const rng = mulberry32(seed);
  const { min, max } = baseCountRange(difficulty);
  const n = randInt(rng, min, max);
  const centers = placeCenters(rng, n);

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
  pushFromUiZones(territories);
  separateBases(territories);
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
