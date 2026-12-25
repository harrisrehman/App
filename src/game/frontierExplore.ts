import { ARMY_SPEED, DEFENSE_OUTER_MUL, FIGHT_RADIUS, WORLD_H, WORLD_W } from "./config";
import { FOG_CELL, UNIT_SIGHT } from "./fog";
import { dist } from "./geo";
import type { Game } from "./engine";
import { isFaction, type Faction, type Point, type Soldier, type Territory } from "./types";

/**
 * Frontier Claude exploring.
 *
 * Scout groups walk to the edge of the known map (the "frontier": unknown
 * ground touching explored ground), each to the spot that reveals the most
 * for the least walking, spread apart so two groups never chase the same edge.
 * At most MAX_GROUPS groups of at most MAX_PER_GROUP units (10 solo scouts);
 * anyone beyond that stays home.
 *
 * How many scouts go out is the important part:
 * - At the very start, nobody knows where anyone is, so as many as allowed
 *   explore. Never more than half the army is out exploring at any time.
 * - Exploring matters less as the game goes on and as the map fills in.
 * - Once an enemy base is found, or enemy units turn up near home ("they
 *   found us"), a real reserve stays home, sized to what the enemy has shown.
 * - Response time: a scout far away cannot help at home in time. When the
 *   enemy is known, only scouts that could walk home before an enemy army
 *   could arrive count toward the reserve; if home is short, the nearest
 *   scouts come back first.
 * - Under attack: every scout that can get home before the attackers do is
 *   called back; the ones too far to help keep exploring, away from the fight.
 * - A group that runs into enemies marks the spot as dangerous for a while
 *   and turns away (or goes home if they are on top of it and outnumber it).
 */

/** How often the plan (headcount, targets) is redone. */
const PLAN_EVERY = 0.75;
/** Unknown cells counted around a candidate (about one unit's sight). */
const GAIN_R = Math.max(1, Math.round(UNIT_SIGHT / FOG_CELL));
/** Two groups' goals closer than this get spread apart. */
const SPREAD_R = UNIT_SIGHT * 2.4;
/** A group with no progress for this long gets a new goal. */
const STALL_SECS = 5;
/** Danger marks last this long. */
const DANGER_SECS = 15;
/** Seconds a scout that met enemies spends stepping back before it explores again. */
const FLEE_SECS = 5;
/** Map this explored (useful share): only a few scouts keep going. */
const MOSTLY_EXPLORED = 0.85;
/** Scouts kept out once the map is mostly explored. */
const LATE_SCOUTS = 5;
/** Never more than this share of the army out exploring at once. */
const MAX_SHARE = 0.5;
/** Most scout groups out at once. */
const MAX_GROUPS = 10;
/** Most units in one scout group (1 = solo scouts). Extra hands stay home. */
const MAX_PER_GROUP = 1;

type Group = { ids: number[]; goal: Point; best: number; stallAt: number; since: number; fleeUntil?: number; fledAt?: number };

/** Parts of Frontier exploring that can be switched off one by one (for testing). */
export type FrontierParts = {
  /** Reserve sized to the enemy army shown (else 2 stay home). */
  reserve: boolean;
  /** Under attack: scouts that can get home in time come back. */
  recallOnAttack: boolean;
  /** Far scouts don't count as reserve; home short means the nearest come back. */
  responseTime: boolean;
  /** Groups that run into enemies mark danger and turn away / run home. */
  danger: boolean;
  /** Enemies seen near home ("they found us"): fewer scouts, +2 reserve. */
  spotted: boolean;
};

const ALL_PARTS: FrontierParts = { reserve: true, recallOnAttack: true, responseTime: true, danger: true, spotted: true };

export type FrontierSituation = {
  /** Share of the useful map this side has seen (0..1). */
  mapSeen: number;
  underAttack: boolean;
  overwhelmed: boolean;
  parts?: FrontierParts;
};

export type FrontierDebug = {
  owner: Faction;
  scouts: { from: Point; to: Point }[];
  danger: { x: number; y: number; r: number }[];
  info: string;
};

