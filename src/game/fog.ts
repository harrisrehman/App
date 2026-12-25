import { WORLD_H, WORLD_W } from "./config";
import { BOTS, type BotId, type Faction, type Point, type Soldier, type Territory } from "./types";

/** World units per fog cell. */
export const FOG_CELL = 32;
/**
 * Unexplored pockets this small (cells) are scraps: they hide nothing worth
 * a trip, so they count as explored and scouts never walk to them.
 */
export const FOG_SCRAP_CELLS = 24;
/** Owned-base reveal radius. Covers the ring and garrison, not the next base. */
export const BASE_SIGHT = 140;
/** Spearman and bowman reveal the same bubble. */
export const UNIT_SIGHT = 100;
/** Spearmen an AI sends into the black when it knows no other base. */
/** Default scouts per party when the map plan caps group size. */
export const SCOUT_COUNT = 6;
/** Home troops kept back while the rest spread into the black. */
export const SCOUT_RESERVE = 6;
/** How far one scout leg reaches into unexplored ground. */
export const SCOUT_LEG = 220;
/** Peel distance when a scout party sees a larger force (Fall back + Explore). */
export const SCOUT_WITHDRAW_DIST = Math.round(UNIT_SIGHT * 1.55);
/** Seconds to watch whether foes chase before exploring again. */
export const SCOUT_PROBE_WAIT = 10;
/** Radius around another party's goal that a new frontier target steers clear of. */
export const FRONTIER_CLAIM = 170;

export type ScoutPlan = { parties: number; each: number };

export type ScoutPlanInput = {
  /** Spear headcount (garrison + field). */
  troops: number;
  /** Sendable after home reserves (Commander `spare`). */
  spare: number;
  /** Share of the map ever revealed, 0–1. */
  mapSeen: number;
  /** Foes visible, incoming hits, or reclaim in progress (legacy share rule). */
  contested?: boolean;
  /** Share of the army to scout (0..1); from scoutShare(). Overrides `contested`. */
  share?: number;
  /** Scouts already out (they count toward the share). */
  out?: number;
};

export type ScoutSituation = {
  /** Share of the map ever revealed, 0..1. */
  mapSeen: number;
  /** An enemy base has been found. */
  foeKnown: boolean;
  /** Enemy units are attacking / heading at one of our bases. */
  underAttack: boolean;
  /** A big wave is coming that the base cannot hold: everything defends. */
  overwhelmed: boolean;
};

/**
 * Scouting share of the army (exploring wins games, but not at the cost of
 * the base), highest priority first:
 *   overwhelmed by a big wave -> 0%   (save the base; scouts come home)
 *   under attack              -> 10%
 *   70%+ of the map explored  -> 10% (30% while the enemy base is still unfound)
 *   enemy base found          -> 50%  (keep exploring while nothing happens)
 *   otherwise                 -> 90% under 40% explored, easing to 50% at 70%
 */
export function scoutShare(s: ScoutSituation): number {
  if (s.overwhelmed) return 0;
  if (s.underAttack) return 0.1;
  // 70%+ known: 10%, but keep hunting (30%) until the enemy base is found.
  if (s.mapSeen >= 0.7) return s.foeKnown ? 0.1 : 0.3;
  const open = s.mapSeen < 0.4 ? 0.9 : 0.9 - ((s.mapSeen - 0.4) / 0.3) * 0.4;
  return s.foeKnown ? Math.min(0.5, open) : open;
}

/** Scout share of the army; rises when the map is known and quiet. */
export function scoutExplorePct(mapSeen: number, contested: boolean): number {
  if (contested) return 0.05;
  if (mapSeen < 0.4) return 0.08;
  if (mapSeen < 0.65) return 0.1;
  if (mapSeen < 0.82) return 0.12;
  return 0.18;
}

/** Total spear slots to commit, capped by what bases can actually send. */
export function scoutExploreBudget(
  troops: number,
  spare: number,
  mapSeen: number,
  contested: boolean,
): number {
  if (troops < 2 || spare < 1) return 0;
  const pct = scoutExplorePct(mapSeen, contested);
  let budget = Math.min(spare, Math.round(troops * pct));
  if (!contested && mapSeen < 0.5) {
    return Math.max(1, budget);
  }
  if (!contested) {
    if (troops >= 40) budget = Math.max(budget, Math.min(spare, Math.round(troops * 0.12)));
    else if (troops >= 20) budget = Math.max(budget, Math.min(spare, Math.max(4, Math.round(troops * 0.1))));
  }
  if (budget < 2 && spare >= 2 && troops >= 6) budget = 2;
  return budget < 2 ? 0 : budget;
}

function clampInt(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Math.floor(n)));
}

/**
 * Split a scout budget into parties. Larger armies and a quiet, mostly
 * revealed map mean bigger groups and more rays.
 */
