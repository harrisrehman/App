import { DEFENSE_COST, MIN_WALL_LEN } from "./config";
import { dist, pathLength } from "./geo";
import type { Game } from "./engine";
import { isFaction, type Faction, type Owner, type Point, type Soldier, type Territory } from "./types";

export type PlayerRead = {
  aggressive: number;
  defensive: number;
  expander: number;
};

export type Level1ActionScores = {
  attack: number;
  bowmen: number;
  wall: number;
  bowmanWall: number;
};

/** Neutral base on the AI half of the map, closest to AI spawn. */
export function frontNeutral(game: Pick<Game, "territories" | "fog">, self: Faction): Territory | null {
  const home = game.territories.find((t) => t.owner === self);
  const player = game.territories.find((t) => t.owner === "player" && game.fog.seesBase(self, t));
  if (!home) return null;
  let best: Territory | null = null;
  let bestD = Infinity;
  for (const t of game.territories) {
    if (t.owner !== "neutral") continue;
    if (!game.fog.seesBase(self, t)) continue;
    const dAi = dist(t.center, home.center);
    const dPlayer = player ? dist(t.center, player.center) : Infinity;
    if (dAi >= dPlayer) continue;
    if (dAi >= bestD) continue;
    bestD = dAi;
    best = t;
  }
  return best;
}

export function readPlayerTactics(
  game: Pick<Game, "territories" | "soldiers" | "walls" | "fog">,
  ai: Faction,
  /** Seen-motion test (Commander). When given, orders (toId) are never read. */
  approaching?: (s: Soldier, t: Territory) => boolean,
): PlayerRead {
  const seen = (x: number, y: number): boolean => game.fog.explored(ai, x, y);
  /** Explored ground stays live, so soldiers here are where they are now. */
  const inSight = (x: number, y: number): boolean => game.fog.sees(ai, x, y);
  const playerBases = game.territories.filter((t) => t.owner === "player" && game.fog.seesBase(ai, t)).length;
  const playerWalls = game.walls.filter(
    (w) => w.owner === "player" && w.path.some((p) => seen(p.x, p.y)),
  ).length;
  const playerGunners = game.soldiers.filter(
    (s) => s.owner === "player" && s.kind === "gunner" && inSight(s.x, s.y),
  ).length;
  let marchOnAi = 0;
  let incomingAi = 0;
  if (approaching) {
    const mine = game.territories.filter((t) => t.owner === ai);
    for (const s of game.soldiers) {
      if (s.owner !== "player" || !inSight(s.x, s.y)) continue;
      if (!mine.some((t) => approaching(s, t))) continue;
      marchOnAi += 1;
      incomingAi += 1;
    }
  }
  for (const s of approaching ? [] : game.soldiers) {
    if (s.owner !== "player" || s.toId == null || !inSight(s.x, s.y)) continue;
    const dest = game.territories[s.toId];
    if (!dest) continue;
    if (dest.owner === ai) {
      if (s.state === "march" || s.state === "strike") marchOnAi += 1;
      incomingAi += 1;
    }
  }
  const aggressive = Math.min(1, marchOnAi * 0.22 + incomingAi * 0.12);
  const defensive = Math.min(1, playerWalls * 0.32 + playerGunners * 0.07);
  const expander = Math.min(1, Math.max(0, playerBases - 1) * 0.45 + (playerBases > 1 ? 0.2 : 0));
  return { aggressive, defensive, expander };
}

export function scoreLevel1Actions(read: PlayerRead, ownsFront: boolean): Level1ActionScores {
  if (!ownsFront) {
    return { attack: 0, bowmen: 0, wall: 0, bowmanWall: 0 };
  }
  const attack = 0.25 + read.aggressive * 0.55 + read.expander * 0.25 - read.defensive * 0.15;
  const bowmen = 0.2 + read.aggressive * 0.45 + read.defensive * 0.15 - read.expander * 0.1;
  const wall = 0.15 + read.aggressive * 0.35 + read.expander * 0.2 - read.defensive * 0.25;
  const bowmanWall = 0.1 + read.aggressive * 0.58 + read.defensive * 0.12 - read.expander * 0.08;
  return { attack, bowmen, wall, bowmanWall };
}

/** Vertical wall blocking the west approach toward the AI. */
export function level1WallPath(home: Territory, span = 150): Point[] {
  const cy = home.center.y;
  const x = home.center.x - 170;
  return [
    { x, y: cy - span },
    { x, y: cy + span },
  ];
}

