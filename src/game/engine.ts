import {
  ARMY_SPEED,
  BASE_TAP_PAD,
  BASE_ART_FACTOR,
  COMBAT_FILE_GAP,
  DEFENSE_OUTER_MUL,
  FIGHT_RADIUS,
  DUEL_RANGE,
  POP_CAP,
  POP_LIFE,
  RELAX_ITERS,
  SEPARATION_W,
  MARCH_TURN_RATE,
  TURN_RATE,
  SOLDIER_BODY_GAP,
  SOLDIER_GAP,
  SPEAR_BASE_PAD,
  SPEAR_STRIKE,
  SOLDIER_BASE_PAD,
  START_TROOPS,
  SPAWN_INTERVAL,
  STROKE_MAX_POINTS,
  STROKE_MIN_STEP,
  DEFENSE_COST,
  DEFENSE_FIRE,
  KILL_EXTRA_CHANCE,
  KILL_HITS,
  BLOCK_LEAD,
  COMBAT,
  TIE_SECS,
  DEFENSE_HIT,
  DEFENSE_SHOT_SPEED,
  GUNNER_BARREL,
  GUNNER_ORBIT,
  GUNNER_SIGHT_MUL,
  GUNNER_STEER,
  MIN_BASE_RIM,
  MIN_WALL_LEN,
  NEAR_BASE_DIST,
  PERIMETER_GROW_RATE,
  PERIMETER_SHRINK_RATE,
  PICK_RADIUS_GUNNER,
  PICK_RADIUS_TROOP,
  WALL_BASE_PAD,
  WALL_LEASH,
  WALL_SENSE,
  WORLD_H,
  WORLD_SCALE,
  WORLD_W,
  ringRadius,
  rules,
} from "./config";
import {
  behindSign,
  dist,
  distToPath,
  distToSeg,
  nearPoly,
  offsetPath,
  pathHits,
  pathLength,
  pointInPoly,
  wallSpots,
} from "./geo";
import { applyShape, createMap, ownerShape } from "./map";
import {
  buildBaseFlowField,
  buildDirectFlowField,
  FLOW_CELL,
  sampleFlow,
  type FlowField,
} from "./flowfield";
import { levelDef } from "./levels";
import { Fog, playerFogShown } from "./fog";
import { SoldierGrid } from "./grid";
import type { FrontierDebug } from "./frontierExplore";
import {
  MINE_DIG_TIME,
  approachPoint,
  lanePoint,
  MINE_LOAD,
  MINE_REVEAL_R,
  MINE_ROCK_R,
  MINES_START_REVEALED,
  MINER_SPEED_MUL,
  digPoint,
  doorPoint,
  nearestOnPath,
  placeDepots,
  planRoute,
  routeBlockers,
  subdivide,
} from "./gold";
import { mulberry32 } from "./rng";
import {
  isBot,
  isFaction,
  type Army,
  type Depot,
  type Difficulty,
  type GoldDrop,
  type GoldRoute,
  type Faction,
  type Owner,
  type Point,
  type Pop,
  type SendFilter,
  type Shot,
  type Soldier,
  type Territory,
  type Wall,
  type Winner,
} from "./types";

export function perimeterRadius(t: Territory): number {
  return t.perimeterR;
}

/** Inner breach starts the alarm. It holds until the outer ring is empty. */
export function defenseStaysHot(wasHot: boolean, inInner: boolean, inOuter: boolean): boolean {
  if (inInner) return true;
  return wasHot && inOuter;
}

export function targetPerimeterRadius(t: Territory, count: number): number {
  const base = ringRadius(t.radius);
  if (count <= 1) return base;
  const inner = soldierRestInnerR(t);
  const area = count * SOLDIER_GAP * SOLDIER_GAP;
  const pack = Math.sqrt(inner * inner + area / Math.PI) + SOLDIER_GAP * 0.35;
  return Math.max(base, pack);
}

export function reachedBase(x: number, y: number, dest: Territory): boolean {
  if (dist({ x, y }, dest.center) <= dest.radius) return true;
  return pointInPoly(x, y, dest.poly);
}

export function baseStrikeRange(dest: Territory): number {
  return dest.radius + SPEAR_BASE_PAD;
}

/** Latch ids for steering around bodies without colliding with territory ids. */
const AVOID_FOE_LATCH = 1_000_000;
/** Extra keep-out on foreign bases while marching home under Fall back. */
const RETREAT_BASE_PAD = 44;

export function atBaseStrike(x: number, y: number, dest: Territory): boolean {
  return dist({ x, y }, dest.center) <= baseStrikeRange(dest);
}

export function baseObstacleR(t: Territory, pad = SOLDIER_BASE_PAD): number {
  let polyExt = t.radius;
  for (const p of t.poly) polyExt = Math.max(polyExt, dist(p, t.center));
  const art = (t.radius * BASE_ART_FACTOR) / 2 + pad;
  return Math.max(art, polyExt + pad);
}

export function onBaseFootprint(p: Point, t: Territory, pad = SOLDIER_BASE_PAD): boolean {
  if (pointInPoly(p.x, p.y, t.poly)) return true;
  if (nearPoly(p, t.poly, pad)) return true;
  const dx = p.x - t.center.x;
  const dy = p.y - t.center.y;
  const r = baseObstacleR(t, pad);
  return dx * dx + dy * dy <= r * r;
}

/** Tap/send target: fort art or the visible garrison ring (any owner). */
export function territoryTapHit(p: Point, t: Territory): boolean {
  if (onBaseFootprint(p, t, BASE_TAP_PAD)) return true;
  return dist(p, t.center) <= perimeterRadius(t);
}

function territoryStrokeHit(path: Point[], t: Territory): boolean {
  for (const p of path) {
    if (territoryTapHit(p, t)) return true;
  }
  const a = path[0];
  const b = path[path.length - 1];
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);
  const cx = Math.max(minX, Math.min(t.center.x, maxX));
  const cy = Math.max(minY, Math.min(t.center.y, maxY));
  if (dist({ x: cx, y: cy }, t.center) <= perimeterRadius(t)) return true;
  return territoryTapHit(t.center, t);
}

/** Share (0..1) of a base's ring disc inside an axis-aligned box, by sampling. */
function boxCover(t: Territory, minX: number, minY: number, maxX: number, maxY: number): number {
  const r = perimeterRadius(t);
  if (t.center.x + r < minX || t.center.x - r > maxX || t.center.y + r < minY || t.center.y - r > maxY) return 0;
  const N = 12;
  let inDisc = 0;
  let inside = 0;
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const x = t.center.x - r + ((i + 0.5) / N) * 2 * r;
      const y = t.center.y - r + ((j + 0.5) / N) * 2 * r;
      if ((x - t.center.x) ** 2 + (y - t.center.y) ** 2 > r * r) continue;
      inDisc += 1;
      if (x >= minX && x <= maxX && y >= minY && y <= maxY) inside += 1;
    }
  }
  return inDisc > 0 ? inside / inDisc : 0;
}

/** Lasso over the yurt art grabs the whole garrison; ring-only does not. */
function baseFootprintStrokeHit(path: Point[], t: Territory): boolean {
  const fortR = t.radius + BASE_TAP_PAD;
  const onFort = (p: Point): boolean =>
    pointInPoly(p.x, p.y, t.poly) || dist(p, t.center) <= fortR;
  for (const p of path) {
    if (onFort(p)) return true;
  }
  const a = path[0];
  const b = path[path.length - 1];
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);
  const cx = Math.max(minX, Math.min(t.center.x, maxX));
  const cy = Math.max(minY, Math.min(t.center.y, maxY));
  return onFort({ x: cx, y: cy });
}

export function baseFootprintClearR(t: Territory, pad = SOLDIER_BASE_PAD): number {
  return baseObstacleR(t, pad) + 2;
}

/** Dest-base approach exemption for footprint steering (march + thrust at a fort). */
function obstacleDestId(s: Soldier): number | null {
  if (s.toId == null) return null;
  if (s.state === "march") return s.toId;
  if (s.state === "strike" && s.aimId == null) return s.toId;
  return null;
}

/** March/return may enter dest home footprint inside strike approach band. */
export function canApproachDestBase(p: Point, t: Territory): boolean {
  if (atBaseStrike(p.x, p.y, t)) return true;
  return dist(p, t.center) <= baseStrikeRange(t) + SOLDIER_BASE_PAD;
}

export function baseApproachPoint(from: Point, dest: Territory): Point {
  const dx = from.x - dest.center.x;
  const dy = from.y - dest.center.y;
  const d = Math.hypot(dx, dy) || 1;
  const reach = baseStrikeRange(dest);
  return {
    x: dest.center.x + (dx / d) * reach,
    y: dest.center.y + (dy / d) * reach,
  };
}

function away(s: Soldier): boolean {
  return s.state === "march" || s.state === "strike" || s.state === "mine";
}

/** Most units of one side attacking the same enemy at once. */
const GANG_MAX = 2;

/** A miner inside the mine: unseen, untouchable, takes no room. */
function insideMine(s: Soldier): boolean {
  return s.mine?.phase === "dig";
}

/** Miners react to foes this close (fall back with gold, or fight). */
const MINER_THREAT_R = FIGHT_RADIUS * 5;
/** A wall's back-rank soldier fights foes this close to it (front rank covers the rest). */
const WALL_BACK_REACH = FIGHT_RADIUS * 4;
/** A carrier this close to a foe cannot get away: it drops the gold and fights. */
const MINER_CAUGHT_R = FIGHT_RADIUS * 2.2;
/** Miners go pick up dropped gold within this range. */
const MINER_FETCH_R = 260;

export function applyArrival(dest: Territory, army: Army): void {
  if (dest.owner === army.owner) {
    dest.troops += army.count;
    return;
  }
  dest.health -= army.count;
  if (dest.health <= 0) {
    dest.owner = army.owner;
    dest.health = rules.baseHealth;
    dest.troops = 0;
  }
}

let nextSoldierId = 1;
let nextWallId = 1;


/** Shared stand-in so per-frame lookups never allocate a throwaway Set. */
const NO_DEAD: ReadonlySet<number> = new Set<number>();

function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3;
}

function spinPoly(poly: Point[], angle: number): Point[] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return poly.map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c }));
}

export function soldierRestInnerR(base: Territory): number {
  const logicalRim = Math.max(base.radius, MIN_BASE_RIM) + 8 * WORLD_SCALE;
  const visualClear =
    (base.radius * BASE_ART_FACTOR) / 2 + SOLDIER_BODY_GAP / 2 + 2 * WORLD_SCALE;
  return Math.min(ringRadius(base.radius) - 4 * WORLD_SCALE, Math.max(logicalRim, visualClear));
}

function restMinSep(): number {
  return SOLDIER_BODY_GAP + 0.5 * WORLD_SCALE;
}

/**
 * "Is this spot at least minSep from every taken point?" Buckets the points so
 * each check looks at a 3x3 block of cells instead of the whole garrison.
 */
function clearOfTaken(taken: readonly Point[], minSep: number): (p: Point) => boolean {
  const sep2 = minSep * minSep;
  if (taken.length < 24) {
    return (p) => {
      for (const t of taken) {
        const dx = p.x - t.x;
        const dy = p.y - t.y;
        if (dx * dx + dy * dy < sep2) return false;
      }
      return true;
    };
  }
  const cell = minSep;
  const key = (cx: number, cy: number): number => (cx + 32768) * 65536 + (cy + 32768);
  const buckets = new Map<number, Point[]>();
  for (const t of taken) {
    const k = key(Math.floor(t.x / cell), Math.floor(t.y / cell));
    const b = buckets.get(k);
    if (b) b.push(t);
    else buckets.set(k, [t]);
  }
  return (p) => {
    const cx = Math.floor(p.x / cell);
    const cy = Math.floor(p.y / cell);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const b = buckets.get(key(cx + ox, cy + oy));
        if (!b) continue;
        for (const t of b) {
          const dx = p.x - t.x;
          const dy = p.y - t.y;
          if (dx * dx + dy * dy < sep2) return false;
        }
      }
    }
    return true;
  };
}

/** Spiral search for a garrison slot that clears bodies and the base art. */
export function findClearRest(base: Territory, taken: Point[], hint: Point): Point {
  const inner = soldierRestInnerR(base);
  const maxR = perimeterRadius(base) + SOLDIER_GAP * 0.5;
  const minSep = restMinSep();
  const clear = clearOfTaken(taken, minSep);
  const hintAng = Math.atan2(hint.y - base.center.y, hint.x - base.center.x);
  for (let ring = 0; ring < 28; ring++) {
    const r = inner + ring * (minSep * 0.55);
    if (r > maxR) break;
    for (let i = 0; i < 18; i++) {
      const a = hintAng + (i / 18) * Math.PI * 2;
      const p = { x: base.center.x + Math.cos(a) * r, y: base.center.y + Math.sin(a) * r };
      // Cheap spacing test first; the footprint polygon test only for open spots.
      if (clear(p) && !onBaseFootprint(p, base)) return p;
    }
  }
  const dx = hint.x - base.center.x;
  const dy = hint.y - base.center.y;
  const d = Math.hypot(dx, dy) || 1;
  return { x: base.center.x + (dx / d) * maxR, y: base.center.y + (dy / d) * maxR };
}

/**
 * Rest slot on the rim, filling an arc that faces `aim`. `half` is how far
 * that arc opens. One enemy uses a half-circle; split fronts use a tighter fan.
 */
export function garrisonRest(base: Territory, taken: Point[], aim: Point, half = Math.PI / 2): Point {
  const inner = soldierRestInnerR(base);
  const maxR = perimeterRadius(base) + SOLDIER_GAP * 0.5;
  const minSep = restMinSep();
  const dx = aim.x - base.center.x;
  const dy = aim.y - base.center.y;
  const ang = Math.atan2(dy, dx);
  const clear = clearOfTaken(taken, minSep);
  const open = (p: Point): boolean => clear(p) && !onBaseFootprint(p, base);
  const fan = Math.min(Math.PI, Math.max(0.4, half));
  for (let ring = 0; ring < 12; ring++) {
    const r = inner + ring * minSep;
    if (r > maxR + 0.01) break;
    const step = 2 * Math.asin(Math.min(1, minSep / (2 * r)));
    for (let k = 0; k < 24; k++) {
      const slot = k === 0 ? 0 : Math.ceil(k / 2) * (k % 2 === 1 ? 1 : -1);
      if (Math.abs(slot * step) > fan) break;
      const a = ang + slot * step;
      const p = { x: base.center.x + Math.cos(a) * r, y: base.center.y + Math.sin(a) * r };
      if (open(p)) return p;
    }
  }
  return findClearRest(base, taken, {
    x: base.center.x + Math.cos(ang) * inner,
    y: base.center.y + Math.sin(ang) * inner,
  });
}

/** One enemy-facing arc. `half` is the cone half-angle; `weight` shares the 70% bias. */
export type SpawnFront = { angle: number; weight: number; half: number };

const SPAWN_CYCLE = 10;
/** 7 of every 10 spawns. The other 3 scatter off the enemy arcs. */
const SPAWN_FACE_SLOTS = [0, 1, 3, 4, 6, 7, 8];
const FRONT_CLUSTER = (58 * Math.PI) / 180;

function angPos(a: number): number {
  const t = Math.PI * 2;
  a %= t;
  return a < 0 ? a + t : a;
}

/** Group enemy bearings into fronts. Nearby enemies share a side; wide gaps stay split. */
export function spawnFronts(bearings: number[]): SpawnFront[] {
  if (bearings.length === 0) return [];
  const angs = bearings.map(angPos).sort((a, b) => a - b);
  const clusters: number[][] = [[angs[0]]];
  for (let i = 1; i < angs.length; i++) {
    if (angs[i] - angs[i - 1] <= FRONT_CLUSTER) clusters[clusters.length - 1].push(angs[i]);
    else clusters.push([angs[i]]);
  }
  if (clusters.length > 1) {
    const wrap = angs[0] + Math.PI * 2 - angs[angs.length - 1];
    if (wrap <= FRONT_CLUSTER) {
      clusters[0] = clusters[clusters.length - 1].concat(clusters[0]);
      clusters.pop();
    }
  }
  const means = clusters.map((group) => {
    let sx = 0;
    let sy = 0;
    for (const a of group) {
      sx += Math.cos(a);
      sy += Math.sin(a);
    }
    return Math.atan2(sy, sx);
  });
  if (means.length === 1) return [{ angle: means[0], weight: 1, half: Math.PI / 2 }];
  const order = means.map((angle, i) => ({ angle, i })).sort((a, b) => angPos(a.angle) - angPos(b.angle));
  const weights = new Array<number>(means.length).fill(0);
  const halves = new Array<number>(means.length).fill(Math.PI / 2);
  for (let i = 0; i < order.length; i++) {
    const here = angPos(order[i].angle);
    const prev = angPos(order[(i - 1 + order.length) % order.length].angle);
    const next = angPos(order[(i + 1) % order.length].angle);
    const gapPrev = (here - prev + Math.PI * 2) % (Math.PI * 2);
    const gapNext = (next - here + Math.PI * 2) % (Math.PI * 2);
    const sector = (gapPrev + gapNext) / 2;
    weights[order[i].i] = sector;
    halves[order[i].i] = Math.min(Math.PI / 2, Math.max(0.7, sector / 2));
  }
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  return means.map((angle, i) => ({ angle, weight: weights[i] / sum, half: halves[i] }));
}

/** 70% lock onto a front (wider fronts get more). 30% return null so they spawn elsewhere. */
export function spawnSlotAim(fronts: SpawnFront[], index: number): SpawnFront | null {
  if (fronts.length === 0) return null;
  const slot = ((index % SPAWN_CYCLE) + SPAWN_CYCLE) % SPAWN_CYCLE;
  const faceIndex = SPAWN_FACE_SLOTS.indexOf(slot);
  if (faceIndex < 0) return null;
  let cursor = (faceIndex + 0.5) / SPAWN_FACE_SLOTS.length;
  for (const f of fronts) {
    cursor -= f.weight;
    if (cursor <= 0) return f;
  }
  return fronts[fronts.length - 1];
}

function inSpawnFront(angle: number, fronts: SpawnFront[]): boolean {
  for (const f of fronts) {
    const d = Math.atan2(Math.sin(angle - f.angle), Math.cos(angle - f.angle));
    if (Math.abs(d) <= f.half) return true;
  }
  return false;
}

function scatterRest(base: Territory, taken: Point[], rng: () => number, avoid?: SpawnFront[]): Point {
  const inner = soldierRestInnerR(base);
  const area = (taken.length + 1) * SOLDIER_GAP * SOLDIER_GAP;
  const inner2 = inner * inner;
  let best = { x: base.center.x + inner, y: base.center.y };
  let bestD = -1;
  let loose = best;
  let looseD = -1;
  const minSep = restMinSep();
  const steer = avoid && avoid.length > 0 ? avoid : null;
  for (let grow = 0; grow < 8; grow++) {
    const outer = Math.max(inner + 12 * WORLD_SCALE, Math.sqrt(inner2 + area / Math.PI)) + grow * SOLDIER_GAP;
    const outer2 = outer * outer;
    for (let i = 0; i < 28; i++) {
      const a = rng() * Math.PI * 2;
      const r = Math.sqrt(inner2 + rng() * Math.max(0, outer2 - inner2));
      const p = { x: base.center.x + Math.cos(a) * r, y: base.center.y + Math.sin(a) * r };
      const blocked = steer != null && inSpawnFront(a, steer);
      let minD = 9999;
      for (const t of taken) minD = Math.min(minD, dist(p, t));
      if (minD > looseD) {
        looseD = minD;
        loose = p;
      }
      if (blocked) continue;
      if (minD >= minSep) return p;
      if (minD > bestD) {
        bestD = minD;
        best = p;
      }
    }
  }
  return findClearRest(base, taken, bestD >= 0 ? best : loose);
}

function ejectPath(
  base: Territory,
  taken: Point[],
  rng: () => number,
  aim?: Point | null,
  half = Math.PI / 2,
  avoid?: SpawnFront[],
): { from: Point; to: Point } {
  const to = aim ? garrisonRest(base, taken, aim, half) : scatterRest(base, taken, rng, avoid);
  const dx = to.x - base.center.x;
  const dy = to.y - base.center.y;
  const d = Math.hypot(dx, dy) || 1;
  const edge = baseObstacleR(base) + SOLDIER_BODY_GAP * 0.2;
  const fromR = Math.min(edge, d * 0.92);
  return {
    from: { x: base.center.x + (dx / d) * fromR, y: base.center.y + (dy / d) * fromR },
    to,
  };
}

export class Game {
  territories: Territory[];
  soldiers: Soldier[] = [];
  shots: Shot[] = [];
  armies: Army[] = [];
  pops: Pop[] = [];
  selected = new Set<number>();
  picked = new Set<number>();
  walls: Wall[] = [];
  notice: string | null = null;
  stroke: Point[] = [];
  strokeFade = 0;
  stroking = false;
  /** True while this stroke (including fade-out) is a wall line, not a lasso. */
  strokeWall = false;
  wallMode = false;
  /** Player wall under the mouse; cleared as soon as the cursor leaves the line. */
  hoverWallId: number | null = null;
  showPathfinding = false;
  /** Dev: draw how far bowmen can shoot. */
  showBowRange = false;
  /** Dev: draw each base's outer defense ring (DEFENSE_OUTER_MUL × perimeter). */
  showOuterRing = false;
  bots = 1;
  winner: Winner = null;
  finger: { x: number; y: number } | null = null;
  clock = 0;
  sendFilter: SendFilter = "all";
  /** Manual test mode: you issue orders to bot bases; AI commanders pause. */
  aiControl = false;
  /** Unit ids from the last circle/tap. Chips refine this set; it dies with the selection. */
  grab = new Set<number>();
  difficulty: Difficulty = "medium";
  level = 1;
  fog = new Fog();
  rng: () => number;
  /** Gold mines on the map (amounts are never shown). */
  depots: Depot[] = [];
  routes: GoldRoute[] = [];
  drops: GoldDrop[] = [];
  /** Gold each side has brought home. */
  gold: Record<string, number> = {};
  /** Frontier Claude exploring: each AI's scouts and goals, for the dev overlay. */
  frontierDebug = new Map<Faction, FrontierDebug>();
  /** Route whose points are being dragged, if any. */
  editRouteId: number | null = null;
  /** Mine counter open above a depot, for these bases. */
  depotUi: { depotId: number; baseIds: number[] } | null = null;
  private nextRouteId = 1;
  private nextDropId = 1;
  private flowCache = new Map<number, FlowField>();
  private staleFlow = new Map<number, FlowField>();
  private flowBudget = 1;
  private grid = new SoldierGrid();
  private gridCount = -1;
  private clearRCache: number[] = [];
  private nearSep: number[] = [];
  private nearRelax: number[] = [];
  /** foeId -> the one soldier fighting/locking it, or -1 when 2+ are. See foeTaken. */
  private claims = new Map<number, number>();
  /** foeId -> units with a spear in it right now (see GANG_MAX). */
  private strikers = new Map<number, number[]>();
  /** Per-tick caches (keyed by tickNo) for scans many soldiers repeat each tick. */
  private tickNo = 0;
  private restCache = new Map<number, { tick: number; ids: number[]; pts: Point[] }>();
  private wallThreatCache = new Map<number, { tick: number; foes: Soldier[] }>();
  /** Per wall: crew picked to answer the current attack (closest first). */
  private wallEngaged = new Map<number, Set<number>>();
  private defendCache = new Map<number, { tick: number; foes: Soldier[] }>();
  private fileCache: { tick: number; files: Map<string, Soldier[]> } = { tick: -1, files: new Map() };
  private nearClash: number[] = [];
  private nearFoe: number[] = [];
  private nearScan: number[] = [];
  private navPt: Point = { x: 0, y: 0 };
  private targetPt: Point = { x: 0, y: 0 };
  private pushPt: Point = { x: 0, y: 0 };
  private sepX = 0;
  private sepY = 0;
  private tickDt = 1 / 60;
  /** Latched when an enemy crosses the visible ring; clears past the outer ring. */
  private defenseAlert: boolean[] = [];
  /** How many soldiers this base has already spawned, so the 70/30 mix stays even. */
  private spawnOrdinal = new Map<number, number>();
  /** New spawns at `from` auto-march to these bases (round-robin) after eject. */
  autoTransferTo = new Map<number, number[]>();
  /** Source base while the destination picker is open. */
  autoTransferPickFrom: number | null = null;
  /** Destination picks for the open picker (other owned bases). */
  autoTransferPickDests = new Set<number>();
  private autoTransferSlot = new Map<number, number>();
  private spawnAutoTransfer = new Set<number>();