export function scoutPartyPlan(input: ScoutPlanInput | number): ScoutPlan {
  const ctx: ScoutPlanInput =
    typeof input === "number"
      ? { troops: input, spare: input, mapSeen: 0, contested: false }
      : input;
  if (ctx.share != null) return sharePlan(ctx.troops, ctx.spare, ctx.share, ctx.out ?? 0);
  const { troops, spare, mapSeen } = ctx;
  const contested = ctx.contested ?? false;
  if (troops < 2 || spare < 1) return { parties: 0, each: 0 };

  const budget = scoutExploreBudget(troops, spare, mapSeen, contested);
  if (budget < 1) return { parties: 0, each: 0 };

  if (!contested && mapSeen < 0.5) {
    const maxRays = troops >= 22 ? 6 : mapSeen < 0.22 ? 6 : 4;
    return { parties: clampInt(budget, 1, maxRays), each: 1 };
  }

  if (budget < 2) return { parties: 0, each: 0 };

  const maxParties = mapSeen >= 0.7 ? 6 : troops >= 20 ? 4 : 3;
  const maxEach = !contested && mapSeen >= 0.82 ? 10 : mapSeen >= 0.5 ? 6 : SCOUT_COUNT;
  const targetEach = !contested && mapSeen >= 0.82 ? 6 : mapSeen >= 0.45 ? SCOUT_COUNT : 3;

  let parties = clampInt(budget / targetEach, 1, maxParties);
  let each = clampInt(budget / parties, 2, maxEach);
  while (parties * each > budget && each > 2) each -= 1;
  while (parties * each > budget && parties > 1) parties -= 1;
  while (parties * each < budget && each < maxEach) each += 1;
  if (parties * each > budget) each = clampInt(budget / parties, 2, maxEach);

  return { parties, each };
}

/**
 * "Claude explore" share. Same goal (map knowledge = advantage) but it never
 * strips the base bare once the enemy is known, and it keeps hunting longer
 * while the enemy base is still hidden.
 *   big wave the base can't hold -> 0%  (pickets come home too)
 *   base under attack            -> 10% (pickets stay: they are the early warning)
 *   enemy base not found         -> 85% (<50% known), 65% (<75%), then 45% hunt
 *   enemy base found             -> 40% (<60% known), 25% (<85%), then 12%
 *   no fog left worth walking    -> 0%  (everyone home: defense and attack come first)
 */
/** Useful explored share (scraps count) at which the map is done for Claude explore. */
export const CLAUDE_MAP_DONE = 0.97;

export function claudeShare(s: ScoutSituation): number {
  if (s.overwhelmed) return 0;
  if (s.mapSeen >= CLAUDE_MAP_DONE) return 0;
  if (s.underAttack) return 0.1;
  if (!s.foeKnown) return s.mapSeen < 0.5 ? 0.85 : s.mapSeen < 0.75 ? 0.65 : 0.45;
  return s.mapSeen < 0.6 ? 0.4 : s.mapSeen < 0.85 ? 0.25 : 0.12;
}

/**
 * Parties for a share of the army. Group size grows with the scout count
 * (solo screens early, real parties as the army grows); up to 8 parties.
 */
function sharePlan(troops: number, spare: number, share: number, out = 0): ScoutPlan {
  if (troops < 1 || share <= 0 || spare + out < 1) return { parties: 0, each: 0 };
  // Scouts already out count toward the share; only the rest must come from home.
  const budget = Math.min(spare + out, Math.max(1, Math.round(troops * share)));
  const each0 = budget <= 4 ? 1 : budget <= 10 ? 2 : budget <= 24 ? 3 : budget <= 48 ? 5 : 8;
  const parties = clampInt(Math.ceil(budget / each0), 1, 8);
  const each = Math.max(1, Math.ceil(budget / parties));
  return { parties, each };
}

/** How large a party should be from its distance into the black (1 = solo screen). */
export function scoutPartySizeForLegs(legsFromHome: number, maxEach: number): number {
  if (legsFromHome < 0.55) return 1;
  if (legsFromHome < 1.35) return Math.min(2, maxEach);
  return maxEach;
}

/** When Fall back is enabled, a scout party turns back if it personally sees a larger force. */
export function partyShouldRetreat(groupSize: number, spotted: number): boolean {
  return groupSize > 0 && spotted > groupSize;
}

/** Step away from a visible threat; fall back along the party ray if stacked on it. */
export function scoutWithdrawGoal(from: Point, threat: Point, fallbackBearing: number): Point {
  let dx = from.x - threat.x;
  let dy = from.y - threat.y;
  let len = Math.hypot(dx, dy);
  if (len < 40) {
    dx = -Math.cos(fallbackBearing);
    dy = -Math.sin(fallbackBearing);
    len = 1;
  }
  const scale = SCOUT_WITHDRAW_DIST / len;
  let x = from.x + dx * scale;
  let y = from.y + dy * scale;
  x = Math.max(12, Math.min(WORLD_W - 12, x));
  y = Math.max(12, Math.min(WORLD_H - 12, y));
  return { x, y };
}

export function angleGap(a: number, b: number): number {
  const d = Math.abs(a - b) % (Math.PI * 2);
  return Math.min(d, Math.PI * 2 - d);
}

/** Bearings that sit in the widest unused gaps around the base. */
export function spreadBearings(used: readonly number[], count: number): number[] {
  const out: number[] = [];
  const taken = [...used];
  const steps = 36;
  for (let n = 0; n < count; n++) {
    let best = -Math.PI / 2;
    let bestGap = -1;
    if (taken.length === 0 && out.length === 0) {
      out.push(best);
      taken.push(best);
      continue;
    }
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      let gap = Math.PI;
      for (const u of taken) gap = Math.min(gap, angleGap(a, u));
      for (const u of out) gap = Math.min(gap, angleGap(a, u));
      if (gap > bestGap) {
        bestGap = gap;
        best = a;
      }
    }
    out.push(best);
    taken.push(best);
  }
  return out;
}

/**
 * Next step along `bearing` into ground this side has not seen.
 * One leg past the first unknown cell, so a ray that is already known
 * near the base still continues into the black farther out.
 */