/** Sizes for `n` scouts across `groups` groups, as even as possible. */
function groupSizes(n: number, groups: number): number[] {
  if (groups <= 0) return [];
  const base = Math.floor(n / groups);
  const extra = n % groups;
  return Array.from({ length: groups }, (_, i) => base + (i < extra ? 1 : 0));
}

export class FrontierExplorer {
  private groups: Group[] = [];
  private planAt = 0;
  private danger: { x: number; y: number; r: number; until: number }[] = [];
  /** Clock time enemy units were last seen near one of our bases. */
  private foundUsAt = -1;
  /** Most enemy soldiers seen at once (a floor for how big an attack could be). */
  private enemyPeak = 0;
  private parts: FrontierParts = ALL_PARTS;
  /** Short status for the HUD strategy label. */
  detail = "";
  debug: FrontierDebug | null = null;
  private readonly self: Faction;

  constructor(self: Faction) {
    this.self = self;
  }

  ids(): number[] {
    return this.groups.flatMap((g) => g.ids);
  }

  private headcount(): number {
    let n = 0;
    for (const g of this.groups) n += g.ids.length;
    return n;
  }

  private drop(ids: number[]): void {
    const gone = new Set(ids);
    for (const g of this.groups) g.ids = g.ids.filter((id) => !gone.has(id));
    this.groups = this.groups.filter((g) => g.ids.length > 0);
  }

  private recall(game: Game, ids: number[]): boolean {
    if (ids.length === 0) return false;
    game.recallHome(ids);
    this.drop(ids);
    return true;
  }

  /** Strategy turned off: send every scout home and forget them. */
  release(game: Game): void {
    if (this.groups.length === 0) {
      this.debug = null;
      return;
    }
    game.recallHome(this.ids());
    this.groups = [];
    this.debug = null;
    this.detail = "";
  }

  reset(): void {
    this.groups = [];
    this.danger = [];
    this.foundUsAt = -1;
    this.enemyPeak = 0;
    this.planAt = 0;
    this.detail = "";
    this.debug = null;
  }

  private members(game: Game, g: Group): Soldier[] {
    const out: Soldier[] = [];
    for (const id of g.ids) {
      const s = game.soldiers.find((x) => x.id === id);
      if (s) out.push(s);
    }
    return out;
  }