  constructor(seed = Date.now(), bots = 1, difficulty: Difficulty = "medium", level = 1) {
    this.level = Math.max(1, level);
    const def = levelDef(this.level);
    this.bots = def ? def.bots : Math.max(1, Math.min(4, bots));
    this.difficulty = def ? def.difficulty : difficulty;
    this.rng = mulberry32(seed);
    this.territories = createMap(seed, this.bots, this.difficulty, this.level);
    this.depots = placeDepots(this.territories, seed);
    this.refreshClearR();
    this.seedOwned();
    this.openEyes();
  }

  restart(seed = Date.now(), bots = this.bots): void {
    this.bots = Math.max(1, Math.min(4, bots));
    this.rng = mulberry32(seed);
    this.territories = createMap(seed, this.bots, this.difficulty, this.level);
    this.depots = placeDepots(this.territories, seed);
    this.routes = [];
    this.drops = [];
    this.gold = {};
    this.editRouteId = null;
    this.depotUi = null;
    this.nextRouteId = 1;
    this.nextDropId = 1;
    this.soldiers = [];
    this.shots = [];
    this.armies = [];
    this.pops = [];
    this.selected.clear();
    this.picked.clear();
    this.grab.clear();
    this.walls = [];
    this.notice = null;
    this.stroke = [];
    this.strokeFade = 0;
    this.stroking = false;
    this.strokeWall = false;
    this.wallMode = false;
    this.hoverWallId = null;
    this.winner = null;
    this.finger = null;
    this.clock = 0;
    this.sendFilter = "all";
    this.aiControl = false;
    this.flowCache.clear();
    this.staleFlow.clear();
    this.clearRCache = [];
    this.refreshClearR();
    this.gridCount = -1;
    nextSoldierId = 1;
    nextWallId = 1;
    this.spawnOrdinal.clear();
    this.autoTransferTo.clear();
    this.autoTransferPickFrom = null;
    this.autoTransferPickDests.clear();
    this.autoTransferSlot.clear();
    this.spawnAutoTransfer.clear();
    this.defenseAlert = [];
    this.seedOwned();
    this.openEyes();
  }

  /** Bases you can command right now (player, or one bot in AI-control test). */
  commandBases(): Territory[] {
    return this.territories.filter((t) => this.ownsCommand(t.owner));
  }

  autoTransferDestOptions(fromId: number): number[] {
    return this.commandBases()
      .map((t) => t.id)
      .filter((id) => id !== fromId);
  }

  autoTransferActive(fromId: number): boolean {
    const list = this.autoTransferTo.get(fromId);
    return !!list?.length;
  }

  clearAutoTransfer(fromId: number): void {
    this.autoTransferTo.delete(fromId);
    this.autoTransferSlot.delete(fromId);
    if (this.autoTransferPickFrom === fromId) this.cancelAutoTransferPick();
  }

  cancelAutoTransferPick(): void {
    this.autoTransferPickFrom = null;
    this.autoTransferPickDests.clear();
  }

  /**
   * Turn auto-transfer on (picker or instant when only one other base) or off if already on.
   * Caller shows the destination picker when this returns `"pick"`.
   */
  toggleAutoTransferSetup(fromId: number): "off" | "pick" | "done" {
    const from = this.territories[fromId];
    if (!from || !this.ownsCommand(from.owner)) return "off";
    if (this.autoTransferActive(fromId)) {
      this.clearAutoTransfer(fromId);
      return "off";
    }
    const others = this.autoTransferDestOptions(fromId);
    if (others.length < 1) return "off";
    if (others.length === 1) {
      this.autoTransferTo.set(fromId, [others[0]]);
      this.autoTransferSlot.set(fromId, 0);
      return "done";
    }
    this.autoTransferPickFrom = fromId;
    this.autoTransferPickDests.clear();
    return "pick";
  }

  toggleAutoTransferPickDest(toId: number): boolean {
    const fromId = this.autoTransferPickFrom;
    if (fromId == null || fromId === toId) return false;
    if (!this.autoTransferDestOptions(fromId).includes(toId)) return false;
    if (this.autoTransferPickDests.has(toId)) this.autoTransferPickDests.delete(toId);
    else this.autoTransferPickDests.add(toId);
    return true;
  }

  commitAutoTransferPick(): boolean {
    const fromId = this.autoTransferPickFrom;
    if (fromId == null || this.autoTransferPickDests.size < 1) return false;
    const list = [...this.autoTransferPickDests];
    this.autoTransferTo.set(fromId, list);
    this.autoTransferSlot.set(fromId, 0);
    this.autoTransferPickFrom = null;
    this.autoTransferPickDests.clear();
    this.notice = "Auto-transfer on.";
    return true;
  }

  autoTransferMenuLabel(fromId: number): string {
    return this.autoTransferActive(fromId) ? "Auto-transfer: On" : "Auto-transfer to";
  }

  baseMenuIndex(id: number): number {
    return this.commandBases().findIndex((t) => t.id === id);
  }

  private nextAutoTransferDest(fromId: number): number | null {
    const list = this.autoTransferTo.get(fromId);
    if (!list?.length) return null;
    const slot = this.autoTransferSlot.get(fromId) ?? 0;
    const pick = list[slot % list.length];
    this.autoTransferSlot.set(fromId, slot + 1);
    return pick ?? null;
  }

  private trySpawnAutoTransfer(s: Soldier): void {
    if (s.kind !== "troop" || s.wallId != null) return;
    const toId = this.nextAutoTransferDest(s.homeId);
    if (toId == null || toId === s.homeId) return;
    const to = this.territories[toId];
    const home = this.territories[s.homeId];
    if (!to || !home || !this.ownsCommand(home.owner) || !this.ownsCommand(to.owner)) {
      this.autoTransferTo.delete(s.homeId);
      this.autoTransferSlot.delete(s.homeId);
      return;
    }
    this.launchMarch(s, toId);
    this.syncTroops();
  }

  private openEyes(): void {
    this.fog.reset();
    this.fog.revealOwned(this.territories);
    this.fog.revealUnits(this.soldiers);
    if (MINES_START_REVEALED) {
      // Every side starts knowing where the mines are (explored ground stays).
      const sides = new Set<Faction>(["player"]);
      for (const t of this.territories) if (isFaction(t.owner)) sides.add(t.owner);
      for (const d of this.depots) for (const side of sides) this.fog.stamp(side, d.x, d.y, MINE_REVEAL_R);
    }
  }

  private seedOwned(): void {
    for (const t of this.territories) {
      if (t.owner === "neutral") continue;
      for (let i = 0; i < START_TROOPS; i++) this.seedSpawnSoldier(t);
    }
  }

  garrison(id: number): Soldier[] {
    return this.soldiers.filter((s) => s.homeId === id && !away(s));
  }

  freeGarrison(id: number): Soldier[] {
    return this.garrison(id).filter((s) => s.wallId == null && s.kind !== "gunner");
  }

  matchesFilter(s: Soldier, filter: SendFilter = this.sendFilter): boolean {
    if (filter === "all") return true;
    if (filter === "gunner") return s.kind === "gunner";
    return s.kind === "troop";
  }

  sendPool(id: number, filter: SendFilter = this.sendFilter): Soldier[] {
    return this.garrison(id).filter((s) => s.wallId == null && this.matchesFilter(s, filter));
  }

  setSendFilter(filter: SendFilter): void {
    this.sendFilter = filter;
  }

  toggleAiControl(): boolean {
    this.aiControl = !this.aiControl;
    this.wallMode = false;
    this.releaseSelection();
    return this.aiControl;
  }

  /** Active bot when selecting under AI control; null until you pick a bot. */
  commandFaction(): Faction | null {
    if (!this.aiControl) return "player";
    for (const id of this.selected) {
      const t = this.territories[id];
      if (t && isBot(t.owner)) return t.owner;
    }
    for (const sid of this.picked) {
      const s = this.soldiers.find((x) => x.id === sid);
      if (s && isBot(s.owner)) return s.owner;
    }
    return null;
  }

  ownsCommand(owner: Owner): boolean {
    if (owner === "neutral") return false;
    if (!this.aiControl) return owner === "player";
    if (!isBot(owner)) return false;
    const cmd = this.commandFaction();
    return cmd === null || owner === cmd;
  }

  ordersUnit(s: Soldier): boolean {
    // Miners are run by their gold route, not picked or ordered one by one.
    if (s.mine) return false;
    if (!this.aiControl) return s.owner === "player";
    if (!isBot(s.owner)) return false;
    const cmd = this.commandFaction();
    return cmd === null || s.owner === cmd;
  }

  unitSendable(s: Soldier): boolean {
    return this.ordersUnit(s);
  }

  /**
   * Tappable once any part of the fort is uncovered. Requiring its center cell
   * missed bases visible at the fog's soft edge: the first tap fell through to
   * a map-point march into the middle of the base, the second tap (after the
   * units revealed the center) finally attacked.
   */
  seesBaseForTap(t: Territory): boolean {
    if (this.aiControl && isBot(t.owner)) return true;
    // Same reach as a tap hit (ring), which also covers the drawn fort art.
    return this.fog.seesBase("player", t) || this.fog.seesArea("player", t.center, perimeterRadius(t));
  }

  selectBase(id: number): boolean {
    const t = this.territories[id];
    if (!t || !this.ownsCommand(t.owner)) {
      this.releaseSelection();
      return false;
    }
    this.releaseSelection();
    for (const s of this.sendPool(id, "all")) this.grab.add(s.id);
    this.pickUnits(this.unitsInGrab(this.sendFilter));
    this.selected.add(id);
    return true;
  }

  matchingFree(s: Soldier, filter: SendFilter = this.sendFilter): boolean {
    return (
      this.ordersUnit(s) &&
      !away(s) &&
      (s.wallId == null || filter === "gunner") &&
      this.matchesFilter(s, filter)
    );
  }

  pickUnits(units: Soldier[]): number {
    this.clearSelection();
    for (const s of units) {
      this.picked.add(s.id);
      this.selected.add(s.homeId);
    }
    if (this.grab.size === 0) {
      for (const s of units) this.grab.add(s.id);
    }
    return this.picked.size;
  }

  unitsAtSelection(filter: SendFilter = this.sendFilter): Soldier[] {
    const seen = new Set<number>();
    const out: Soldier[] = [];
    const add = (s: Soldier | undefined, fromPick = false): void => {
      if (!s || seen.has(s.id) || !this.ordersUnit(s)) return;
      if (!fromPick && away(s)) return;
      if (!this.matchesFilter(s, filter)) return;
      seen.add(s.id);
      out.push(s);
    };
    if (this.picked.size > 0) {
      for (const id of this.picked) add(this.soldiers.find((x) => x.id === id), true);
      return out;
    }
    for (const id of this.selected) {
      for (const s of this.sendPool(id, filter)) add(s);
    }
    return out;
  }

  /** Set spears, bows, or both. Stays until the player taps a chip again. */
  refineSelection(filter: SendFilter): number {
    this.pruneGrab();
    const next: SendFilter = filter === "all" || this.sendFilter === filter ? "all" : filter;
    this.sendFilter = next;
    if (this.grab.size === 0) return 0;
    this.pickUnits(this.unitsInGrab(next));
    return this.picked.size;
  }

  grabCounts(): { troop: number; gunner: number } {
    this.pruneGrab();
    let troop = 0;
    let gunner = 0;
    for (const s of this.unitsInGrab("all")) {
      if (s.kind === "gunner") gunner += 1;
      else troop += 1;
    }
    return { troop, gunner };
  }

  sourceHomes(): number[] {
    if (this.picked.size > 0) {
      const homes = new Set<number>();
      for (const id of this.picked) {
        const s = this.soldiers.find((x) => x.id === id);
        if (s) homes.add(s.homeId);
      }
      return [...homes];
    }
    return [...this.selected];
  }

  /** Fort ring highlight when more than half of the send pool at this base is selected. */
  baseHighlighted(id: number): boolean {
    const pool = this.sendPool(id, "all").filter((s) => this.unitSendable(s));
    if (pool.length === 0) return false;
    let selectedCount: number;
    if (this.picked.size > 0) {
      selectedCount = pool.filter((s) => this.picked.has(s.id)).length;
    } else if (this.selected.has(id)) {
      selectedCount = pool.length;
    } else {
      return false;
    }
    return selectedCount > pool.length / 2;
  }

  /**
   * A tap inside your own base's ring that lands right on one of your units
   * (same reach as pickAt), and not on the fort art itself. Picks that unit
   * instead of grabbing the whole garrison; tap the fort to select the base.
   */
  unitUnderTap(x: number, y: number, baseId: number): boolean {
    const t = this.territories[baseId];
    if (!t || !this.ownsCommand(t.owner)) return false;
    const p = { x, y };
    if (onBaseFootprint(p, t, BASE_TAP_PAD)) return false;
    for (const s of this.soldiers) {
      if (!this.ordersUnit(s)) continue;
      if (this.sendFilter !== "all" && !this.matchesFilter(s)) continue;
      const r = s.kind === "gunner" ? PICK_RADIUS_GUNNER : PICK_RADIUS_TROOP;
      if (dist(p, s) <= r) return true;
    }
    return false;
  }

  pickNear(x: number, y: number): boolean {
    return this.pickAt(x, y);
  }

  /** Tap pick: bowmen add one at a time; wall spears still grab the whole line. */
  pickAt(x: number, y: number): boolean {
    const hit: Soldier[] = [];
    for (const s of this.soldiers) {
      if (!this.ordersUnit(s)) continue;
      const r = s.kind === "gunner" ? PICK_RADIUS_GUNNER : PICK_RADIUS_TROOP;
      if (dist({ x, y }, { x: s.x, y: s.y }) <= r) hit.push(s);
    }
    if (hit.length === 0) return false;
    const pool = this.sendFilter === "all" ? hit : hit.filter((s) => this.matchesFilter(s));
    if (pool.length === 0) return false;

    if (this.sendFilter === "gunner") {
      let best: Soldier | null = null;
      let bestD = Infinity;
      for (const s of pool) {
        const d = dist({ x, y }, s);
        if (d < bestD) {
          bestD = d;
          best = s;
        }
      }
      if (!best) return false;
      return this.toggleGunnerPick(best);
    }

    if (pool.some((s) => s.wallId != null)) return this.pickWallCrew(x, y);

    let best = pool[0];
    let bestD = dist({ x, y }, best);
    for (let i = 1; i < pool.length; i++) {
      const d = dist({ x, y }, pool[i]);
      if (d < bestD) {
        bestD = d;
        best = pool[i];
      }
    }
    this.releaseSelection();
    this.pickUnits([best]);
    return true;
  }

  private toggleGunnerPick(s: Soldier): boolean {
    if (s.kind !== "gunner" || !this.ordersUnit(s)) return false;
    if (this.picked.has(s.id)) {
      this.picked.delete(s.id);
      this.grab.delete(s.id);
      this.syncSelectedFromPick();
      if (this.picked.size === 0) this.releaseSelection();
    } else {
      this.picked.add(s.id);
      this.grab.add(s.id);
      this.selected.add(s.homeId);
    }
    return true;
  }

  private syncSelectedFromPick(): void {
    const homes = new Set<number>();
    for (const id of this.picked) {
      const s = this.soldiers.find((x) => x.id === id);
      if (s) homes.add(s.homeId);
    }
    this.selected.clear();
    for (const id of homes) this.selected.add(id);
  }

  /** Wall crews sit near their base; a tap there must not steal the base instead. */
  pickWallCrew(x: number, y: number): boolean {
    const hit: Soldier[] = [];
    for (const s of this.soldiers) {
      if (!this.ordersUnit(s) || away(s) || s.wallId == null) continue;
      const r = s.kind === "gunner" ? PICK_RADIUS_GUNNER : PICK_RADIUS_TROOP;
      if (dist({ x, y }, { x: s.x, y: s.y }) <= r) hit.push(s);
    }
    if (hit.length === 0) return false;
    const walls = new Set(hit.map((s) => s.wallId));
    const crew = this.soldiers.filter(
      (s) =>
        this.ordersUnit(s) &&
        !away(s) &&
        s.wallId != null &&
        walls.has(s.wallId) &&
        this.matchesFilter(s),
    );
    this.releaseSelection();
    this.pickUnits(crew);
    return true;
  }

  tapTarget(id: number | null): boolean {
    if (id === null) {
      this.releaseSelection();
      return false;
    }
    const dest = this.territories[id];
    if (!dest) return false;
    const friendly = this.ownsCommand(dest.owner);
    const hasSend = this.picked.size > 0 || this.selected.size > 0;

    if (hasSend) {
      if (this.sendSelected(id)) return true;
      if (friendly) return this.selectBase(id);
      this.notice =
        this.sendFilter === "gunner"
          ? "No bowmen to send."
          : this.sendFilter === "troop"
            ? "No soldiers to send."
            : "Nothing to send.";
      return false;
    }

    if (friendly) {
      if (this.sendFilter === "gunner" && this.picked.size === 0) {
        this.notice = "Tap bowmen to pick them.";
        return false;
      }
      return this.selectBase(id);
    }

    this.notice = "Circle your units first.";
    return false;
  }

  selectByFilter(): void {
    this.releaseSelection();
    if (this.sendFilter === "all") {
      for (const t of this.territories) {
        if (!this.ownsCommand(t.owner)) continue;
        if (this.sendPool(t.id).length > 0) this.selected.add(t.id);
      }
      for (const s of this.soldiers) {
        if (!this.ordersUnit(s) || s.wallId == null || away(s)) continue;
        this.picked.add(s.id);
      }
      return;
    }
    for (const s of this.soldiers) {
      if (!this.matchingFree(s)) continue;
      this.picked.add(s.id);
      this.selected.add(s.homeId);
    }
  }

  canBuyDefense(): boolean {
    for (const id of this.selected) {
      const t = this.territories[id];
      if (!t || t.owner !== "player") continue;
      if (this.freeGarrison(id).length >= DEFENSE_COST) return true;
    }
    return false;
  }

  convertGunner(id: number, owner: Faction): boolean {
    if (this.winner) return false;
    const t = this.territories[id];
    if (!t || t.owner !== owner) return false;
    // Spend spears standing at the base first, not ones parked out in the field.
    const pool = this.freeGarrison(id)
      .filter((s) => !away(s))
      .sort((a, b) => (a.marchPt ? 1 : 0) - (b.marchPt ? 1 : 0));
    if (pool.length < DEFENSE_COST) return false;
    const ids = new Set(pool.slice(0, DEFENSE_COST).map((s) => s.id));
    this.soldiers = this.soldiers.filter((s) => !ids.has(s.id));
    this.spawnGunner(t);
    this.syncTroops();
    this.syncGrabPick();
    return true;
  }

  buyDefense(): number {
    let made = 0;
    for (const id of [...this.selected]) {
      if (this.convertGunner(id, "player")) made += 1;
    }
    return made;
  }

  clearSelection(): void {
    this.selected.clear();
    this.picked.clear();
  }

  releaseSelection(): void {
    this.clearSelection();
    this.grab.clear();
  }

  private unitsInGrab(filter: SendFilter): Soldier[] {
    const out: Soldier[] = [];
    for (const id of this.grab) {
      const s = this.soldiers.find((x) => x.id === id);
      if (!s || !this.unitSendable(s)) continue;
      if (!this.matchesFilter(s, filter)) continue;
      out.push(s);
    }
    return out;
  }

  private pruneGrab(): void {
    for (const id of [...this.grab]) {
      const s = this.soldiers.find((x) => x.id === id);
      if (!s || !this.unitSendable(s)) this.grab.delete(id);
    }
  }

  private syncGrabPick(): void {
    this.pruneGrab();
    if (this.grab.size === 0) {
      this.clearSelection();
      return;
    }
    this.pickUnits(this.unitsInGrab(this.sendFilter));
  }

  wallPickCount(): number {
    return this.wallPool().length;
  }

  hasWallPick(): boolean {
    return this.wallPickCount() > 0;
  }

  incoming(id: number, owner: Owner): number {
    let n = 0;
    for (const s of this.soldiers) {
      if (away(s) && s.toId === id && s.owner === owner) n += 1;
    }
    return n;
  }

  incomingElse(id: number, owner: Owner): number {
    let n = 0;
    for (const s of this.soldiers) {
      if (away(s) && s.toId === id && s.owner !== owner) n += 1;
    }
    return n;
  }

  /** `max` caps how many leave (bots pass their spare so reserves stay home). */
  send(fromId: number, toId: number, filter: SendFilter = "all", max = Infinity): boolean {
    if (this.winner) return false;
    if (fromId === toId) return false;
    const from = this.territories[fromId];
    const to = this.territories[toId];
    if (!from || !to || from.owner === "neutral") return false;

    // Nearest the destination leave first (they do not cut through the crowd).
    const pool = this.sendPool(fromId, filter)
      .sort((a, b) => dist(a, to.center) - dist(b, to.center))
      .slice(0, Math.max(0, Math.floor(max)));
    if (pool.length < 1) return false;

    for (const s of pool) {
      this.launchMarch(s, toId);
    }
    this.syncTroops();
    return true;
  }