export function nextScoutPoint(
  explored: (x: number, y: number) => boolean,
  from: Point,
  bearing: number,
  avoid: readonly Point[] = [],
): Point | null {
  const cos = Math.cos(bearing);
  const sin = Math.sin(bearing);
  const max = Math.hypot(WORLD_W, WORLD_H);
  let pick: Point | null = null;
  let opened = 0;
  for (let d = FOG_CELL; d <= max; d += FOG_CELL) {
    const x = from.x + cos * d;
    const y = from.y + sin * d;
    if (x < 8 || y < 8 || x >= WORLD_W - 8 || y >= WORLD_H - 8) break;
    if (explored(x, y)) continue;
    let crowded = false;
    for (const p of avoid) {
      const dx = p.x - x;
      const dy = p.y - y;
      if (dx * dx + dy * dy < 90 * 90) {
        crowded = true;
        break;
      }
    }
    if (crowded) continue;
    if (opened === 0) opened = d;
    pick = { x, y };
    if (d >= opened + SCOUT_LEG - FOG_CELL) break;
  }
  return pick;
}

const SCOUT_RAY_SEP = 0.38;

/**
 * Lower is better. Null when `p` is behind the bearing or still inside ground
 * the scout can already see, so a party does not step back onto a cleared rim.
 */
export function forwardHiddenScore(from: Point, bearing: number, p: Point, minDist: number): number | null {
  const dx = p.x - from.x;
  const dy = p.y - from.y;
  const d = Math.hypot(dx, dy);
  if (d < minDist) return null;
  const dot = (dx * Math.cos(bearing) + dy * Math.sin(bearing)) / Math.max(1, d);
  if (dot < 0.25) return null;
  return d * (1.15 - dot);
}

/** Best bearing toward unseen map without stacking on other parties. */
export function pickScoutLaunch(
  explored: (x: number, y: number) => boolean,
  from: Point,
  usedBearings: readonly number[],
  avoid: readonly Point[],
  hiddenHint: Point | null,
): { bearing: number; goal: Point } | null {
  const candidates: number[] = [];
  if (hiddenHint) candidates.push(Math.atan2(hiddenHint.y - from.y, hiddenHint.x - from.x));
  for (const b of spreadBearings(usedBearings, 12)) candidates.push(b);
  let best: { bearing: number; goal: Point; score: number } | null = null;
  for (const bearing of candidates) {
    let sep = Math.PI;
    for (const u of usedBearings) sep = Math.min(sep, angleGap(bearing, u));
    if (usedBearings.length > 0 && sep < SCOUT_RAY_SEP) continue;
    const goal = nextScoutPoint(explored, from, bearing, avoid);
    if (!goal) continue;
    let clear = Infinity;
    for (const p of avoid) {
      const dx = goal.x - p.x;
      const dy = goal.y - p.y;
      clear = Math.min(clear, Math.hypot(dx, dy));
    }
    let score = sep * 120 + clear;
    if (hiddenHint) {
      const dx = goal.x - hiddenHint.x;
      const dy = goal.y - hiddenHint.y;
      score -= Math.hypot(dx, dy) * 0.15;
    }
    if (!best || score > best.score) best = { bearing, goal, score };
  }
  return best ? { bearing: best.bearing, goal: best.goal } : null;
}

const FACTIONS: Faction[] = ["player", ...BOTS];

export class Fog {
  readonly cols: number;
  readonly rows: number;
  private readonly grids = new Map<Faction, Uint8Array>();
  /** Cells in sight this tick. Cleared and re-stamped every update; `grids` keeps explored ground. */
  private readonly live = new Map<Faction, Uint8Array>();
  private readonly alpha: Float32Array;
  private readonly alphaTmp: Float32Array;

  constructor() {
    this.cols = Math.ceil(WORLD_W / FOG_CELL);
    this.rows = Math.ceil(WORLD_H / FOG_CELL);
    const n = this.cols * this.rows;
    this.alpha = new Float32Array(n);
    this.alphaTmp = new Float32Array(n);
    for (const f of FACTIONS) {
      this.grids.set(f, new Uint8Array(n));
      this.live.set(f, new Uint8Array(n));
    }
  }

  reset(): void {
    for (const g of this.grids.values()) g.fill(0);
    this.scraps.clear();
    this.clearLive();
  }

  /** Per side: scrap mask (1 = small leftover pocket) and the stamp count it was built at. */
  private scraps = new Map<Faction, { at: number; mask: Uint8Array }>();
  private stamps = new Map<Faction, number>();

  /** Cells in small unexplored pockets (4-connected, < FOG_SCRAP_CELLS). Cached. */
  scrapMask(owner: Faction): Uint8Array {
    const at = this.stamps.get(owner) ?? 0;
    const hit = this.scraps.get(owner);
    if (hit && hit.at === at) return hit.mask;
    const g = this.cells(owner);
    const { cols, rows } = this;
    const mask = new Uint8Array(g.length);
    const seen = new Uint8Array(g.length);
    const stack: number[] = [];
    const comp: number[] = [];
    for (let i = 0; i < g.length; i++) {
      if (g[i] || seen[i]) continue;
      comp.length = 0;
      stack.push(i);
      seen[i] = 1;
      while (stack.length) {
        const k = stack.pop()!;
        comp.push(k);
        const c = k % cols;
        const r = (k - c) / cols;
        if (c > 0 && !g[k - 1] && !seen[k - 1]) { seen[k - 1] = 1; stack.push(k - 1); }
        if (c < cols - 1 && !g[k + 1] && !seen[k + 1]) { seen[k + 1] = 1; stack.push(k + 1); }
        if (r > 0 && !g[k - cols] && !seen[k - cols]) { seen[k - cols] = 1; stack.push(k - cols); }
        if (r < rows - 1 && !g[k + cols] && !seen[k + cols]) { seen[k + cols] = 1; stack.push(k + cols); }
      }
      if (comp.length < FOG_SCRAP_CELLS) for (const k of comp) mask[k] = 1;
    }
    this.scraps.set(owner, { at, mask });
    return mask;
  }

