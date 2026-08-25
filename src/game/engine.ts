import {
  ARMY_SPEED,
  BASE_ART_FACTOR,
  FIGHT_RADIUS,
  POP_CAP,
  POP_LIFE,
  RELAX_ITERS,
  SEPARATION_W,
  TURN_RATE,
  SOLDIER_BODY_GAP,
  SOLDIER_GAP,
  SPEAR_BASE_PAD,
  SPEAR_STRIKE,
  SOLDIER_BASE_PAD,
  START_TROOPS,
  SPAWN_INTERVAL,
  DEFENSE_COST,
  DEFENSE_FIRE,
  DEFENSE_HIT,
  DEFENSE_SHOT_SPEED,
  GUNNER_BARREL,
  GUNNER_ORBIT,
  GUNNER_STEER,
  MIN_BASE_RIM,
  MIN_WALL_LEN,
  NEAR_BASE_DIST,
  PICK_RADIUS_GUNNER,
  PICK_RADIUS_TROOP,
  WALL_BASE_PAD,
  WALL_LEASH,
  WALL_SENSE,
  WORLD_SCALE,
  ringRadius,
  rules,
} from "./config";
import {
  behindSign,
  closePath,
  dist,
  distToSeg,
  isClosedLasso,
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
import { SoldierGrid } from "./grid";
import { mulberry32 } from "./rng";
import {
  isBot,
  type Army,
  type Difficulty,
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
  return ringRadius(t.radius);
}

export function reachedBase(x: number, y: number, dest: Territory): boolean {
  if (dist({ x, y }, dest.center) <= dest.radius) return true;
  return pointInPoly(x, y, dest.poly);
}

export function baseStrikeRange(dest: Territory): number {
  return dest.radius + SPEAR_BASE_PAD;
}

export function atBaseStrike(x: number, y: number, dest: Territory): boolean {
  return dist({ x, y }, dest.center) <= baseStrikeRange(dest);
}

export function onBaseFootprint(p: Point, t: Territory, pad = SOLDIER_BASE_PAD): boolean {
  if (pointInPoly(p.x, p.y, t.poly)) return true;
  return nearPoly(p, t.poly, pad);
}

export function baseFootprintClearR(t: Territory, pad = SOLDIER_BASE_PAD): number {
  let ext = t.radius;
  for (const p of t.poly) ext = Math.max(ext, dist(p, t.center));
  return ext + pad + 2;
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
  return s.state === "march" || s.state === "strike";
}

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

/** Spiral search for a garrison slot that clears bodies and the base art. */
export function findClearRest(base: Territory, taken: Point[], hint: Point): Point {
  const inner = soldierRestInnerR(base);
  const maxR = ringRadius(base.radius) + SOLDIER_GAP;
  const minSep = restMinSep();
  const hintAng = Math.atan2(hint.y - base.center.y, hint.x - base.center.x);
  for (let ring = 0; ring < 28; ring++) {
    const r = inner + ring * (minSep * 0.55);
    if (r > maxR) break;
    for (let i = 0; i < 18; i++) {
      const a = hintAng + (i / 18) * Math.PI * 2;
      const p = { x: base.center.x + Math.cos(a) * r, y: base.center.y + Math.sin(a) * r };
      if (onBaseFootprint(p, base)) continue;
      let ok = true;
      for (const t of taken) {
        if (dist(p, t) < minSep) {
          ok = false;
          break;
        }
      }
      if (ok) return p;
    }
  }
  const dx = hint.x - base.center.x;
  const dy = hint.y - base.center.y;
  const d = Math.hypot(dx, dy) || 1;
  return { x: base.center.x + (dx / d) * maxR, y: base.center.y + (dy / d) * maxR };
}

function scatterRest(base: Territory, taken: Point[], rng: () => number): Point {
  const inner = soldierRestInnerR(base);
  const area = (taken.length + 1) * SOLDIER_GAP * SOLDIER_GAP;
  const inner2 = inner * inner;
  let best = { x: base.center.x + inner, y: base.center.y };
  let bestD = -1;
  const minSep = restMinSep();
  for (let grow = 0; grow < 8; grow++) {
    const outer = Math.max(inner + 12 * WORLD_SCALE, Math.sqrt(inner2 + area / Math.PI)) + grow * SOLDIER_GAP;
    const outer2 = outer * outer;
    for (let i = 0; i < 28; i++) {
      const a = rng() * Math.PI * 2;
      const r = Math.sqrt(inner2 + rng() * Math.max(0, outer2 - inner2));
      const p = { x: base.center.x + Math.cos(a) * r, y: base.center.y + Math.sin(a) * r };
      let minD = 9999;
      for (const t of taken) minD = Math.min(minD, dist(p, t));
      if (minD >= minSep) return p;
      if (minD > bestD) {
        bestD = minD;
        best = p;
      }
    }
  }
  return findClearRest(base, taken, best);
}

function ejectPath(
  base: Territory,
  taken: Point[],
  rng: () => number,
): { from: Point; to: Point } {
  const to = scatterRest(base, taken, rng);
  const dx = to.x - base.center.x;
  const dy = to.y - base.center.y;
  const d = Math.hypot(dx, dy) || 1;
  const rim = Math.max(base.radius, MIN_BASE_RIM) * 0.88;
  return {
    from: { x: base.center.x + (dx / d) * rim, y: base.center.y + (dy / d) * rim },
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
  wallMode = false;
  showPathfinding = false;
  bots = 1;
  winner: Winner = null;
  finger: { x: number; y: number } | null = null;
  clock = 0;
  sendFilter: SendFilter = "all";
  filterTap = 0;
  difficulty: Difficulty = "medium";
  rng: () => number;
  private flowCache = new Map<number, FlowField>();
  private staleFlow = new Map<number, FlowField>();
  private flowBudget = 1;
  private grid = new SoldierGrid();
  private gridCount = -1;
  private clearRCache: number[] = [];
  private nearSep: number[] = [];
  private nearRelax: number[] = [];
  private nearClash: number[] = [];
  private nearFoe: number[] = [];
  private nearScan: number[] = [];
  private navPt: Point = { x: 0, y: 0 };
  private targetPt: Point = { x: 0, y: 0 };
  private pushPt: Point = { x: 0, y: 0 };
  private sepX = 0;
  private sepY = 0;
  private tickDt = 1 / 60;

  constructor(seed = Date.now(), bots = 1, difficulty: Difficulty = "medium") {
    this.bots = Math.max(1, Math.min(4, bots));
    this.difficulty = difficulty;
    this.rng = mulberry32(seed);
    this.territories = createMap(seed, this.bots, this.difficulty);
    this.refreshClearR();
    this.seedOwned();
  }

  restart(seed = Date.now(), bots = this.bots): void {
    this.bots = Math.max(1, Math.min(4, bots));
    this.rng = mulberry32(seed);
    this.territories = createMap(seed, this.bots, this.difficulty);
    this.soldiers = [];
    this.shots = [];
    this.armies = [];
    this.pops = [];
    this.selected.clear();
    this.picked.clear();
    this.walls = [];
    this.notice = null;
    this.stroke = [];
    this.strokeFade = 0;
    this.stroking = false;
    this.wallMode = false;
    this.winner = null;
    this.finger = null;
    this.clock = 0;
    this.sendFilter = "all";
    this.filterTap = 0;
    this.flowCache.clear();
    this.staleFlow.clear();
    this.clearRCache = [];
    this.refreshClearR();
    this.gridCount = -1;
    nextSoldierId = 1;
    nextWallId = 1;
    this.seedOwned();
  }

  private seedOwned(): void {
    for (const t of this.territories) {
      if (t.owner === "neutral") continue;
      for (let i = 0; i < START_TROOPS; i++) this.spawnSoldier(t);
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

  selectBase(id: number): boolean {
    const t = this.territories[id];
    if (!t || t.owner !== "player") {
      this.clearSelection();
      return false;
    }
    this.picked.clear();
    this.selected.clear();
    this.selected.add(id);
    if (this.sendFilter !== "all") {
      for (const s of this.sendPool(id)) this.picked.add(s.id);
    }
    return true;
  }

  matchingFree(s: Soldier, filter: SendFilter = this.sendFilter): boolean {
    return s.owner === "player" && !away(s) && s.wallId == null && this.matchesFilter(s, filter);
  }

  pickUnits(units: Soldier[]): number {
    this.clearSelection();
    for (const s of units) {
      this.picked.add(s.id);
      this.selected.add(s.homeId);
    }
    return this.picked.size;
  }

  unitsAtSelection(filter: SendFilter = this.sendFilter): Soldier[] {
    const seen = new Set<number>();
    const out: Soldier[] = [];
    const add = (s: Soldier | undefined): void => {
      if (!s || seen.has(s.id) || away(s) || s.owner !== "player") return;
      if (!this.matchesFilter(s, filter)) return;
      if (s.wallId != null && filter === "gunner") return;
      if (s.wallId != null && filter === "troop" && !this.picked.has(s.id)) return;
      seen.add(s.id);
      out.push(s);
    };
    for (const id of this.selected) {
      for (const s of this.sendPool(id, filter)) add(s);
    }
    for (const id of this.picked) add(this.soldiers.find((x) => x.id === id));
    return out;
  }

  applySendFilter(filter: SendFilter): number {
    const now = Date.now();
    const repeat = now - this.filterTap < 300;
    this.filterTap = now;
    this.setSendFilter(filter);
    const keep = this.unitsAtSelection(filter);
    if (keep.length > 0) this.pickUnits(keep);
    else this.clearSelection();
    let n = 0;
    for (const s of this.soldiers) {
      if (s.owner !== "player" || away(s)) continue;
      if (filter === "all" || this.matchingFree(s, filter)) n += 1;
    }
    if (repeat) return n;
    if (filter === "gunner" && n === 0) this.notice = "No bowmen yet.";
    else if (filter === "troop" && n === 0) this.notice = "No soldiers yet.";
    else if (filter === "gunner") this.notice = "Bowman tool on. Circle a group.";
    else if (filter === "troop") this.notice = "Soldier tool on. Circle a group.";
    else this.notice = "All tool on. Circle a group.";
    return n;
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

  pickNear(x: number, y: number): boolean {
    const hit: Soldier[] = [];
    for (const s of this.soldiers) {
      if (s.owner !== "player" || away(s)) continue;
      if (!this.matchesFilter(s)) continue;
      const r = s.kind === "gunner" ? PICK_RADIUS_GUNNER : PICK_RADIUS_TROOP;
      if (dist({ x, y }, { x: s.x, y: s.y }) <= r) hit.push(s);
    }
    if (hit.length === 0) return false;
    this.pickUnits(hit);
    return true;
  }

  tapTarget(id: number | null): boolean {
    if (id === null) {
      this.clearSelection();
      return false;
    }
    const dest = this.territories[id];
    if (!dest) return false;
    const homes = this.sourceHomes();
    const none = homes.length === 0;
    const onlyHere = homes.length === 1 && homes[0] === id;
    if (dest.owner === "player" && (none || onlyHere)) {
      return this.selectBase(id);
    }
    if (this.picked.size > 0 || homes.some((from) => from !== id)) {
      if (this.sendSelected(id)) return true;
      this.notice =
        this.sendFilter === "gunner"
          ? "No bowmen to send."
          : this.sendFilter === "troop"
            ? "No soldiers to send."
            : "Nothing to send.";
      return false;
    }
    if (this.selectBase(id)) return true;
    this.notice = "Circle your units first.";
    return false;
  }

  selectByFilter(): void {
    this.clearSelection();
    if (this.sendFilter === "all") {
      for (const t of this.territories) {
        if (t.owner !== "player") continue;
        if (this.sendPool(t.id).length > 0) this.selected.add(t.id);
      }
      for (const s of this.soldiers) {
        if (s.owner !== "player" || s.wallId == null || away(s)) continue;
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
    const pool = this.freeGarrison(id).filter((s) => !away(s));
    if (pool.length < DEFENSE_COST) return false;
    const ids = new Set(pool.slice(0, DEFENSE_COST).map((s) => s.id));
    this.soldiers = this.soldiers.filter((s) => !ids.has(s.id));
    this.spawnGunner(t);
    this.syncTroops();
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

  wallPickCount(): number {
    const seen = new Set<number>();
    let n = 0;
    for (const id of this.selected) {
      for (const s of this.freeGarrison(id)) {
        if (seen.has(s.id)) continue;
        seen.add(s.id);
        n += 1;
      }
    }
    for (const id of this.picked) {
      if (seen.has(id)) continue;
      const s = this.soldiers.find((x) => x.id === id);
      if (!s || away(s) || s.owner !== "player" || s.kind === "gunner") continue;
      seen.add(id);
      n += 1;
    }
    return n;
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

  send(fromId: number, toId: number, filter: SendFilter = "all"): boolean {
    if (this.winner) return false;
    if (fromId === toId) return false;
    const from = this.territories[fromId];
    const to = this.territories[toId];
    if (!from || !to || from.owner === "neutral") return false;

    const pool = this.sendPool(fromId, filter);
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
    s.strikeT = 0;
    s.aimId = null;
    const home = this.territories[s.homeId];
    if (home && toId !== s.homeId && onBaseFootprint(s, home)) {
      const nudged = this.pushOffBases({ x: s.x, y: s.y }, toId, s.homeId);
      s.x = nudged.x;
      s.y = nudged.y;
    }
    this.faceToward(s, to.center.x, to.center.y);
  }

  beginStroke(p: Point): void {
    this.stroke = [{ x: p.x, y: p.y }];
    this.strokeFade = 0;
    this.stroking = true;
  }

  extendStroke(p: Point): void {
    if (!this.stroking) return;
    const last = this.stroke[this.stroke.length - 1];
    if (last && dist(last, p) < 10) return;
    this.stroke.push({ x: p.x, y: p.y });
    if (this.stroke.length > 256) this.stroke.shift();
  }

  selectFromStroke(path: Point[]): void {
    this.clearSelection();
    if (path.length < 1) return;
    const loop = closePath(path);
    const closed = isClosedLasso(path);
    const hit = (p: Point, radius: number): boolean =>
      pathHits(path, p, radius) || (closed && pointInPoly(p.x, p.y, loop));
    for (const s of this.soldiers) {
      if (s.owner !== "player") continue;
      if (!this.matchesFilter(s)) continue;
      if (!hit({ x: s.x, y: s.y }, 16)) continue;
      if (s.wallId != null) {
        this.picked.add(s.id);
        continue;
      }
      if (this.sendFilter !== "all") {
        this.picked.add(s.id);
        this.selected.add(s.homeId);
      } else {
        this.selected.add(s.homeId);
      }
    }
    for (const t of this.territories) {
      if (t.owner !== "player") continue;
      if (!hit(t.center, t.radius * 0.55)) continue;
      const pool = this.sendPool(t.id);
      if (pool.length === 0) continue;
      this.selected.add(t.id);
      if (this.sendFilter === "all") continue;
      for (const s of pool) this.picked.add(s.id);
    }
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
    }
  }

  pullNotice(): string | null {
    const text = this.notice;
    this.notice = null;
    return text;
  }

  formWall(path: Point[]): boolean {
    if (this.winner) return false;
    if (pathLength(path) < MIN_WALL_LEN) return false;
    const pool = this.wallPool();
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
      owner: "player",
      path: path.map((p) => ({ x: p.x, y: p.y })),
      from,
      spots,
    };
    this.walls.push(wall);
    for (const s of pool) s.wallId = wall.id;
    this.guideWall(wall);
    for (const s of pool) {
      s.toId = null;
      s.state = "return";
      this.faceToward(s, s.restX, s.restY);
    }
    this.wallMode = false;
    this.clearSelection();
    return true;
  }

  sendSelected(toId: number): boolean {
    const units = this.unitsAtSelection(this.sendFilter);
    let sent = false;
    if (units.length > 0) {
      for (const s of units) {
        if (s.homeId === toId) continue;
        if (this.sendSoldier(s.id, toId)) sent = true;
      }
    } else {
      for (const fromId of [...this.selected]) {
        if (this.send(fromId, toId, this.sendFilter)) sent = true;
      }
    }
    for (const sid of [...this.picked]) {
      const s = this.soldiers.find((x) => x.id === sid);
      if (!s || away(s)) this.picked.delete(sid);
    }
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
    this.tickDt = dt;
    this.flowBudget = 1;
    this.refreshClearR();
    this.refreshGrid();
    this.assignDefense();
    this.assignGunnerAims();
    this.guideWalls();
    for (const s of this.soldiers) this.stepSoldier(s, dt);
    this.relaxOverlaps(dt);

    const dead = new Set<number>();
    this.stepShots(dt, dead);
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
      this.soldiers = this.soldiers.filter((s) => !dead.has(s.id));
      this.pruneWalls();
    }
    this.stepPops(dt);
    this.syncTroops();
    this.checkWinner();
  }

  private clash(dead: Set<number>): void {
    const live = this.soldiers;
    const r2 = FIGHT_RADIUS * FIGHT_RADIUS;
    this.refreshGrid();
    for (let i = 0; i < live.length; i++) {
      const a = live[i];
      if (dead.has(a.id)) continue;
      if (!this.canClash(a)) continue;
      const n = this.grid.queryInto(a.x, a.y, FIGHT_RADIUS, this.nearClash);
      for (let k = 0; k < n; k++) {
        const j = this.nearClash[k];
        if (j <= i) continue;
        const b = live[j];
        if (!b || dead.has(b.id) || a.owner === b.owner) continue;
        if (!this.canClash(b)) continue;
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        if (dx * dx + dy * dy > r2) continue;
        if (a.kind === "troop" || b.kind === "troop") {
          if (a.kind === "troop") this.beginStrike(a, b.x, b.y, b.id);
          if (b.kind === "troop") this.beginStrike(b, a.x, a.y, a.id);
          continue;
        }
        a.hp -= 1;
        b.hp -= 1;
        this.addPop((a.x + b.x) * 0.5, (a.y + b.y) * 0.5);
        if (a.hp <= 0) dead.add(a.id);
        if (b.hp <= 0) dead.add(b.id);
        if (a.hp <= 0) break;
      }
    }
  }

  private beginStrike(s: Soldier, x: number, y: number, aimId: number | null): void {
    if (s.kind !== "troop") return;
    if (s.state === "eject" || s.state === "strike") return;
    this.faceToward(s, x, y);
    s.state = "strike";
    s.strikeT = 0;
    s.aimId = aimId;
  }

  private holdForBaseStrike(s: Soldier, dest: Territory): boolean {
    if (s.kind !== "troop" || dest.owner === s.owner) return false;
    if (!atBaseStrike(s.x, s.y, dest)) return false;
    this.faceToward(s, dest.center.x, dest.center.y);
    if (s.state !== "strike") {
      s.state = "strike";
      s.strikeT = 0;
    }
    s.aimId = null;
    return true;
  }

  private resolveStrikes(dead: Set<number>): void {
    const finishing = this.soldiers.filter((s) => s.state === "strike" && s.strikeT >= 1);
    for (const s of finishing) {
      if (this.landSpear(s, dead)) {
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
    if (s.toId != null) {
      s.state = "march";
      return;
    }
    if (s.wallId != null) {
      s.state = "defend";
      return;
    }
    s.state = "idle";
  }

  /** True when the thrust connects — attacker only dies on a successful hit. */
  private landSpear(s: Soldier, dead: Set<number>): boolean {
    const dest = s.toId != null ? this.territories[s.toId] : undefined;
    if (dest && dest.owner !== s.owner && (s.aimId == null || atBaseStrike(s.x, s.y, dest))) {
      dest.health -= 1;
      if (dest.health <= 0) this.takeBase(dest, s.owner, dead);
      return true;
    }
    let foe =
      s.aimId != null ? (this.soldiers.find((o) => o.id === s.aimId && o.owner !== s.owner) ?? null) : null;
    if (!foe || dead.has(foe.id) || foe.id === s.id) {
      foe = this.nearestFoe(s, FIGHT_RADIUS * 1.5, dead);
    }
    if (foe && !dead.has(foe.id)) {
      this.hitSoldier(foe, dead);
      return true;
    }
    return false;
  }

  private nearestFoe(s: Soldier, reach: number, dead: ReadonlySet<number>): Soldier | null {
    let best: Soldier | null = null;
    let bestD2 = reach * reach;
    const grid = this.ensureGrid();
    const n = grid.queryInto(s.x, s.y, reach, this.nearFoe);
    for (let i = 0; i < n; i++) {
      const o = this.soldiers[this.nearFoe[i]];
      if (!o || o.id === s.id || o.owner === s.owner || dead.has(o.id)) continue;
      const dx = o.x - s.x;
      const dy = o.y - s.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > bestD2) continue;
      bestD2 = d2;
      best = o;
    }
    return best;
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

  private restTaken(homeId: number, skipId?: number): Point[] {
    const out: Point[] = [];
    for (const s of this.soldiers) {
      if (s.homeId !== homeId || away(s) || s.wallId != null) continue;
      if (skipId !== undefined && s.id === skipId) continue;
      if (s.state === "idle") out.push({ x: s.restX, y: s.restY });
      else out.push({ x: s.x, y: s.y });
    }
    return out;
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
    const taken = this.restTaken(s.homeId, s.id);
    if (!this.soldierOccupies(hint, s.id)) return hint;
    return findClearRest(base, taken, hint);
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
    const destId = s.state === "march" ? s.toId : null;
    const out = this.pushOffBasesXY(s.x, s.y, destId, s.homeId);
    s.x = out.x;
    s.y = out.y;
    if (s.state === "idle") {
      s.restX = s.x;
      s.restY = s.y;
    }
  }

  /** Single shared pass that pushes overlapping bodies apart. */
  private relaxOverlaps(dt: number): void {
    const gap = SOLDIER_BODY_GAP;
    const gap2 = gap * gap;
    const rate = Math.min(1, dt * 10);
    for (let iter = 0; iter < RELAX_ITERS; iter++) {
      this.refreshGrid();
      for (let i = 0; i < this.soldiers.length; i++) {
        const a = this.soldiers[i];
        if (a.state === "eject") continue;
        const n = this.grid.queryInto(a.x, a.y, gap, this.nearRelax);
        for (let k = 0; k < n; k++) {
          const j = this.nearRelax[k];
          if (j <= i) continue;
          const b = this.soldiers[j];
          if (!b || b.state === "eject") continue;
          const moveA = this.relaxMovable(a);
          const moveB = this.relaxMovable(b);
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
            this.settleAfterPush(a);
          }
          if (moveB) {
            b.x += nx * overlap * share;
            b.y += ny * overlap * share;
            this.settleAfterPush(b);
          }
        }
      }
    }
  }

  private spawnSoldier(base: Territory): void {
    if (base.owner === "neutral") return;
    const path = ejectPath(base, this.restTaken(base.id), this.rng);
    this.soldiers.push({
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
    });
  }

  private spawnGunner(base: Territory): void {
    if (base.owner === "neutral") return;
    const path = ejectPath(base, this.restTaken(base.id), this.rng);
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
    const path = ejectPath(base, this.restTaken(base.id, s.id), this.rng);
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
    s.faceX = s.faceX ?? 1;
    s.faceY = s.faceY ?? 0;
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
    if (s.wallId != null) {
      s.state = "return";
      this.faceToward(s, s.restX, s.restY);
      return;
    }
    // Hold the post-fight spot; stale garrison slots sit on the base ring.
    s.restX = s.x;
    s.restY = s.y;
    s.state = "idle";
    this.faceToward(s, s.restX, s.restY);
  }

  private gunnersAt(homeId: number): Soldier[] {
    return this.soldiers
      .filter((s) => s.kind === "gunner" && s.homeId === homeId && s.state !== "eject" && !away(s))
      .sort((a, b) => a.id - b.id);
  }

  private foesInSight(home: Territory, owner: Faction): Soldier[] {
    const see = perimeterRadius(home) * 2;
    const see2 = see * see;
    const found: Soldier[] = [];
    const grid = this.ensureGrid();
    const n = grid.queryInto(home.center.x, home.center.y, see, this.nearScan);
    for (let i = 0; i < n; i++) {
      const o = this.soldiers[this.nearScan[i]];
      if (!o || o.owner === owner) continue;
      const dx = o.x - home.center.x;
      const dy = o.y - home.center.y;
      if (dx * dx + dy * dy > see2) continue;
      found.push(o);
    }
    return found;
  }

  private assignGunnerAims(): void {
    const homes = new Set<number>();
    for (const s of this.soldiers) {
      if (s.kind !== "gunner") continue;
      s.aimId = null;
      if (s.state === "eject" || away(s)) continue;
      homes.add(s.homeId);
    }
    for (const homeId of homes) {
      const home = this.territories[homeId];
      const guns = this.gunnersAt(homeId);
      if (!home || guns.length === 0) continue;
      const foes = this.foesInSight(home, guns[0].owner);
      const taken = new Set<number>();
      for (const g of guns) {
        let best: Soldier | null = null;
        let bestD = 9999;
        for (const f of foes) {
          if (taken.has(f.id)) continue;
          const d = dist(g, f);
          if (d < bestD) {
            bestD = d;
            best = f;
          }
        }
        if (!best) {
          bestD = 9999;
          for (const f of foes) {
            const d = dist(g, f);
            if (d < bestD) {
              bestD = d;
              best = f;
            }
          }
        }
        if (best) {
          taken.add(best.id);
          g.aimId = best.id;
        }
      }
    }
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
  private turnFace(s: Soldier, dirX: number, dirY: number): void {
    const d = Math.hypot(dirX, dirY);
    if (d < 0.0001) return;
    const tx = dirX / d;
    const ty = dirY / d;
    const delta = Math.atan2(s.faceX * ty - s.faceY * tx, s.faceX * tx + s.faceY * ty);
    const cap = TURN_RATE * this.tickDt;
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
    });
  }

  private stepGunner(s: Soldier, dt: number): void {
    const home = this.territories[s.homeId];
    if (!home || home.owner !== s.owner) return;
    const foe = s.aimId != null ? this.soldiers.find((o) => o.id === s.aimId) ?? null : null;
    const step = ARMY_SPEED * dt;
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
      if (aimed && !dead.has(aimed.id) && aimed.owner !== shot.owner && dist(shot, aimed) <= DEFENSE_HIT) {
        this.hitSoldier(aimed, dead);
        continue;
      }
      let hit = false;
      for (const s of this.soldiers) {
        if (dead.has(s.id) || s.owner === shot.owner) continue;
        if (dist(shot, s) > DEFENSE_HIT) continue;
        this.hitSoldier(s, dead);
        hit = true;
        break;
      }
      if (!hit) keep.push(shot);
    }
    this.shots = keep;
  }

  private stepSoldier(s: Soldier, dt: number): void {
    if (s.kind === "gunner" && s.state !== "eject" && s.state !== "march") {
      this.stepGunner(s, dt);
      return;
    }
    if (s.state === "eject") {
      const nextT = Math.min(1, s.ejectT + dt / 1.05);
      const k = easeOutCubic(nextT);
      s.ejectT = nextT;
      s.x = s.fromX + (s.toX - s.fromX) * k;
      s.y = s.fromY + (s.toY - s.fromY) * k;
      if (s.ejectT >= 1) {
        const land = this.resolveRestLand(s, { x: s.restX, y: s.restY });
        s.restX = land.x;
        s.restY = land.y;
        s.x = land.x;
        s.y = land.y;
        s.state = "idle";
      }
      return;
    }

    if (s.state === "strike") {
      if (s.aimId != null) {
        const foe = this.soldiers.find((o) => o.id === s.aimId);
        if (foe) this.faceToward(s, foe.x, foe.y);
      } else if (s.toId != null) {
        const dest = this.territories[s.toId];
        if (dest) this.faceToward(s, dest.center.x, dest.center.y);
      }
      s.strikeT = Math.min(1, s.strikeT + dt / SPEAR_STRIKE);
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
        return;
      }
      if (s.wallId != null) {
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
      const target = this.lockFoe(s, this.defendFoes(s));
      if (!target) {
        if (s.wallId != null) this.sendHome(s);
        return;
      }
      const best = dist({ x: s.x, y: s.y }, target);
      // A defender watches its foe even when boxed in and unable to close.
      this.turnFace(s, target.x - s.x, target.y - s.y);
      if (s.wallId != null) {
        const wall = this.walls.find((w) => w.id === s.wallId);
        if (wall) {
          const ranks = this.wallRanks(wall, this.wallCrew(wall).length);
          if (!this.nearWall(wall, target, WALL_LEASH, ranks)) {
            this.sendHome(s);
            return;
          }
        }
      }
      if (best <= FIGHT_RADIUS) {
        if (s.kind === "troop") this.beginStrike(s, target.x, target.y, target.id);
        return;
      }
      if (best < 1) return;
      this.stepToward(s, target.x, target.y, ARMY_SPEED * dt, null);
      return;
    }

    if (s.state === "march" && s.toId !== null) {
      const dest = this.territories[s.toId];
      if (!dest) {
        s.state = "idle";
        return;
      }
      if (this.holdForBaseStrike(s, dest)) return;
      const reach = baseStrikeRange(dest);
      const toDest = dist(s, dest.center);
      const nearDest = toDest <= reach + SOLDIER_BASE_PAD * 2;
      if (s.kind === "troop" && !nearDest) {
        const foe = this.nearestFoe(s, FIGHT_RADIUS, NO_DEAD);
        if (foe) {
          this.beginStrike(s, foe.x, foe.y, foe.id);
          return;
        }
      } else if (!nearDest) {
        const foe = this.nearestFoe(s, FIGHT_RADIUS, NO_DEAD);
        if (foe && foe.kind === "troop") return;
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
  }

  private arrive(s: Soldier, dest: Territory, dead: Set<number>): boolean {
    if (dest.owner === s.owner) {
      if (s.homeId === dest.id) {
        s.toId = null;
        s.state = "return";
        this.faceToward(s, s.restX, s.restY);
        return true;
      }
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
    applyShape(dest, ownerShape(owner));
    this.invalidateFlows();
    this.refreshClearR();
    for (const s of this.soldiers) {
      if (s.homeId === dest.id && s.state !== "march") dead.add(s.id);
    }
  }

  private inPerimeter(t: Territory, p: Point): boolean {
    return dist(p, t.center) <= perimeterRadius(t);
  }

  private invaders(t: Territory): Soldier[] {
    if (t.owner === "neutral") return [];
    const reach = perimeterRadius(t);
    const reach2 = reach * reach;
    const found: Soldier[] = [];
    const grid = this.ensureGrid();
    const n = grid.queryInto(t.center.x, t.center.y, reach, this.nearScan);
    for (let i = 0; i < n; i++) {
      const s = this.soldiers[this.nearScan[i]];
      if (!s || s.owner === t.owner) continue;
      const dx = s.x - t.center.x;
      const dy = s.y - t.center.y;
      if (dx * dx + dy * dy > reach2) continue;
      found.push(s);
    }
    return found;
  }

  private wallCrew(wall: Wall): Soldier[] {
    return this.soldiers.filter((s) => s.wallId === wall.id && s.state !== "march");
  }

  private wallRanks(wall: Wall, count: number): number {
    const perLine = Math.max(1, Math.floor(pathLength(wall.path) / SOLDIER_GAP) + 1);
    return Math.max(1, Math.ceil(count / perLine));
  }

  private nearWall(wall: Wall, p: Point, pad: number, ranks: number): boolean {
    if (pathHits(wall.path, p, pad)) return true;
    const sign = behindSign(wall.path, wall.from);
    for (let r = 1; r < ranks; r++) {
      if (pathHits(offsetPath(wall.path, sign * r * SOLDIER_GAP), p, pad)) return true;
    }
    return false;
  }

  private wallThreats(wall: Wall): Soldier[] {
    const crew = this.wallCrew(wall);
    if (crew.length === 0) return [];
    const ranks = this.wallRanks(wall, crew.length);
    const found: Soldier[] = [];
    for (const s of this.soldiers) {
      if (s.owner === wall.owner) continue;
      if (this.nearWall(wall, s, WALL_SENSE, ranks)) {
        found.push(s);
        continue;
      }
      if (!this.nearWall(wall, s, WALL_LEASH, ranks)) continue;
      for (const w of crew) {
        if (w.state !== "defend") continue;
        if (dist(s, w) <= FIGHT_RADIUS * 2) {
          found.push(s);
          break;
        }
      }
    }
    return found;
  }

  private defendFoes(s: Soldier): Soldier[] {
    if (s.wallId != null) {
      const wall = this.walls.find((w) => w.id === s.wallId);
      return wall ? this.wallThreats(wall) : [];
    }
    const home = this.territories[s.homeId];
    return home ? this.invaders(home) : [];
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
    return pick;
  }

  private canClash(s: Soldier): boolean {
    if (s.wallId == null) return true;
    return s.state !== "return" && s.state !== "eject";
  }

  private wallPosted(s: Soldier): boolean {
    if (s.wallId == null) return true;
    return s.state === "idle" || s.state === "defend";
  }

  private hitsFootprint(p: Point): boolean {
    for (const t of this.territories) {
      const r = perimeterRadius(t) + WALL_BASE_PAD;
      if (dist(p, t.center) <= r) return true;
      if (nearPoly(p, t.poly, r - t.radius)) return true;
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

  /** Nearest base whose keep-out disk crosses the straight run to target. */
  private blockingBase(s: Soldier, target: Point, destId: number | null): Territory | null {
    let best: Territory | null = null;
    let bestD = Infinity;
    for (const t of this.territories) {
      if (destId === t.id) continue;
      if (s.homeId === t.id && destId !== t.id) continue;
      if (distToSeg(t.center, s, target) > this.baseClearR(t, destId)) continue;
      const d = dist(s, t.center);
      if (d >= bestD) continue;
      bestD = d;
      best = t;
    }
    return best;
  }

  /**
   * Tangent waypoint that skirts `t`. The turn side is latched per blocker so a
   * soldier cannot alternate between going straight and going around each frame.
   */
  private avoidAim(s: Soldier, t: Territory, target: Point, destId: number | null, step: number): Point {
    const r = this.baseClearR(t, destId) + 3;
    const rx = s.x - t.center.x;
    const ry = s.y - t.center.y;
    if (s.avoidId !== t.id) {
      s.avoidId = t.id;
      const cross = rx * (target.y - s.y) - ry * (target.x - s.x);
      s.avoidSide = cross >= 0 ? 1 : -1;
    }
    const sweep = Math.min(Math.PI / 3, (step / r) * 2.5);
    const ang = Math.atan2(ry, rx) + s.avoidSide * sweep;
    this.navPt.x = t.center.x + Math.cos(ang) * r;
    this.navPt.y = t.center.y + Math.sin(ang) * r;
    return this.navPt;
  }

  /** Straight run when the lane is open, else a side-locked arc past one base. */
  private navTarget(s: Soldier, target: Point, destId: number | null, step: number): Point {
    const blocker = this.blockingBase(s, target, destId);
    if (!blocker) {
      s.avoidId = null;
      return target;
    }
    return this.avoidAim(s, blocker, target, destId, step);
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
  private steerAlong(s: Soldier, dirX: number, dirY: number, step: number, destId: number | null): void {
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
    this.turnFace(s, dx, dy);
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
    this.steerAlong(s, nav.x - s.x, nav.y - s.y, step, destId);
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
      if (homeId === t.id && destId !== t.id) continue;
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
      if (homeId === t.id && destId !== t.id) continue;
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
    const incoming = crew.filter((s) => s.state === "return").sort((a, b) => {
      const ia = this.nearestSlot(wall.spots, used, a);
      const ib = this.nearestSlot(wall.spots, used, b);
      const da = ia < 0 ? 9999 : dist(a, wall.spots[ia]);
      const db = ib < 0 ? 9999 : dist(b, wall.spots[ib]);
      return da - db;
    });
    for (const s of incoming) {
      const i = this.nearestSlot(wall.spots, used, s);
      if (i < 0) continue;
      used.add(i);
      s.restX = wall.spots[i].x;
      s.restY = wall.spots[i].y;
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

  private pruneWalls(): void {
    this.walls = this.walls.filter((wall) => this.wallCrew(wall).length > 0);
    this.guideWalls();
  }

  private wallPool(): Soldier[] {
    const seen = new Set<number>();
    const pool: Soldier[] = [];
    const add = (s: Soldier | undefined): void => {
      if (!s || away(s) || s.owner !== "player" || s.kind === "gunner") return;
      if (seen.has(s.id)) return;
      seen.add(s.id);
      pool.push(s);
    };
    for (const id of this.selected) {
      for (const s of this.freeGarrison(id)) add(s);
    }
    for (const id of this.picked) {
      add(this.soldiers.find((s) => s.id === id));
    }
    return pool;
  }

  private sendSoldier(id: number, toId: number): boolean {
    if (this.winner) return false;
    const s = this.soldiers.find((x) => x.id === id);
    const to = this.territories[toId];
    if (!s || !to || away(s) || !this.matchesFilter(s)) return false;
    if (s.owner !== "player") return false;
    if (s.homeId === toId) return false;
    this.launchMarch(s, toId);
    return true;
  }

  private assignDefense(): void {
    this.assignWallDefense();
    for (const t of this.territories) {
      if (t.owner === "neutral") continue;
      const underAttack = this.invaders(t).length > 0;
      for (const s of this.soldiers) {
        if (s.homeId !== t.id || away(s) || s.wallId != null || s.kind === "gunner") continue;
        if (underAttack) s.state = "defend";
        else if (s.state === "defend") this.sendHome(s);
      }
    }
  }

  private assignWallDefense(): void {
    for (const wall of this.walls) {
      const crew = this.wallCrew(wall);
      if (crew.length === 0) continue;
      const threats = this.wallThreats(wall);
      if (threats.length > 0) {
        for (const s of crew) {
          if (s.state === "strike") continue;
          if (!this.wallPosted(s) && s.state !== "defend") continue;
          s.state = "defend";
        }
        continue;
      }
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