  private launchMarch(s: Soldier, toId: number): void {
    const to = this.territories[toId];
    if (!to) return;
    s.wallId = null;
    s.state = "march";
    s.toId = toId;
    s.marchPt = null;
    s.strikeT = 0;
    s.aimId = null;
    const home = this.territories[s.homeId];
    if (home && toId !== s.homeId && onBaseFootprint(s, home)) {
      const nudged = this.pushOffBases({ x: s.x, y: s.y }, toId, s.homeId);
      s.x = nudged.x;
      s.y = nudged.y;
    }
    // No instant snap: the body turns toward the route while it walks (steerAlong).
  }

  private launchMarchPoint(s: Soldier, goal: Point, anyOwner = false): boolean {
    if (this.winner) return false;
    if (!anyOwner) {
      if (!this.matchesFilter(s)) return false;
      if (!this.ordersUnit(s)) return false;
    }
    s.wallId = null;
    s.toId = null;
    s.marchPt = { x: goal.x, y: goal.y };
    s.marchBest = undefined;
    s.marchStall = 0;
    s.state = "march";
    s.strikeT = 0;
    s.aimId = null;
    s.lockId = null;
    const home = this.territories[s.homeId];
    if (home && onBaseFootprint(s, home)) {
      const nudged = this.pushOffBases({ x: s.x, y: s.y }, null, s.homeId);
      s.x = nudged.x;
      s.y = nudged.y;
    }
    // No instant snap: the body turns toward the goal while it walks (steerAlong).
    return true;
  }

  /** Standing still at its own map-point slot (not a wall crew, not heading to a base). */
  private isParked(s: Soldier): boolean {
    return !!s.marchPt && s.toId == null && s.wallId == null && (s.state === "idle" || s.state === "defend");
  }

  /** Point-marcher walking to its slot: ghosts through parked friends instead of piling up on them. */
  private ghostsThrough(walker: Soldier, other: Soldier): boolean {
    return walker.state === "march" && !!walker.marchPt && walker.toId == null &&
      other.owner === walker.owner && this.isParked(other);
  }

  /**
   * One destination per unit, packed in hex rings around `goal` at body spacing,
   * so a group spreads into a blob instead of every unit fighting for one pixel.
   * Units nearest the goal claim the slot nearest them, which keeps paths from crossing.
   */
  private formationSlots(goal: Point, units: Soldier[]): Map<number, Point> {
    const out = new Map<number, Point>();
    if (units.length === 0) return out;
    if (units.length === 1) {
      out.set(units[0].id, { x: goal.x, y: goal.y });
      return out;
    }
    const gap = SOLDIER_GAP;
    const want = units.length;
    const free: Point[] = [];
    const tryAdd = (x: number, y: number) => {
      const p = { x, y };
      if (this.blocksSoldierAt(p, null)) return;
      free.push(p);
    };
    tryAdd(goal.x, goal.y);
    // Hex rings: ring r holds 6r slots. Cap rings so a goal deep inside a base still ends.
    for (let r = 1; free.length < want && r < 40; r++) {
      for (let side = 0; side < 6; side++) {
        const a0 = (side * Math.PI) / 3;
        const a1 = ((side + 1) * Math.PI) / 3;
        const x0 = Math.cos(a0) * r * gap;
        const y0 = Math.sin(a0) * r * gap;
        const x1 = Math.cos(a1) * r * gap;
        const y1 = Math.sin(a1) * r * gap;
        for (let k = 0; k < r; k++) {
          const u = k / r;
          tryAdd(goal.x + x0 + (x1 - x0) * u, goal.y + y0 + (y1 - y0) * u);
        }
      }
    }
    // Keep the tightest `want` slots, but rank them with noise so the outline is
    // ragged and lopsided instead of a perfect hexagon.
    const ranked = free.map((p) => ({ p, r: dist(p, goal) + this.rng() * gap * 1.6 }));
    ranked.sort((a, b) => a.r - b.r);
    const slots: Point[] = [];
    // Jitter each slot off the grid; reject a nudge that would crowd a neighbour.
    const minGap = SOLDIER_BODY_GAP * 1.05;
    for (const { p } of ranked) {
      if (slots.length >= want) break;
      let placed: Point | null = null;
      for (let tries = 0; tries < 4 && !placed; tries++) {
        const ang = this.rng() * Math.PI * 2;
        const rad = gap * (0.15 + this.rng() * 0.35);
        const q = { x: p.x + Math.cos(ang) * rad, y: p.y + Math.sin(ang) * rad };
        if (this.blocksSoldierAt(q, null)) continue;
        if (slots.every((o) => dist(o, q) >= minGap)) placed = q;
      }
      if (!placed && slots.every((o) => dist(o, p) >= minGap)) placed = p;
      if (placed) slots.push(placed);
    }
    // Shape-preserving match: a unit on the group's left takes a slot on the
    // formation's left, so nobody crosses through the others or ends up blocked.
    let cx = 0;
    let cy = 0;
    for (const s of units) {
      cx += s.x;
      cy += s.y;
    }
    cx /= units.length;
    cy /= units.length;
    const pairs: { u: number; k: number; c: number }[] = [];
    for (let u = 0; u < units.length; u++) {
      const ox = units[u].x - cx;
      const oy = units[u].y - cy;
      for (let k = 0; k < slots.length; k++) {
        const sx = slots[k].x - goal.x;
        const sy = slots[k].y - goal.y;
        pairs.push({ u, k, c: Math.hypot(ox - sx, oy - sy) });
      }
    }
    pairs.sort((a, b) => a.c - b.c);
    const usedU = new Set<number>();
    const usedK = new Set<number>();
    for (const pr of pairs) {
      if (usedU.has(pr.u) || usedK.has(pr.k)) continue;
      usedU.add(pr.u);
      usedK.add(pr.k);
      out.set(units[pr.u].id, slots[pr.k]);
    }
    return out;
  }

  /** Drop a map-point order without moving the soldier. */
  /**
   * Stop a picked unit that did not join the wall. It holds where it stands;
   * clearing its hold point left it idle in the field, and idle field units
   * walk home, so part of every mixed selection marched back to base.
   */
  private cancelPointMarch(s: Soldier): void {
    if (s.wallId != null) return;
    if (s.state === "march" && s.toId == null) {
      s.marchPt = { x: s.x, y: s.y };
      s.restX = s.x;
      s.restY = s.y;
      s.marchBest = undefined;
      s.marchStall = 0;
      s.state = "idle";
    }
  }

  /** Point-march orders on picked units that did not join the wall crew. */
  private cancelExcludedWallMarches(crew: Soldier[]): void {
    const crewIds = new Set(crew.map((x) => x.id));
    const drop = (id: number): void => {
      if (crewIds.has(id)) return;
      const s = this.soldiers.find((x) => x.id === id);
      if (s) this.cancelPointMarch(s);
    };
    for (const id of this.picked) drop(id);
    for (const id of this.grab) drop(id);
  }

  /** Stop a point-march where the unit stands and make that spot its hold point. */
  private settleMarch(s: Soldier, snap: Point | null): void {
    if (snap) {
      s.x = snap.x;
      s.y = snap.y;
    }
    s.marchPt = { x: s.x, y: s.y };
    s.restX = s.x;
    s.restY = s.y;
    s.marchBest = undefined;
    s.marchStall = 0;
    s.state = "idle";
  }

  /** Move the current player selection to a map point (not a base capture). */
  sendToPoint(goal: Point): boolean {
    if (this.winner) return false;
    if (this.selected.size === 0 && this.picked.size === 0) {
      this.notice = "Circle your units first.";
      return false;
    }
    let units = this.unitsAtSelection(this.sendFilter);
    if (units.length === 0) {
      units = [];
      for (const fromId of [...this.selected]) {
        const from = this.territories[fromId];
        if (!from || !this.ownsCommand(from.owner)) continue;
        units.push(...this.sendPool(fromId, this.sendFilter));
      }
    }
    units = units.filter((s) => this.ordersUnit(s) && this.matchesFilter(s));
    const slots = this.formationSlots(goal, units);
    let sent = false;
    for (const s of units) {
      if (this.launchMarchPoint(s, slots.get(s.id) ?? goal)) sent = true;
    }
    if (!sent) {
      this.notice =
        this.sendFilter === "gunner"
          ? "No bowmen to send."
          : this.sendFilter === "troop"
            ? "No soldiers to send."
            : "Nothing to send.";
      return false;
    }
    for (const sid of [...this.picked]) {
      const s = this.soldiers.find((x) => x.id === sid);
      if (!s || !this.unitSendable(s)) this.picked.delete(sid);
    }
    this.syncGrabPick();
    this.pruneWalls();
    this.syncTroops();
    return true;
  }

  /** March up to `count` spearmen from a base toward a map point. */
  marchTroops(fromId: number, goal: Point, count: number): boolean {
    if (this.winner || count <= 0) return false;
    const from = this.territories[fromId];
    if (!from || !isFaction(from.owner)) return false;
    const pool = this.freeGarrison(fromId)
      .filter((s) => s.kind === "troop")
      .slice(0, count);
    const slots = this.formationSlots(goal, pool);
    let sent = 0;
    for (const s of pool) {
      if (this.launchMarchPoint(s, slots.get(s.id) ?? goal, true)) sent += 1;
    }
    if (sent > 0) this.syncTroops();
    return sent > 0;
  }

  /** Send one clump of spearmen at a single map point. Skips troops already in the field. */
  dispatchParty(fromId: number, goal: Point, count: number): number[] {
    if (this.winner || count <= 0) return [];
    const from = this.territories[fromId];
    if (!from || !isFaction(from.owner)) return [];
    // Outermost first: the units already standing nearest the goal leave, so
    // a party does not shove through its own garrison to get out.
    const pool = this.freeGarrison(fromId)
      .filter((s) => s.kind === "troop" && !s.marchPt && s.state !== "eject")
      .sort((a, b) => dist(a, goal) - dist(b, goal))
      .slice(0, count);
    const slots = this.formationSlots(goal, pool);
    const ids: number[] = [];
    for (const s of pool) {
      if (this.launchMarchPoint(s, slots.get(s.id) ?? goal, true)) ids.push(s.id);
    }
    if (ids.length > 0) this.syncTroops();
    return ids;
  }

  /** Keep a party on one goal, spread just enough that they do not stack. */
  redirectParty(ids: number[], goal: Point): void {
    const members: Soldier[] = [];
    for (const id of ids) {
      const s = this.soldiers.find((x) => x.id === id);
      if (s && s.wallId == null) members.push(s);
    }
    if (members.length === 0) return;
    const slots = this.formationSlots(goal, members);
    for (const s of members) this.launchMarchPoint(s, slots.get(s.id) ?? goal, true);
  }

  /**
   * Add soldiers to a standing wall without moving anyone already posted:
   * new spots are laid out for the bigger crew, posted members keep theirs,
   * and only the newcomers walk to the free ones (back ranks first fill up).
   * `homeId` moves to the wall's base so the crew counts where it stands.
   */
  growWall(wallId: number, extra: Soldier[], homeId: number, maxRanks = Infinity): number {
    const wall = this.walls.find((w) => w.id === wallId);
    if (!wall) return 0;
    const gunWall = wall.kind === "gunner";
    const add = extra.filter(
      (s) => s.owner === wall.owner && s.wallId == null && (gunWall ? s.kind === "gunner" : s.kind !== "gunner"),
    );
    if (add.length === 0) return 0;
    const total = this.wallCrew(wall).length + add.length;
    // Past `maxRanks` deep: lengthen both ends so the wall widens, not deepens.
    const perLine = Math.floor(pathLength(wall.path) / SOLDIER_GAP + 1e-6) + 1;
    const needLine = Math.ceil(total / maxRanks);
    if (Number.isFinite(maxRanks) && needLine > perLine && wall.path.length >= 2) {
      const grow = ((needLine - perLine) * SOLDIER_GAP) / 2 + 0.5;
      const ext = (tip: Point, prev: Point): Point => {
        const dx = tip.x - prev.x;
        const dy = tip.y - prev.y;
        const len = Math.hypot(dx, dy) || 1;
        return {
          x: Math.max(16, Math.min(WORLD_W - 16, tip.x + (dx / len) * grow)),
          y: Math.max(16, Math.min(WORLD_H - 16, tip.y + (dy / len) * grow)),
        };
      };
      const n = wall.path.length;
      wall.path[0] = ext(wall.path[0], wall.path[1]);
      wall.path[n - 1] = ext(wall.path[n - 1], wall.path[n - 2]);
    }
    wall.spots = wallSpots(wall.path, total, wall.from, SOLDIER_GAP, (p) => this.hitsFootprint(p));
    for (const s of add) {
      s.wallId = wall.id;
      s.homeId = homeId;
      s.toId = null;
      s.marchPt = null;
      s.marchBest = undefined;
      s.marchStall = 0;
      s.state = "return";
    }
    this.guideWall(wall);
    this.syncTroops();
    return add.length;
  }

  /**
   * Re-aim a wall with the same crew (an attack swung around). Fighters finish
   * their fight and then return to their new spot; the rest walk there now.
   */
  moveWall(wallId: number, path: Point[], behind: Point): boolean {
    const wall = this.walls.find((w) => w.id === wallId);
    if (!wall || pathLength(path) < MIN_WALL_LEN) return false;
    const crew = this.wallCrew(wall);
    if (crew.length === 0) return false;
    wall.path = path.map((p) => ({ x: p.x, y: p.y }));
    // Extra ranks stack on this side (the base), whatever side the crew is on now.
    wall.from = { x: behind.x, y: behind.y };
    this.packWall(wall);
    for (const s of crew) {
      if (s.state === "defend" || s.state === "strike") continue;
      s.state = "return";
    }
    return true;
  }

  /**
   * Dev: spawn `n` spearmen at every base owned by `side` ("player", or "bots"
   * for every AI faction). Returns how many were added.
   */
  devAddTroops(side: "player" | "bots", n = 10): number {
    let added = 0;
    for (const t of this.territories) {
      if (t.owner === "neutral") continue;
      if (side === "player" ? t.owner !== "player" : !isBot(t.owner)) continue;
      for (let i = 0; i < n; i++) this.spawnSoldier(t);
      added += n;
    }
    if (added > 0) this.syncTroops();
    return added;
  }

  /** Break up a wall: its crew walks home and the line is removed. */
  disbandWall(wallId: number): number {
    if (!this.walls.some((w) => w.id === wallId)) return 0;
    let n = 0;
    for (const s of this.soldiers) {
      if (s.wallId === wallId) n += 1;
    }
    this.removeWall(wallId, true);
    this.guideWalls();
    if (n > 0) this.syncTroops();
    return n;
  }

  /** Drop a wall line; optional recall for anyone still assigned to it. */
  private removeWall(wallId: number, recall: boolean): void {
    if (!this.walls.some((w) => w.id === wallId)) return;
    if (recall) {
      for (const s of this.soldiers) {
        if (s.wallId !== wallId) continue;
        const home = this.territories[s.homeId];
        if (!home || home.owner !== s.owner) {
          s.wallId = null;
          continue;
        }
        this.launchMarch(s, home.id);
      }
    }
    this.walls = this.walls.filter((w) => {
      if (w.id !== wallId) return true;
      w.replenish = false;
      w.owed = 0;
      return false;
    });
  }

  /** Send these soldiers back to their own bases. */
  recallHome(ids: readonly number[]): number {
    let n = 0;
    for (const id of ids) {
      const s = this.soldiers.find((x) => x.id === id);
      if (!s) continue;
      const home = this.territories[s.homeId];
      if (!home || home.owner !== s.owner) continue;
      if (s.toId === s.homeId) continue;
      this.launchMarch(s, home.id);
      n += 1;
    }
    if (n > 0) this.syncTroops();
    return n;
  }

  /** Turn soldiers already in the field toward one of their own bases (not only their home). */
  redirectToBase(ids: readonly number[], baseId: number): number {
    const base = this.territories[baseId];
    if (!base) return 0;
    let n = 0;
    for (const id of ids) {
      const s = this.soldiers.find((x) => x.id === id);
      if (!s || s.owner !== base.owner || s.toId === baseId) continue;
      this.launchMarch(s, baseId);
      n += 1;
    }
    if (n > 0) this.syncTroops();
    return n;
  }

  /**
   * Stop this side's marches where the soldiers already stand.
   * A hold point keeps them from walking home on their own.
   */
  standDown(owner: Faction, only?: ReadonlySet<number>): void {
    let changed = false;
    for (const s of this.soldiers) {
      if (s.owner !== owner || s.wallId != null) continue;
      if (only && !only.has(s.id)) continue;
      if (s.state === "eject" || s.state === "strike") continue;
      if (s.state === "idle" && s.toId == null && s.marchPt) continue;
      if (s.state !== "march" && s.state !== "return" && s.toId == null && !s.marchPt) continue;
      s.toId = null;
      s.marchPt = { x: s.x, y: s.y };
      s.restX = s.x;
      s.restY = s.y;
      s.marchBest = undefined;
      s.marchStall = 0;
      s.aimId = null;
      s.lockId = null;
      s.strikeT = 0;
      s.state = "idle";
      changed = true;
    }
    if (changed) this.syncTroops();
  }

  /** Clear tester holds so a newly enabled strategy can order these soldiers. */
  releaseHold(owner: Faction): void {
    for (const s of this.soldiers) {
      if (s.owner !== owner || s.wallId != null) continue;
      if (s.state !== "idle" && s.state !== "defend") continue;
      if (!s.marchPt && s.toId == null) continue;
      s.toId = null;
      s.marchPt = null;
      s.marchBest = undefined;
      s.marchStall = 0;
    }
  }

  /** Park idle soldiers who are still in the field so they are not walked home. */
  reparkIdle(owner: Faction): void {
    for (const s of this.soldiers) {
      if (s.owner !== owner || s.wallId != null) continue;
      if (s.state !== "idle" && s.state !== "defend") continue;
      if (s.marchPt || s.toId != null) continue;
      const home = this.territories[s.homeId];
      if (!home || dist(s, home.center) <= perimeterRadius(home)) continue;
      s.marchPt = { x: s.x, y: s.y };
      s.restX = s.x;
      s.restY = s.y;
      s.state = "idle";
    }
  }

  /** Pull this side's outbound marches back to their own bases. */
  recallOffensive(owner: Faction, skip?: ReadonlySet<number>): number {
    let n = 0;
    for (const s of this.soldiers) {
      if (s.owner !== owner || s.state !== "march") continue;
      if (skip?.has(s.id)) continue;
      if (s.toId === s.homeId) continue;
      const home = this.territories[s.homeId];
      if (!home || home.owner !== owner) continue;
      this.launchMarch(s, home.id);
      n += 1;
    }
    if (n > 0) this.syncTroops();
    return n;
  }

  beginStroke(p: Point): void {
    this.stroke = [{ x: p.x, y: p.y }];
    this.strokeFade = 0;
    this.strokeWall = this.wallMode;
    this.stroking = true;
  }

  extendStroke(p: Point): void {
    if (!this.stroking) return;
    const origin = this.stroke[0];
    if (!this.strokeWall) {
      if (!origin) {
        this.stroke = [{ x: p.x, y: p.y }];
        return;
      }
      this.stroke = [origin, { x: p.x, y: p.y }];
      return;
    }
    const last = this.stroke[this.stroke.length - 1];
    if (last && dist(last, p) < 10) return;
    this.stroke.push({ x: p.x, y: p.y });
    if (this.stroke.length > 256) this.stroke.shift();
  }

  selectFromStroke(path: Point[]): void {
    this.releaseSelection();
    if (path.length < 2) return;
    const a = path[0];
    const b = path[path.length - 1];
    const minX = Math.min(a.x, b.x);
    const maxX = Math.max(a.x, b.x);
    const minY = Math.min(a.y, b.y);
    const maxY = Math.max(a.y, b.y);
    const inBox = (p: Point): boolean =>
      p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY;
    const boxedHomes = new Set<number>();
    const baseIds: number[] = [];
    for (const s of this.soldiers) {
      if (!this.ordersUnit(s)) continue;
      if (!inBox({ x: s.x, y: s.y })) continue;
      this.grab.add(s.id);
      boxedHomes.add(s.homeId);
    }
    for (const t of this.territories) {
      if (!this.ownsCommand(t.owner)) continue;
      // Half or more of the base (its ring disc) inside the box: the whole base.
      const mostly = boxCover(t, minX, minY, maxX, maxY) >= 0.5;
      if (!mostly && !baseFootprintStrokeHit(path, t)) continue;
      baseIds.push(t.id);
      // A box that only clips a few of this base's troops keeps just those.
      if (!mostly && boxedHomes.has(t.id)) continue;
      for (const s of this.sendPool(t.id, "all")) this.grab.add(s.id);
    }
    this.pickUnits(this.unitsInGrab(this.sendFilter));
    for (const id of baseIds) this.selected.add(id);
  }

  endStroke(): void {
    this.stroking = false;
  }

  private stepStroke(dt: number): void {
    if (this.stroking || this.stroke.length === 0) return;
    this.strokeFade += dt / 0.5;
    if (this.strokeFade >= 1) {
      this.stroke = [];
      this.strokeFade = 0;
      this.strokeWall = false;
    }
  }

  pullNotice(): string | null {
    const text = this.notice;
    this.notice = null;
    return text;
  }

  formWall(path: Point[]): boolean {
    const pool = this.wallPool();
    if (pool.length < 1) return false;
    const owner = pool[0].owner;
    if (!this.ordersUnit(pool[0])) return false;
    const kind = this.sendFilter === "gunner" ? "gunner" : "troop";
    return this.formWallFor(owner, pool[0].homeId, path, pool.length, kind, pool);
  }