  /**
   * Explored share that matters: scraps count as explored. Drives the AI's
   * "how much of the map do I know" (a map with only scraps left is done).
   */
  usefulSeen(owner: Faction): number {
    const g = this.cells(owner);
    const m = this.scrapMask(owner);
    let n = 0;
    for (let i = 0; i < g.length; i++) if (g[i] || m[i]) n++;
    return n / g.length;
  }

  /** 1 where ground is still unknown and worth seeing (not explored, not a sealed scrap). */
  unknownMask(owner: Faction): Uint8Array {
    const g = this.cells(owner);
    const m = this.scrapMask(owner);
    const out = new Uint8Array(g.length);
    for (let i = 0; i < g.length; i++) out[i] = g[i] || m[i] ? 0 : 1;
    return out;
  }

  /** Start of a reveal pass: forget last tick's sight, keep explored ground. */
  clearLive(): void {
    for (const g of this.live.values()) g.fill(0);
  }

  private cells(owner: Faction): Uint8Array {
    return this.grids.get(owner)!;
  }

  explored(owner: Faction, x: number, y: number): boolean {
    if (x < 0 || y < 0 || x >= WORLD_W || y >= WORLD_H) return false;
    const col = Math.floor(x / FOG_CELL);
    const row = Math.floor(y / FOG_CELL);
    if (col < 0 || row < 0 || col >= this.cols || row >= this.rows) return false;
    return this.cells(owner)[row * this.cols + col] === 1;
  }

  /**
   * Live vision. Explored ground stays current, same as the player's cleared fog:
   * units moving through it are seen now, not a stale snapshot.
   * The live grid is only the lighter tint (a base or unit is covering that cell).
   */
  sees(owner: Faction, x: number, y: number): boolean {
    return this.explored(owner, x, y);
  }

  /** Any explored cell within `r` of `c` (part of an area is uncovered). */
  seesArea(owner: Faction, c: Point, r: number): boolean {
    const g = this.cells(owner);
    const c0 = Math.max(0, Math.floor((c.x - r) / FOG_CELL));
    const c1 = Math.min(this.cols - 1, Math.floor((c.x + r) / FOG_CELL));
    const r0 = Math.max(0, Math.floor((c.y - r) / FOG_CELL));
    const r1 = Math.min(this.rows - 1, Math.floor((c.y + r) / FOG_CELL));
    for (let row = r0; row <= r1; row++) {
      for (let col = c0; col <= c1; col++) {
        if (!g[row * this.cols + col]) continue;
        const dx = Math.max(Math.abs((col + 0.5) * FOG_CELL - c.x) - FOG_CELL / 2, 0);
        const dy = Math.max(Math.abs((row + 0.5) * FOG_CELL - c.y) - FOG_CELL / 2, 0);
        if (dx * dx + dy * dy <= r * r) return true;
      }
    }
    return false;
  }

  /**
   * A base is known once explored ground reaches into its ring. It stays known.
   * (Center-cell only missed bases a scout saw from just outside: it backed off
   * from the garrison and the base was never "found" at 90% map explored.)
   */
  seesBase(owner: Faction, t: Territory): boolean {
    return this.explored(owner, t.center.x, t.center.y) || this.seesArea(owner, t.center, t.perimeterR);
  }

  /** Share of the map this side has ever revealed, and the share in sight this tick. */
  coverage(owner: Faction): FogCoverage {
    return fogCoverage(
      this.cells(owner),
      this.live.get(owner)!,
      this.cols,
      this.rows,
      WORLD_W,
      WORLD_H,
      FOG_CELL,
    );
  }

  /** Per-cell overlay: unseen, remembered, or in sight now. */
  writeOverlay(owner: Faction, data: Uint8ClampedArray, rgb: readonly [number, number, number]): void {
    const explored = this.cells(owner);
    const live = this.live.get(owner)!;
    const [r, g, b] = rgb;
    for (let row = 0; row < this.rows; row++) {
      const cy = (row + 0.5) * FOG_CELL;
      for (let col = 0; col < this.cols; col++) {
        const i = row * this.cols + col;
        const p = i * 4;
        const cx = (col + 0.5) * FOG_CELL;
        const outside = cx >= WORLD_W || cy >= WORLD_H;
        let a = 0;
        if (!outside) {
          // Light = covered now. Mid = explored, still see-through so the map stays live.
          if (live[i]) a = 32;
          else if (explored[i]) a = 58;
          else a = 210;
        }
        data[p] = r;
        data[p + 1] = g;
        data[p + 2] = b;
        data[p + 3] = a;
      }
    }
  }

  stamp(owner: Faction, x: number, y: number, radius: number): void {
    this.stamps.set(owner, (this.stamps.get(owner) ?? 0) + 1);
    stampCircle(this.cells(owner), this.cols, this.rows, x, y, radius);
    stampCircle(this.live.get(owner)!, this.cols, this.rows, x, y, radius);
  }

