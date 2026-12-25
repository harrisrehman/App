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
import { HUD_BASE_PAD, HUD_MAX_BASE_CENTER_Y, pointInHudZone, pushPointFromHudZones } from "./hudZones";
import { mulberry32, randInt } from "./rng";
import { BOTS, type BaseShape, type BotId, type Difficulty, type Owner, type Point, type Territory } from "./types";
import { hasFixedLayout } from "./levels";

const MAP_SPAN = WORLD_W / 1920;
const GAP_FLOOR = (2 * ringRadius(BASE_RADIUS) + RING_GAP) * MAP_SPAN;
const MIN_GAP = Math.max(BASE_GAP * MAP_SPAN, GAP_FLOOR);

/** How far a base center must stay inside the map so its ring never hugs the border. */
function centerMargin(radius = BASE_RADIUS): number {
  return ringRadius(radius) + MAP_EDGE_PAD;
}

function mapInset(): number {
  return centerMargin(BASE_RADIUS);
}

function centerSep(a: Point, b: Point, gap: number, seed: number): number {
  return Math.max(GAP_FLOOR, (localGap(a, gap, seed) + localGap(b, gap, seed)) * 0.5);
}

function inMapWithInset(p: Point): boolean {
  const edge = mapInset();
  return p.x >= edge && p.x <= WORLD_W - edge && p.y >= edge && p.y <= WORLD_H - edge;
}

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
      clampCenter(t);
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