  /**
   * Where a group "is" for planning: its member nearest the goal. Reinforcements
   * still walking out from home would drag a plain average back toward base.
   */
  private lead(game: Game, g: Group): Point | null {
    let best: Soldier | null = null;
    let bestD = Infinity;
    for (const s of this.members(game, g)) {
      const d = dist(s, g.goal);
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
    return best ? { x: best.x, y: best.y } : null;
  }

  /** Middle of a group (where it is, for distances and drawing). */
  private center(game: Game, g: Group): Point | null {
    const m = this.members(game, g);
    if (m.length === 0) return null;
    let x = 0;
    let y = 0;
    for (const s of m) {
      x += s.x;
      y += s.y;
    }
    return { x: x / m.length, y: y / m.length };
  }

  /** Runs every frame; replans a few times a second. True when it gave orders. */
  tick(game: Game, sit: FrontierSituation): boolean {
    this.parts = sit.parts ?? ALL_PARTS;
    if (!this.parts.danger) this.danger = [];
    this.prune(game);
    let acted = this.parts.danger ? this.reactToContact(game) : false;
    if (game.clock < this.planAt) return acted;
    this.planAt = game.clock + PLAN_EVERY;
    this.danger = this.danger.filter((d) => d.until > game.clock);

    const lands = game.territories.filter((t) => t.owner === this.self);
    if (lands.length === 0) {
      this.release(game);
      return acted;
    }
    const foes = game.territories.filter(
      (t) => isFaction(t.owner) && t.owner !== this.self && game.fog.seesBase(this.self, t),
    );
    const seenEnemies = game.soldiers.filter((s) => s.owner !== this.self && game.fog.sees(this.self, s.x, s.y));
    this.enemyPeak = Math.max(this.enemyPeak * 0.995, seenEnemies.length);
    for (const s of seenEnemies) {
      if (lands.some((t) => dist(s, t.center) < t.perimeterR * 3.5)) {
        this.foundUsAt = game.clock;
        break;
      }
    }
    const foundUs = this.parts.spotted && this.foundUsAt >= 0 && game.clock - this.foundUsAt < 90;
    const foeKnown = foes.length > 0;

    const troops = game.soldiers.filter(
      (s) => s.owner === this.self && s.kind === "troop" && s.wallId == null && !s.mine,
    ).length;

    // ---- How important is exploring right now?
    const unknown = Math.max(0, 1 - sit.mapSeen);
    const age = game.clock;
    let priority: number;
    if (!foeKnown && !foundUs && age < 75) {
      // The very beginning: nobody knows anything yet. As many as allowed explore.
      priority = 0.8;
    } else if (!foeKnown) {
      // Still hunting for the enemy: high, fading slowly with time.
      priority = 0.65 * Math.exp(-(age - 75) / 360);
      priority = Math.max(priority, 0.3);
    } else {
      // Enemy found: exploring is a side job (mines, neutrals, stale ground), fading fast.
      priority = 0.22 * Math.exp(-age / 240);
      priority = Math.max(priority, 0.05);
    }
    if (foundUs) priority *= 0.6;
    priority *= Math.min(1, Math.max(0.15, unknown / 0.55));

    // ---- What has to stay home.
    const anchor = this.anchor(game, lands);
    let reserve = 2;
    let enemyEta = Infinity;
    if (foeKnown && this.parts.reserve) {
      // Enough to hold off what the enemy has shown, and their walk time to us.
      reserve = Math.max(3, Math.ceil(this.enemyPeak * 0.6) + 1);
      for (const f of foes) {
        for (const t of lands) enemyEta = Math.min(enemyEta, dist(f.center, t.center) / ARMY_SPEED);
      }
    }
    if (foundUs) reserve += 2;
    reserve = Math.min(reserve, troops);

    let want = Math.round(troops * priority);
    if (unknown > 0.08 && troops >= 3) want = Math.max(want, 1);
    want = Math.max(0, Math.min(want, troops - reserve, Math.floor(troops * MAX_SHARE), MAX_GROUPS * MAX_PER_GROUP));
    // Mostly explored: only a few keep looking at what is still worth seeing.
    if (sit.mapSeen >= MOSTLY_EXPLORED) want = Math.min(want, LATE_SCOUTS);

    // ---- Under attack: everyone who can make it home in time comes back.
    if ((sit.underAttack || sit.overwhelmed) && this.parts.recallOnAttack) {
      const threatEta = this.threatEta(game, lands);
      const back: number[] = [];
      for (const g of this.groups) {
        for (const s of this.members(game, g)) {
          const home = game.territories[s.homeId];
          if (!home) continue;
          if (dist(s, home.center) / ARMY_SPEED <= threatEta + 4) back.push(s.id);
        }
      }
      if (this.recall(game, back)) acted = true;
      want = sit.overwhelmed ? 0 : Math.min(want, this.headcount());
    }

    // ---- Response time: far scouts don't count as reserve. Home short? Nearest come back.
    if (foeKnown && Number.isFinite(enemyEta) && anchor && this.parts.responseTime) {
      let home = 0;
      for (const t of lands) {
        home += game.freeGarrison(t.id).filter((s) => s.kind === "troop" && !s.marchPt).length;
      }
      if (home < reserve) {
        const reach: { id: number; walk: number }[] = [];
        for (const g of this.groups) {
          for (const s of this.members(game, g)) {
            const walk = dist(s, anchor.center) / ARMY_SPEED;
            if (walk < enemyEta * 0.7) reach.push({ id: s.id, walk });
          }
        }
        reach.sort((a, b) => a.walk - b.walk);
        if (this.recall(game, reach.slice(0, reserve - home).map((r) => r.id))) acted = true;
      }
    }

    // ---- Group plan: as many groups as allowed, never above MAX_PER_GROUP each.
    const groupsWanted = Math.min(MAX_GROUPS, want);
    const sizes = groupSizes(want, groupsWanted);

    // Too many groups: the ones nearest home come back whole.
    if (this.groups.length > groupsWanted) {
      const order = this.groups
        .map((g) => ({ g, c: this.center(game, g) }))
        .sort((a, b) => (anchor && a.c && b.c ? dist(a.c, anchor.center) - dist(b.c, anchor.center) : 0));
      const extra = order.slice(0, this.groups.length - groupsWanted).flatMap((x) => x.g.ids);
      if (this.recall(game, extra)) acted = true;
    }
    // Too many hands overall: trim the biggest groups first.
    let over = this.headcount() - want;
    while (over > 0 && this.groups.length > 0) {
      const big = [...this.groups].sort((a, b) => b.ids.length - a.ids.length)[0];
      this.recall(game, [big.ids[big.ids.length - 1]]);
      acted = true;
      over -= 1;
    }

    // ---- Frontier targets.
    const cand = this.frontier(game, foes);
    if (cand.length === 0) {
      // Nothing left worth seeing: everyone home.
      if (this.groups.length > 0) {
        game.recallHome(this.ids());
        this.groups = [];
        acted = true;
      }
      this.publish(game, `map explored \u00b7 reserve ${reserve}`);
      return acted;
    }

    // Retarget groups whose goal is now known, reached, or that stalled.
    const goals = (skip: Group | null): Point[] => this.groups.filter((x) => x !== skip).map((x) => x.goal);
    for (const g of this.groups) {
      const c = this.lead(game, g);
      if (!c) continue;
      const d = dist(c, g.goal);
      if (d < g.best - 4) {
        g.best = d;
        g.stallAt = game.clock;
      }
      if (g.fleeUntil != null && game.clock < g.fleeUntil) continue;
      const stale =
        g.fleeUntil != null ||
        game.fog.explored(this.self, g.goal.x, g.goal.y) ||
        d < FOG_CELL ||
        game.clock - g.stallAt > STALL_SECS ||
        this.inDanger(g.goal);
      if (!stale) continue;
      const next = this.pick(cand, c, goals(g), anchor, foeKnown || foundUs);
      if (!next) continue;
      g.goal = next;
      g.best = dist(c, next);
      g.stallAt = game.clock;
      g.fleeUntil = undefined;
      game.redirectParty(g.ids, next);
      acted = true;
    }

    // New groups first (largest planned size first), then top up groups below their size.
    let budget = Math.max(0, want - this.headcount());
    const plan = [...sizes].sort((a, b) => b - a);
    const sendsPerPlan = 6;
    let sends = 0;
    while (this.groups.length < groupsWanted && budget > 0 && sends < sendsPerPlan) {
      const size = Math.min(plan[this.groups.length] ?? 1, budget);
      const base = this.launchBase(game, lands, reserve, size);
      if (!base) break;
      const next = this.pick(cand, base.center, goals(null), anchor, foeKnown || foundUs);
      if (!next) break;
      const ids = game.dispatchParty(base.id, next, size);
      if (ids.length === 0) break;
      const first = game.soldiers.find((x) => x.id === ids[0]);
      this.groups.push({ ids, goal: next, best: first ? dist(first, next) : Infinity, stallAt: game.clock, since: game.clock });
      budget -= ids.length;
      sends += ids.length;
      acted = true;
    }
    // Reinforce: smallest groups first, up to their planned size. The new hands
    // walk out to the group's goal and the whole group re-forms around it.
    const bySize = [...this.groups].sort((a, b) => a.ids.length - b.ids.length);
    for (let k = 0; k < bySize.length && budget > 0 && sends < sendsPerPlan; k++) {
      const g = bySize[k];
      const target = plan[plan.length - 1 - k] ?? 1;
      const need = Math.min(target - g.ids.length, budget, sendsPerPlan - sends);
      if (need <= 0) continue;
      const base = this.launchBase(game, lands, reserve, need);
      if (!base) break;
      const add = game.dispatchParty(base.id, g.goal, need);
      if (add.length === 0) continue;
      g.ids.push(...add);
      game.redirectParty(g.ids, g.goal);
      budget -= add.length;
      sends += add.length;
      acted = true;
    }

    const phase = !foeKnown && !foundUs ? (age < 75 ? "opening" : "hunting") : foundUs && !foeKnown ? "spotted" : "enemy known";
    const shape = this.groups.map((g) => g.ids.length).join("+") || "0";
    this.publish(game, `${phase} \u00b7 ${this.headcount()}/${want} out (${shape}) \u00b7 reserve ${reserve}`);
    return acted;
  }

  /** Scouts that died, got re-tasked, or arrived home drop off the list. */
  private prune(game: Game): void {
    const gone: number[] = [];
    for (const g of this.groups) {
      for (const id of g.ids) {
        const s = game.soldiers.find((x) => x.id === id);
        if (
          !s ||
          s.owner !== this.self ||
          s.wallId != null ||
          s.mine ||
          s.toId != null ||
          (s.state !== "march" && s.state !== "strike" && !s.marchPt)
        ) {
          gone.push(id);
        }
      }
    }
    if (gone.length > 0) this.drop(gone);
  }

  /**
   * A group with enemies in sight marks danger and turns away. If they are on
   * top of it and at least as many, it runs home; a bigger group holds.
   */
  private reactToContact(game: Game): boolean {
    let acted = false;
    for (const g of [...this.groups]) {
      const c = this.center(game, g);
      if (!c) continue;
      let near = 0;
      let close = 0;
      let cx = 0;
      let cy = 0;
      for (const o of game.soldiers) {
        if (o.owner === this.self || !isFaction(o.owner)) continue;
        const d = dist(o, c);
        if (d > UNIT_SIGHT * 0.85) continue;
        near += 1;
        cx += o.x;
        cy += o.y;
        if (d < FIGHT_RADIUS * 3 + g.ids.length * 2) close += 1;
      }
      if (near === 0) continue;
      const at = { x: cx / near, y: cy / near };
      if (!this.inDanger(at)) {
        this.danger.push({ x: at.x, y: at.y, r: UNIT_SIGHT * 1.6, until: game.clock + DANGER_SECS });
      }
      // Chased: still on top of us after stepping back (and not outnumbering them).
      const fled = g.fledAt != null && game.clock < g.fledAt + FLEE_SECS * 2;
      if (fled && close > 0 && near >= g.ids.length) {
        if (this.recall(game, [...g.ids])) acted = true;
        continue;
      }
      if (g.fleeUntil != null && game.clock < g.fleeUntil) continue; // already stepping back
      // Step back, away from them; then explore somewhere else (danger avoided).
      const dx = c.x - at.x;
      const dy = c.y - at.y;
      const d = Math.hypot(dx, dy) || 1;
      const away = {
        x: Math.max(20, Math.min(WORLD_W - 20, c.x + (dx / d) * UNIT_SIGHT * 1.8)),
        y: Math.max(20, Math.min(WORLD_H - 20, c.y + (dy / d) * UNIT_SIGHT * 1.8)),
      };
      g.goal = away;
      g.best = dist(c, away);
      g.stallAt = game.clock;
      g.fleeUntil = game.clock + FLEE_SECS;
      g.fledAt = game.clock;
      game.redirectParty(g.ids, away);
      acted = true;
    }
    return acted;
  }

  private inDanger(p: Point): boolean {
    return this.danger.some((d) => dist(p, d) < d.r);
  }

  /** Our base the army would defend first (the biggest garrison). */
  private anchor(game: Game, lands: Territory[]): Territory | null {
    let best: Territory | null = null;
    let most = -1;
    for (const t of lands) {
      const n = game.garrison(t.id).length;
      if (n > most) {
        most = n;
        best = t;
      }
    }
    return best;
  }

  /** Seconds until the nearest enemy soldier we can see reaches one of our bases. */
  private threatEta(game: Game, lands: Territory[]): number {
    let eta = Infinity;
    for (const s of game.soldiers) {
      if (s.owner === this.self || !isFaction(s.owner)) continue;
      if (!game.fog.sees(this.self, s.x, s.y)) continue;
      for (const t of lands) eta = Math.min(eta, Math.max(0, dist(s, t.center) - t.perimeterR) / ARMY_SPEED);
    }
    return eta;
  }

  /** Base that can spare `n` more scouts while keeping the reserve home. */
  private launchBase(game: Game, lands: Territory[], reserve: number, n: number): Territory | null {
    const free = lands.map((t) => ({
      t,
      n: game.freeGarrison(t.id).filter((s) => s.kind === "troop" && !s.marchPt && s.state !== "eject").length,
    }));
    const total = free.reduce((a, b) => a + b.n, 0);
    if (total - n < reserve) return null;
    free.sort((a, b) => b.n - a.n);
    const top = free[0];
    if (!top || top.n < n + 1) return null;
    return top.t;
  }

  /**
   * Unknown ground worth walking to: unknown cells that touch explored ground,
   * each scored by how much unknown it would reveal. Skips enemy outer rings
   * and danger marks.
   */
  private frontier(game: Game, foes: Territory[]): { x: number; y: number; gain: number }[] {
    const fog = game.fog;
    const { cols, rows } = fog;
    const unknown = fog.unknownMask(this.self);
    // Summed-area table of unknown cells for fast "how much would this reveal".
    const W = cols + 1;
    const sat = new Int32Array(W * (rows + 1));
    for (let r = 0; r < rows; r++) {
      let run = 0;
      for (let c = 0; c < cols; c++) {
        run += unknown[r * cols + c];
        sat[(r + 1) * W + c + 1] = sat[r * W + c + 1] + run;
      }
    }
    const boxSum = (c0: number, r0: number, c1: number, r1: number): number => {
      c0 = Math.max(0, c0);
      r0 = Math.max(0, r0);
      c1 = Math.min(cols - 1, c1);
      r1 = Math.min(rows - 1, r1);
      if (c1 < c0 || r1 < r0) return 0;
      return sat[(r1 + 1) * W + c1 + 1] - sat[r0 * W + c1 + 1] - sat[(r1 + 1) * W + c0] + sat[r0 * W + c0];
    };
    const out: { x: number; y: number; gain: number }[] = [];
    const step = 2;
    for (let r = 0; r < rows; r += step) {
      for (let c = 0; c < cols; c += step) {
        const i = r * cols + c;
        if (!unknown[i]) continue;
        // Touches explored ground?
        const edge =
          (c > 0 && !unknown[i - 1]) ||
          (c < cols - 1 && !unknown[i + 1]) ||
          (r > 0 && !unknown[i - cols]) ||
          (r < rows - 1 && !unknown[i + cols]);
        if (!edge) continue;
        const x = (c + 0.5) * FOG_CELL;
        const y = (r + 0.5) * FOG_CELL;
        if (x < 20 || y < 20 || x > WORLD_W - 20 || y > WORLD_H - 20) continue;
        const p = { x, y };
        if (this.inDanger(p)) continue;
        if (foes.some((f) => dist(p, f.center) < f.perimeterR * DEFENSE_OUTER_MUL * 1.1)) continue;
        const gain = boxSum(c - GAIN_R, r - GAIN_R, c + GAIN_R, r + GAIN_R);
        if (gain < 6) continue;
        out.push({ x, y, gain });
      }
    }
    return out;
  }

  /**
   * Best frontier spot for a group standing at `from`: most new ground per
   * step walked, kept apart from the other groups' goals. Once the enemy is
   * known (or has found us), spots near home count for more.
   */
  private pick(
    cand: { x: number; y: number; gain: number }[],
    from: Point,
    taken: Point[],
    anchor: Territory | null,
    homeFirst: boolean,
  ): Point | null {
    let best: Point | null = null;
    let bestScore = 0;
    for (const p of cand) {
      let score = p.gain / (dist(from, p) + 120);
      for (const g of taken) {
        const d = dist(p, g);
        if (d < SPREAD_R) score *= 0.1 + 0.9 * (d / SPREAD_R) ** 2;
      }
      if (homeFirst && anchor) score /= 1 + dist(p, anchor.center) / 900;
      if (score > bestScore) {
        bestScore = score;
        best = { x: p.x, y: p.y };
      }
    }
    return best;
  }

  private publish(game: Game, info: string): void {
    this.detail = info;
    const scouts: { from: Point; to: Point }[] = [];
    for (const g of this.groups) {
      const c = this.lead(game, g);
      if (c) scouts.push({ from: c, to: g.goal });
    }
    this.debug = {
      owner: this.self,
      scouts,
      danger: this.danger.map((d) => ({ x: d.x, y: d.y, r: d.r })),
      info,
    };
  }
}