  revealOwned(territories: Territory[]): void {
    for (const t of territories) {
      if (t.owner === "neutral") continue;
      this.stamp(t.owner, t.center.x, t.center.y, BASE_SIGHT);
    }
  }

  revealUnits(soldiers: Soldier[]): void {
    for (const s of soldiers) this.stamp(s.owner, s.x, s.y, UNIT_SIGHT);
  }

  /**
   * Unexplored cell ahead of `bearing`, past `minDist`.
   * Used when a scout ray is used up so the party keeps walking into new fog
   * instead of the nearest cleared-edge cell behind them.
   */
  forwardHidden(owner: Faction, from: Point, bearing: number, minDist: number): Point | null {
    const g = this.cells(owner);
    const scrap = this.scrapMask(owner);
    let best: Point | null = null;
    let bestScore = Infinity;
    for (let row = 0; row < this.rows; row++) {
      for (let col = 0; col < this.cols; col++) {
        if (g[row * this.cols + col] || scrap[row * this.cols + col]) continue;
        const x = (col + 0.5) * FOG_CELL;
        const y = (row + 0.5) * FOG_CELL;
        if (x < 0 || y < 0 || x >= WORLD_W || y >= WORLD_H) continue;
        const score = forwardHiddenScore(from, bearing, { x, y }, minDist);
        if (score == null || score >= bestScore) continue;
        bestScore = score;
        best = { x, y };
      }
    }
    return best;
  }

  /**
   * Best frontier cell for a scout at `from`: unexplored ground that touches
   * explored ground, so the walk there is short and every step reveals fog.
   * Cost = travel distance, plus a penalty for turning back against `bearing`,
   * plus a penalty near other parties' claims, minus how much fog it opens.
   * Returns null when no fog is left (or none worth walking to).
   */
  frontierTarget(
    owner: Faction,
    from: Point,
    bearing: number | null,
    avoid: readonly Point[] = [],
    minDist = 48,
    danger: readonly { x: number; y: number; r: number }[] = [],
  ): Point | null {
    const g = this.cells(owner);
    const scrap = this.scrapMask(owner);
    const { cols, rows } = this;
    const reach = Math.ceil(UNIT_SIGHT / FOG_CELL);
    const claim2 = FRONTIER_CLAIM * FRONTIER_CLAIM;
    const bx = bearing == null ? 0 : Math.cos(bearing);
    const by = bearing == null ? 0 : Math.sin(bearing);
    let best: Point | null = null;
    let bestCost = Infinity;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        if (g[row * cols + col] || scrap[row * cols + col]) continue;
        const x = (col + 0.5) * FOG_CELL;
        const y = (row + 0.5) * FOG_CELL;
        if (x < 8 || y < 8 || x >= WORLD_W - 8 || y >= WORLD_H - 8) continue;
        // Frontier: at least one explored neighbour.
        let edge = false;
        for (let dr = -1; dr <= 1 && !edge; dr++) {
          const rr = row + dr;
          if (rr < 0 || rr >= rows) continue;
          for (let dc = -1; dc <= 1; dc++) {
            const cc = col + dc;
            if (cc < 0 || cc >= cols) continue;
            if (g[rr * cols + cc]) {
              edge = true;
              break;
            }
          }
        }
        if (!edge) continue;
        const dx = x - from.x;
        const dy = y - from.y;
        const d = Math.hypot(dx, dy);
        if (d < minDist) continue;
        // Never target inside a known danger zone; walking past one costs extra.
        let inside = false;
        let crosses = false;
        for (const z of danger) {
          const zx = x - z.x;
          const zy = y - z.y;
          if (zx * zx + zy * zy < z.r * z.r) {
            inside = true;
            break;
          }
          const len2 = dx * dx + dy * dy || 1;
          const u = Math.max(0, Math.min(1, ((z.x - from.x) * dx + (z.y - from.y) * dy) / len2));
          const px = from.x + dx * u - z.x;
          const py = from.y + dy * u - z.y;
          if (px * px + py * py < z.r * z.r) crosses = true;
        }
        if (inside) continue;
        let cost = d;
        if (crosses) cost += 1400;
        if (bearing != null) {
          const dot = (dx * bx + dy * by) / Math.max(1, d);
          // Turning around is allowed only when nothing ahead is worth it.
          if (dot < 0) cost += d * (0.6 - dot * 0.9);
          else cost += d * (1 - dot) * 0.25;
        }
        let near = false;
        for (const p of avoid) {
          const ax = p.x - x;
          const ay = p.y - y;
          if (ax * ax + ay * ay < claim2) {
            near = true;
            break;
          }
        }
        if (near) cost += FRONTIER_CLAIM * 3;
        // Gain: unexplored cells a scout standing here would uncover.
        let gain = 0;
        for (let dr = -reach; dr <= reach; dr++) {
          const rr = row + dr;
          if (rr < 0 || rr >= rows) continue;
          for (let dc = -reach; dc <= reach; dc++) {
            const cc = col + dc;
            if (cc < 0 || cc >= cols) continue;
            if (dr * dr + dc * dc > reach * reach) continue;
            if (!g[rr * cols + cc]) gain += 1;
          }
        }
        if (gain < 3) continue;
        cost -= gain * FOG_CELL * 0.6;
        if (cost < bestCost) {
          bestCost = cost;
          best = { x, y };
        }
      }
    }
    return best;
  }

  /**
   * Direction from `from` with the most unexplored ground. Every hidden cell
   * votes for its bearing, weighted so nearer fog counts a bit more (a head
   * start) but a big open interior still beats a thin strip along a map edge.
   * Bearings within ~35° of `used` (other parties) are skipped.
   */
  emptiestBearing(owner: Faction, from: Point, used: readonly number[] = []): number | null {
    const g = this.cells(owner);
    const BINS = 32;
    const votes = new Float64Array(BINS);
    for (let row = 0; row < this.rows; row++) {
      for (let col = 0; col < this.cols; col++) {
        if (g[row * this.cols + col]) continue;
        const x = (col + 0.5) * FOG_CELL;
        const y = (row + 0.5) * FOG_CELL;
        if (x >= WORLD_W || y >= WORLD_H) continue;
        const dx = x - from.x;
        const dy = y - from.y;
        const d = Math.hypot(dx, dy);
        if (d < 1) continue;
        let a = Math.atan2(dy, dx);
        if (a < 0) a += Math.PI * 2;
        const bin = Math.floor((a / (Math.PI * 2)) * BINS) % BINS;
        votes[bin] += 1 / (1 + d / 500);
      }
    }
    let best: number | null = null;
    let bestScore = 0;
    for (let i = 0; i < BINS; i++) {
      const bearing = ((i + 0.5) / BINS) * Math.PI * 2;
      let clash = false;
      for (const u of used) {
        if (angleGap(bearing, u) < 0.6) {
          clash = true;
          break;
        }
      }
      if (clash) continue;
      // ~45° cone: this bin and its two neighbours on each side.
      let score = 0;
      for (let k = -2; k <= 2; k++) score += votes[(i + k + BINS) % BINS] * (k === 0 ? 1 : Math.abs(k) === 1 ? 0.8 : 0.5);
      if (score > bestScore) {
        bestScore = score;
        best = bearing;
      }
    }
    return best;
  }

  /** Center of the unexplored cell closest to `from`. */
  nearestHidden(owner: Faction, from: Point): Point | null {
    const g = this.cells(owner);
    let best = Infinity;
    let point: Point | null = null;
    for (let row = 0; row < this.rows; row++) {
      for (let col = 0; col < this.cols; col++) {
        if (g[row * this.cols + col]) continue;
        const x = (col + 0.5) * FOG_CELL;
        const y = (row + 0.5) * FOG_CELL;
        if (x < 0 || y < 0 || x >= WORLD_W || y >= WORLD_H) continue;
        const dx = x - from.x;
        const dy = y - from.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < best) {
          best = d2;
          point = { x, y };
        }
      }
    }
    return point;
  }

  /**
   * 0 = fully clear, 1 = black. Explored cells are forced clear after the blur
   * so only the hidden side of the frontier softens.
   */
  edgeAlpha(owner: Faction): Float32Array {
    const g = this.cells(owner);
    const { cols, rows, alpha, alphaTmp } = this;
    const n = cols * rows;
    for (let i = 0; i < n; i++) alpha[i] = g[i] ? 0 : 1;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        let sum = 0;
        let count = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const rr = row + dy;
          if (rr < 0 || rr >= rows) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const cc = col + dx;
            if (cc < 0 || cc >= cols) continue;
            sum += alpha[rr * cols + cc];
            count += 1;
          }
        }
        alphaTmp[row * cols + col] = sum / count;
      }
    }
    for (let i = 0; i < n; i++) alpha[i] = g[i] ? 0 : alphaTmp[i];
    return alpha;
  }
}