export function validWallPath(path: Point[]): boolean {
  return path.length >= 2 && pathLength(path) >= MIN_WALL_LEN;
}

export function pickHarassTarget(game: Pick<Game, "territories" | "fog">, self: Faction): Territory | null {
  const mine = game.territories.filter((t) => t.owner === self);
  if (mine.length === 0) return null;
  const foes = game.territories.filter((t) => t.owner === "player");
  if (foes.length === 0) return null;
  let best: Territory | null = null;
  let bestD = Infinity;
  for (const f of foes) {
    if (!game.fog.seesBase(self, f)) continue;
    const d = Math.min(...mine.map((m) => dist(m.center, f.center)));
    if (d < bestD) {
      bestD = d;
      best = f;
    }
  }
  return best;
}

export function harassMinTroops(read: PlayerRead, totalSpare = 0): number {
  let min = read.aggressive > 0.55 ? 3 : read.aggressive > 0.3 ? 4 : 5;
  if (totalSpare >= 14) min = Math.max(3, min - 1);
  if (totalSpare >= 22) min = 3;
  return min;
}

function nearestDist(t: Territory, others: Territory[]): number {
  let best = 9999;
  for (const o of others) {
    const d = dist(t.center, o.center);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Unowned base with no garrison. Closer empty land scores higher, including
 * the base on the player's side when they have not taken it.
 */
export function bestEmptyNeutral(
  territories: Territory[],
  self: Faction,
  garrisonOf: (id: number) => number,
  skip: (t: Territory) => boolean = () => false,
): Territory | null {
  const mine = territories.filter((t) => t.owner === self);
  if (mine.length === 0) return null;
  const foes = territories.filter((t) => isFaction(t.owner) && t.owner !== self);
  let best: Territory | null = null;
  let bestScore = -Infinity;
  for (const t of territories) {
    if (t.owner !== "neutral") continue;
    if (garrisonOf(t.id) > 0) continue;
    if (skip(t)) continue;
    const dSelf = nearestDist(t, mine);
    const dFoe = foes.length === 0 ? 9999 : nearestDist(t, foes);
    const score = 1400 / (dSelf + 30) + Math.max(0, dFoe - dSelf) / 120;
    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }
  return best;
}

/** Spare is a real army that can crack this base, not a raid. */
export function canOverwhelm(spare: number, need: number, hold: number): boolean {
  return spare >= 16 && spare >= need && spare >= hold * 2 + 8;
}

export function incomingToBase(game: Game, baseId: number, owner: Owner): number {
  return game.incoming(baseId, owner);
}

/** AI-favored progress: new captures or HP chipped off enemy-owned bases (not neutrals). */
export function aiFavorableProgress(
  prev: { lands: number; foeDamage: number },
  next: { lands: number; foeDamage: number },
): boolean {
  return next.lands > prev.lands || next.foeDamage > prev.foeDamage;
}

export function aiProgressMetrics(
  territories: Territory[],
  self: Faction,
  baseHealth: number,
): { lands: number; foeDamage: number } {
  let lands = 0;
  let foeDamage = 0;
  for (const t of territories) {
    if (t.owner === self) lands += 1;
    else if (t.owner !== "neutral" && t.owner !== self) foeDamage += Math.max(0, baseHealth - t.health);
  }
  return { lands, foeDamage };
}

export function stagnationTier(staleSec: number, tier1: number, tier2: number): 0 | 1 | 2 {
  if (staleSec >= tier2) return 2;
  if (staleSec >= tier1) return 1;
  return 0;
}

/** Shift Level 1 plan toward offense when the match is dragging. */
export function stagnationActionBoost(tier: 0 | 1 | 2, scores: Level1ActionScores): Level1ActionScores {
  if (tier === 0) return scores;
  if (tier === 1) {
    return {
      attack: scores.attack + 0.28,
      bowmen: Math.max(0, scores.bowmen - 0.12),
      wall: Math.max(0, scores.wall - 0.22),
      bowmanWall: Math.max(0, scores.bowmanWall - 0.08),
    };
  }
  return {
    attack: scores.attack + 0.55,
    bowmen: Math.max(0, scores.bowmen - 0.25),
    wall: 0,
    bowmanWall: 0,
  };
}