  /**
   * `crew` names the exact soldiers to post. Without it the free garrison is
   * drafted, which is what the bots want. With it, soldiers already standing on
   * another wall are eligible: re-tasking a posted crew is the whole point, so
   * their current wallId must not filter them out.
   */
  formWallFor(
    owner: Faction,
    baseId: number,
    path: Point[],
    maxTroops: number,
    kind: "troop" | "gunner" = "troop",
    crew?: Soldier[],
  ): boolean {
    if (this.winner) return false;
    if (pathLength(path) < MIN_WALL_LEN) return false;
    const base = this.territories[baseId];
    if (!base || base.owner !== owner) return false;
    const draft = crew ?? this.garrison(baseId).filter((s) => s.wallId == null);
    const pool = draft
      .filter(
        (s) =>
          s.owner === owner &&
          // Named crews may include units still walking to a map point.
          (!away(s) || (!!crew && s.state === "march" && s.toId == null)) &&
          (kind === "gunner" ? s.kind === "gunner" : s.kind !== "gunner"),
      )
      .slice(0, Math.max(1, maxTroops));
    if (pool.length < 1) return false;
    const from = {
      x: pool.reduce((n, s) => n + s.x, 0) / pool.length,
      y: pool.reduce((n, s) => n + s.y, 0) / pool.length,
    };
    const block = (p: Point) => this.hitsFootprint(p);
    const spots = wallSpots(path, pool.length, from, SOLDIER_GAP, block);
    if (spots.length < 1) return false;
    const wall: Wall = {
      id: nextWallId++,
      owner,
      path: path.map((p) => ({ x: p.x, y: p.y })),
      from,
      spots,
    };
    const vacated = new Set<number>();
    for (const s of pool) {
      if (s.wallId != null) vacated.add(s.wallId);
    }
    this.walls.push(wall);
    for (const s of pool) s.wallId = wall.id;
    this.guideWall(wall);
    for (const s of pool) {
      s.toId = null;
      // A crew posted from the field must forget its old map-point hold, or it
      // walks back to that spot as soon as it reaches the wall.
      s.marchPt = null;
      s.marchBest = undefined;
      s.marchStall = 0;
      s.state = "return";
      this.faceToward(s, s.restX, s.restY);
    }
    // Walls the crew just left may now be empty; drop them rather than leaving
    // an unmanned line drawn on the map.
    if (vacated.size > 0) this.pruneWalls();
    // `picked` / `grab` are the human's selection. Only clear it when the human
    // drew this wall; a bot wall used to cancel the player's selected attack.
    if (owner === "player" || (this.aiControl && isBot(owner))) {
      this.cancelExcludedWallMarches(pool);
      this.wallMode = false;
      this.releaseSelection();
    }
    return true;
  }

  sendSelected(toId: number): boolean {
    const units = this.unitsAtSelection(this.sendFilter);
    let sent = false;
    if (units.length > 0) {
      for (const s of units) {
        if (this.sendSoldier(s.id, toId)) sent = true;
      }
    } else {
      for (const fromId of [...this.selected]) {
        if (this.send(fromId, toId, this.sendFilter)) sent = true;
      }
    }
    for (const sid of [...this.picked]) {
      const s = this.soldiers.find((x) => x.id === sid);
      if (!s || !this.unitSendable(s)) this.picked.delete(sid);
    }
    this.syncGrabPick();
    this.pruneWalls();
    return sent;
  }

  update(dt: number): void {
    this.stepStroke(dt);
    if (this.winner) {
      this.stepPops(dt);
      return;
    }

    for (const t of this.territories) {
      if (t.owner === "neutral") continue;
      t.spawnAcc += dt;
      if (t.spawnAcc >= SPAWN_INTERVAL) {
        t.spawnAcc -= SPAWN_INTERVAL;
        this.spawnSoldier(t);
      }
    }

    this.clock += dt;
    this.tickNo += 1;
    this.tickDt = dt;
    this.flowBudget = 1;
    this.refreshClearR();
    this.refreshGrid();
    this.rebuildClaims();
    this.assignDefense();
    this.replenishWalls();
    this.assignGunnerAims();
    this.guideWalls();
    this.stepGold();
    this.rebuildClaims();
    for (const s of this.soldiers) this.stepSoldier(s, dt);
    this.relaxOverlaps(dt);
    this.keepOffBases();

    const dead = new Set<number>();
    this.stepShots(dt, dead);
    this.rebuildClaims();
    this.clash(dead);
    this.resolveStrikes(dead);
    for (const s of this.soldiers) {
      if (dead.has(s.id)) continue;
      if (s.state === "strike") continue;
      if (s.state !== "march" || s.toId === null) continue;
      const dest = this.territories[s.toId];
      if (!dest) continue;
      if (!atBaseStrike(s.x, s.y, dest)) continue;
      if (dest.owner !== s.owner) continue;
      const keep = this.arrive(s, dest, dead);
      if (!keep) dead.add(s.id);
    }
    if (dead.size) {
      // A miner that falls drops what it carried where it stood.
      for (const s of this.soldiers) {
        if (!dead.has(s.id)) continue;
        if (s.mine && s.mine.carry > 0) this.dropGold(s);
        for (const d of this.drops) if (d.claimId === s.id) d.claimId = null;
      }
      for (const s of this.soldiers) {
        if (!dead.has(s.id) || s.wallId == null) continue;
        const wall = this.walls.find((w) => w.id === s.wallId);
        if (wall?.replenish) {
          wall.owed = (wall.owed ?? 0) + 1;
          wall.kind ??= s.kind === "gunner" ? "gunner" : "troop";
        }
      }
      this.soldiers = this.soldiers.filter((s) => !dead.has(s.id));
      this.pruneWalls();
      this.syncGrabPick();
    }
    this.stepPops(dt);
    this.syncPerimeter(dt);
    this.syncTroops();
    this.fog.clearLive();
    this.fog.revealOwned(this.territories);
    this.fog.revealUnits(this.soldiers);
    this.checkWinner();
  }