/** How black fog is at a world point after the frontier soften (0 = clear, 1 = hidden). */
export function fogStrengthAt(
  edge: Float32Array,
  cols: number,
  rows: number,
  x: number,
  y: number,
): number {
  if (x < 0 || y < 0 || x >= WORLD_W || y >= WORLD_H) return 1;
  const col = Math.min(cols - 1, Math.max(0, Math.floor(x / FOG_CELL)));
  const row = Math.min(rows - 1, Math.max(0, Math.floor(y / FOG_CELL)));
  return edge[row * cols + col];
}

/** Peak fog strength over several points (used so large mines ease in like bases). */
export function fogStrengthPeak(edge: Float32Array, cols: number, rows: number, points: readonly Point[]): number {
  let peak = 0;
  for (const p of points) peak = Math.max(peak, fogStrengthAt(edge, cols, rows, p.x, p.y));
  return peak;
}

export function stampCircle(
  grid: Uint8Array,
  cols: number,
  rows: number,
  x: number,
  y: number,
  radius: number,
): void {
  const r2 = radius * radius;
  const c0 = Math.max(0, Math.floor((x - radius) / FOG_CELL));
  const c1 = Math.min(cols - 1, Math.floor((x + radius) / FOG_CELL));
  const r0 = Math.max(0, Math.floor((y - radius) / FOG_CELL));
  const r1 = Math.min(rows - 1, Math.floor((y + radius) / FOG_CELL));
  for (let row = r0; row <= r1; row++) {
    const cy = (row + 0.5) * FOG_CELL;
    for (let col = c0; col <= c1; col++) {
      const cx = (col + 0.5) * FOG_CELL;
      const dx = cx - x;
      const dy = cy - y;
      if (dx * dx + dy * dy <= r2) grid[row * cols + col] = 1;
    }
  }
}

/** Blur radius in world pixels. The source is padded by twice this so the kernel stays black. */
const FOG_BLUR = 22;