function localGap(p: Point, baseGap: number, seed: number): number {
  const n = valueNoise(p.x * 0.0034 + seed * 0.01, p.y * 0.0034, seed + 3);
  return baseGap * (0.85 + n * 0.38);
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
    if (!inMapWithInset(p)) return false;
    if (inUiZone(p)) return false;
    const { gx, gy } = gridAt(p);
    for (let ix = Math.max(0, gx - 2); ix <= Math.min(cols - 1, gx + 2); ix++) {
      for (let iy = Math.max(0, gy - 2); iy <= Math.min(rows - 1, gy + 2); iy++) {
        const q = grid[ix][iy];
        if (!q) continue;
        if (dist(p, q) < centerSep(p, q, gap, seed)) return false;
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

function farFromAll(p: Point, pts: Point[], gap: number, seed: number): boolean {
  for (const q of pts) {
    if (dist(p, q) < centerSep(p, q, gap, seed)) return false;
  }
  return true;
}

function tryPlace(rng: () => number, n: number, gap: number, seed: number): Point[] {
  const pts = poissonCenters(rng, n, Math.max(gap, GAP_FLOOR), seed);
  if (pts.length >= n) return pts.slice(0, n);

  const edge = mapInset();
  const minX = edge;
  const minY = edge;
  const maxX = WORLD_W - edge;
  const maxY = WORLD_H - edge;
  for (let i = 0; i < n * 280 && pts.length < n; i++) {
    const p = { x: minX + rng() * (maxX - minX), y: minY + rng() * (maxY - minY) };
    if (inUiZone(p)) continue;
    if (!farFromAll(p, pts, gap, seed)) continue;
    pts.push(p);
  }
  return pts;
}

function placeCenters(rng: () => number, n: number, seed: number): Point[] {
  let gap = MIN_GAP;
  for (let pass = 0; pass < 8; pass++) {
    const pts = tryPlace(rng, n, gap, seed);
    if (pts.length >= n) return jitterCenters(pts.slice(0, n), rng);
    gap = Math.max(GAP_FLOOR, gap - 4 * MAP_SPAN);
  }
  const packed = tryPlace(rng, n, GAP_FLOOR, seed);
  return jitterCenters(packed.length >= 2 ? packed : tryPlace(rng, Math.max(2, n), GAP_FLOOR, seed), rng);
}

function jitterCenters(pts: Point[], rng: () => number): Point[] {
  const edge = mapInset();
  return pts.map((p) => ({
    x: Math.min(WORLD_W - edge, Math.max(edge, p.x + (rng() - 0.5) * 6)),
    y: Math.min(WORLD_H - edge, Math.max(edge, p.y + (rng() - 0.5) * 6)),
  }));
}


function clampCenter(t: Territory): void {
  const edge = centerMargin(t.radius);
  t.center.x = Math.min(WORLD_W - edge, Math.max(edge, t.center.x));
  t.center.y = Math.min(WORLD_H - edge, Math.max(edge, t.center.y));
}

function enforceEdgeMargins(list: Territory[]): void {
  for (const t of list) clampCenter(t);
  for (const t of list) {
    t.poly = t.localPoly.map((p) => ({ x: t.center.x + p.x, y: t.center.y + p.y }));
  }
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
    for (const t of list) clampCenter(t);
    if (!moved) break;
  }
  enforceEdgeMargins(list);
}

function nearestIds(index: number, centers: Point[], k: number): number[] {
  return centers
    .map((p, id) => ({ id, d: dist(p, centers[index]) }))
    .filter((x) => x.id !== index)
    .sort((a, b) => a.d - b.d)
    .slice(0, k)
    .map((x) => x.id);
}

function pickStarts(centers: Point[], rng: () => number, count: number, mapSeed: number): number[] {
  const n = centers.length;
  const need = Math.min(Math.max(2, count), n);
  const playerPick = mulberry32((mapSeed ^ 0x504c5259) >>> 0);
  const player = Math.floor(playerPick() * n);
  const minPlayer = START_MIN_DIST * 0.85;
  const minAi = START_MIN_DIST * 0.5;
  const ranked = centers
    .map((c, i) => ({ i, d: i === player ? 0 : dist(c, centers[player]) }))
    .filter((x) => x.i !== player)
    .sort((a, b) => b.d - a.d);

  const picked: number[] = [player];
  const canAdd = (idx: number): boolean => {
    const dPlayer = dist(centers[idx], centers[player]);
    if (dPlayer < minPlayer) return false;
    for (let s = 1; s < picked.length; s++) {
      if (dist(centers[idx], centers[picked[s]]) < minAi) return false;
    }
    return true;
  };

  for (const { i } of ranked) {
    if (picked.length >= need) break;
    if (canAdd(i)) picked.push(i);
  }
  let playerFloor = minPlayer;
  while (picked.length < need && playerFloor > minPlayer * 0.42) {
    for (const { i, d } of ranked) {
      if (picked.length >= need) break;
      if (picked.includes(i) || d < playerFloor) continue;
      let ok = true;
      for (let s = 1; s < picked.length; s++) {
        if (dist(centers[i], centers[picked[s]]) < minAi * 0.85) ok = false;
      }
      if (ok) picked.push(i);
    }
    playerFloor *= 0.9;
  }
  for (let pass = 0; pass < 4; pass++) enforceFactionStartSpacing(centers, picked, minPlayer, minAi);
  return picked;
}

/** Re-seat AI homes on the farthest bases from the player that still fit. */
function enforceFactionStartSpacing(
  centers: Point[],
  starts: number[],
  minPlayer = START_MIN_DIST * 0.85,
  minAi = START_MIN_DIST * 0.5,
): void {
  if (starts.length < 2) return;
  const player = starts[0];
  const aiSlots = starts.length - 1;
  const ranked = centers
    .map((c, i) => ({ i, d: i === player ? 0 : dist(c, centers[player]) }))
    .filter((x) => x.i !== player)
    .sort((a, b) => b.d - a.d);

  const chosen: number[] = [];
  const farEnough = (d: number, floor: number): boolean => d >= floor;
  for (const floor of [minPlayer, minPlayer * 0.72, minPlayer * 0.52]) {
    for (const { i, d } of ranked) {
      if (chosen.length >= aiSlots) break;
      if (chosen.includes(i) || !farEnough(d, floor)) continue;
      chosen.push(i);
    }
    if (chosen.length >= aiSlots) break;
  }
  for (const { i } of ranked) {
    if (chosen.length >= aiSlots) break;
    if (!chosen.includes(i)) chosen.push(i);
  }
  for (let k = 0; k < aiSlots; k++) starts[k + 1] = chosen[k] ?? starts[k + 1];
}

function baseCountRange(difficulty: Difficulty): { min: number; max: number } {
  if (difficulty === "easy") return { min: 8, max: 11 };
  if (difficulty === "hard") return { min: 16, max: 20 };
  return { min: BASE_COUNT_MIN, max: BASE_COUNT_MAX };
}

function makeTerritory(id: number, center: Point): Territory {
  const t: Territory = {
    id,
    shape: "hexagon",
    poly: [],
    localPoly: [],
    center: { x: center.x, y: center.y },
    radius: BASE_RADIUS,
    owner: "neutral",
    troops: NEUTRAL_TROOPS,
    health: rules.baseHealth,
    spawnAcc: 0,
    perimeterR: ringRadius(BASE_RADIUS),
    neighbors: [],
  };
  applyShape(t);
  return t;
}

function wireNeighbors(territories: Territory[]): void {
  const placed = territories.map((t) => t.center);
  for (const t of territories) t.neighbors = nearestIds(t.id, placed, 4);
}

/**
 * Level 1 — player, two neutrals, the enemy. A natural scatter each seed:
 * starts anywhere inside the map and far apart; neutrals anywhere on the field
 * (near one side, in the middle, or far from both). Some games lean a little
 * one way, but level1Fair() rejects a lopsided grab, like both neutrals sitting
 * right in front of the same side. Order: [player, neutral, neutral, ai].
 */
function level1Centers(rng: () => number): Point[] | null {
  const ring = ringRadius(BASE_RADIUS);
  const gap = ring * 2 + RING_GAP;
  const rim = mapInset();
  const startInset = rim + ring * 0.75;
  const minX = startInset;
  const maxX = WORLD_W - startInset;
  const minY = startInset;
  const maxY = Math.min(WORLD_H - startInset, HUD_MAX_BASE_CENTER_Y);
  const span = Math.hypot(Math.max(0, maxX - minX), Math.max(0, maxY - minY));
  const oppose = Math.min(760 * MAP_SPAN, span * 0.46);
  const fMinX = rim;
  const fMaxX = WORLD_W - rim;
  const fMinY = rim;
  const fMaxY = Math.min(WORLD_H - rim, HUD_MAX_BASE_CENTER_Y);

  const inStart = (p: Point): boolean =>
    p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY && !inUiZone(p);
  const inField = (p: Point): boolean => inMapWithInset(p) && !inUiZone(p);
  const clearOf = (p: Point, pts: Point[]): boolean => pts.every((q) => dist(p, q) >= gap);
  const sampleStart = (): Point => ({
    x: minX + rng() * (maxX - minX),
    y: minY + rng() * (maxY - minY),
  });
  const sampleField = (): Point => ({
    x: fMinX + rng() * (fMaxX - fMinX),
    y: fMinY + rng() * (fMaxY - fMinY),
  });
  const neutralAnywhere = (taken: Point[]): Point | null => {
    for (let k = 0; k < 80; k++) {
      const p = sampleField();
      if (!inField(p) || !clearOf(p, taken)) continue;
      return p;
    }
    return null;
  };

  for (let attempt = 0; attempt < 800; attempt++) {
    const player = sampleStart();
    if (!inStart(player)) continue;
    let ai: Point | null = null;
    for (let k = 0; k < 48; k++) {
      const c = sampleStart();
      if (!inStart(c) || dist(c, player) < oppose || !clearOf(c, [player])) continue;
      ai = c;
      break;
    }
    if (!ai) continue;
    const n1 = neutralAnywhere([player, ai]);
    if (!n1) continue;
    const n2 = neutralAnywhere([player, ai, n1]);
    if (!n2) continue;
    const pts = [player, n1, n2, ai];
    if (!level1FairPts(pts)) continue;
    return pts;
  }
  return null;
}

/**
 * Lean of a neutral: -1 = on top of the player, +1 = on top of the AI, 0 = even.
 * Allowed: one neutral leaning hard one way, both mildly one way, both far off.
 * Rejected: both neutrals clearly on the same side (a free double grab), or the
 * combined lean too lopsided.
 */
function level1FairPts([p, n1, n2, a]: Point[]): boolean {
  const lean = (n: Point): number => {
    const dp = dist(n, p);
    const da = dist(n, a);
    return (dp - da) / (dp + da);
  };
  const l1 = lean(n1);
  const l2 = lean(n2);
  const sameSide = Math.sign(l1) === Math.sign(l2);
  if (sameSide && Math.min(Math.abs(l1), Math.abs(l2)) > 0.3) return false;
  if (Math.abs(l1 + l2) > 0.7) return false;
  return true;
}

function level1Fair(t: Territory[]): boolean {
  return level1FairPts(t.map((x) => x.center));
}

function level1Fallback(): Point[] {
  const ring = ringRadius(BASE_RADIUS);
  const gap = ring * 2 + RING_GAP;
  const minX = mapInset() + ring;
  const maxX = WORLD_W - minX;
  const maxY = Math.min(WORLD_H - minX, HUD_MAX_BASE_CENTER_Y);
  const cy = (minX + maxY) * 0.5;
  const reach = (maxX - minX) * 0.38;
  const cx = WORLD_W * 0.5;
  const side = gap + 40;
  return [
    { x: cx - reach, y: cy },
    { x: cx - reach + side * 0.6, y: cy - side * 0.8 },
    { x: cx + reach - side * 0.6, y: cy + side * 0.8 },
    { x: cx + reach, y: cy },
  ];
}

/** Level 1 — four bases, freely scattered per seed, with no lopsided neutral grab. */
export function createLevel1Map(seed = 1): Territory[] {
  const rng = mulberry32(seed);
  let territories: Territory[] = [];
  for (let tries = 0; tries < 12; tries++) {
    const centers = level1Centers(rng) ?? level1Fallback();
    // Coin flip on who gets which start, so no side is favored on average.
    if (rng() < 0.5) [centers[0], centers[3]] = [centers[3], centers[0]];
    territories = centers.map((c, id) => makeTerritory(id, c));
    separateBases(territories);
    clearHudOverlap(territories);
    separateBases(territories);
    clearHudOverlap(territories);
    if (level1Fair(territories)) break;
  }
  wireNeighbors(territories);

  territories[0].owner = "player";
  territories[0].troops = START_TROOPS;
  applyShape(territories[0]);
  territories[1].owner = "neutral";
  territories[1].troops = NEUTRAL_TROOPS;
  applyShape(territories[1]);
  territories[2].owner = "neutral";
  territories[2].troops = NEUTRAL_TROOPS;
  applyShape(territories[2]);
  territories[3].owner = "ai1";
  territories[3].troops = START_TROOPS;
  applyShape(territories[3]);

  return territories;
}

export function createMap(seed = 20260815, bots = 1, difficulty: Difficulty = "medium", level = 0): Territory[] {
  if (level === 1 || hasFixedLayout(level)) return createLevel1Map(seed);

  const rng = mulberry32(seed);
  const { min, max } = baseCountRange(difficulty);
  const n = randInt(rng, min, max);
  const centers = placeCenters(rng, n, seed);

  const territories: Territory[] = centers.map((c, id) => makeTerritory(id, c));

  separateBases(territories);
  clearHudOverlap(territories);
  separateBases(territories);
  clearHudOverlap(territories);
  wireNeighbors(territories);

  const placed = territories.map((t) => t.center);
  const starts = pickStarts(placed, rng, bots + 1, seed);
  let playerId = starts[0];
  if (inUiZone(placed[playerId])) {
    const hudPick = mulberry32((seed ^ 0x48554421) >>> 0);
    const outsideHud: number[] = [];
    for (let i = 0; i < placed.length; i++) {
      if (starts.includes(i)) continue;
      if (inUiZone(placed[i])) continue;
      outsideHud.push(i);
    }
    const alt =
      outsideHud.length > 0
        ? outsideHud[Math.floor(hudPick() * outsideHud.length)]
        : playerId;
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