  private clash(dead: Set<number>): void {
    const live = this.soldiers;
    const r2 = DUEL_RANGE * DUEL_RANGE;
    this.refreshGrid();
    for (let i = 0; i < live.length; i++) {
      const a = live[i];
      if (dead.has(a.id)) continue;
      if (!this.canClash(a)) continue;
      const n = this.grid.queryInto(a.x, a.y, DUEL_RANGE, this.nearClash);
      let bestTroop: Soldier | null = null;
      let bestTroopD2 = Infinity;
      let gunnerFoe: Soldier | null = null;
      let gunnerD2 = Infinity;
      for (let k = 0; k < n; k++) {
        const j = this.nearClash[k];
        const b = live[j];
        if (!b || dead.has(b.id) || b.id === a.id || a.owner === b.owner) continue;
        if (!this.fog.explored(a.owner, b.x, b.y)) continue;
        if (!this.canClash(b)) continue;
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > r2) continue;
        if (a.kind === "troop" && b.kind === "troop") {
          if (this.foeFull(b.id, a.id)) continue;
          // A free foe always comes before joining in on a taken one.
          const rank = d2 + (this.foeTaken(b.id, a.id) ? r2 * 4 : 0);
          if (rank < bestTroopD2) {
            bestTroopD2 = rank;
            bestTroop = b;
          }
          continue;
        }
        if (a.kind !== "troop" && b.kind !== "troop" && d2 < gunnerD2) {
          gunnerD2 = d2;
          gunnerFoe = b;
        }
      }
      if (bestTroop) {
        if (this.isCombatFront(a, bestTroop)) {
          this.beginStrike(a, bestTroop.x, bestTroop.y, bestTroop.id);
        }
        continue;
      }
      if (gunnerFoe) {
        if (this.clock < Math.max(a.touchAt ?? 0, gunnerFoe.touchAt ?? 0)) continue;
        a.touchAt = gunnerFoe.touchAt = this.clock + SPEAR_STRIKE;
        // The winner lives. Both land the last hit together: both die.
        const pa = this.hitPower(a, gunnerFoe);
        const pb = this.hitPower(gunnerFoe, a);
        if (this.rollBlock()) gunnerFoe.blockAt = this.clock;
        else this.wound(gunnerFoe, pa, dead, a);
        if (this.rollBlock()) a.blockAt = this.clock;
        else this.wound(a, pb, dead, gunnerFoe);
      }
    }
  }

  /** Health share each hit by `s` takes from `foe`: 1/2, or 1/3 half the time (rolled once per foe). */
  private hitPower(s: Soldier, foe: Soldier): number {
    if (s.hitFoe !== foe.id || s.hitPower == null) {
      s.hitFoe = foe.id;
      s.hitPower = 1 / (KILL_HITS + (this.rng() < KILL_EXTRA_CHANCE ? 1 : 0));
    }
    return s.hitPower;
  }

  private rollBlock(): boolean {
    return this.rng() < COMBAT.blockChance;
  }

  /** Start one attack: stab or swing at random (looks only), and whether the foe will block it. */
  private startAttack(s: Soldier, followUp: boolean): void {
    s.strikeT = 0;
    s.lastMove = followUp ? s.attackMove : undefined;
    s.restrike = followUp;
    s.attackMove = this.rng() < 0.5 ? "stab" : "swing";
    s.willBlock = this.rollBlock();
  }

  /** Would a hit of this power finish the soldier, given the wounds it carries? */
  private wouldKill(s: Soldier, power: number): boolean {
    return (s.wounds ?? 0) + power >= 0.999;
  }

  /** A hit lands. Wounds stay for good, so a winner enters its next fight hurt. True when it kills. */
  private wound(s: Soldier, power: number, dead: Set<number>, from?: Point): boolean {
    // Looks only: flash + knock-back away from whoever hit it.
    s.hitAt = this.clock;
    if (from) {
      const dx = s.x - from.x;
      const dy = s.y - from.y;
      const d = Math.hypot(dx, dy) || 1;
      s.hitDx = dx / d;
      s.hitDy = dy / d;
    } else {
      s.hitDx = -s.faceX;
      s.hitDy = -s.faceY;
    }
    if (!this.wouldKill(s, power)) {
      s.wounds = (s.wounds ?? 0) + power;
      return false;
    }
    s.wounds = 0; // only matters when a rule gives soldiers more than 1 health
    this.hitSoldier(s, dead);
    return true;
  }

  private beginStrike(s: Soldier, x: number, y: number, aimId: number | null): boolean {
    if (s.kind !== "troop") return false;
    if (s.state === "eject" || s.state === "strike") return false;
    if (aimId != null && this.foeFull(aimId, s.id)) return false;
    // A miner with gold puts it down before it fights.
    if (s.mine && s.mine.carry > 0) this.dropGold(s);
    // Turn to the foe first at the normal rate; stab once roughly facing it.
    // (It used to snap round in one frame to strike behind itself.)
    const dx = x - s.x;
    const dy = y - s.y;
    const d = Math.hypot(dx, dy);
    if (d > 0.0001 && (s.faceX * dx + s.faceY * dy) / d < 0.94) {
      this.turnFace(s, dx, dy, MARCH_TURN_RATE);
      this.addClaim(aimId, s.id);
      return true;
    }
    this.faceToward(s, x, y);
    s.state = "strike";
    this.startAttack(s, false);
    s.aimId = aimId;
    this.addClaim(aimId, s.id);
    this.addStriker(aimId, s.id);
    return true;
  }

  private holdForBaseStrike(s: Soldier, dest: Territory): boolean {
    if (s.kind !== "troop" || dest.owner === s.owner) return false;
    if (!atBaseStrike(s.x, s.y, dest)) return false;
    this.faceToward(s, dest.center.x, dest.center.y);
    if (s.state !== "strike") {
      s.state = "strike";
      this.startAttack(s, false);
    }
    s.aimId = null;
    return true;
  }

  private resolveStrikes(dead: Set<number>): void {
    const finishing = this.soldiers.filter((s) => s.state === "strike" && s.strikeT >= 1);
    for (const s of finishing) {
      if (dead.has(s.id)) continue; // lost the duel this very tick
      const hit = this.landSpear(s, dead);
      if (hit === "again") {
        // Foe still standing: attack again without breaking off.
        this.startAttack(s, true);
      } else if (hit === "spent") {
        this.addPop(s.x, s.y);
        dead.add(s.id);
      } else {
        this.resumeAfterMissedStrike(s);
      }
    }
  }

  private resumeAfterMissedStrike(s: Soldier): void {
    s.strikeT = 0;
    s.aimId = null;
    if (s.mine) {
      s.state = "mine";
      return;
    }
    if (s.toId != null) {
      s.marchPt = null;
      s.state = "march";
      return;
    }
    if (s.wallId != null) {
      s.marchPt = null;
      s.state = "defend";
      return;
    }
    if (s.marchPt) {
      // Carry on to where it was ordered (or back to its spot).
      s.marchBest = undefined;
      s.marchStall = 0;
      s.state = "march";
      return;
    }
    s.state = "idle";
  }

  /**
   * "over": the duel is decided (winner lives and carries on). "again": the foe
   * needs more hits. "spent": hit a base, which costs the attacker. "miss": nothing there.
   */
  private landSpear(s: Soldier, dead: Set<number>): "over" | "again" | "spent" | "miss" {
    const dest = s.toId != null ? this.territories[s.toId] : undefined;
    const reach2 = Math.max(FIGHT_RADIUS * 1.5, DUEL_RANGE * 1.3) ** 2;
    if (s.aimId != null) {
      const foe = this.soldiers.find((o) => o.id === s.aimId && o.owner !== s.owner);
      if (foe && !dead.has(foe.id)) {
        const dx = foe.x - s.x;
        const dy = foe.y - s.y;
        if (dx * dx + dy * dy <= reach2) {
          if (s.willBlock) return "again"; // stopped by the shield: no damage
          // Even fight: whoever attacked first gets here first and wins. Foe's own
          // killing hit due at (almost) the same moment: both die.
          const tie =
            foe.state === "strike" &&
            foe.aimId === s.id &&
            !foe.willBlock &&
            (1 - foe.strikeT) * SPEAR_STRIKE <= TIE_SECS &&
            this.wouldKill(s, this.hitPower(foe, s));
          if (!this.wound(foe, this.hitPower(s, foe), dead, s)) return "again";
          if (tie) this.wound(s, this.hitPower(foe, s), dead, foe);
          return "over";
        }
      }
      if (dest && dest.owner !== s.owner && atBaseStrike(s.x, s.y, dest)) {
        dest.health -= 1;
        if (dest.health <= 0) this.takeBase(dest, s.owner, dead);
        return "spent";
      }
      return "miss";
    }
    if (dest && dest.owner !== s.owner && atBaseStrike(s.x, s.y, dest)) {
      dest.health -= 1;
      if (dest.health <= 0) this.takeBase(dest, s.owner, dead);
      return "spent";
    }
    return "miss";
  }

  private nearestFoe(s: Soldier, reach: number, dead: ReadonlySet<number>): Soldier | null {
    let best: Soldier | null = null;
    let bestD2 = reach * reach;
    // Joins a foe only one friend is on, when no free foe is in reach.
    let join: Soldier | null = null;
    let joinD2 = reach * reach;
    const grid = this.ensureGrid();
    const n = grid.queryInto(s.x, s.y, reach, this.nearFoe);
    for (let i = 0; i < n; i++) {
      const o = this.soldiers[this.nearFoe[i]];
      if (!o || o.id === s.id || o.owner === s.owner || dead.has(o.id) || insideMine(o)) continue;
      if (!this.fog.explored(s.owner, o.x, o.y)) continue;
      if (this.foeFull(o.id, s.id)) continue;
      const dx = o.x - s.x;
      const dy = o.y - s.y;
      const d2 = dx * dx + dy * dy;
      if (this.foeTaken(o.id, s.id)) {
        if (d2 > joinD2) continue;
        joinD2 = d2;
        join = o;
        continue;
      }
      if (d2 > bestD2) continue;
      bestD2 = d2;
      best = o;
    }
    return best ?? join;
  }

  private addPop(x: number, y: number): void {
    if (this.pops.length >= POP_CAP) {
      const oldest = this.pops[0];
      oldest.x = x;
      oldest.y = y;
      oldest.t = 0;
      this.pops.push(this.pops.shift()!);
      return;
    }
    this.pops.push({ x, y, t: 0 });
  }

  private stepPops(dt: number): void {
    if (this.pops.length === 0) return;
    const keep: Pop[] = [];
    for (const p of this.pops) {
      p.t += dt / POP_LIFE;
      if (p.t < 1) keep.push(p);
    }
    this.pops = keep;
  }

  /**
   * restTaken for many soldiers of one base in the same tick (a whole army
   * coming home at once). Built once per tick, then each pick is written back
   * so later picks in the tick still see it.
   */
  private restTakenTick(homeId: number, skipId: number): Point[] {
    let hit = this.restCache.get(homeId);
    if (!hit || hit.tick !== this.tickNo) {
      const ids: number[] = [];
      const pts: Point[] = [];
      for (const s of this.soldiers) {
        if (s.homeId !== homeId || away(s) || s.wallId != null) continue;
        ids.push(s.id);
        pts.push(
          s.state === "eject" || s.state === "idle" || s.state === "return"
            ? { x: s.restX, y: s.restY }
            : { x: s.x, y: s.y },
        );
      }
      hit = { tick: this.tickNo, ids, pts };
      this.restCache.set(homeId, hit);
    }
    const out: Point[] = [];
    for (let i = 0; i < hit.ids.length; i++) if (hit.ids[i] !== skipId) out.push(hit.pts[i]);
    return out;
  }

  private noteRest(homeId: number, id: number, p: Point): void {
    const hit = this.restCache.get(homeId);
    if (!hit || hit.tick !== this.tickNo) return;
    const i = hit.ids.indexOf(id);
    if (i >= 0) hit.pts[i] = { x: p.x, y: p.y };
    else {
      hit.ids.push(id);
      hit.pts.push({ x: p.x, y: p.y });
    }
  }

  private restTaken(homeId: number, skipId?: number): Point[] {
    const out: Point[] = [];
    for (const s of this.soldiers) {
      if (s.homeId !== homeId || away(s) || s.wallId != null) continue;
      if (skipId !== undefined && s.id === skipId) continue;
      if (s.state === "eject" || s.state === "idle" || s.state === "return") {
        out.push({ x: s.restX, y: s.restY });
      } else out.push({ x: s.x, y: s.y });
    }
    return out;
  }

  /** Live attackers only. A quiet base does not aim the whole garrison one way. */
  private threatAim(base: Territory): Point | null {
    let ix = 0;
    let iy = 0;
    let incoming = 0;
    let nx = 0;
    let ny = 0;
    let near = 0;
    const sense = perimeterRadius(base) * 3;
    const sense2 = sense * sense;
    const owner = base.owner;
    for (const s of this.soldiers) {
      if (s.owner === base.owner) continue;
      // Only foes this side can see (no facing toward units hidden in fog).
      if (!isFaction(owner) || !this.fog.sees(owner, s.x, s.y)) continue;
      const dx = s.x - base.center.x;
      const dy = s.y - base.center.y;
      if (s.toId === base.id) {
        ix += s.x;
        iy += s.y;
        incoming += 1;
        continue;
      }
      if (dx * dx + dy * dy <= sense2) {
        nx += s.x;
        ny += s.y;
        near += 1;
      }
    }
    if (incoming > 0) return { x: ix / incoming, y: iy / incoming };
    if (near > 0) return { x: nx / near, y: ny / near };
    return null;
  }

  private faceOutward(s: Soldier, base: Territory): void {
    const dx = s.restX - base.center.x;
    const dy = s.restY - base.center.y;
    const d = Math.hypot(dx, dy);
    if (d < 1) {
      const a = this.rng() * Math.PI * 2;
      s.faceX = Math.cos(a);
      s.faceY = Math.sin(a);
      return;
    }
    s.faceX = dx / d;
    s.faceY = dy / d;
  }

  /** Enemy bases this garrison should face. Neutrals are not enemies. */
  private enemyBearings(base: Territory): number[] {
    const out: number[] = [];
    const owner = base.owner;
    for (const t of this.territories) {
      if (t.id === base.id || !isFaction(t.owner) || t.owner === base.owner) continue;
      // Only enemy bases this side has discovered: spawning toward an unseen
      // base gave its position away without any scouting.
      if (!isFaction(owner) || !this.fog.seesBase(owner, t)) continue;
      out.push(Math.atan2(t.center.y - base.center.y, t.center.x - base.center.x));
    }
    return out;
  }

  /** Next rest slot: 70% on enemy fronts, 30% on the other sides. */
  private spawnSpot(base: Territory, skipId?: number): { path: { from: Point; to: Point }; aim: Point | null } {
    const index = this.spawnOrdinal.get(base.id) ?? 0;
    this.spawnOrdinal.set(base.id, index + 1);
    const fronts = spawnFronts(this.enemyBearings(base));
    const pick = spawnSlotAim(fronts, index);
    const taken = this.restTaken(base.id, skipId);
    if (!pick) {
      return { path: ejectPath(base, taken, this.rng, null, Math.PI / 2, fronts), aim: null };
    }
    const reach = perimeterRadius(base) + SOLDIER_GAP * 4;
    const aim = {
      x: base.center.x + Math.cos(pick.angle) * reach,
      y: base.center.y + Math.sin(pick.angle) * reach,
    };
    return { path: ejectPath(base, taken, this.rng, aim, pick.half), aim };
  }

  private restPath(base: Territory, skipId?: number, aim?: Point | null): {
    from: Point;
    to: Point;
  } {
    return ejectPath(base, this.restTaken(base.id, skipId), this.rng, aim);
  }

  private resolveRestLand(s: Soldier, hint: Point): Point {
    if (s.wallId != null) {
      if (!this.soldierOccupies(hint, s.id)) return hint;
      for (const r of [SOLDIER_GAP * 0.5, SOLDIER_GAP, SOLDIER_GAP * 1.5]) {
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          const p = { x: hint.x + Math.cos(a) * r, y: hint.y + Math.sin(a) * r };
          if (this.soldierOccupies(p, s.id) || this.hitsFootprint(p)) continue;
          return p;
        }
      }
      return hint;
    }
    const base = this.territories[s.homeId];
    if (!this.soldierOccupies(hint, s.id)) return hint;
    const land = findClearRest(base, this.restTakenTick(s.homeId, s.id), hint);
    this.noteRest(s.homeId, s.id, land);
    return land;
  }

  /**
   * Soldiers mid-strike or mid-eject follow scripted positions, and wall crews
   * hold assigned spots, so they shove others but never get shoved themselves.
   */
  private relaxMovable(s: Soldier): boolean {
    if (s.state === "eject" || s.state === "strike") return false;
    if (s.wallId != null && (s.state === "idle" || s.state === "defend")) return false;
    return true;
  }

  private settleAfterPush(s: Soldier): void {
    const destId = obstacleDestId(s);
    const out = this.pushOffBasesXY(s.x, s.y, destId, s.homeId);
    s.x = out.x;
    s.y = out.y;
    if (s.state === "idle") {
      s.restX = out.x;
      s.restY = out.y;
    }
    // A parked unit nudged off an overlap keeps the new spot as its hold point.
    if (this.isParked(s) && s.marchPt) {
      s.marchPt.x = out.x;
      s.marchPt.y = out.y;
    }
  }

  /** Clamp bodies out of fort art after crowd separation (eject is scripted). */
  private keepOffBases(): void {
    for (const s of this.soldiers) {
      if (s.state === "eject" || s.state === "strike") continue;
      const destId = obstacleDestId(s);
      const out = this.pushOffBasesXY(s.x, s.y, destId, s.homeId);
      if (out.x === s.x && out.y === s.y) continue;
      s.x = out.x;
      s.y = out.y;
      if (s.state === "idle") {
        s.restX = out.x;
        s.restY = out.y;
      }
    }
  }

  /** Single shared pass that pushes overlapping bodies apart. */
  private relaxOverlaps(dt: number): void {
    const gap = SOLDIER_BODY_GAP;
    const gap2 = gap * gap;
    const rate = Math.min(1, dt * 10);
    const pushed: Soldier[] = [];
    const mark = new Set<number>();
    for (let iter = 0; iter < RELAX_ITERS; iter++) {
      this.refreshGrid();
      pushed.length = 0;
      mark.clear();
      for (let i = 0; i < this.soldiers.length; i++) {
        const a = this.soldiers[i];
        if (a.state === "eject" || insideMine(a)) continue;
        const n = this.grid.queryInto(a.x, a.y, gap, this.nearRelax);
        for (let k = 0; k < n; k++) {
          const j = this.nearRelax[k];
          if (j <= i) continue;
          const b = this.soldiers[j];
          if (!b || b.state === "eject" || insideMine(b)) continue;
          if (this.ghostsThrough(a, b) || this.ghostsThrough(b, a)) continue;
          // Parked units only yield to other parked units (to clear a true overlap);
          // anything else walking past cannot shove them around.
          const pa = this.isParked(a);
          const pb = this.isParked(b);
          const moveA = this.relaxMovable(a) && !(pa && !pb);
          const moveB = this.relaxMovable(b) && !(pb && !pa);
          if (!moveA && !moveB) continue;
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          const d2 = dx * dx + dy * dy;
          if (d2 >= gap2) continue;
          let d = Math.sqrt(d2);
          if (d < 0.001) {
            const ang = (a.id % 32) * (Math.PI / 16);
            dx = Math.cos(ang);
            dy = Math.sin(ang);
            d = 1;
          }
          const nx = dx / d;
          const ny = dy / d;
          const overlap = (gap - Math.min(d, gap)) * rate;
          const share = moveA && moveB ? 0.5 : 1;
          if (moveA) {
            a.x -= nx * overlap * share;
            a.y -= ny * overlap * share;
            if (!mark.has(a.id)) {
              mark.add(a.id);
              pushed.push(a);
            }
          }
          if (moveB) {
            b.x += nx * overlap * share;
            b.y += ny * overlap * share;
            if (!mark.has(b.id)) {
              mark.add(b.id);
              pushed.push(b);
            }
          }
        }
      }
      // Clamp off base art once per body per pass, not once per overlapping pair.
      for (const u of pushed) this.settleAfterPush(u);
    }
  }

  /** Level-start garrison: same enemy-side mix as later spawns, staggered eject. */
  private seedSpawnSoldier(base: Territory): void {
    if (base.owner === "neutral") return;
    const spot = this.spawnSpot(base);
    const path = spot.path;
    const born: Soldier = {
      id: nextSoldierId++,
      owner: base.owner,
      homeId: base.id,
      wallId: null,
      x: path.from.x,
      y: path.from.y,
      state: "eject",
      toId: null,
      slot: 0,
      ejectT: -this.rng() * 0.45,
      strikeT: 0,
      fromX: path.from.x,
      fromY: path.from.y,
      toX: path.to.x,
      toY: path.to.y,
      restX: path.to.x,
      restY: path.to.y,
      hp: rules.soldierHealth,
      poly: spinPoly(base.localPoly, this.rng() * Math.PI * 2),
      kind: "troop",
      shootAcc: 0,
      aimId: null,
      faceX: 1,
      faceY: 0,
      avoidId: null,
      avoidSide: 1,
      lockId: null,
    };
    if (spot.aim) this.faceToward(born, spot.aim.x, spot.aim.y);
    else this.faceOutward(born, base);
    this.soldiers.push(born);
  }

  private spawnSoldier(base: Territory): void {
    if (base.owner === "neutral") return;
    const spot = this.spawnSpot(base);
    const path = spot.path;
    const aim = spot.aim;
    const born: Soldier = {
      id: nextSoldierId++,
      owner: base.owner,
      homeId: base.id,
      wallId: null,
      x: path.from.x,
      y: path.from.y,
      state: "eject",
      toId: null,
      slot: 0,
      ejectT: 0,
      strikeT: 0,
      fromX: path.from.x,
      fromY: path.from.y,
      toX: path.to.x,
      toY: path.to.y,
      restX: path.to.x,
      restY: path.to.y,
      hp: rules.soldierHealth,
      poly: spinPoly(base.localPoly, this.rng() * Math.PI * 2),
      kind: "troop",
      shootAcc: 0,
      aimId: null,
      faceX: 1,
      faceY: 0,
      avoidId: null,
      avoidSide: 1,
      lockId: null,
    };
    if (aim) this.faceToward(born, aim.x, aim.y);
    else this.faceOutward(born, base);
    this.soldiers.push(born);
    this.spawnAutoTransfer.add(born.id);
  }

  private spawnGunner(base: Territory): void {
    if (base.owner === "neutral") return;
    const path = this.restPath(base);
    this.soldiers.push({
      id: nextSoldierId++,
      owner: base.owner as Faction,
      homeId: base.id,
      wallId: null,
      x: path.from.x,
      y: path.from.y,
      state: "eject",
      toId: null,
      slot: 0,
      ejectT: 0,
      strikeT: 0,
      fromX: path.from.x,
      fromY: path.from.y,
      toX: path.to.x,
      toY: path.to.y,
      restX: path.to.x,
      restY: path.to.y,
      hp: rules.soldierHealth,
      poly: spinPoly(base.localPoly, this.rng() * Math.PI * 2),
      kind: "gunner",
      shootAcc: 0,
      aimId: null,
      faceX: 1,
      faceY: 0,
      avoidId: null,
      avoidSide: 1,
      lockId: null,
    });
  }

  private startEject(s: Soldier, base: Territory): void {
    const spot = s.kind === "gunner" ? null : this.spawnSpot(base, s.id);
    const path = spot ? spot.path : this.restPath(base, s.id, null);
    const aim = spot?.aim ?? null;
    s.homeId = base.id;
    s.wallId = null;
    s.toId = null;
    s.state = "eject";
    s.ejectT = 0;
    s.strikeT = 0;
    s.x = path.from.x;
    s.y = path.from.y;
    s.fromX = path.from.x;
    s.fromY = path.from.y;
    s.toX = path.to.x;
    s.toY = path.to.y;
    s.restX = path.to.x;
    s.restY = path.to.y;
    s.hp = rules.soldierHealth;
    s.poly = spinPoly(base.localPoly, this.rng() * Math.PI * 2);
    if (!s.kind) s.kind = "troop";
    s.shootAcc = s.shootAcc ?? 0;
    s.aimId = null;
    s.lockId = null;
    if (aim) this.faceToward(s, aim.x, aim.y);
    else this.faceOutward(s, base);
  }

  applyRules(): void {
    for (const t of this.territories) {
      if (t.health > rules.baseHealth) t.health = rules.baseHealth;
    }
    for (const s of this.soldiers) s.hp = rules.soldierHealth;
  }

  private sendHome(s: Soldier): void {
    s.toId = null;
    s.lockId = null;
    s.marchPt = null;
    if (s.wallId != null) {
      // Walk back to the wall spot; the turn happens on the way (no snap).
      s.state = "return";
      return;
    }
    const home = this.territories[s.homeId];
    if (home && dist(s, home.center) > perimeterRadius(home)) {
      this.recallInside(s, home);
      return;
    }
    s.restX = s.x;
    s.restY = s.y;
    s.state = "idle";
    this.faceToward(s, s.restX, s.restY);
  }

  /** Walk a post-fight soldier back onto a slot inside the drawn ring. */
  private recallInside(s: Soldier, home: Territory): void {
    const dx = s.x - home.center.x;
    const dy = s.y - home.center.y;
    const d = Math.hypot(dx, dy) || 1;
    const limit = Math.max(soldierRestInnerR(home), perimeterRadius(home) - SOLDIER_GAP * 0.35);
    const hint = {
      x: home.center.x + (dx / d) * limit,
      y: home.center.y + (dy / d) * limit,
    };
    const slot = findClearRest(home, this.restTakenTick(home.id, s.id), hint);
    const sd = dist(slot, home.center) || 1;
    const rad = Math.min(sd, limit);
    s.restX = home.center.x + ((slot.x - home.center.x) / sd) * rad;
    s.restY = home.center.y + ((slot.y - home.center.y) / sd) * rad;
    this.noteRest(home.id, s.id, { x: s.restX, y: s.restY });
    s.state = "return";
    this.faceToward(s, s.restX, s.restY);
  }

  private gunnersAt(homeId: number): Soldier[] {
    return this.soldiers
      .filter((s) => s.kind === "gunner" && s.homeId === homeId && s.state !== "eject" && !away(s))
      .sort((a, b) => a.id - b.id);
  }

  private foesInSight(home: Territory, owner: Faction): Soldier[] {
    const see = perimeterRadius(home) * GUNNER_SIGHT_MUL;
    const see2 = see * see;
    const found: Soldier[] = [];
    const grid = this.ensureGrid();
    const n = grid.queryInto(home.center.x, home.center.y, see, this.nearScan);
    for (let i = 0; i < n; i++) {
      const o = this.soldiers[this.nearScan[i]];
      if (!o || o.owner === owner) continue;
      if (!this.fog.explored(owner, o.x, o.y)) continue;
      const dx = o.x - home.center.x;
      const dy = o.y - home.center.y;
      if (dx * dx + dy * dy > see2) continue;
      found.push(o);
    }
    return found;
  }

  private assignGunnerAims(): void {
    const claimed = new Set<number>();
    const assignFromFoes = (guns: Soldier[], foes: Soldier[]): void => {
      // Finish a foe already hit before picking a new one (wounds stay on it).
      for (const g of guns) {
        if (g.hitFoe == null || claimed.has(g.hitFoe) || this.foeTaken(g.hitFoe, g.id)) continue;
        if (!foes.some((f) => f.id === g.hitFoe)) continue;
        claimed.add(g.hitFoe);
        g.aimId = g.hitFoe;
      }
      for (const g of guns) {
        if (g.aimId != null) continue;
        let best: Soldier | null = null;
        let bestD = 9999;
        for (const f of foes) {
          if (claimed.has(f.id)) continue;
          if (this.foeTaken(f.id, g.id)) continue;
          const d = dist(g, f);
          if (d < bestD) {
            bestD = d;
            best = f;
          }
        }
        if (best) {
          claimed.add(best.id);
          g.aimId = best.id;
        }
      }
      // Every foe has someone on it: spare bowmen back up a lone attacker (2 in all).
      const guard = new Map<number, number>();
      for (const g of guns) if (g.aimId != null) guard.set(g.aimId, (guard.get(g.aimId) ?? 0) + 1);
      for (const g of guns) {
        if (g.aimId != null) continue;
        let best: Soldier | null = null;
        let bestD = Infinity;
        for (const f of foes) {
          if ((guard.get(f.id) ?? 0) + (this.strikers.get(f.id)?.length ?? 0) >= GANG_MAX) continue;
          const d = dist(g, f);
          if (d < bestD) {
            bestD = d;
            best = f;
          }
        }
        if (!best) continue;
        guard.set(best.id, (guard.get(best.id) ?? 0) + 1);
        g.aimId = best.id;
      }
    };

    const wallGroups = new Map<number, Soldier[]>();
    const homes = new Set<number>();
    for (const s of this.soldiers) {
      if (s.kind !== "gunner") continue;
      s.aimId = null;
      if (s.state === "eject" || away(s)) continue;
      if (s.wallId != null) {
        const list = wallGroups.get(s.wallId) ?? [];
        list.push(s);
        wallGroups.set(s.wallId, list);
        continue;
      }
      homes.add(s.homeId);
    }
    for (const [wallId, guns] of wallGroups) {
      const wall = this.walls.find((w) => w.id === wallId);
      if (!wall) continue;
      const posted = guns.filter((g) => g.state !== "return");
      if (posted.length === 0) continue;
      assignFromFoes(posted, this.wallThreats(wall));
    }
    for (const homeId of homes) {
      const home = this.territories[homeId];
      const guns = this.gunnersAt(homeId).filter((g) => g.wallId == null);
      if (!home || guns.length === 0) continue;
      assignFromFoes(guns, this.foesInSight(home, guns[0].owner));
    }
  }

  /** Bases whose bowmen circle inside the spear ring (AI "Bow guard"). */
  private bowGuard = new Set<number>();

  /** Bow guard on/off for one base: bowmen orbit an inner ring behind the spears. */
  setBowGuard(baseId: number, on: boolean): void {
    if (on) this.bowGuard.add(baseId);
    else this.bowGuard.delete(baseId);
  }

  bowGuarded(baseId: number): boolean {
    return this.bowGuard.has(baseId);
  }

  private orbitSpot(s: Soldier, home: Territory): Point {
    const crew = this.gunnersAt(s.homeId);
    const i = Math.max(0, crew.findIndex((g) => g.id === s.id));
    const n = Math.max(1, crew.length);
    const R = perimeterRadius(home);
    const ang = this.clock * GUNNER_ORBIT + (i / n) * Math.PI * 2;
    return {
      x: home.center.x + Math.cos(ang) * R,
      y: home.center.y + Math.sin(ang) * R,
    };
  }

  private soldierVel(s: Soldier): Point {
    if (s.state === "march" && s.toId !== null) {
      const dest = this.territories[s.toId];
      if (dest) {
        const d = dist(s, dest.center) || 1;
        return {
          x: ((dest.center.x - s.x) / d) * ARMY_SPEED,
          y: ((dest.center.y - s.y) / d) * ARMY_SPEED,
        };
      }
    }
    if (s.state === "return") {
      const d = dist(s, { x: s.restX, y: s.restY }) || 1;
      return {
        x: ((s.restX - s.x) / d) * ARMY_SPEED,
        y: ((s.restY - s.y) / d) * ARMY_SPEED,
      };
    }
    return { x: 0, y: 0 };
  }

  /** A posted wall soldier looks out, away from the side its ranks stack on. */
  private faceOffWall(s: Soldier): void {
    const wall = this.walls.find((w) => w.id === s.wallId);
    if (!wall) return;
    const dx = s.x - wall.from.x;
    const dy = s.y - wall.from.y;
    const d = Math.hypot(dx, dy);
    if (d < 1) return;
    // Turn to look out at the normal rate (it used to snap round in one frame).
    s.faceGoalX = dx / d;
    s.faceGoalY = dy / d;
  }

  private faceToward(s: Soldier, x: number, y: number): void {
    const d = Math.hypot(x - s.x, y - s.y) || 1;
    s.faceX = (x - s.x) / d;
    s.faceY = (y - s.y) / d;
  }

  /**
   * Swings facing toward a direction at a bounded rate. Facing tracks where a
   * body *intends* to go, never the frame's net displacement: crowd shoves and
   * relaxation cancel out to near zero, so displacement can invert every tick
   * and would spin the sprite in place.
   */
  private turnFace(s: Soldier, dirX: number, dirY: number, rate = TURN_RATE): void {
    const d = Math.hypot(dirX, dirY);
    if (d < 0.0001) return;
    const tx = dirX / d;
    const ty = dirY / d;
    const delta = Math.atan2(s.faceX * ty - s.faceY * tx, s.faceX * tx + s.faceY * ty);
    const cap = rate * this.tickDt;
    if (Math.abs(delta) <= cap) {
      s.faceX = tx;
      s.faceY = ty;
      return;
    }
    const a = Math.atan2(s.faceY, s.faceX) + Math.sign(delta) * cap;
    s.faceX = Math.cos(a);
    s.faceY = Math.sin(a);
  }

  private aimPoint(from: Soldier, to: Soldier): Point {
    const v = this.soldierVel(to);
    const eta = dist(from, to) / DEFENSE_SHOT_SPEED;
    return { x: to.x + v.x * eta, y: to.y + v.y * eta };
  }

  private fireShot(from: Soldier, to: Soldier): void {
    const aim = this.aimPoint(from, to);
    this.faceToward(from, aim.x, aim.y);
    this.shots.push({
      x: from.x + from.faceX * GUNNER_BARREL,
      y: from.y + from.faceY * GUNNER_BARREL,
      vx: from.faceX * DEFENSE_SHOT_SPEED,
      vy: from.faceY * DEFENSE_SHOT_SPEED,
      owner: from.owner,
      life: 1.4,
      toId: to.id,
      power: this.hitPower(from, to),
      blocked: this.rollBlock(),
    });
  }

  private stepGunner(s: Soldier, dt: number): void {
    const step = ARMY_SPEED * dt;
    if (s.wallId != null) {
      if (s.state === "return") {
        const rd = dist(s, { x: s.restX, y: s.restY });
        if (rd > SOLDIER_BODY_GAP) {
          this.stepToward(s, s.restX, s.restY, Math.min(step, rd), null);
          return;
        }
        s.state = "idle";
      }
      const rd = dist(s, { x: s.restX, y: s.restY });
      if (rd > SOLDIER_BODY_GAP) this.stepToward(s, s.restX, s.restY, Math.min(step, rd), null);
      const foe = s.aimId != null ? this.soldiers.find((o) => o.id === s.aimId) ?? null : null;
      s.state = foe ? "defend" : "idle";
      if (foe) {
        const aim = this.aimPoint(s, foe);
        this.faceToward(s, aim.x, aim.y);
        s.shootAcc += dt;
        if (s.shootAcc >= DEFENSE_FIRE) {
          s.shootAcc = 0;
          this.fireShot(s, foe);
        }
      } else {
        s.shootAcc = 0;
      }
      return;
    }
    if (s.marchPt) {
      // Bowman parked at a map point: hold the spot, never drift back to the home orbit.
      if (dist(s, s.marchPt) > SOLDIER_GAP * 1.2) {
        s.marchBest = undefined;
        s.marchStall = 0;
        s.state = "march";
        return;
      }
      const held = s.aimId != null ? this.soldiers.find((o) => o.id === s.aimId) ?? null : null;
      s.state = held ? "defend" : "idle";
      if (held) {
        const aim = this.aimPoint(s, held);
        this.faceToward(s, aim.x, aim.y);
        s.shootAcc += dt;
        if (s.shootAcc >= DEFENSE_FIRE) {
          s.shootAcc = 0;
          this.fireShot(s, held);
        }
      } else {
        s.shootAcc = 0;
      }
      return;
    }
    const home = this.territories[s.homeId];
    if (!home || home.owner !== s.owner) return;
    const foe = s.aimId != null ? this.soldiers.find((o) => o.id === s.aimId) ?? null : null;
    const spot = this.orbitSpot(s, home);
    const d = dist(s, spot);
    if (d > 0.01) this.stepToward(s, spot.x, spot.y, Math.min(step, d), null);
    s.state = foe ? "defend" : "idle";
    if (foe) {
      const aim = this.aimPoint(s, foe);
      this.faceToward(s, aim.x, aim.y);
      s.shootAcc += dt;
      if (s.shootAcc >= DEFENSE_FIRE && this.inPerimeter(home, s)) {
        s.shootAcc = 0;
        this.fireShot(s, foe);
      }
    } else {
      s.shootAcc = 0;
    }
  }

  private steerShot(shot: Shot, dt: number): void {
    if (shot.toId == null) return;
    const target = this.soldiers.find((s) => s.id === shot.toId && s.owner !== shot.owner);
    if (!target) return;
    const d = dist(shot, target) || 1;
    const tvx = ((target.x - shot.x) / d) * DEFENSE_SHOT_SPEED;
    const tvy = ((target.y - shot.y) / d) * DEFENSE_SHOT_SPEED;
    const k = Math.min(1, GUNNER_STEER * dt);
    shot.vx += (tvx - shot.vx) * k;
    shot.vy += (tvy - shot.vy) * k;
    const sp = Math.hypot(shot.vx, shot.vy) || 1;
    shot.vx = (shot.vx / sp) * DEFENSE_SHOT_SPEED;
    shot.vy = (shot.vy / sp) * DEFENSE_SHOT_SPEED;
  }

  private hitSoldier(s: Soldier, dead: Set<number>): void {
    s.hp -= 1;
    this.addPop(s.x, s.y);
    if (s.hp <= 0) dead.add(s.id);
  }

  private stepShots(dt: number, dead: Set<number>): void {
    const keep: Shot[] = [];
    for (const shot of this.shots) {
      this.steerShot(shot, dt);
      shot.x += shot.vx * dt;
      shot.y += shot.vy * dt;
      shot.life -= dt;
      if (shot.life <= 0) continue;
      const aimed = shot.toId != null ? this.soldiers.find((s) => s.id === shot.toId) : undefined;
      if (aimed && shot.blocked && dist(shot, aimed) <= DEFENSE_HIT + DEFENSE_SHOT_SPEED * BLOCK_LEAD) {
        if (this.clock - (aimed.blockAt ?? -9) > BLOCK_LEAD * 2) aimed.blockAt = this.clock;
      }
      if (aimed && !dead.has(aimed.id) && aimed.owner !== shot.owner && dist(shot, aimed) <= DEFENSE_HIT) {
        if (!shot.blocked) this.wound(aimed, shot.power, dead, { x: shot.x - shot.vx, y: shot.y - shot.vy });
        continue;
      }
      keep.push(shot);
    }
    this.shots = keep;
  }

  private stepSoldier(s: Soldier, dt: number): void {
    if (s.faceGoalX != null && s.faceGoalY != null) {
      if (s.state !== "idle") {
        s.faceGoalX = undefined;
        s.faceGoalY = undefined;
      } else {
        this.turnFace(s, s.faceGoalX, s.faceGoalY);
        if (s.faceX * s.faceGoalX + s.faceY * s.faceGoalY > 0.9995) {
          s.faceGoalX = undefined;
          s.faceGoalY = undefined;
        }
      }
    }
    if (s.state === "mine") {
      this.stepMiner(s, dt);
      return;
    }
    if (s.kind === "gunner" && s.state !== "eject" && s.state !== "march") {
      this.stepGunner(s, dt);
      return;
    }
    if (s.state === "eject") {
      if (s.ejectT < 0) {
        s.ejectT = Math.min(0, s.ejectT + dt);
        s.x = s.fromX;
        s.y = s.fromY;
        return;
      }
      const nextT = Math.min(1, s.ejectT + dt / 1.05);
      const k = easeOutCubic(nextT);
      s.ejectT = nextT;
      s.x = s.fromX + (s.toX - s.fromX) * k;
      s.y = s.fromY + (s.toY - s.fromY) * k;
      const home = this.territories[s.homeId];
      if (home) {
        const out = this.pushOffBasesXY(s.x, s.y, null, s.homeId);
        s.x = out.x;
        s.y = out.y;
      }
      if (s.ejectT >= 1) {
        const land = this.resolveRestLand(s, { x: s.restX, y: s.restY });
        s.restX = land.x;
        s.restY = land.y;
        s.x = land.x;
        s.y = land.y;
        s.state = "idle";
        if (s.kind !== "gunner" && s.wallId == null) {
          const home = this.territories[s.homeId];
          if (home) {
            const aim = this.threatAim(home);
            if (aim) this.faceToward(s, aim.x, aim.y);
            else this.faceOutward(s, home);
          }
        }
        if (this.spawnAutoTransfer.delete(s.id)) this.trySpawnAutoTransfer(s);
      }
      return;
    }

    if (s.state === "strike") {
      if (s.aimId != null) {
        const foe = this.soldiers.find((o) => o.id === s.aimId);
        if (!foe) {
          // Someone else killed it: stop stabbing at nothing.
          this.resumeAfterMissedStrike(s);
          return;
        }
        // An attack lasts a second: keep up with a foe that is walking away.
        if (dist(s, foe) > DUEL_RANGE) this.stepToward(s, foe.x, foe.y, ARMY_SPEED * dt, null);
        this.faceToward(s, foe.x, foe.y);
      } else if (s.toId != null) {
        const dest = this.territories[s.toId];
        if (dest) this.faceToward(s, dest.center.x, dest.center.y);
      }
      const before = s.strikeT;
      s.strikeT = Math.min(1, s.strikeT + dt / SPEAR_STRIKE);
      // About to land on a shield: the foe raises it now.
      const raise = 1 - BLOCK_LEAD / SPEAR_STRIKE;
      if (s.willBlock && s.aimId != null && before < raise && s.strikeT >= raise) {
        const foe = this.soldiers.find((o) => o.id === s.aimId);
        if (foe) foe.blockAt = this.clock;
      }
      return;
    }

    if (s.state === "return") {
      const d = dist({ x: s.x, y: s.y }, { x: s.restX, y: s.restY });
      const step = ARMY_SPEED * dt;
      if (d <= step) {
        const land = this.resolveRestLand(s, { x: s.restX, y: s.restY });
        s.restX = land.x;
        s.restY = land.y;
        s.x = land.x;
        s.y = land.y;
        s.state = "idle";
        if (s.wallId != null) this.faceOffWall(s);
        return;
      }
      if (s.wallId != null) {
        // Packed walls: a body shoved around next to its spot never lands and
        // used to circle it. Close and not getting closer = posted where it is.
        if (s.marchBest === undefined || d < s.marchBest - 0.5) {
          s.marchBest = d;
          s.marchStall = 0;
        } else {
          s.marchStall = (s.marchStall ?? 0) + dt;
        }
        if (d < SOLDIER_GAP * 0.45 || (d < SOLDIER_GAP * 1.6 && (s.marchStall ?? 0) > 0.5)) {
          s.restX = s.x;
          s.restY = s.y;
          s.marchBest = undefined;
          s.marchStall = 0;
          s.state = "idle";
          this.faceOffWall(s);
          return;
        }
        this.stepToward(s, s.restX, s.restY, step, null);
        return;
      }
      const home = this.territories[s.homeId];
      let destId: number | null = null;
      if (home && (d < NEAR_BASE_DIST || dist(s, home.center) < perimeterRadius(home) * 1.6)) {
        destId = s.homeId;
      }
      this.stepToward(s, s.restX, s.restY, step, destId);
      return;
    }

    if (s.state === "defend") {
      const foes = this.defendFoes(s);
      const open = foes.filter((f) => !this.foeTaken(f.id, s.id));
      const room = open.length > 0 ? open : foes.filter((f) => !this.foeFull(f.id, s.id));
      const target = this.lockFoe(s, room.length > 0 ? room : foes);
      if (!target) {
        this.sendHome(s);
        return;
      }
      const best = dist({ x: s.x, y: s.y }, target);
      // Face the foe only when standing to fight; while moving, steering turns
      // the body (turning here too doubled the turn speed: snappy).
      if (best <= DUEL_RANGE) this.turnFace(s, target.x - s.x, target.y - s.y);
      if (s.wallId != null) {
        const wall = this.walls.find((w) => w.id === s.wallId);
        if (wall) {
          const ranks = this.wallRanks(wall, this.wallCrew(wall).length);
          if (!this.wallGuards(wall, target, ranks)) {
            this.sendHome(s);
            return;
          }
          // Not one of the crew picked to answer this attack: back into the line.
          const picked = this.wallEngaged.get(wall.id);
          if (s.kind !== "gunner" && picked && !picked.has(s.id) && best > WALL_BACK_REACH) {
            this.sendHome(s);
            return;
          }
        }
      }
      if (best <= DUEL_RANGE) {
        if (s.kind === "troop" && !this.beginStrike(s, target.x, target.y, target.id)) {
          s.lockId = null;
        }
        return;
      }
      if (best < 1) return;
      this.stepToward(s, target.x, target.y, ARMY_SPEED * dt, null);
      return;
    }

    if (s.state === "march" && s.marchPt) {
      const goal = s.marchPt;
      const step = ARMY_SPEED * dt;
      if (s.kind === "troop") {
        const foe = this.nearestFoe(s, FIGHT_RADIUS * 2.5, NO_DEAD);
        if (foe) {
          const d = dist(s, foe);
          if (d <= DUEL_RANGE && this.isCombatFront(s, foe) && this.beginStrike(s, foe.x, foe.y, foe.id)) return;
          if (d > DUEL_RANGE) {
            if (this.holdInCombatFile(s, foe)) return;
            this.stepToward(s, foe.x, foe.y, step, null);
            return;
          }
        }
      }
      const dGoal = dist(s, goal);
      // Each unit has its own "close enough" radius, so they stop at slightly
      // different distances and never snap onto an exact point.
      const quirk = ((s.id * 9301 + 49297) % 233280) / 233280;
      const arriveR = SOLDIER_GAP * (0.2 + quirk * 0.45);
      if (dGoal <= Math.max(step * 0.5, arriveR)) {
        this.settleMarch(s, null);
        return;
      }
      // Progress check: a unit shoved around by the crowd near its spot stops
      // where it is instead of orbiting the target forever.
      if (s.marchBest === undefined || dGoal < s.marchBest - SOLDIER_GAP * 0.1) {
        s.marchBest = dGoal;
        s.marchStall = 0;
      } else {
        s.marchStall = (s.marchStall ?? 0) + dt;
      }
      const stall = s.marchStall ?? 0;
      if ((stall > 1.2 && dGoal < SOLDIER_GAP * 2) || stall > 3) {
        this.settleMarch(s, null);
        return;
      }
      // Slow down over the last stretch (rate varies a little per unit) instead of
      // running full speed and stopping dead.
      const slowR = SOLDIER_GAP * (1.4 + quirk * 1.2);
      const ease = Math.min(1, 0.3 + (0.7 * dGoal) / slowR);
      this.stepToward(s, goal.x, goal.y, Math.min(step * ease, dGoal), null);
      return;
    }

    if (s.state === "march" && s.toId !== null) {
      const dest = this.territories[s.toId];
      if (!dest) {
        s.state = "idle";
        s.marchPt = null;
        return;
      }
      if (atBaseStrike(s.x, s.y, dest) && dest.owner !== s.owner) {
        if (!this.isCombatFront(s, dest.center)) {
          this.holdInCombatFile(s, dest.center);
          return;
        }
        if (this.holdForBaseStrike(s, dest)) return;
      }
      const reach = baseStrikeRange(dest);
      const toDest = dist(s, dest.center);
      const retreat = this.retreating(s);
      const nearDest = retreat
        ? atBaseStrike(s.x, s.y, dest)
        : toDest <= reach + SOLDIER_BASE_PAD * 2;
      if (!retreat) {
        if (s.kind === "troop" && !nearDest) {
          const foe = this.nearestFoe(s, FIGHT_RADIUS * 2.5, NO_DEAD);
          if (foe) {
            const d = dist(s, foe);
            if (d <= DUEL_RANGE && this.isCombatFront(s, foe) && this.beginStrike(s, foe.x, foe.y, foe.id))
              return;
            if (d > DUEL_RANGE) {
              if (this.holdInCombatFile(s, foe)) return;
              this.stepToward(s, foe.x, foe.y, ARMY_SPEED * dt, null);
              return;
            }
          }
        } else if (!nearDest) {
          const foe = this.nearestFoe(s, FIGHT_RADIUS, NO_DEAD);
          if (foe) return;
        }
      }
      const step = ARMY_SPEED * dt;
      if (nearDest) {
        const aim = this.aimAt(s, dest);
        this.stepToward(s, aim.x, aim.y, step, dest.id);
      } else {
        this.stepFlow(s, this.flowToBase(dest.id), dest, step, dest.id);
      }
      return;
    }

    s.state = "idle";
    if (s.marchPt && s.wallId == null) {
      // Only walk back when knocked well off the spot; small nudges are ignored
      // so parked units do not twitch against their neighbours.
      const hold = dist(s, s.marchPt);
      if (hold > SOLDIER_GAP * 1.2) {
        if (hold <= SOLDIER_GAP * 3) {
          this.settleMarch(s, null);
        } else {
          s.marchBest = undefined;
          s.marchStall = 0;
          s.state = "march";
        }
      }
    }
  }

  private arrive(s: Soldier, dest: Territory, dead: Set<number>): boolean {
    if (dest.owner === s.owner) {
      this.startEject(s, dest);
      return true;
    }

    dest.health -= 1;
    this.addPop(s.x, s.y);
    if (dest.health > 0) return false;
    this.takeBase(dest, s.owner, dead);
    return false;
  }

  private takeBase(dest: Territory, owner: Faction, dead: Set<number>): void {
    dest.owner = owner;
    dest.spawnAcc = 0;
    dest.health = rules.baseHealth;
    dest.troops = 0;
    dest.perimeterR = ringRadius(dest.radius);
    applyShape(dest, ownerShape(owner));
    this.invalidateFlows();
    this.refreshClearR();
    for (const s of this.soldiers) {
      if (s.homeId === dest.id && s.state !== "march") dead.add(s.id);
    }
    this.rehomeOrphans(dead);
  }

  /**
   * Units whose home base now belongs to someone else (it was captured while
   * they were out) join their side's nearest base. Ones that were walking home
   * to the lost base turn for the new one; field orders (scouting, attacks,
   * walls) carry on. Without this they circled the lost base forever.
   */
  private rehomeOrphans(dead?: Set<number>): void {
    for (const s of this.soldiers) {
      if (dead?.has(s.id)) continue;
      const home = this.territories[s.homeId];
      if (!home || home.owner === s.owner) continue;
      let best: Territory | null = null;
      let bestD = Infinity;
      for (const t of this.territories) {
        if (t.owner !== s.owner) continue;
        const d = dist(s, t.center);
        if (d < bestD) {
          bestD = d;
          best = t;
        }
      }
      if (!best) continue; // side has no base left: nothing to go to
      const wasGoingHome = s.toId === home.id;
      s.homeId = best.id;
      if (s.wallId != null) continue;
      if (wasGoingHome || (s.state !== "march" && s.state !== "strike")) this.launchMarch(s, best.id);
    }
  }

  private inPerimeter(t: Territory, p: Point): boolean {
    return dist(p, t.center) <= perimeterRadius(t);
  }

  private foesWithin(t: Territory, reach: number): Soldier[] {
    if (t.owner === "neutral") return [];
    const reach2 = reach * reach;
    const found: Soldier[] = [];
    const grid = this.ensureGrid();
    const n = grid.queryInto(t.center.x, t.center.y, reach, this.nearScan);
    for (let i = 0; i < n; i++) {
      const s = this.soldiers[this.nearScan[i]];
      if (!s || s.owner === t.owner) continue;
      if (isFaction(t.owner) && !this.fog.explored(t.owner, s.x, s.y)) continue;
      const dx = s.x - t.center.x;
      const dy = s.y - t.center.y;
      if (dx * dx + dy * dy > reach2) continue;
      found.push(s);
    }
    return found;
  }

  private invaders(t: Territory): Soldier[] {
    return this.foesWithin(t, perimeterRadius(t));
  }

  /** Enemy crossed the drawn ring. Chase continues until the outer ring is clear. */
  private baseUnderAttack(t: Territory): boolean {
    const inner = perimeterRadius(t);
    const inInner = this.foesWithin(t, inner).length > 0;
    const inOuter = this.foesWithin(t, inner * DEFENSE_OUTER_MUL).length > 0;
    const hot = defenseStaysHot(this.defenseAlert[t.id] === true, inInner, inOuter);
    this.defenseAlert[t.id] = hot;
    return hot;
  }

  private wallCrew(wall: Wall): Soldier[] {
    return this.soldiers.filter((s) => s.wallId === wall.id && s.state !== "march");
  }

  private wallRanks(wall: Wall, count: number): number {
    const perLine = Math.max(1, Math.floor(pathLength(wall.path) / SOLDIER_GAP) + 1);
    return Math.max(1, Math.ceil(count / perLine));
  }

  /** Which rank line (0 = front) this soldier's wall slot sits on. */
  private wallSoldierRank(wall: Wall, s: Soldier): number {
    const ranks = this.wallRanks(wall, this.wallCrew(wall).length);
    const sign = behindSign(wall.path, wall.from);
    const p = { x: s.restX, y: s.restY };
    let bestR = 0;
    let bestD = Infinity;
    for (let r = 0; r < ranks; r++) {
      const line = r === 0 ? wall.path : offsetPath(wall.path, sign * r * SOLDIER_GAP);
      let d = Infinity;
      if (line.length < 2) d = dist(p, line[0] ?? p);
      else for (let i = 1; i < line.length; i++) d = Math.min(d, distToSeg(p, line[i - 1], line[i]));
      if (d < bestD) {
        bestD = d;
        bestR = r;
      }
    }
    return bestR;
  }

  private nearWall(wall: Wall, p: Point, pad: number, ranks: number): boolean {
    if (pathHits(wall.path, p, pad)) return true;
    const sign = behindSign(wall.path, wall.from);
    for (let r = 1; r < ranks; r++) {
      if (pathHits(offsetPath(wall.path, sign * r * SOLDIER_GAP), p, pad)) return true;
    }
    return false;
  }

  /**
   * Near the wall, or slipped through it: the home side keeps a deeper leash
   * (one more WALL_LEASH band past the last rank) so leakers get chased down
   * instead of walking off untouched.
   */
  private wallGuards(wall: Wall, p: Point, ranks: number): boolean {
    if (this.nearWall(wall, p, WALL_LEASH, ranks)) return true;
    const sign = behindSign(wall.path, wall.from);
    return pathHits(offsetPath(wall.path, sign * (ranks * SOLDIER_GAP + WALL_LEASH)), p, WALL_LEASH);
  }

  private wallThreats(wall: Wall): Soldier[] {
    const crew = this.wallCrew(wall);
    if (crew.length === 0) return [];
    const ranks = this.wallRanks(wall, crew.length);
    const found: Soldier[] = [];
    const seen = new Set<number>();
    const add = (s: Soldier): void => {
      if (seen.has(s.id)) return;
      seen.add(s.id);
      found.push(s);
    };
    for (const s of this.soldiers) {
      if (s.owner === wall.owner) continue;
      if (!this.fog.explored(wall.owner, s.x, s.y)) continue;
      if (this.wallGuards(wall, s, ranks)) add(s);
    }
    for (const g of crew) {
      if (g.kind !== "gunner" || g.state === "return" || g.state === "eject") continue;
      const home = this.territories[g.homeId];
      const see = home ? perimeterRadius(home) * GUNNER_SIGHT_MUL : WALL_SENSE * GUNNER_SIGHT_MUL;
      for (const s of this.soldiers) {
        if (s.owner === wall.owner) continue;
        if (!this.fog.explored(wall.owner, s.x, s.y)) continue;
        if (dist(g, s) <= see) add(s);
      }
    }
    return found;
  }

  /** Same answer for every defender of one wall/base in a tick, so cache it. */
  private defendFoes(s: Soldier): Soldier[] {
    if (s.wallId != null) {
      const hit = this.wallThreatCache.get(s.wallId);
      if (hit && hit.tick === this.tickNo) return hit.foes;
      const wall = this.walls.find((w) => w.id === s.wallId);
      const foes = wall ? this.wallThreats(wall) : [];
      this.wallThreatCache.set(s.wallId, { tick: this.tickNo, foes });
      return foes;
    }
    const home = this.territories[s.homeId];
    if (!home || !this.defenseAlert[home.id]) return [];
    const hit = this.defendCache.get(home.id);
    if (hit && hit.tick === this.tickNo) return hit.foes;
    const foes = this.foesWithin(home, perimeterRadius(home) * DEFENSE_OUTER_MUL);
    this.defendCache.set(home.id, { tick: this.tickNo, foes });
    return foes;
  }

  /**
   * Commits a defender to one foe and keeps it until that foe drops out of
   * reach. Re-picking the nearest every tick made two roughly equidistant
   * attackers trade places, whipping the defender back and forth between them.
   */
  private lockFoe(s: Soldier, foes: Soldier[]): Soldier | undefined {
    if (s.lockId != null) {
      for (const f of foes) if (f.id === s.lockId) return f;
    }
    let pick: Soldier | undefined;
    let best = Infinity;
    for (const f of foes) {
      const dx = f.x - s.x;
      const dy = f.y - s.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < best) {
        best = d2;
        pick = f;
      }
    }
    s.lockId = pick ? pick.id : null;
    if (s.state === "defend") this.addClaim(s.lockId, s.id);
    return pick;
  }

  /** Soldiers sharing one assault column (same march target). */
  private sameCombatFile(a: Soldier, b: Soldier): boolean {
    if (a.owner !== b.owner || a.kind !== "troop" || b.kind !== "troop") return false;
    return a.state === "march" && b.state === "march" && a.toId != null && a.toId === b.toId;
  }

  /** March columns queue; defenders all press forward to kill threats. */
  private isCombatFront(s: Soldier, focus: Point): boolean {
    if (s.kind !== "troop" || s.state !== "march") return true;
    const myD = dist(s, focus);
    for (const o of this.combatFile(s)) {
      if (o.id === s.id) continue;
      if (!this.sameCombatFile(s, o)) continue;
      if (o.state === "eject" || o.state === "return") continue;
      if (dist(o, focus) < myD - COMBAT_FILE_GAP) return false;
    }
    return true;
  }

  /** Marching troops grouped by (owner, target), built once per tick. */
  private combatFile(s: Soldier): readonly Soldier[] {
    if (s.toId == null) return [];
    if (this.fileCache.tick !== this.tickNo) {
      const files = new Map<string, Soldier[]>();
      for (const o of this.soldiers) {
        if (o.kind !== "troop" || o.state !== "march" || o.toId == null) continue;
        const k = `${o.owner}:${o.toId}`;
        const f = files.get(k);
        if (f) f.push(o);
        else files.set(k, [o]);
      }
      this.fileCache = { tick: this.tickNo, files };
    }
    return this.fileCache.files.get(`${s.owner}:${s.toId}`) ?? [];
  }

  private holdInCombatFile(s: Soldier, focus: Point): boolean {
    if (this.isCombatFront(s, focus)) return false;
    this.turnFace(s, focus.x - s.x, focus.y - s.y);
    return true;
  }

  /**
   * Another soldier is already dueling or covering this foe, so free foes come first.
   * Reads the claim index (rebuilt each phase, added to as strikes/locks start)
   * instead of scanning every soldier, which made big fights O(n^2..n^3).
   */
  private foeTaken(foeId: number, exceptId: number): boolean {
    const c = this.claims.get(foeId);
    return c !== undefined && c !== exceptId;
  }

  /** GANG_MAX friends are already striking this foe: no room for one more. */
  private foeFull(foeId: number, exceptId: number): boolean {
    const on = this.strikers.get(foeId);
    if (!on) return false;
    return on.length - (on.includes(exceptId) ? 1 : 0) >= GANG_MAX;
  }

  private addStriker(foeId: number | null, sid: number): void {
    if (foeId == null) return;
    const on = this.strikers.get(foeId);
    if (!on) this.strikers.set(foeId, [sid]);
    else if (!on.includes(sid)) on.push(sid);
  }

  private addClaim(foeId: number | null, sid: number): void {
    if (foeId == null) return;
    const c = this.claims.get(foeId);
    if (c === undefined) this.claims.set(foeId, sid);
    else if (c !== sid) this.claims.set(foeId, -1);
  }

  private rebuildClaims(): void {
    this.claims.clear();
    this.strikers.clear();
    for (const s of this.soldiers) {
      if (s.state === "strike" || s.state === "defend") this.addClaim(s.aimId, s.id);
      if (s.state === "strike") this.addStriker(s.aimId, s.id);
      if (s.state === "defend") this.addClaim(s.lockId, s.id);
    }
  }

  private canClash(s: Soldier): boolean {
    if (insideMine(s)) return false;
    if (s.wallId == null) return true;
    return s.state !== "return" && s.state !== "eject";
  }

  private wallPosted(s: Soldier): boolean {
    if (s.wallId == null) return true;
    if (s.state === "idle" || s.state === "defend") return true;
    // Almost back on its spot: it may fight now instead of finishing the walk.
    return s.state === "return" && dist(s, { x: s.restX, y: s.restY }) < SOLDIER_GAP * 1.5;
  }

  /** Wall slots avoid base art only — not the whole dashed garrison ring. */
  private hitsFootprint(p: Point): boolean {
    for (const t of this.territories) {
      if (onBaseFootprint(p, t, WALL_BASE_PAD)) return true;
    }
    return false;
  }

  private invalidateFlows(): void {
    for (const [destId, field] of this.flowCache) this.staleFlow.set(destId, field);
    this.flowCache.clear();
  }

  /**
   * One integration field per destination, shared by every soldier heading
   * there. Rebuilds are capped per tick so a multi-capture moment reuses the
   * previous field for a frame instead of spiking.
   */
  private flowToBase(destId: number): FlowField {
    const cached = this.flowCache.get(destId);
    if (cached) return cached;
    if (this.flowBudget <= 0) {
      const stale = this.staleFlow.get(destId);
      if (stale) return stale;
      // Cached as stale so the next soldier this tick reuses it rather than
      // rebuilding; a real field replaces it once the budget refreshes.
      const direct = buildDirectFlowField(this.territories[destId], destId);
      this.staleFlow.set(destId, direct);
      return direct;
    }
    const field = buildBaseFlowField(this.territories, destId);
    this.flowBudget -= 1;
    this.flowCache.set(destId, field);
    this.staleFlow.delete(destId);
    return field;
  }

  private refreshGrid(): void {
    this.grid.rebuild(this.soldiers);
    this.gridCount = this.soldiers.length;
  }

  /** Rebuilds only when the roster changed; position drift within a tick is fine. */
  private ensureGrid(): SoldierGrid {
    if (this.gridCount !== this.soldiers.length) this.refreshGrid();
    return this.grid;
  }

  private refreshClearR(): void {
    for (const t of this.territories) this.clearRCache[t.id] = baseFootprintClearR(t);
  }

  pathfindingLines(): { owner: Faction; points: Point[] }[] {
    if (!this.showPathfinding) return [];
    const lines: { owner: Faction; points: Point[] }[] = [];
    const stride = FLOW_CELL * 0.75;
    for (const s of this.soldiers) {
      let destId: number | null = null;
      if (s.state === "march") destId = s.toId;
      else if (s.state === "return") destId = s.homeId;
      if (destId == null) continue;
      const dest = this.territories[destId];
      if (!dest) continue;
      const aim = baseApproachPoint(s, dest);
      const field = this.flowToBase(destId);
      const points: Point[] = [{ x: s.x, y: s.y }];
      const seen = new Set<string>();
      let cursor = { x: s.x, y: s.y };
      for (let i = 0; i < 120; i++) {
        const remaining = dist(cursor, aim);
        if (remaining <= stride) {
          points.push({ x: aim.x, y: aim.y });
          break;
        }
        const key = `${Math.round(cursor.x / 3)},${Math.round(cursor.y / 3)}`;
        if (seen.has(key)) break;
        seen.add(key);
        const dir = sampleFlow(field, cursor.x, cursor.y, aim, dest);
        const d = Math.hypot(dir.x, dir.y);
        if (d < 0.001) break;
        cursor = {
          x: cursor.x + (dir.x / d) * stride,
          y: cursor.y + (dir.y / d) * stride,
        };
        points.push(cursor);
      }
      if (points.length > 1) lines.push({ owner: s.owner, points });
    }
    return lines;
  }

  /** Body-overlap test for garrison slot picking. */
  private soldierOccupies(p: Point, skipId: number): boolean {
    const lim = SOLDIER_BODY_GAP - 0.05;
    const lim2 = lim * lim;
    const grid = this.ensureGrid();
    const n = grid.queryInto(p.x, p.y, lim, this.nearScan);
    for (let i = 0; i < n; i++) {
      const other = this.soldiers[this.nearScan[i]];
      if (!other || other.id === skipId) continue;
      const dx = other.x - p.x;
      const dy = other.y - p.y;
      if (dx * dx + dy * dy < lim2) return true;
    }
    return false;
  }

  private baseClearR(t: Territory, destId: number | null): number {
    if (destId === t.id) return baseStrikeRange(t) + SOLDIER_BASE_PAD;
    const cached = this.clearRCache[t.id];
    return cached === undefined ? baseFootprintClearR(t) : cached;
  }

  /** Marching back to its own fort — Fall back / recall, not a friendly reinforcement. */
  private retreating(s: Soldier): boolean {
    return s.state === "march" && s.toId !== null && s.toId === s.homeId;
  }

  /** Nearest base whose keep-out disk crosses the straight run to target. */
  private blockingBase(s: Soldier, target: Point, destId: number | null): Territory | null {
    let best: Territory | null = null;
    let bestD = Infinity;
    for (const t of this.territories) {
      if (destId === t.id) continue;
      const extra =
        this.retreating(s) && t.owner !== s.owner ? RETREAT_BASE_PAD : 0;
      if (distToSeg(t.center, s, target) > this.baseClearR(t, destId) + extra) continue;
      const d = dist(s, t.center);
      if (d >= bestD) continue;
      bestD = d;
      best = t;
    }
    return best;
  }

  /** Enemy on the retreat lane between the soldier and its goal. */
  private blockingFoe(s: Soldier, target: Point): Soldier | null {
    if (!this.retreating(s)) return null;
    const clear = FIGHT_RADIUS * 2.4;
    let best: Soldier | null = null;
    let bestD = Infinity;
    const tx = target.x - s.x;
    const ty = target.y - s.y;
    const len2 = tx * tx + ty * ty;
    if (len2 < 64) return null;
    for (const o of this.soldiers) {
      if (o.id === s.id || o.owner === s.owner) continue;
      if (!isFaction(o.owner)) continue;
      if (o.state === "eject") continue;
      if (distToSeg({ x: o.x, y: o.y }, s, target) > clear) continue;
      const t = ((o.x - s.x) * tx + (o.y - s.y) * ty) / len2;
      if (t < 0.04 || t > 0.96) continue;
      const d = dist(s, o);
      if (d >= bestD) continue;
      bestD = d;
      best = o;
    }
    return best;
  }

  /**
   * Tangent waypoint that skirts an obstacle. Turn side is latched per blocker so
   * the soldier cannot alternate between straight and arc each frame.
   */
  private avoidObstacle(
    s: Soldier,
    cx: number,
    cy: number,
    r: number,
    latchId: number,
    target: Point,
    step: number,
  ): Point {
    const rx = s.x - cx;
    const ry = s.y - cy;
    if (s.avoidId !== latchId) {
      s.avoidId = latchId;
      const cross = rx * (target.y - s.y) - ry * (target.x - s.x);
      s.avoidSide = cross >= 0 ? 1 : -1;
    }
    const sweep = Math.min(Math.PI / 3, (step / r) * 2.5);
    const ang = Math.atan2(ry, rx) + s.avoidSide * sweep;
    this.navPt.x = cx + Math.cos(ang) * r;
    this.navPt.y = cy + Math.sin(ang) * r;
    return this.navPt;
  }

  /** Straight run when the lane is open, else a side-locked arc past a foe or base. */
  private navTarget(s: Soldier, target: Point, destId: number | null, step: number): Point {
    const foe = this.blockingFoe(s, target);
    if (foe) {
      const r = FIGHT_RADIUS * 2.8 + 6;
      return this.avoidObstacle(s, foe.x, foe.y, r, AVOID_FOE_LATCH + foe.id, target, step);
    }
    const blocker = this.blockingBase(s, target, destId);
    if (!blocker) {
      s.avoidId = null;
      return target;
    }
    const extra =
      this.retreating(s) && blocker.owner !== s.owner ? RETREAT_BASE_PAD : 0;
    const r = this.baseClearR(blocker, destId) + extra + 3;
    return this.avoidObstacle(s, blocker.center.x, blocker.center.y, r, blocker.id, target, step);
  }

  /** Sums the crowd push from bodies inside the separation ring into sepX/sepY. */
  private crowdPush(s: Soldier): void {
    this.sepX = 0;
    this.sepY = 0;
    const gap = SOLDIER_BODY_GAP;
    const gap2 = gap * gap;
    const grid = this.ensureGrid();
    const n = grid.queryInto(s.x, s.y, gap, this.nearSep);
    for (let i = 0; i < n; i++) {
      const o = this.soldiers[this.nearSep[i]];
      if (!o || o.id === s.id || o.state === "eject") continue;
      if (this.ghostsThrough(s, o)) continue;
      const dx = s.x - o.x;
      const dy = s.y - o.y;
      const d2 = dx * dx + dy * dy;
      if (d2 >= gap2) continue;
      if (d2 < 1e-6) {
        // Perfectly stacked; fan out by id so the pair cannot deadlock.
        const ang = (s.id % 32) * (Math.PI / 16);
        this.sepX += Math.cos(ang);
        this.sepY += Math.sin(ang);
        continue;
      }
      const d = Math.sqrt(d2);
      const w = (gap - d) / gap;
      this.sepX += (dx / d) * w;
      this.sepY += (dy / d) * w;
    }
  }

  /** Route direction blended with crowd push, then clamped out of base footprints. */
  private steerAlong(
    s: Soldier,
    dirX: number,
    dirY: number,
    step: number,
    destId: number | null,
    /** Final step onto a spot: slide straight there, keep facing (no orbiting). */
    close = false,
  ): void {
    let dx = dirX;
    let dy = dirY;
    const d = Math.hypot(dx, dy);
    if (d > 0.0001) {
      dx /= d;
      dy /= d;
    } else {
      dx = s.faceX;
      dy = s.faceY;
    }
    // Facing follows the route alone; the crowd term below only moves the body.
    const toWall = s.state === "return" && s.wallId != null;
    const walking = (s.state === "march" || s.state === "return" || s.state === "defend") && !close && !toWall;
    if (close) {
      // no turn: a target this near flips direction every shove
    } else if (toWall) {
      // Heading to a wall spot: walk straight at it and keep one facing. Only
      // re-aim when the spot is clearly off to the side (> ~45deg); crowd shoves
      // never turn the body, so nothing spins on the way to the wall.
      if (s.faceX * dx + s.faceY * dy < 0.7) this.turnFace(s, dx, dy, MARCH_TURN_RATE);
    } else if (walking) {
      // Turn at a visible rate and walk along the current facing, so a new order
      // reads as a quick curving turn instead of an instant pivot. Speed drops
      // while the body is still facing away from where it wants to go.
      this.turnFace(s, dx, dy, MARCH_TURN_RATE);
      const align = s.faceX * dx + s.faceY * dy;
      const pace = Math.max(0.2, 0.2 + 0.8 * Math.max(0, align));
      step *= pace;
      dx = s.faceX;
      dy = s.faceY;
    } else {
      this.turnFace(s, dx, dy);
    }
    this.crowdPush(s);
    dx += this.sepX * SEPARATION_W;
    dy += this.sepY * SEPARATION_W;
    const m = Math.hypot(dx, dy);
    if (m < 0.0001) return;
    const out = this.pushOffBasesXY(s.x + (dx / m) * step, s.y + (dy / m) * step, destId, s.homeId);
    s.x = out.x;
    s.y = out.y;
  }

  private aimAt(s: Soldier, dest: Territory): Point {
    const dx = s.x - dest.center.x;
    const dy = s.y - dest.center.y;
    const d = Math.hypot(dx, dy) || 1;
    const reach = baseStrikeRange(dest);
    this.targetPt.x = dest.center.x + (dx / d) * reach;
    this.targetPt.y = dest.center.y + (dy / d) * reach;
    return this.targetPt;
  }

  private stepFlow(s: Soldier, field: FlowField, dest: Territory, step: number, destId: number): void {
    const aim = this.aimAt(s, dest);
    const nav = this.navTarget(s, aim, destId, step);
    let dirX = nav.x - s.x;
    let dirY = nav.y - s.y;
    if (this.blocksSoldierAt(nav, destId, s.homeId)) {
      // Clustered footprints leave no usable tangent; the field routes globally.
      const flow = sampleFlow(field, s.x, s.y, aim, dest);
      dirX = flow.x;
      dirY = flow.y;
    }
    this.steerAlong(s, dirX, dirY, step, destId);
  }

  private stepToward(s: Soldier, tx: number, ty: number, step: number, destId: number | null): void {
    this.targetPt.x = tx;
    this.targetPt.y = ty;
    const nav = this.navTarget(s, this.targetPt, destId, step);
    const close = Math.hypot(tx - s.x, ty - s.y) < SOLDIER_GAP * 1.5;
    this.steerAlong(s, nav.x - s.x, nav.y - s.y, step, destId, close);
  }

  /**
   * Squared-radius reject against the footprint bound, so the polygon test only
   * runs for the one or two bases actually near the point.
   */
  private farFromBase(x: number, y: number, t: Territory): boolean {
    const dx = x - t.center.x;
    const dy = y - t.center.y;
    const cached = this.clearRCache[t.id];
    const r = cached === undefined ? baseFootprintClearR(t) : cached;
    return dx * dx + dy * dy > r * r;
  }

  private blocksSoldierAt(p: Point, destId: number | null, homeId: number | null = null): boolean {
    for (const t of this.territories) {
      if (this.farFromBase(p.x, p.y, t)) continue;
      if (destId === t.id && canApproachDestBase(p, t)) continue;
      if (onBaseFootprint(p, t)) return true;
    }
    return false;
  }

  private pushOffBasesXY(
    x: number,
    y: number,
    destId: number | null,
    homeId: number | null,
  ): Point {
    const out = this.pushPt;
    out.x = x;
    out.y = y;
    for (const t of this.territories) {
      if (this.farFromBase(out.x, out.y, t)) continue;
      if (destId === t.id && canApproachDestBase(out, t)) continue;
      if (!onBaseFootprint(out, t)) continue;
      const dx = out.x - t.center.x;
      const dy = out.y - t.center.y;
      const d = Math.hypot(dx, dy) || 1;
      const pushR = this.baseClearR(t, destId);
      out.x = t.center.x + (dx / d) * pushR;
      out.y = t.center.y + (dy / d) * pushR;
    }
    return out;
  }

  private pushOffBases(p: Point, destId: number | null, homeId: number | null = null): Point {
    const out = this.pushOffBasesXY(p.x, p.y, destId, homeId);
    return { x: out.x, y: out.y };
  }

  private nearestSlot(spots: Point[], used: Set<number>, p: Point): number {
    let best = -1;
    let bestD = 9999;
    for (let i = 0; i < spots.length; i++) {
      if (used.has(i)) continue;
      const d = dist(p, spots[i]);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  private guideWall(wall: Wall): void {
    const crew = this.wallCrew(wall);
    if (crew.length === 0) return;
    if (wall.spots.length === 0) {
      wall.spots = wallSpots(wall.path, crew.length, wall.from, SOLDIER_GAP, (p) => this.hitsFootprint(p));
    }
    const used = new Set<number>();
    for (const s of crew) {
      if (s.state !== "idle" && s.state !== "defend") continue;
      const i = this.nearestSlot(wall.spots, used, { x: s.restX, y: s.restY });
      if (i >= 0) used.add(i);
    }
    // Fill front to back: the walkers closest to the line take the front-most
    // free spots (nearest one along the line), later ones the rows behind. They
    // used to take the nearest spot, so crews from the base posted the back
    // rows first and the rest had to push through them (stuck, vibrating).
    const line = wall.path;
    const toLine = (p: Point): number => {
      if (line.length < 2) return dist(p, line[0] ?? p);
      let d = Infinity;
      for (let i = 1; i < line.length; i++) d = Math.min(d, distToSeg(p, line[i - 1], line[i]));
      return d;
    };
    const rank = wall.spots.map((p) => Math.round(toLine(p) / SOLDIER_GAP));
    // Almost there: keep that spot (re-handing it made bodies swap and jitter).
    const keeps = new Set<number>();
    for (const s of crew) {
      if (s.state !== "return" || dist(s, { x: s.restX, y: s.restY }) > SOLDIER_GAP * 2) continue;
      const i = this.nearestSlot(wall.spots, used, { x: s.restX, y: s.restY });
      // Only a spot that still exists on this wall (it may have moved).
      if (i >= 0 && dist(wall.spots[i], { x: s.restX, y: s.restY }) < SOLDIER_GAP * 0.5) {
        used.add(i);
        keeps.add(s.id);
      }
    }
    const incoming = crew
      .filter((s) => s.state === "return" && !keeps.has(s.id))
      .sort((a, b) => toLine(a) - toLine(b));
    for (const s of incoming) {
      let best = -1;
      let bestRank = Infinity;
      let bestD = Infinity;
      for (let i = 0; i < wall.spots.length; i++) {
        if (used.has(i)) continue;
        const d = dist(s, wall.spots[i]);
        if (rank[i] < bestRank || (rank[i] === bestRank && d < bestD)) {
          bestRank = rank[i];
          bestD = d;
          best = i;
        }
      }
      if (best < 0) continue;
      used.add(best);
      s.restX = wall.spots[best].x;
      s.restY = wall.spots[best].y;
    }
  }

  private guideWalls(): void {
    for (const wall of this.walls) this.guideWall(wall);
  }

  private packWall(wall: Wall): void {
    const crew = this.wallCrew(wall);
    if (crew.length === 0) return;
    wall.spots = wallSpots(wall.path, crew.length, wall.from, SOLDIER_GAP, (p) => this.hitsFootprint(p));
    const used = new Set<number>();
    for (const s of crew) {
      const i = this.nearestSlot(wall.spots, used, { x: s.x, y: s.y });
      if (i < 0) continue;
      used.add(i);
      s.restX = wall.spots[i].x;
      s.restY = wall.spots[i].y;
    }
  }

  /**
   * Drop unmanned lines. A wall with nobody assigned, or nobody actually holding
   * it, is treated like cancel: crew recall, replenish off, line removed.
   */
  private pruneWalls(): void {
    const drop: number[] = [];
    for (const wall of this.walls) {
      const assigned = this.soldiers.some((s) => s.wallId === wall.id);
      const manned = this.wallCrew(wall).length > 0;
      if (assigned && manned) continue;
      drop.push(wall.id);
    }
    for (const id of drop) this.removeWall(id, true);
    if (drop.length > 0) this.syncTroops();
    this.guideWalls();
  }

  /** A wall of `owner` within reach of a map point (for right-click menus). */
  // ---------------------------------------------------------------- gold

  goldOf(owner: Faction): number {
    return this.gold[owner] ?? 0;
  }

  /** A mine counts once this side has ever seen its rock or door. */
  depotFound(d: Depot, owner: Faction): boolean {
    const door = doorPoint(d);
    return this.fog.explored(owner, d.x, d.y) || this.fog.explored(owner, door.x, door.y);
  }

  /** Mine under a tap (rock or door), discovered by the side you command. */
  depotAt(p: Point): Depot | null {
    const side = this.commandFaction() ?? "player";
    let best: Depot | null = null;
    let bestD = Infinity;
    for (const d of this.depots) {
      if (playerFogShown() && !this.depotFound(d, side)) continue;
      const door = doorPoint(d);
      const dd = Math.min(dist(p, d), dist(p, door) + 4);
      if (dd > MINE_ROCK_R + 10 || dd >= bestD) continue;
      bestD = dd;
      best = d;
    }
    return best;
  }

  /**
   * Your bases that are selected right now (the miners' sources). With only
   * one base there is nothing to choose, so it counts as selected.
   */
  private selectedOwnBases(): number[] {
    const out: number[] = [];
    for (const id of this.selected) {
      const t = this.territories[id];
      if (t && this.ownsCommand(t.owner)) out.push(id);
    }
    if (out.length === 0) {
      const own = this.territories.filter((t) => this.ownsCommand(t.owner));
      if (own.length === 1) out.push(own[0].id);
    }
    return out;
  }

  /** Tap on a mine: with bases selected, open the miner counter above it. */
  openDepot(depotId: number): boolean {
    const d = this.depots[depotId];
    if (!d) return false;
    if (d.gold <= 0) {
      this.notice = "This mine is empty.";
      this.depotUi = null;
      return false;
    }
    const bases = this.selectedOwnBases();
    if (bases.length === 0) {
      this.notice = "Select your bases first, then tap the mine.";
      this.depotUi = null;
      return false;
    }
    this.depotUi = { depotId, baseIds: bases };
    return true;
  }

  closeDepotUi(): void {
    this.depotUi = null;
  }

  /** Miners the open counter shows: what its bases keep on that mine. */
  depotUiCount(): number {
    const ui = this.depotUi;
    if (!ui) return 0;
    let n = 0;
    for (const r of this.routes) {
      if (r.closing || r.depotId !== ui.depotId || !ui.baseIds.includes(r.baseId)) continue;
      n += r.want;
    }
    return n;
  }

  private minersOf(routeId: number): Soldier[] {
    return this.soldiers.filter((s) => s.mine?.routeId === routeId);
  }

  /** Spearmen at a base not already promised to one of its routes. */
  private spareMiners(baseId: number): number {
    const free = this.freeGarrison(baseId).filter((s) => s.kind === "troop" && s.state === "idle").length;
    let owed = 0;
    for (const r of this.routes) {
      if (r.baseId !== baseId || r.closing) continue;
      owed += Math.max(0, r.want - this.minersOf(r.id).length);
    }
    return free - owed;
  }

  private buildRoute(base: Territory, depot: Depot): Point[] {
    const goal = approachPoint(depot);
    const owner = base.owner as Faction;
    const path = planRoute(base.center, goal, routeBlockers(this.territories, this.depots, owner, base.id, depot.id));
    // Last leg: straight in through the door.
    path.push(doorPoint(depot));
    // Start at the edge of the base ring, not the fort.
    const next = path[1] ?? goal;
    const d = dist(base.center, next) || 1;
    const r = Math.min(base.perimeterR * 0.8, d * 0.5);
    path[0] = {
      x: base.center.x + ((next.x - base.center.x) / d) * r,
      y: base.center.y + ((next.y - base.center.y) / d) * r,
    };
    return path;
  }

  /**
   * +1 / -1 on the open counter. Adds go to the selected base with the most
   * spare spearmen (its route is planned on first use); removals come off the
   * biggest route. A route at 0 closes: carriers finish, the rest walk home.
   */
  adjustMiners(delta: number): boolean {
    const ui = this.depotUi;
    if (!ui) return false;
    const depot = this.depots[ui.depotId];
    if (!depot || depot.gold <= 0) return false;
    const bases = ui.baseIds.filter((id) => {
      const t = this.territories[id];
      return !!t && this.ownsCommand(t.owner);
    });
    if (bases.length === 0) return false;
    if (delta > 0) {
      let best = -1;
      let bestSpare = 0;
      for (const id of bases) {
        const spare = this.spareMiners(id);
        if (spare > bestSpare) {
          bestSpare = spare;
          best = id;
        }
      }
      if (best < 0) {
        this.notice = "No free spearmen at the selected bases.";
        return false;
      }
      const base = this.territories[best];
      let route = this.routes.find((r) => r.baseId === best && r.depotId === depot.id);
      if (!route) {
        route = {
          id: this.nextRouteId++,
          owner: base.owner as Faction,
          baseId: best,
          depotId: depot.id,
          path: this.buildRoute(base, depot),
          want: 0,
        };
        this.routes.push(route);
      }
      if (route.closing) {
        route.closing = false;
        route.want = 0;
      }
      route.want += 1;
      return true;
    }
    let pick: GoldRoute | null = null;
    for (const r of this.routes) {
      if (r.closing || r.depotId !== depot.id || !bases.includes(r.baseId)) continue;
      if (!pick || r.want > pick.want) pick = r;
    }
    if (!pick || pick.want <= 0) return false;
    pick.want -= 1;
    if (pick.want <= 0) pick.closing = true;
    return true;
  }

  /** Your route under a point (for right-click), skipping closed ones. */
  routeAt(p: Point, owner: Faction, reach = 12): GoldRoute | null {
    let best: GoldRoute | null = null;
    let bestD = reach;
    for (const r of this.routes) {
      if (r.owner !== owner || r.closing) continue;
      const hit = nearestOnPath(r.path, p);
      if (hit.d < bestD) {
        bestD = hit.d;
        best = r;
      }
    }
    return best;
  }

  cancelRoute(routeId: number): boolean {
    const r = this.routes.find((x) => x.id === routeId);
    if (!r) return false;
    r.want = 0;
    r.closing = true;
    if (this.editRouteId === routeId) this.editRouteId = null;
    return true;
  }

  /** Start dragging a route's points. Long legs get extra handles. */
  beginRouteEdit(routeId: number): boolean {
    const r = this.routes.find((x) => x.id === routeId);
    if (!r || r.closing) return false;
    r.path = subdivide(r.path);
    for (const s of this.minersOf(r.id)) this.reLeg(s, r);
    this.editRouteId = routeId;
    return true;
  }

  /** Move one inner point of the route being edited (ends stay on base and mine). */
  moveRoutePoint(index: number, p: Point): boolean {
    const r = this.routes.find((x) => x.id === this.editRouteId);
    if (!r || index <= 0 || index >= r.path.length - 2) return false;
    r.path[index] = {
      x: Math.max(8, Math.min(WORLD_W - 8, p.x)),
      y: Math.max(8, Math.min(WORLD_H - 8, p.y)),
    };
    return true;
  }

  /** Index of the edited route's draggable point near p, or -1. */
  routeHandleAt(p: Point, reach: number): number {
    const r = this.routes.find((x) => x.id === this.editRouteId);
    if (!r) return -1;
    let best = -1;
    let bestD = reach;
    for (let i = 1; i < r.path.length - 2; i++) {
      const d = dist(p, r.path[i]);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  endRouteEdit(): void {
    this.editRouteId = null;
  }

  /** Point a miner at the right next route point for its direction (with a detour if needed). */
  private reLeg(s: Soldier, r: GoldRoute): void {
    const job = s.mine;
    if (!job) return;
    const hit = nearestOnPath(r.path, s);
    job.leg = job.phase === "back" ? hit.leg - 1 : hit.leg;
    job.leg = Math.max(0, Math.min(r.path.length - 1, job.leg));
    // Wandered off the line (a fight, a pickup): find a way back to it.
    if (hit.d > SOLDIER_GAP * 2) this.leadTo(s, r, hit.at);
    else job.lead = null;
  }

  private dropGold(s: Soldier): void {
    const job = s.mine;
    if (!job || job.carry <= 0) return;
    const near = this.drops.find((d) => d.owner === s.owner && dist(d, s) < 8);
    if (near) near.amount += job.carry;
    else {
      this.drops.push({
        id: this.nextDropId++,
        owner: s.owner,
        x: s.x,
        y: s.y,
        amount: job.carry,
        routeId: job.routeId,
        claimId: null,
      });
    }
    job.carry = 0;
  }

  /** Off the route and back to normal duty: walk home (gold in hand is dropped). */
  private releaseMiner(s: Soldier): void {
    if (s.mine && s.mine.carry > 0) this.dropGold(s);
    for (const d of this.drops) if (d.claimId === s.id) d.claimId = null;
    s.mine = null;
    s.lockId = null;
    s.aimId = null;
    const home = this.territories[s.homeId];
    if (home && home.owner === s.owner) {
      this.launchMarch(s, home.id);
    } else {
      s.state = "idle";
      this.sendHome(s);
    }
  }

  /**
   * Path from where a miner stands to a point on its route that goes around
   * its own fort, other forts, enemy rings and mines. Straight walks used to
   * shove into the fort when the unit stood on the far side of its base.
   */
  private leadTo(s: Soldier, r: GoldRoute, target: Point): void {
    const job = s.mine;
    if (!job) return;
    job.lead = null;
    if (dist(s, target) <= SOLDIER_GAP * 1.2) return;
    const home = this.territories[r.baseId];
    const blockers = routeBlockers(this.territories, this.depots, r.owner, r.baseId, r.depotId);
    // Own fort: garrison units stand right against it, so keep this circle a
    // little inside the art, or the planner would count them as already in it.
    if (home) blockers.push({ x: home.center.x, y: home.center.y, r: Math.max(8, baseObstacleR(home) * 0.8 - 4) });
    const lead = planRoute({ x: s.x, y: s.y }, target, blockers, 4).slice(1);
    // Only worth keeping when it actually bends; the last point is the target itself.
    job.lead = lead.length > 1 ? lead.slice(0, -1) : null;
  }

  /** Walk the detour first. True while there is still detour left. */
  private followLead(s: Soldier, step: number): boolean {
    const lead = s.mine?.lead;
    if (!lead || lead.length === 0) return false;
    const next = lead[0];
    if (dist(s, next) <= SOLDIER_GAP * 0.8) {
      lead.shift();
      if (lead.length === 0 && s.mine) s.mine.lead = null;
      return true;
    }
    this.stepToward(s, next.x, next.y, step, null);
    return true;
  }

  private draftMiner(r: GoldRoute): boolean {
    const start = r.path[0];
    let pick: Soldier | null = null;
    let bestD = Infinity;
    for (const s of this.freeGarrison(r.baseId)) {
      if (s.kind !== "troop" || s.state !== "idle") continue;
      const d = dist(s, start);
      if (d < bestD) {
        bestD = d;
        pick = s;
      }
    }
    if (!pick) return false;
    pick.mine = { routeId: r.id, phase: "out", leg: 0, carry: 0, t: 0, dropId: null, foeId: null };
    pick.state = "mine";
    this.leadTo(pick, r, start);
    pick.toId = null;
    pick.marchPt = null;
    pick.lockId = null;
    pick.aimId = null;
    this.picked.delete(pick.id);
    this.grab.delete(pick.id);
    return true;
  }

  /** Once a tick: keep each route at its size, close dead routes, tidy drops. */
  private stepGold(): void {
    if (this.routes.length === 0 && this.drops.length === 0) {
      if (this.depotUi) this.validateDepotUi();
      return;
    }
    const crews = new Map<number, Soldier[]>();
    for (const s of this.soldiers) {
      if (!s.mine) continue;
      const list = crews.get(s.mine.routeId);
      if (list) list.push(s);
      else crews.set(s.mine.routeId, [s]);
    }
    for (const r of this.routes) {
      const base = this.territories[r.baseId];
      const depot = this.depots[r.depotId];
      if (!base || base.owner !== r.owner || !depot || depot.gold <= 0) {
        r.want = 0;
        r.closing = true;
      }
      const crew = crews.get(r.id) ?? [];
      if (!r.closing && crew.length < r.want && this.clock >= (r.recruitAt ?? 0)) {
        r.recruitAt = this.clock + (this.draftMiner(r) ? 0.25 : 1);
      }
      if (crew.length > r.want) {
        // Let go of the extra hands that are not carrying anything.
        let extra = crew.length - r.want;
        for (const s of crew) {
          if (extra <= 0) break;
          if (!s.mine || s.mine.carry > 0 || s.state !== "mine") continue;
          this.releaseMiner(s);
          extra -= 1;
        }
      }
    }
    this.routes = this.routes.filter((r) => !r.closing || this.soldiers.some((s) => s.mine?.routeId === r.id));
    for (const d of this.drops) {
      if (d.claimId == null) continue;
      const s = this.soldiers.find((x) => x.id === d.claimId);
      if (!s || !s.mine || s.mine.phase !== "fetch" || s.mine.dropId !== d.id) d.claimId = null;
    }
    this.drops = this.drops.filter((d) => d.amount > 0);
    if (this.editRouteId != null && !this.routes.some((r) => r.id === this.editRouteId && !r.closing)) {
      this.editRouteId = null;
    }
    if (this.depotUi) this.validateDepotUi();
  }

  private validateDepotUi(): void {
    const ui = this.depotUi;
    if (!ui) return;
    const depot = this.depots[ui.depotId];
    ui.baseIds = ui.baseIds.filter((id) => {
      const t = this.territories[id];
      return !!t && this.ownsCommand(t.owner);
    });
    if (!depot || depot.gold <= 0 || ui.baseIds.length === 0) this.depotUi = null;
  }

  /** Closest visible foe within reach of a miner. */
  private minerThreat(s: Soldier, reach: number): Soldier | null {
    const grid = this.ensureGrid();
    const n = grid.queryInto(s.x, s.y, reach, this.nearScan);
    let best: Soldier | null = null;
    let bestD2 = reach * reach;
    for (let i = 0; i < n; i++) {
      const o = this.soldiers[this.nearScan[i]];
      if (!o || o.owner === s.owner || o.state === "eject" || insideMine(o)) continue;
      if (!this.fog.explored(s.owner, o.x, o.y)) continue;
      const d2 = (o.x - s.x) ** 2 + (o.y - s.y) ** 2;
      if (d2 >= bestD2) continue;
      bestD2 = d2;
      best = o;
    }
    return best;
  }

  private nearestDrop(s: Soldier): GoldDrop | null {
    let best: GoldDrop | null = null;
    let bestD = MINER_FETCH_R;
    for (const d of this.drops) {
      if (d.owner !== s.owner || d.claimId != null) continue;
      const dd = dist(d, s);
      if (dd < bestD) {
        bestD = dd;
        best = d;
      }
    }
    return best;
  }

  /**
   * One miner: out along the route, dig at the door, carry a load back, repeat.
   * Foes near: a carrier falls back toward home; if caught it drops the gold
   * and fights. Empty hands fight off anyone close. Other miners pick up drops.
   */
  private stepMiner(s: Soldier, dt: number): void {
    const job = s.mine;
    const route = job ? this.routes.find((r) => r.id === job.routeId) : undefined;
    if (!job || !route) {
      if (job) this.releaseMiner(s);
      else s.state = "idle";
      return;
    }
    const depot = this.depots[route.depotId];
    const path = route.path;
    const step = ARMY_SPEED * MINER_SPEED_MUL * dt;

    const foe = job.phase === "dig" ? null : this.minerThreat(s, MINER_THREAT_R);
    if (foe) {
      const d = dist(s, foe);
      if (job.carry > 0) {
        if (d < MINER_CAUGHT_R) {
          this.dropGold(s);
          job.phase = "guard";
          job.foeId = foe.id;
          job.lead = null;
        } else if (job.phase !== "back") {
          job.phase = "back";
          this.reLeg(s, route);
        }
      } else if (job.phase === "guard" || d < MINER_THREAT_R * 0.8) {
        if (job.phase === "fetch") {
          const drop = this.drops.find((x) => x.id === job.dropId);
          if (drop) drop.claimId = null;
          job.dropId = null;
        }
        job.phase = "guard";
        job.foeId = foe.id;
        job.lead = null;
      }
    } else if (job.phase === "guard") {
      job.foeId = null;
      job.phase = job.carry > 0 ? "back" : "out";
      this.reLeg(s, route);
    }

    if (job.phase === "guard") {
      const target = this.soldiers.find((o) => o.id === job.foeId);
      if (!target) {
        job.phase = job.carry > 0 ? "back" : "out";
        this.reLeg(s, route);
        return;
      }
      this.turnFace(s, target.x - s.x, target.y - s.y);
      if (dist(s, target) > FIGHT_RADIUS * 0.8) this.stepToward(s, target.x, target.y, ARMY_SPEED * dt, null);
      return;
    }

    // Empty hands on the way out: dropped gold nearby comes first.
    if (job.carry === 0 && job.phase === "out") {
      const drop = this.nearestDrop(s);
      if (drop) {
        drop.claimId = s.id;
        job.dropId = drop.id;
        job.phase = "fetch";
      }
    }

    if (job.phase === "fetch") {
      const drop = this.drops.find((x) => x.id === job.dropId);
      if (!drop) {
        job.dropId = null;
        job.phase = job.carry > 0 ? "back" : "out";
        this.reLeg(s, route);
        return;
      }
      if (dist(s, drop) <= SOLDIER_GAP * 0.7) {
        job.carry += drop.amount;
        drop.amount = 0;
        job.dropId = null;
        job.phase = "back";
        this.reLeg(s, route);
        return;
      }
      this.stepToward(s, drop.x, drop.y, step, null);
      return;
    }

    if (job.phase === "dig") {
      // Inside the mine, out of sight, standing on the door.
      const door = doorPoint(depot);
      s.x = door.x;
      s.y = door.y;
      job.t -= dt;
      if (job.t > 0) return;
      const take = Math.min(MINE_LOAD, Math.max(0, depot.gold));
      depot.gold -= take;
      job.carry = take;
      if (take <= 0) {
        route.want = 0;
        route.closing = true;
        this.releaseMiner(s);
        return;
      }
      // Out through the door, facing away from the mine, gold in hand.
      job.phase = "back";
      job.leg = path.length - 2;
      const out = path[job.leg];
      this.faceToward(s, out.x, out.y);
      return;
    }

    if (job.phase === "out") {
      if (depot.gold <= 0) {
        this.releaseMiner(s);
        return;
      }
      if (this.followLead(s, step)) return;
      const last = path.length - 1;
      // Outbound lane (one side of the route).
      const goal = lanePoint(path, Math.min(job.leg, last), "out");
      // Walk all the way in through the door before vanishing inside.
      const near = job.leg >= last ? SOLDIER_GAP * 0.45 : SOLDIER_GAP * 0.7;
      if (dist(s, goal) <= near) {
        if (job.leg >= last) {
          job.phase = "dig";
          job.t = MINE_DIG_TIME;
          return;
        }
        job.leg += 1;
        return;
      }
      const aim = this.laneAim(s, path, Math.min(job.leg, last), job.leg - 1, "out", goal);
      this.stepToward(s, aim.x, aim.y, step, job.leg <= 1 ? route.baseId : null);
      return;
    }

    // back
    if (this.followLead(s, step)) return;
    // Homebound lane (the other side).
    const goal = lanePoint(path, Math.max(0, job.leg), "back");
    if (dist(s, goal) <= SOLDIER_GAP * 0.7) {
      if (job.leg <= 0) {
        this.gold[s.owner] = (this.gold[s.owner] ?? 0) + job.carry;
        job.carry = 0;
        if (route.closing || depot.gold <= 0) {
          this.releaseMiner(s);
          return;
        }
        job.phase = "out";
        job.leg = 1;
        return;
      }
      job.leg -= 1;
      return;
    }
    const aimBack = this.laneAim(s, path, Math.max(0, job.leg), job.leg + 1, "back", goal);
    this.stepToward(s, aimBack.x, aimBack.y, step, job.leg <= 1 ? route.baseId : null);
  }

  /**
   * Where to steer to stay on a lane: a point a short way ahead along the lane
   * line from the previous route point to the next, so miners keep to their
   * side for the whole leg instead of cutting straight across to the next point.
   */
  private laneAim(s: Soldier, path: readonly Point[], to: number, from: number, lane: "out" | "back", end: Point): Point {
    if (from < 0 || from >= path.length) return end;
    const a = lanePoint(path, from, lane);
    const dx = end.x - a.x;
    const dy = end.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1) return end;
    const ux = dx / len;
    const uy = dy / len;
    const t = (s.x - a.x) * ux + (s.y - a.y) * uy;
    const ahead = t + SOLDIER_GAP * 2;
    if (ahead >= len) return end;
    const k = Math.max(0, ahead);
    return { x: a.x + ux * k, y: a.y + uy * k };
  }

  /** Closest wall line within `pad` of `p` (path geometry, including depth ranks). */
  wallLineAt(p: Point, owner: Faction, pad = 16): Wall | null {
    let best: Wall | null = null;
    let bestD = pad;
    for (const wall of this.walls) {
      if (wall.owner !== owner) continue;
      const crew = this.wallCrew(wall);
      const ranks = this.wallRanks(wall, Math.max(1, crew.length));
      const sign = behindSign(wall.path, wall.from);
      let d = distToPath(wall.path, p);
      for (let r = 1; r < ranks; r++) {
        d = Math.min(d, distToPath(offsetPath(wall.path, sign * r * SOLDIER_GAP), p));
      }
      if (d > pad) continue;
      if (!best || d < bestD) {
        best = wall;
        bestD = d;
      }
    }
    return best;
  }

  clearWallHover(): void {
    this.hoverWallId = null;
  }

  wallAt(p: Point, owner: Faction): Wall | null {
    let best: Wall | null = null;
    let bestD = SOLDIER_GAP * 1.2;
    for (const wall of this.walls) {
      if (wall.owner !== owner) continue;
      const ranks = this.wallRanks(wall, Math.max(1, this.wallCrew(wall).length));
      if (!this.nearWall(wall, p, bestD, ranks)) continue;
      const crew = this.wallCrew(wall);
      const d = crew.length > 0 ? Math.min(...crew.map((s) => dist(s, p))) : 0;
      if (!best || d < bestD) {
        best = wall;
        bestD = Math.max(d, 1);
      }
    }
    return best;
  }

  /** Turn replenishing on/off for a wall. On: it holds its size from now on. */
  setWallReplenish(wallId: number, on: boolean): boolean {
    const wall = this.walls.find((w) => w.id === wallId);
    if (!wall) return false;
    wall.replenish = on;
    wall.owed = 0;
    const crew = this.wallCrew(wall);
    if (crew.length > 0) wall.kind = crew.some((s) => s.kind === "gunner") && crew.every((s) => s.kind === "gunner") ? "gunner" : "troop";
    return true;
  }

  private replenishAt = 0;

  /**
   * Refill replenishing walls once a second: each death is replaced by the same
   * kind of unit from the nearest own base that has one free. The wall keeps
   * its size and shape (no widening); units moved off it are not replaced.
   */
  private replenishWalls(): void {
    if (this.clock < this.replenishAt) return;
    this.replenishAt = this.clock + 1;
    for (const wall of this.walls) {
      if (!wall.replenish || (wall.owed ?? 0) <= 0) continue;
      const kind = wall.kind ?? "troop";
      const mid = wall.path[Math.floor(wall.path.length / 2)];
      const bases = this.territories
        .filter((t) => t.owner === wall.owner)
        .sort((a, b) => dist(a.center, mid) - dist(b.center, mid));
      for (const base of bases) {
        if ((wall.owed ?? 0) <= 0) break;
        const free = this.garrison(base.id)
          .filter(
            (s) =>
              s.wallId == null &&
              !s.marchPt &&
              s.state !== "eject" &&
              (kind === "gunner" ? s.kind === "gunner" : s.kind !== "gunner"),
          )
          .sort((a, b) => dist(a, mid) - dist(b, mid))
          .slice(0, wall.owed ?? 0);
        if (free.length === 0) continue;
        const n = this.growWall(wall.id, free, base.id);
        wall.owed = Math.max(0, (wall.owed ?? 0) - n);
      }
    }
  }

  private wallPool(): Soldier[] {
    const seen = new Set<number>();
    const pool: Soldier[] = [];
    const add = (s: Soldier | undefined): void => {
      // A unit still walking to a map point can be re-posted to the wall.
      const walking = !!s && s.state === "march" && s.toId == null;
      if (!s || (away(s) && !walking) || !this.ordersUnit(s)) return;
      if (!this.matchesFilter(s, this.sendFilter)) return;
      if (s.wallId != null && !this.picked.has(s.id)) return;
      if (seen.has(s.id)) return;
      seen.add(s.id);
      pool.push(s);
    };
    // An explicit unit pick (box or tap on a wall) is the crew. Do not also
    // drain the home garrison just because pickUnits records that home.
    if (this.picked.size > 0) {
      for (const id of this.picked) add(this.soldiers.find((s) => s.id === id));
      return pool;
    }
    for (const id of this.selected) {
      for (const s of this.sendPool(id, this.sendFilter)) add(s);
    }
    return pool;
  }

  sendSoldierToPoint(id: number, x: number, y: number): boolean {
    const s = this.soldiers.find((x) => x.id === id);
    if (!s) return false;
    return this.launchMarchPoint(s, { x, y });
  }

  private sendSoldier(id: number, toId: number): boolean {
    if (this.winner) return false;
    const s = this.soldiers.find((x) => x.id === id);
    const to = this.territories[toId];
    if (!s || !to || !this.matchesFilter(s)) return false;
    if (!this.ordersUnit(s)) return false;
    if (s.homeId === toId) {
      const home = this.territories[s.homeId];
      const parked =
        !!home &&
        s.wallId == null &&
        !away(s) &&
        (onBaseFootprint(s, home) || dist(s, home.center) <= perimeterRadius(home));
      if (parked) return false;
      this.launchMarch(s, toId);
      return true;
    }
    this.launchMarch(s, toId);
    return true;
  }

  private assignDefense(): void {
    this.assignWallDefense();
    this.rehomeOrphans();
    // Walls filling up: re-hand spots a few times a second (front rows first).
    if (this.tickNo % 10 === 0) this.guideWalls();
    for (const t of this.territories) {
      if (t.owner === "neutral") continue;
      const underAttack = this.baseUnderAttack(t);
      for (const s of this.soldiers) {
        if (s.homeId !== t.id || s.wallId != null || s.kind === "gunner") continue;
        if (s.state === "march" || s.state === "strike" || s.state === "eject" || s.marchPt) continue;
        if (underAttack) s.state = "defend";
        else if (s.state === "defend" || (s.state === "idle" && dist(s, t.center) > perimeterRadius(t))) {
          this.sendHome(s);
        }
      }
    }
  }

  private assignWallDefense(): void {
    for (const wall of this.walls) {
      const crew = this.wallCrew(wall);
      if (crew.length === 0) continue;
      const threats = this.wallThreats(wall);
      if (threats.length > 0) {
        // An enemy close to any part of the wall (front, middle, edge): the
        // whole crew moves on it at once, every rank and both edges. No waves.
        const engaged = new Set<number>(crew.map((s) => s.id));
        this.wallEngaged.set(wall.id, engaged);
        for (const s of crew) {
          if (s.state === "strike") continue;
          if (!this.wallPosted(s) && s.state !== "defend") continue;
          if (!engaged.has(s.id)) continue;
          s.state = "defend";
        }
        continue;
      }
      this.wallEngaged.delete(wall.id);
      const fighting = crew.some((s) => s.state === "defend");
      if (fighting) this.packWall(wall);
      for (const s of crew) {
        if (s.state === "defend") this.sendHome(s);
      }
    }
  }

  private syncTroops(): void {
    for (const t of this.territories) {
      if (t.owner === "neutral") continue;
      t.troops = this.garrison(t.id).filter((s) => s.kind !== "gunner").length;
    }
  }

  private syncPerimeter(dt: number): void {
    for (const t of this.territories) {
      if (t.owner === "neutral") continue;
      let count = 0;
      for (const s of this.soldiers) {
        if (s.homeId !== t.id || away(s) || s.wallId != null) continue;
        count += 1;
      }
      const target = targetPerimeterRadius(t, count);
      const rate = target > t.perimeterR ? PERIMETER_GROW_RATE : PERIMETER_SHRINK_RATE;
      const k = Math.min(1, dt * rate);
      t.perimeterR += (target - t.perimeterR) * k;
    }
  }

  kindCount(owner: Owner, kind: Soldier["kind"]): number {
    let n = 0;
    for (const s of this.soldiers) {
      if (s.owner === owner && s.kind === kind) n += 1;
    }
    return n;
  }

  private checkWinner(): void {
    const playerLand = this.territories.some((t) => t.owner === "player");
    const aiLand = this.territories.some((t) => isBot(t.owner));
    const playerArmy = this.soldiers.some((s) => s.owner === "player");
    const aiArmy = this.soldiers.some((s) => isBot(s.owner));
    if (!aiLand && !aiArmy) this.winner = "player";
    if (!playerLand && !playerArmy) this.winner = "ai";
  }

  totals(): { player: number; bots: number[] } {
    const bots = [0, 0, 0, 0];
    let player = 0;
    for (const s of this.soldiers) {
      if (s.owner === "player") player += 1;
      if (s.owner === "ai1") bots[0] += 1;
      if (s.owner === "ai2") bots[1] += 1;
      if (s.owner === "ai3") bots[2] += 1;
      if (s.owner === "ai4") bots[3] += 1;
    }
    return { player, bots: bots.slice(0, this.bots) };
  }
}