let maskCanvas: HTMLCanvasElement | null = null;
let padCanvas: HTMLCanvasElement | null = null;
let worldCanvas: HTMLCanvasElement | null = null;
let aiFogCanvas: HTMLCanvasElement | null = null;
/** Player view only. AI still reads the fog grid. */
let showPlayerFog = true;
/** Which enemy fog is painted over the map. Null hides the overlay. */
let aiFogOwner: BotId | null = null;

export type FogCoverage = { seen: number; sight: number };

export const AI_FOG_NAME: Record<BotId, string> = {
  ai1: "Red",
  ai2: "Green",
  ai3: "Purple",
  ai4: "Orange",
};

const AI_FOG_RGB: Record<BotId, readonly [number, number, number]> = {
  ai1: [226, 4, 19],
  ai2: [2, 207, 68],
  ai3: [148, 34, 244],
  ai4: [255, 154, 46],
};

/**
 * Fractions of in-map cells. `seen` is ground ever revealed.
 * `sight` is ground covered by a base or unit this tick.
 */
export function fogCoverage(
  explored: Uint8Array,
  live: Uint8Array,
  cols: number,
  rows: number,
  worldW: number,
  worldH: number,
  cell: number,
): FogCoverage {
  let total = 0;
  let seen = 0;
  let sight = 0;
  for (let row = 0; row < rows; row++) {
    if ((row + 0.5) * cell >= worldH) continue;
    for (let col = 0; col < cols; col++) {
      if ((col + 0.5) * cell >= worldW) continue;
      total += 1;
      const i = row * cols + col;
      if (explored[i]) seen += 1;
      if (live[i]) sight += 1;
    }
  }
  if (total === 0) return { seen: 0, sight: 0 };
  return { seen: seen / total, sight: sight / total };
}

export function playerFogShown(): boolean {
  return showPlayerFog;
}

export function setPlayerFogShown(on: boolean): void {
  showPlayerFog = on;
}

export function aiFogShown(): BotId | null {
  return aiFogOwner;
}

export function setAiFogShown(owner: BotId | null): void {
  aiFogOwner = owner;
}

function fogCanvases(): { mask: HTMLCanvasElement; pad: HTMLCanvasElement; world: HTMLCanvasElement } | null {
  if (typeof document === "undefined") return null;
  if (!maskCanvas) maskCanvas = document.createElement("canvas");
  if (!padCanvas) padCanvas = document.createElement("canvas");
  if (!worldCanvas) worldCanvas = document.createElement("canvas");
  return { mask: maskCanvas, pad: padCanvas, world: worldCanvas };
}

export type FogView = {
  ox: number;
  oy: number;
  scale: number;
  width: number;
  height: number;
};

/**
 * True when an explored cell touches hidden ground inside the map.
 * Cells past the map border are not a frontier — they must not dim the screen edge.
 */
export function fogCellOnFrontier(
  x: number,
  y: number,
  cell: number,
  inWorld: (x: number, y: number) => boolean,
  explored: (x: number, y: number) => boolean,
): boolean {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx * cell;
      const ny = y + dy * cell;
      if (!inWorld(nx, ny)) continue;
      if (!explored(nx, ny)) return true;
    }
  }
  return false;
}

/** Pad outside the battlefield stays black only next to hidden cells. */
function fillFogMargin(
  ctx: CanvasRenderingContext2D,
  margin: number,
  bw: number,
  bh: number,
  fog: Fog,
  owner: Faction,
  alsoClear?: (x: number, y: number) => boolean,
): void {
  const hidden = (col: number, row: number): boolean => {
    if (col < 0 || row < 0 || col >= fog.cols || row >= fog.rows) return true;
    const cx = (col + 0.5) * FOG_CELL;
    const cy = (row + 0.5) * FOG_CELL;
    if (cx < 0 || cy < 0 || cx >= WORLD_W || cy >= WORLD_H) return true;
    if (alsoClear?.(cx, cy)) return false;
    return !fog.explored(owner, cx, cy);
  };
  let lastRow = fog.rows - 1;
  while (lastRow > 0 && (lastRow + 0.5) * FOG_CELL >= WORLD_H) lastRow -= 1;
  let lastCol = fog.cols - 1;
  while (lastCol > 0 && (lastCol + 0.5) * FOG_CELL >= WORLD_W) lastCol -= 1;
  const cw = bw / fog.cols;
  const ch = bh / fog.rows;
  ctx.fillStyle = "#000";
  for (let col = 0; col <= lastCol; col++) {
    const x = margin + col * cw;
    if (hidden(col, 0)) ctx.fillRect(x, 0, cw + 1, margin);
    if (hidden(col, lastRow)) ctx.fillRect(x, margin + bh, cw + 1, margin);
  }
  for (let row = 0; row <= lastRow; row++) {
    const y = margin + row * ch;
    if (hidden(0, row)) ctx.fillRect(0, y, margin, ch + 1);
    if (hidden(lastCol, row)) ctx.fillRect(margin + bw, y, margin, ch + 1);
  }
  if (hidden(0, 0)) ctx.fillRect(0, 0, margin, margin);
  if (hidden(lastCol, 0)) ctx.fillRect(margin + bw, 0, margin, margin);
  if (hidden(0, lastRow)) ctx.fillRect(0, margin + bh, margin, margin);
  if (hidden(lastCol, lastRow)) ctx.fillRect(margin + bw, margin + bh, margin, margin);
}

function fillScreenOutside(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const bleed = 4;
  ctx.fillStyle = "#000";
  if (x > 0) ctx.fillRect(0, 0, x + bleed, height);
  const right = x + w;
  if (right < width) ctx.fillRect(right - bleed, 0, width - right + bleed, height);
  if (y > 0) ctx.fillRect(0, 0, width, y + bleed);
  const bottom = y + h;
  if (bottom < height) ctx.fillRect(0, bottom - bleed, width, height - bottom + bleed);
}

export function drawFog(
  ctx: CanvasRenderingContext2D,
  fog: Fog,
  owner: Faction,
  view?: FogView,
  alsoClear?: (x: number, y: number) => boolean,
): void {
  if (owner === "player" && !showPlayerFog) return;
  const pair = fogCanvases();
  if (!pair) return;
  const { mask, pad, world } = pair;
  const alpha = fog.edgeAlpha(owner);
  if (mask.width !== fog.cols || mask.height !== fog.rows) {
    mask.width = fog.cols;
    mask.height = fog.rows;
  }
  const mctx = mask.getContext("2d");
  if (!mctx) return;
  const img = mctx.createImageData(fog.cols, fog.rows);
  const data = img.data;
  for (let i = 0; i < alpha.length; i++) {
    const col = i % fog.cols;
    const row = (i / fog.cols) | 0;
    const cx = (col + 0.5) * FOG_CELL;
    const cy = (row + 0.5) * FOG_CELL;
    const open = alsoClear?.(cx, cy) ?? false;
    const a = open ? 0 : Math.max(0, Math.min(255, Math.round(alpha[i] * 255)));
    const p = i * 4;
    data[p] = 0;
    data[p + 1] = 0;
    data[p + 2] = 0;
    data[p + 3] = a;
  }
  mctx.putImageData(img, 0, 0);

  const w = fog.cols * FOG_CELL;
  const h = fog.rows * FOG_CELL;
  const fit = Math.min(1, 1920 / Math.max(w, h));
  const bw = Math.max(1, Math.round(w * fit));
  const bh = Math.max(1, Math.round(h * fit));
  const blurPx = Math.max(1, FOG_BLUR * fit);
  // Blur on a larger canvas, then crop. Clipping before the blur fades the screen edge.
  const margin = Math.ceil(blurPx * 3);
  const pw = bw + margin * 2;
  const ph = bh + margin * 2;
  if (pad.width !== pw || pad.height !== ph) {
    pad.width = pw;
    pad.height = ph;
  }
  const pctx = pad.getContext("2d");
  if (!pctx) return;
  pctx.setTransform(1, 0, 0, 1, 0, 0);
  pctx.clearRect(0, 0, pw, ph);
  pctx.imageSmoothingEnabled = true;
  pctx.drawImage(mask, margin, margin, bw, bh);
  // Black only beside hidden ground. Explored map edges stay clear so the blur
  // does not pull a hard dark line in from outside the battlefield.
  fillFogMargin(pctx, margin, bw, bh, fog, owner, alsoClear);

  if (world.width !== pw || world.height !== ph) {
    world.width = pw;
    world.height = ph;
  }
  const wctx = world.getContext("2d");
  if (!wctx) return;
  wctx.setTransform(1, 0, 0, 1, 0, 0);
  wctx.clearRect(0, 0, pw, ph);
  wctx.imageSmoothingEnabled = true;
  wctx.filter = `blur(${blurPx}px)`;
  wctx.drawImage(pad, 0, 0);
  wctx.filter = "none";

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  const srcW = bw * (WORLD_W / w);
  const srcH = bh * (WORLD_H / h);
  if (view) {
    const dx = view.ox;
    const dy = view.oy;
    const dw = WORLD_W * view.scale;
    const dh = WORLD_H * view.scale;
    const t = ctx.getTransform();
    const vw = Math.max(view.width, ctx.canvas.clientWidth || view.width, ctx.canvas.width / (t.a || 1));
    const vh = Math.max(view.height, ctx.canvas.clientHeight || view.height, ctx.canvas.height / (t.d || 1));
    ctx.drawImage(world, margin, margin, srcW, srcH, dx, dy, dw, dh);
    fillScreenOutside(ctx, vw, vh, dx, dy, dw, dh);
  } else {
    ctx.drawImage(world, margin, margin, srcW, srcH, 0, 0, WORLD_W, WORLD_H);
  }
  ctx.restore();
}

/** Enemy fog over the map. Dark is unseen. Mid is explored and still live. Light is covered by a base or unit now. */
export function drawAiFog(ctx: CanvasRenderingContext2D, fog: Fog, owner: BotId, view?: FogView): void {
  if (!aiFogCanvas) aiFogCanvas = document.createElement("canvas");
  if (aiFogCanvas.width !== fog.cols || aiFogCanvas.height !== fog.rows) {
    aiFogCanvas.width = fog.cols;
    aiFogCanvas.height = fog.rows;
  }
  const actx = aiFogCanvas.getContext("2d");
  if (!actx) return;
  const img = actx.createImageData(fog.cols, fog.rows);
  fog.writeOverlay(owner, img.data, AI_FOG_RGB[owner]);
  actx.putImageData(img, 0, 0);

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  const srcW = WORLD_W / FOG_CELL;
  const srcH = WORLD_H / FOG_CELL;
  if (view) {
    ctx.drawImage(
      aiFogCanvas,
      0,
      0,
      srcW,
      srcH,
      view.ox,
      view.oy,
      WORLD_W * view.scale,
      WORLD_H * view.scale,
    );
  } else {
    ctx.drawImage(aiFogCanvas, 0, 0, srcW, srcH, 0, 0, WORLD_W, WORLD_H);
  }
  ctx.restore();
}
