import {
  AI_MAX_WAIT,
  AI_MIN_WAIT,
  ARMY_SPEED,
  DEFENSE_COST,
  DEFENSE_OUTER_MUL,
  GUNNER_SIGHT_MUL,
  MAP_SCALE,
  MIN_WALL_LEN,
  SOLDIER_GAP,
  SPAWN_INTERVAL,
  WORLD_H,
  WORLD_W,
  rules,
} from "./config";
import {
  BASE_SIGHT,
  angleGap,
  SCOUT_LEG,
  SCOUT_PROBE_WAIT,
  UNIT_SIGHT,
  forwardHiddenScore,
  nextScoutPoint,
  partyShouldRetreat,
  pickScoutLaunch,
  scoutPartyPlan,
  scoutShare,
  claudeShare,
  scoutPartySizeForLegs,
  scoutWithdrawGoal,
  spreadBearings,
} from "./fog";
import { dist } from "./geo";
import {
  bestEmptyNeutral,
  canOverwhelm,
  frontNeutral,
  harassMinTroops,
  pickHarassTarget,
  readPlayerTactics,
  aiFavorableProgress,
  aiProgressMetrics,
  scoreLevel1Actions,
  stagnationActionBoost,
  stagnationTier,
  validWallPath,
  type Level1ActionScores,
} from "./level1Ai";
import { randRange } from "./rng";
import { FrontierExplorer } from "./frontierExplore";
import type { Game } from "./engine";
import { isFaction, type Difficulty, type Faction, type Point, type Soldier, type Territory } from "./types";

type Picket = { ids: number[]; foeId: number; post: Point; backUntil: number };

/** Most enemy bases watched by pickets. */
const PICKET_MAX = 2;

type ScoutParty = {
  bearing: number;
  ids: number[];
  watchUntil?: number;
  watchFoeDist?: number;
  threatBearing?: number;
  /** Earliest clock time this party may pick a new frontier target. */
  planAt?: number;
};

/** Seconds between frontier re-plans for one party. */
const SCOUT_REPLAN = 0.4;
/** Seconds between scout headcount top-ups (was every frame). */
const SCOUT_TOPUP_EVERY = 1.5;

/** Out in the field on a hold point, not marching, not on a wall, not at home. */
function fieldParked(s: Soldier): boolean {
  return !!s.marchPt && s.toId == null && s.wallId == null && (s.state === "idle" || s.state === "defend");
}

type ReactWall = { wallId: number; bearing: number; lastThreat: number };

function wallLength(path: readonly Point[]): number {
  let n = 0;
  for (let i = 1; i < path.length; i++) n += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
  return n;
}

const SCOUT_CHASE_GAIN = 28;
/** Reactive spear walls one base may hold (one per attack group). */
const WALL_MAX_PER_BASE = 4;
/** Attackers this far apart in bearing (radians) are separate groups. */
const WALL_GROUP_GAP = 0.35;
/** Spears a base keeps home when it posts a reactive spear wall. */
const WALL_HOME_KEEP = 5;
/** Seen attackers needed before a base can call a last stand. */
const LAST_STAND_MIN = 5;
/** A marching wave turns back only when seen foes reach this multiple of it... */
const WAVE_RETREAT_RATIO = 1.6;
/** ...and outnumber it by at least this many. */
const WAVE_RETREAT_MARGIN = 4;
const RAID_COMMIT_SEC = 9;
const RAID_RECALL_PAUSE_SEC = 7;
const RAID_COMMIT_RETREAT_RATIO = 2.35;
const RAID_COMMIT_RETREAT_MARGIN = 9;

export function waveRetreatThreshold(force: number, committing: boolean): number {
  const ratio = committing ? RAID_COMMIT_RETREAT_RATIO : WAVE_RETREAT_RATIO;
  const margin = committing ? RAID_COMMIT_RETREAT_MARGIN : WAVE_RETREAT_MARGIN;
  return Math.max(force * ratio, force + margin);
}
/** Other bases within this range send spare spears to a reactive wall. */
const WALL_HELP_RANGE = 650 * MAP_SCALE;
/** Reactive wall front line, in units; extra crew stacks in ranks behind. */
const WALL_MIN_FRONT = 4;
/** Wall shape: front ~3x the depth, so a bigger crew makes it wider AND deeper. No size cap. */
const WALL_ASPECT = 3;

/** Ranks deep for a crew of `n` (12 -> 2, 32 -> 4, 100 -> 6, 300 -> 10). */
/** No rank limit: crews deepen into rows instead of widening the wall. */
const WALL_ANY_DEPTH = 999;

function wallDepth(n: number): number {
  return Math.max(1, Math.ceil(Math.sqrt(Math.max(1, n) / WALL_ASPECT)));
}

// Map-distance tuning scales with the map (MAP_SCALE); sight ranges do not.
const GREY_RANGE = 580 * MAP_SCALE;
const CONTEST_RANGE = 500 * MAP_SCALE;
const POACH = 70 * MAP_SCALE;
const PULL_SPAN = 380 * MAP_SCALE;
const SNATCH_RANGE = 340 * MAP_SCALE;
/** Counter snatch: seen wave at least this big. */
const COUNTER_WAVE_MIN = 8;
/** Counter snatch: our force must beat the estimated hold by this factor. */
const COUNTER_EDGE = 1.4;
/** Counter snatch: seconds before the same target is tried again. */
const COUNTER_COOLDOWN = 12;
/** A seen enemy army standing this close (x our ring) to a base is a threat too. */
const LURK_RINGS = 9;
/** Seconds scouts stay home after being called in to fill a short wall. */
const SCOUT_CALL_HOLD = 15;
/** Seconds between sacrifice scout runs. */
const SACRIFICE_EVERY = 75;
/** An enemy base within this of the sender or target makes Capture empty keep more back. */
const ENEMY_NEAR_R = 900 * MAP_SCALE;
/** Snipe when a contested empty base is down to this share of its health (or 2). */
const SNIPE_HEALTH = 0.4;
/** Fewer seen attackers than this never turn a march around. */
const HOME_CALL_MIN = 3;
/** Seconds new outbound sends stay blocked after a base was seen short of defenders. */
const HOME_CALL_HOLD = 3;
/** Extra bodies sent with a neutral capture, for losses on the way. */
const CAPTURE_SLACK = 2;
/** Lost forts within this range of home trigger the recapture playbook. */
const RECAPTURE_NEAR = 500 * MAP_SCALE;
const RECAPTURE_BRUTE_TRIES = 3;
const RECAPTURE_ALLIN_TRIES = 2;
const RECAPTURE_BUILDUP_TRIES = 8;
const RECAPTURE_BUILDUP_WAIT_LO = 2.2;
const RECAPTURE_BUILDUP_WAIT_HI = 4.8;
const RECAPTURE_MUSTER_CHANCE = 0.82;

export type AiPace = {
  thinkLo: number;
  thinkHi: number;
  defendLo: number;
  defendHi: number;
  planSkip: number;
  greyRange: number;
  attackRange: number;
  startupWait: number;
};

export function stagnationPace(game: Pick<Game, "difficulty">): { tier1: number; tier2: number } {
  if (game.difficulty === "easy") return { tier1: 42, tier2: 78 };
  if (game.difficulty === "hard") return { tier1: 20, tier2: 38 };
  return { tier1: 28, tier2: 52 };
}

export function aiPace(game: Pick<Game, "level" | "difficulty">): AiPace {
  if (game.difficulty === "hard") {
    return {
      thinkLo: 0.45,
      thinkHi: 0.9,
      defendLo: 0.35,
      defendHi: 0.6,
      planSkip: 0,
      greyRange: GREY_RANGE,
      attackRange: SNATCH_RANGE,
      startupWait: 0.8,
    };
  }
  if (game.difficulty === "easy") {
    return {
      thinkLo: 3.5,
      thinkHi: 6.2,
      defendLo: 1.4,
      defendHi: 2.4,
      planSkip: 0.45,
      greyRange: 420 * MAP_SCALE,
      attackRange: 380 * MAP_SCALE,
      startupWait: 2.4,
    };
  }
  return {
    thinkLo: AI_MIN_WAIT,
    thinkHi: AI_MAX_WAIT,
    defendLo: 0.55,
    defendHi: 0.95,
    planSkip: 0,
    greyRange: GREY_RANGE,
    attackRange: SNATCH_RANGE,
    startupWait: 1.8,
  };
}

/** Garrison to keep at `home` when marching on a neutral (not the capture headcount). */
export function expandHomeReserve(opts: {
  travelSec: number;
  freeGarrison: number;
  marchingOut: number;
  isMainBase: boolean;
  baseCount: number;
  foesNearHome: number;
  spawnInterval?: number;
}): number {
  const si = opts.spawnInterval ?? SPAWN_INTERVAL;
  const { freeGarrison, marchingOut, isMainBase, baseCount, foesNearHome, travelSec } = opts;
  let keep = isMainBase ? 3 : 2;
  keep += Math.ceil((travelSec / si) * 0.72);
  keep += Math.min(5, Math.floor(travelSec / 9));
  keep += Math.min(4, foesNearHome);
  if (baseCount > 1) keep += isMainBase ? 2 : 1;
  keep -= Math.floor(marchingOut * 0.35);
  keep = Math.max(isMainBase ? 3 : 2, keep);
  const present = freeGarrison + marchingOut;
  return Math.min(present - 1, Math.max(keep, 1));
}

export function scoreGrey(dSelf: number, dFoe: number, secured: boolean, maxRange = GREY_RANGE): number {
  if (secured) return -1;
  if (dSelf > maxRange) return -1;
  if (dFoe + POACH < dSelf && dSelf > 240 * MAP_SCALE) return -1;
  return 900 / (dSelf + 50) + (dFoe - dSelf) / 70;
}

export type SeekCall = "explore" | "capture" | "fallback" | "attack" | "hold";

/** Fog-only choice. Counts must already exclude anything still hidden. */
export function seekCall(seenEnemies: number, ownForce: number, emptyBases: number, roll: number): SeekCall {
  if (seenEnemies > ownForce) return "fallback";
  if (emptyBases > 0 && roll < 0.85) return "capture";
  if (seenEnemies > 0 && seenEnemies < ownForce) return "attack";
  if (seenEnemies === 0) return "explore";
  return "hold";
}

/**
 * Once any foreign base is revealed, macro plans own the tick.
 * Fall back still wins: a larger visible army is recalled before those plans spend troops.
 */
export function seekYieldsToPlan(knowsForeign: boolean, call: SeekCall): boolean {
  return knowsForeign && call !== "fallback";
}

export function scoreAttack(travel: number, count: number, health: number): number {
  return 1000 / (travel + 60) - count * 5 - health * 0.4;
}

export type AiStrategy =
  | "waiting"
  | "defend"
  | "expand"
  | "empty"
  | "harass"
  | "bows"
  | "wall"
  | "bowWall"
  | "bowGuard"
  | "push"
  | "stale"
  | "grey"
  | "snatch"
  | "contest"
  | "explore"
  | "capture"
  | "fallback"
  | "strike"
  | "recapture"
  | "recaptureAll"
  | "recaptureDrop"
  | "recaptureMuster"
  | "recaptureWave"
  | "claudeExplore"
  | "frontierClaude"
  | "picket"
  | "counterSnatch"
  | "sacrifice"
  | "snipe";

export type RecapturePhase = "brute" | "buildup" | "wave" | "allin" | "abandoned";

type RecaptureTarget = {
  phase: RecapturePhase;
  tries: number;
  lostAt: number;
  distant: boolean;
  waveGoal: number;
};

/** Short HUD labels for the opponent commander playbook. */
export const AI_STRATEGY_LABEL: Record<AiStrategy, string> = {
  waiting: "Scouting",
  defend: "Reinforcing",
  expand: "Take neutral",
  empty: "Grab empty base",
  harass: "Harass",
  bows: "Train bowmen",
  wall: "Troop wall",
  bowWall: "Bowman wall",
  bowGuard: "Bow guard",
  push: "Mass attack",
  stale: "Breakthrough",
  grey: "Contest grey",
  snatch: "Snatch base",
  contest: "Fight for grey",
  explore: "Explore",
  capture: "Capture empty",
  fallback: "Fall back",
  strike: "Attack",
  recapture: "Reclaim base",
  recaptureAll: "All-in reclaim",
  recaptureDrop: "Forgo base",
  recaptureMuster: "Muster reclaim",
  recaptureWave: "Reclaim wave",
  claudeExplore: "Claude explore",
  frontierClaude: "Frontier explore",
  picket: "Post picket",
  counterSnatch: "Counter snatch",
  sacrifice: "Sacrifice scout",
  snipe: "Snipe base",
};

export type PlayId =
  | "explore"
  | "snipe"
  | "allHome"
  | "wallLinger"
  | "wallMulti"
  | "captureNeutral"
  | "sacrifice"
  | "scoutReserve"
  | "scoutRecall"
  | "scoutResponse"
  | "scoutDanger"
  | "scoutSpotted"
  | "callHome"
  | "reclaimAllIn"
  | "lastStand"
  | "wallParked"
  | "wallHelp"
  | "wallCallIn"
  | "wallFirst"
  | "counterSnatch"
  | "claudeExplore"
  | "frontierClaude"
  | "defend"
  | "fallback"
  | "capture"
  | "contest"
  | "harass"
  | "attack"
  | "snatch"
  | "bows"
  | "wall"
  | "bowWall"
  | "bowGuard"
  | "stale"
  | "recapture";

export type PlaybookEntry = { id: PlayId; name: string; blurb: string };

/**
 * Hidden from the game (code kept): replaced by Frontier Claude exploring.
 * Not in PLAYBOOK, so they never show, never turn on, and saved groups drop them.
 * Move a row back into PLAYBOOK to bring it back.
 */
export const HIDDEN_PLAYS: PlaybookEntry[] = [
  {
    // Paused for now. Move this row into PLAYBOOK to turn it back on.
    id: "counterSnatch",
    name: "Counter snatch",
    blurb:
      "When a big wave hits us, the wall fills first; then spare troops from calm bases take the base the wave left behind, only if they clearly outnumber what is left there (judged from what was seen).",
  },
  {
    id: "explore",
    name: "Explore",
    blurb: "Scouts into fog; with Fall back, they peel and resume if foes do not chase.",
  },
  {
    id: "claudeExplore",
    name: "Claude explore",
    blurb:
      "Claude's take: heavy scouting until the enemy is found, then a home guard stays, pickets watch enemy bases. Once the map is explored, scouts go home. Replaces Explore when both are on.",
  },
];

/** The strategy list before the Dec 2026 rework (kept: retired rows are hidden, code stays). */
const PLAYBOOK_V1: PlaybookEntry[] = [
  {
    id: "frontierClaude",
    name: "Frontier Claude exploring",
    blurb:
      "Up to 10 solo scouts walk to the edge of the known map, spread apart. Up to half the army at the very start (never more than half); exploring fades as the game goes on and the map fills in. 2 stay home.",
  },
  {
    id: "scoutReserve",
    name: "Scout: home reserve",
    blurb: "With Frontier: once the enemy is found, enough stay home to hold off the biggest army the enemy has shown.",
  },
  {
    id: "scoutRecall",
    name: "Scout: recall on attack",
    blurb: "With Frontier: a base under attack calls back every scout that can get home before the attackers.",
  },
  {
    id: "scoutResponse",
    name: "Scout: response time",
    blurb: "With Frontier: far scouts don't count as defense; if home is short, the nearest scouts come back first.",
  },
  {
    id: "scoutDanger",
    name: "Scout: danger marks",
    blurb: "With Frontier: a scout that runs into enemies marks the spot dangerous for 45s and turns away, or runs home if outnumbered.",
  },
  {
    id: "scoutSpotted",
    name: "Scout: spotted caution",
    blurb: "With Frontier: enemies seen near our base ('they found us'): fewer scouts go out and 2 more stay home, for 90s.",
  },
  { id: "defend", name: "Reinforce", blurb: "Sends help to a base that is under attack." },
  {
    id: "lastStand",
    name: "Last stand",
    blurb: "A seen attack big enough to take a base: every other calm base sends ALL its spears there (no reserve).",
  },
  { id: "fallback", name: "Fall back", blurb: "Pulls a marching wave home when the enemy has clearly more soldiers in sight of it." },
  {
    id: "callHome",
    name: "Call marches home",
    blurb: "A base is threatened and short: troops marching elsewhere turn around and come back to it.",
  },
  { id: "capture", name: "Take empty", blurb: "Captures a base that nobody owns." },
  { id: "contest", name: "Contest", blurb: "Fights for a neutral base the enemy is also taking." },
  { id: "harass", name: "Harass", blurb: "Raids with a small force." },
  { id: "attack", name: "Attack", blurb: "Marches a large army at an enemy base." },
  { id: "snatch", name: "Snatch", blurb: "Grabs an enemy base that is almost empty." },
  { id: "bows", name: "Bowmen", blurb: "Turns spare soldiers into bowmen." },
  {
    id: "wall",
    name: "Spear wall",
    blurb:
      "Seen enemies walking at a base: a short, deep spear wall just outside its ring, as wide as their front. Whole crew fights when they get close. Uses only that base's spare spears.",
  },
  {
    id: "wallParked",
    name: "Wall: parked army",
    blurb: "With Spear wall: an enemy army standing or passing near a base (within 9 rings) also gets a wall, not only one walking at it.",
  },
  {
    id: "wallHelp",
    name: "Wall: nearby help",
    blurb: "With Spear wall: calm bases nearby send their spare spears to the wall (each keeps 5 at home).",
  },
  {
    id: "wallCallIn",
    name: "Wall: call-in",
    blurb: "With Spear wall: wall still short, so every other calm base (any distance) sends spares, then the scouts are called home for 15s.",
  },
  {
    id: "wallFirst",
    name: "Wall first",
    blurb: "With Spear wall: while a wall is short, or a big enemy army is in the field nearby, nearby bases send troops nowhere else.",
  },
  { id: "bowWall", name: "Bowman wall", blurb: "Builds a wall of bowmen." },
  {
    id: "bowGuard",
    name: "Bow guard",
    blurb: "Turns surplus spearmen into base-defense bowmen, one at a time, kept behind a spear screen.",
  },
  { id: "stale", name: "Breakthrough", blurb: "Changes plan when nothing has worked for a while." },
  { id: "recapture", name: "Reclaim", blurb: "Tries to take back a lost base: a quick strike or a mustered wave." },
  {
    id: "reclaimAllIn",
    name: "Reclaim: all-in",
    blurb: "With Reclaim: when the wave fails or can't be funded, empty every base for one last try before giving the base up.",
  },
];

/**
 * Rows in the strategy dropdown (the user's 11, Dec 2026). Only active rows run.
 * Everything else is in HIDDEN_PLAYS / RETIRED_PLAYS: hidden, never on, code kept.
 */
export const PLAYBOOK: PlaybookEntry[] = [
  {
    id: "frontierClaude",
    name: "1. Exploration",
    blurb:
      "Solo scouts walk to the edge of the known map, spread apart (Frontier exploring). Once the map is mostly explored only 5 keep going to spots worth seeing; when nothing worth revealing is left (only tiny patches), all come home.",
  },
  {
    id: "scoutDanger",
    name: "2. Scouts fall back",
    blurb: "A scout that runs into enemies marks the spot dangerous for 15s and steps back, then explores somewhere else. Chased: it runs home.",
  },
  {
    id: "scoutRecall",
    name: "3. Scouts defend home",
    blurb: "A base under attack: every scout that can get home before the attackers do goes straight back.",
  },
  {
    id: "allHome",
    name: "4. All home to defend",
    blurb: "A base is short and likely to fall: every unit comes back (marching troops turn around, scouts come home, calm bases send all their spears).",
  },
  {
    id: "wall",
    name: "5. Defense wall",
    blurb: "Enemy group seen coming at a base (or attacking it): a spear wall between the inner ring and the 2nd (invisible) ring, as wide as their front, extra crew as rows behind. Nearby bases add their spares.",
  },
  {
    id: "defend",
    name: "6. Reinforce bases",
    blurb: "Bases under attack (one or several) get help from bases with extra, which keep enough to hold themselves.",
  },
  {
    id: "wallLinger",
    name: "7. Wall holds",
    blurb: "With Defense wall: the attackers stop, the wall stays until they leave, plus 12s just in case. Off: the wall breaks up as soon as they stop coming.",
  },
  {
    id: "wallMulti",
    name: "8. Multi-direction walls",
    blurb: "With Defense wall: attacked from several directions, one wall per direction (up to 4). Off: one wall, facing the biggest group.",
  },
  {
    id: "bows",
    name: "9. Bowmen",
    blurb: "Trains bowmen only while no base is under attack and a base has enough units to survive an attack.",
  },
  {
    id: "captureNeutral",
    name: "10. Capture empty",
    blurb: "No attack and no enemy army in sight: sends 10-15 (by distance and health) to take a base nobody owns, keeping a reserve. Closer to the main base = smaller reserve; a known enemy base near the sender or the target = bigger reserve and more left in the new base.",
  },
  {
    id: "sacrifice",
    name: "11. Sacrifice scouts",
    blurb: "Every ~75s, 1-3 units walk to a known enemy base and circle it, to count its army and find its other bases. They may not come back.",
  },  {
    id: "snipe",
    name: "12. Snipe contested base",
    blurb: "The enemy is going for an empty base too: wait until its health is worn down, then send just enough to take it (health + 2). Cheap but risky: a fight often starts there.",
  },

];

/** Old rows not in the new list: hidden, never on, code kept. */
export const RETIRED_PLAYS: PlaybookEntry[] = PLAYBOOK_V1.filter((p) => !PLAYBOOK.some((q) => q.id === p.id));

const PLAY_OF: Record<AiStrategy, PlayId> = {
  waiting: "explore",
  explore: "explore",
  defend: "defend",
  fallback: "fallback",
  empty: "capture",
  capture: "capture",
  expand: "capture",
  grey: "capture",
  contest: "contest",
  harass: "harass",
  strike: "attack",
  push: "attack",
  snatch: "snatch",
  bows: "bows",
  wall: "wall",
  bowWall: "bowWall",
  bowGuard: "bowGuard",
  stale: "stale",
  recapture: "recapture",
  recaptureAll: "recapture",
  recaptureDrop: "recapture",
  recaptureMuster: "recapture",
  recaptureWave: "recapture",
  claudeExplore: "claudeExplore",
  frontierClaude: "frontierClaude",
  picket: "claudeExplore",
  counterSnatch: "counterSnatch",
  sacrifice: "sacrifice",
  snipe: "snipe",
};

const activePlays = new Set<PlayId>();
let playOrdersGen = 0;

export function playActive(id: PlayId): boolean {
  return activePlays.has(id);
}

export function anyPlayActive(): boolean {
  return activePlays.size > 0;
}

export function allPlaysActive(): boolean {
  return activePlays.size === PLAYBOOK.length;
}

export function playbookGeneration(): number {
  return playOrdersGen;
}

export function setPlayActive(id: PlayId, on: boolean): void {
  const was = activePlays.has(id);
  if (on) activePlays.add(id);
  else activePlays.delete(id);
  if (activePlays.has(id) !== was) playOrdersGen += 1;
}

/** Flip every row together. One change, so the AI replans once. */
export function setAllPlays(on: boolean): void {
  let changed = false;
  for (const play of PLAYBOOK) {
    const was = activePlays.has(play.id);
    if (on) activePlays.add(play.id);
    else activePlays.delete(play.id);
    if (activePlays.has(play.id) !== was) changed = true;
  }
  if (changed) playOrdersGen += 1;
}

/** Exactly these rows on, the rest off. One change, so the AI replans once. */
export function setActivePlays(ids: readonly PlayId[]): void {
  const want = new Set(ids.filter((id) => PLAYBOOK.some((p) => p.id === id)));
  let changed = false;
  for (const play of PLAYBOOK) {
    const was = activePlays.has(play.id);
    if (want.has(play.id)) activePlays.add(play.id);
    else activePlays.delete(play.id);
    if (activePlays.has(play.id) !== was) changed = true;
  }
  if (changed) playOrdersGen += 1;
}

/** The rows that are on right now, in playbook order. */
export function activePlayIds(): PlayId[] {
  return PLAYBOOK.filter((p) => activePlays.has(p.id)).map((p) => p.id);
}

export function strategyAllowed(key: AiStrategy): boolean {
  return activePlays.has(PLAY_OF[key]);
}

/** Near losses get rushed; far ones use the wave playbook. */
export function recaptureIsNear(distToAnchor: number): boolean {
  return distToAnchor < RECAPTURE_NEAR;
}

/** Troops to bank before marching on a distant lost fort. */
export function recaptureWaveGoal(
  travelSec: number,
  need: number,
  baseHealth: number,
  spawnInterval: number,
): number {
  const marchSpawns = travelSec / spawnInterval;
  return Math.ceil(need + marchSpawns * 0.7 + baseHealth + 2);
}

export class Commander {
  wait = 1.8;
  lastTarget = -1;
  repeats = 0;
  age = 0;
  harassCd = 0;
  /** Per target (`b{id}`): recall ignored until this clock (raid commit). */
  private waveCommitUntil = new Map<string, number>();
  /** Per target: do not launch another small raid until this clock. */
  private waveRaidPausedUntil = new Map<string, number>();
  private progressLand = 0;
  private progressDamage = 0;
  private progressAt = 0;
  private lastStaleTier: 0 | 1 | 2 = 0;
  /** Rotates playbook when stagnation deepens without a favorable tick. */
  private staleShift = 0;
  staleTier: 0 | 1 | 2 = 0;
  strategy: AiStrategy = "waiting";
  /** Shown instead of the playbook label when this side has no orders. */
  private quietLabel: string | null = null;
  /** Exploring parties. Each party shares one bearing and one goal. */
  private scoutParties: ScoutParty[] = [];
  /** Frontier Claude exploring: solo scouts to the edge of the known map. */
  private readonly frontier: FrontierExplorer;
  private scoutTopUpAt = 0;
  /** Spear wall: one reactive wall per threatened base. */
  private reactWalls = new Map<number, ReactWall[]>();
  private wallCheckAt = 0;
  private standCheckAt = 0;
  /** Marches are checked against threats at home on this clock. */
  private homeCallAt = 0;
  /** A base is short of defenders: no new captures or attacks until this clock. */
  private homeShortUntil = 0;
  /** Base currently calling a last stand, held for a short while. */
  private stand: { baseId: number; until: number } | null = null;
  /** Seen enemy motion: last sampled position and smoothed velocity per unit. */
  private foeTrack = new Map<number, { x: number; y: number; vx: number; vy: number; at: number }>();
  private trackAt = 0;
  /** Per base: visible enemies whose movement is heading at it (rebuilt each sample). */
  private approach = new Map<number, Soldier[]>();
  /** Bow guard: earliest next conversion per base (no bursts). */
  private bowGuardAt = new Map<number, number>();
  /** Where scouts met a bigger force. Frontier picks stay out of these for a while. */
  private dangerZones: { x: number; y: number; r: number; until: number }[] = [];
  /** Bearings a party just fled. New parties avoid them for a while. */
  private quietRays: { bearing: number; until: number }[] = [];
  /** Claude explore: one soldier posted outside each known enemy base. */
  private pickets: Picket[] = [];
  private picketAt = 0;
  /** Walls facing a seen attack and how many they want (refreshed every wall check). */
  private wallNeeds: { baseId: number; want: number; crew: number; size: number; at: Point; stuck?: boolean }[] = [];
  /** Last time each foe base's garrison was in sight: who was home then. */
  private foeSeen = new Map<number, { ids: Set<number>; at: number }>();
  private counterAt = new Map<number, number>();
  private counterCheckAt = 0;
  /** Scouts were called home to fill a wall: no new scouting until then. */
  private scoutHoldUntil = 0;
  private captureAt = 0;
  private sacrificeAt = 0;
  private snipeAt = 0;
  private greyHealth = new Map<number, number>();
  private snipeDone = new Map<number, number>();
  private sacrifices: { ids: number[]; legs: Point[]; goal: Point }[] = [];
  private ownedBaseIds = new Set<number>();
  /** Recently lost nearby bases — brute, then all-in, then write-off. */
  private recapture = new Map<number, RecaptureTarget>();
  /** Last playbook edit this commander has already replanned for. */
  private seenGen = playbookGeneration();

  constructor(readonly self: Faction) {
    this.frontier = new FrontierExplorer(self);
  }

  private allows(id: PlayId): boolean {
    return playActive(id);
  }

  /** Either explore play is on (Claude explore replaces Explore when both are; Frontier replaces both). */
  private exploring(): boolean {
    if (this.frontierMode()) return false;
    return playActive("explore") || playActive("claudeExplore");
  }

  private claudeMode(): boolean {
    return !this.frontierMode() && playActive("claudeExplore");
  }

  private frontierMode(): boolean {
    return playActive("frontierClaude");
  }

  private noteExplore(): void {
    this.noteStrategy(this.claudeMode() ? "claudeExplore" : "explore");
  }

  get strategyLabel(): string {
    if (this.quietLabel) return this.quietLabel;
    const label = AI_STRATEGY_LABEL[this.strategy];
    return this.strategy === "frontierClaude" && this.frontier.detail ? `${label} \u00b7 ${this.frontier.detail}` : label;
  }

  noteStrategy(next: AiStrategy): void {
    this.quietLabel = null;
    this.strategy = next;
  }

  private noteQuiet(): void {
    this.quietLabel = "Idle";
  }

  private level1ActionStrategy(key: keyof Level1ActionScores): AiStrategy {
    if (key === "attack") return "harass";
    if (key === "bowmen") return "bows";
    if (key === "bowmanWall") return "bowWall";
    return "wall";
  }

  private level1PlayOn(key: keyof Level1ActionScores): boolean {
    if (key === "attack") return this.allows("harass");
    if (key === "bowmen") return this.allows("bows");
    if (key === "bowmanWall") return this.allows("bowWall");
    return this.allows("wall");
  }

  reset(): void {
    this.frontier.reset();
    this.wait = 1.8;
    this.lastTarget = -1;
    this.repeats = 0;
    this.age = 0;
    this.harassCd = 0;
    this.progressLand = 0;
    this.progressDamage = 0;
    this.progressAt = 0;
    this.staleTier = 0;
    this.lastStaleTier = 0;
    this.staleShift = 0;
    this.strategy = "waiting";
    this.scoutParties = [];
    this.pickets = [];
    this.picketAt = 0;
    this.wallNeeds = [];
    this.foeSeen.clear();
    this.counterAt.clear();
    this.counterCheckAt = 0;
    this.scoutHoldUntil = 0;
    this.captureAt = 0;
    this.sacrificeAt = 0;
    this.snipeAt = 0;
    this.greyHealth.clear();
    this.snipeDone.clear();
    this.sacrifices = [];
    this.quietRays = [];
    this.dangerZones = [];
    this.bowGuardAt.clear();
    this.reactWalls.clear();
    this.wallCheckAt = 0;
    // Clock-based gates restart with the match clock (Reset sets it back to 0).
    this.scoutTopUpAt = 0;
    this.standCheckAt = 0;
    this.homeCallAt = 0;
    this.homeShortUntil = 0;
    this.foeTrack.clear();
    this.approach.clear();
    this.stand = null;
    this.trackAt = 0;
    this.quietLabel = null;
    this.ownedBaseIds.clear();
    this.recapture.clear();
    this.seenGen = playbookGeneration();
  }

  tick(game: Game, dt: number): void {
    if (game.winner) return;
    this.age += dt;
    this.updateStagnation(game);
    this.harassCd = Math.max(0, this.harassCd - dt);
    if (this.harassCd <= 0 && this.repeats >= 2) {
      this.repeats = 0;
      this.lastTarget = -1;
    }
    const pace = aiPace(game);
    const refreshed = this.seenGen !== playbookGeneration();
    try {
      if (refreshed) {
        this.seenGen = playbookGeneration();
        this.onPlaybookChange(game);
      }
      if (!anyPlayActive()) {
        this.dropOrders(game);
        return;
      }
    if (!refreshed && this.age < pace.startupWait) {
      this.wait = Math.max(this.wait, pace.startupWait - this.age);
      if (this.exploring()) this.noteStrategy("waiting");
      else this.noteQuiet();
      return;
    }
    this.releaseScouts(game);
    if (this.frontierMode() && game.clock < this.scoutHoldUntil) {
      // Scouts were called in to man a wall: stay home for now.
      if (this.frontier.ids().length > 0) this.frontier.release(game);
    } else if (this.frontierMode()) {
      const parts = {
        reserve: this.allows("scoutReserve"),
        recallOnAttack: this.allows("scoutRecall"),
        responseTime: this.allows("scoutResponse"),
        danger: this.allows("scoutDanger"),
        spotted: this.allows("scoutSpotted"),
      };
      if (this.age >= pace.startupWait && this.frontier.tick(game, { ...this.scoutSituation(game), parts })) {
        this.noteStrategy("frontierClaude");
      }
      if (this.frontier.debug) game.frontierDebug.set(this.self, this.frontier.debug);
    } else if (this.frontier.ids().length > 0 || game.frontierDebug.has(this.self)) {
      this.frontier.release(game);
      game.frontierDebug.delete(this.self);
    }
    if (this.exploring()) {
      this.retreatContactedParties(game);
      this.tickScoutProbes(game);
      this.extendScoutParties(game);
      if (this.age >= pace.startupWait) {
        if (this.scoutParties.length === 0) {
          if (this.scout(game)) this.noteExplore();
        } else {
          const plan = this.scoutPlan(game);
          // Share dropped (attack, map known, base in danger): bring parties home.
          this.trimScouts(game, plan.parties * plan.each);
          const lands = this.lands(game);
          const home = [...lands].sort(
            (a, b) => this.scoutSpareBase(game, b) - this.scoutSpareBase(game, a),
          )[0];
          if (home && plan.parties > 0 && this.topUpScoutParties(game, plan, home)) {
            this.noteExplore();
          }
        }
        if (this.claudeMode()) {
          if (game.clock >= this.picketAt) {
            this.picketAt = game.clock + 0.5;
            if (this.tickPickets(game, this.scoutSituation(game).overwhelmed ? 0 : 1)) this.noteStrategy("picket");
          }
        }
      }
    }
    if (!this.claudeMode() && this.pickets.length > 0) {
      for (const p of this.pickets) game.recallHome(p.ids);
      this.pickets = [];
    }
    this.syncOwnedBases(game);
    this.trackFoes(game);
    if (this.reactSpearWalls(game)) this.noteStrategy("wall");
    if (this.counterSnatch(game)) this.noteStrategy("counterSnatch");
    if (this.allows("allHome")) {
      // 4. A base short and likely to fall: everyone home (marches, scouts, spare spears).
      const turned = this.callMarchesHome(game);
      const stand = this.lastStand(game);
      if (turned || stand) {
        this.noteStrategy("defend");
        if (this.frontier.ids().length > 0) this.frontier.release(game);
        this.scoutHoldUntil = game.clock + SCOUT_CALL_HOLD;
      }
    }
    this.tickSacrifice(game);
    if (this.snipe(game)) this.noteStrategy("snipe");
    if (this.allows("defend") && this.defend(game)) {
      this.noteStrategy("defend");
      this.wait = randRange(game.rng, pace.defendLo, pace.defendHi);
      return;
    }
    if (this.allows("fallback") && this.recallOutnumbered(game) > 0) {
      this.noteStrategy("fallback");
      this.wait = randRange(game.rng, pace.defendLo, pace.defendHi);
      return;
    }
    this.wait -= dt;
    if (this.wait > 0) return;
    this.wait = randRange(game.rng, pace.thinkLo, pace.thinkHi);
    // A lost fort is the whole think until the job is finished or written off.
    if (this.recapture.size > 0) {
      if (!this.allows("recapture")) {
        this.recapture.clear();
      } else {
        const acted = this.tryRecapture(game);
        if (!acted && this.recapture.size > 0) this.noteStrategy("recaptureMuster");
        this.applyStalePace();
        return;
      }
    }
    if (this.captureNeutral(game)) {
      this.noteStrategy("capture");
      this.applyStalePace();
      return;
    }
    if (this.sacrifice(game)) {
      this.noteStrategy("sacrifice");
      return;
    }
    if (this.bowGuard(game)) {
      this.noteStrategy("bowGuard");
      this.applyStalePace();
      return;
    }
    if (this.seek(game)) {
      this.applyStalePace();
      return;
    }
    if (game.level === 1) {
      this.level1Plan(game);
      this.applyStalePace();
      return;
    }
    if (game.difficulty === "easy") {
      this.arm(game);
      this.easyPlan(game, pace);
      this.applyStalePace();
      return;
    }
    if (this.staleTier < 2) this.arm(game);
    this.plan(game);
    this.applyStalePace();
    } finally {
      if (refreshed && anyPlayActive()) game.reparkIdle(this.self);
    }
  }

  private updateStagnation(game: Game): void {
    const visible = game.territories.filter(
      (t) => t.owner === this.self || (t.owner !== "neutral" && game.fog.seesBase(this.self, t)),
    );
    const m = aiProgressMetrics(visible, this.self, rules.baseHealth);
    if (this.progressAt === 0) {
      this.progressLand = m.lands;
      this.progressDamage = m.foeDamage;
      this.progressAt = game.clock;
      this.staleTier = 0;
      return;
    }
    const prev = { lands: this.progressLand, foeDamage: this.progressDamage };
    if (aiFavorableProgress(prev, m)) {
      this.progressLand = m.lands;
      this.progressDamage = m.foeDamage;
      this.progressAt = game.clock;
      this.staleTier = 0;
      this.lastStaleTier = 0;
      this.staleShift = 0;
      return;
    }
    if (m.lands < this.progressLand) this.progressLand = m.lands;
    const pace = stagnationPace(game);
    const nextTier = stagnationTier(game.clock - this.progressAt, pace.tier1, pace.tier2);
    const rose = nextTier > this.lastStaleTier;
    if (rose) this.staleShift += 1;
    this.staleTier = nextTier;
    this.lastStaleTier = nextTier;
    // Only on the step up: zeroing the cooldown every tick let tier 2 raid every think.
    if (this.staleTier > 0 && rose) {
      this.repeats = 0;
      this.lastTarget = -1;
      if (this.staleTier >= 1) this.harassCd = Math.min(this.harassCd, 0.8);
      if (this.staleTier >= 2) this.harassCd = 0;
    }
  }

  /** A row was added or removed: stop the old orders and think again now. */
  private onPlaybookChange(game: Game): void {
    this.scoutParties = [];
    if (!this.claudeMode()) {
      for (const p of this.pickets) game.recallHome(p.ids);
      this.pickets = [];
    }
    this.wait = 0;
    this.harassCd = 0;
    this.repeats = 0;
    this.lastTarget = -1;
    this.waveCommitUntil.clear();
    this.waveRaidPausedUntil.clear();
    if (!anyPlayActive()) return;
    game.standDown(this.self);
    game.releaseHold(this.self);
  }

  /** No active row: forget scouts and park every march where it stands. */
  private dropOrders(game: Game): void {
    this.scoutParties = [];
    this.frontier.reset();
    game.frontierDebug.delete(this.self);
    this.pickets = [];
    this.recapture.clear();
    this.waveCommitUntil.clear();
    this.waveRaidPausedUntil.clear();
    game.standDown(this.self);
    this.noteQuiet();
  }

  /** Explore is off, so parties already in the black stop where they are. */
  private releaseScouts(game: Game): void {
    if (this.exploring() || this.scoutParties.length === 0) return;
    game.standDown(this.self, this.scoutIds());
    this.scoutParties = [];
    this.pickets = [];
  }

  private applyStalePace(): void {
    if (this.staleTier === 1) this.wait *= 0.72;
    else if (this.staleTier >= 2) this.wait *= 0.5;
  }

  private have(game: Game, t: Territory): number {
    if (t.owner === this.self || t.owner === "neutral") return game.garrison(t.id).length;
    return this.foeHold(game, t);
  }

  /**
   * Enemy garrison as the AI knows it (no reading through fog):
   * in sight now -> the real count (and remember who was home);
   * seen before -> those still unaccounted for (not seen out in the field) + spawns since;
   * never seen  -> what a base would have grown to by now.
   */
  private foeHold(game: Game, t: Territory): number {
    const ring = t.perimeterR;
    if (game.fog.sees(this.self, t.center.x, t.center.y)) {
      const g = game.garrison(t.id);
      this.foeSeen.set(t.id, { ids: new Set(g.map((s) => s.id)), at: game.clock });
      return g.length;
    }
    const snap = this.foeSeen.get(t.id);
    if (!snap) {
      // Never looked inside: assume a fully grown base, minus what we can see
      // of its army out in the field (a wave that left it).
      let away = 0;
      for (const s of game.soldiers) {
        if (s.owner !== t.owner || s.homeId !== t.id) continue;
        if (game.fog.sees(this.self, s.x, s.y) && dist(s, t.center) > ring * 1.6) away += 1;
      }
      return Math.max(0, Math.round(game.clock / SPAWN_INTERVAL) - away);
    }
    let n = 0;
    for (const id of snap.ids) {
      const s = game.soldiers.find((x) => x.id === id);
      if (!s) continue; // dead
      // Seen out in the field away from home: it left.
      if (game.fog.sees(this.self, s.x, s.y) && dist(s, t.center) > ring * 1.6) continue;
      n += 1;
    }
    // Spawned since we looked, minus newer ones we can see out in the field (a wave).
    let away = 0;
    for (const s of game.soldiers) {
      if (s.owner !== t.owner || s.homeId !== t.id || snap.ids.has(s.id)) continue;
      if (game.fog.sees(this.self, s.x, s.y) && dist(s, t.center) > ring * 1.6) away += 1;
    }
    return n + Math.max(0, Math.floor((game.clock - snap.at) / SPAWN_INTERVAL) - away);
  }

  /**
   * Base should feed a wall instead of sending troops elsewhere: a wall near it
   * is still short, or a wave (3+) is seen heading at a nearby base and the
   * wall has not been sized yet.
   */
  private wallBusy(game: Game, from: Territory): boolean {
    if (!this.allows("wallFirst") || !this.allows("wall")) return false;
    for (const w of this.wallNeeds) {
      if (w.crew >= w.want || w.stuck) continue;
      if (dist(from.center, w.at) <= WALL_HELP_RANGE) return true;
    }
    if (!this.allows("wall")) return false;
    // A big enemy army seen in the field nearby (moving or parked): hold.
    // Sending past it only got troops turned back by Fall back, again and again.
    let army = 0;
    for (const s of this.fieldFoes(game)) if (dist(s, from.center) <= WALL_HELP_RANGE) army += 1;
    if (army >= COUNTER_WAVE_MIN) return true;
    for (const t of this.lands(game)) {
      if (dist(from.center, t.center) > WALL_HELP_RANGE) continue;
      if (this.seenIncoming(game, t) < 3) continue;
      if (this.wallNeeds.some((w) => w.baseId === t.id)) continue; // sized above
      return true;
    }
    return false;
  }

  /**
   * Counter snatch. A big seen wave is hitting one of our bases:
   *  1) the wall facing it must be full first (wallBusy blocks other sends);
   *  2) then spare troops from calm bases take the enemy base the wave left,
   *     but only when they clearly outnumber what is still there (judged from
   *     what was seen) and get there before the wave can walk back.
   */
  private counterSnatch(game: Game): boolean {
    if (!this.allows("counterSnatch") || game.difficulty === "easy") return false;
    if (game.clock < this.counterCheckAt) return false;
    this.counterCheckAt = game.clock + 1;
    const walls = this.wallNeeds.filter((w) => w.size >= COUNTER_WAVE_MIN);
    if (walls.length === 0) return false;
    // Hold first: every wall facing an attack must be full, or as full as it can
    // get (no spare spears left nearby; then trading bases is the best move).
    if (this.wallNeeds.some((w) => w.crew < w.want && !w.stuck)) return false;
    const mine = this.lands(game);
    const hit = new Set(walls.map((w) => w.baseId));
    const keep = (t: Territory): number => (dist(t.center, walls[0].at) <= WALL_HELP_RANGE ? WALL_HOME_KEEP : 2);
    const pool = mine
      .filter((t) => !hit.has(t.id) && this.seenIncoming(game, t) === 0)
      .map((t) => {
        const free = game.freeGarrison(t.id).filter((s) => s.kind === "troop" && !s.marchPt && s.wallId == null);
        return { t, spare: Math.max(0, free.length - keep(t)) };
      })
      .filter((x) => x.spare > 0);
    if (pool.length === 0) return false;
    let best: { dest: Territory; froms: { t: Territory; spare: number }[]; send: number; score: number } | null = null;
    for (const dest of this.foes(game)) {
      if ((this.counterAt.get(dest.id) ?? -Infinity) > game.clock) continue;
      const froms = [...pool].sort((a, b) => dist(a.t.center, dest.center) - dist(b.t.center, dest.center));
      const lead = froms[0];
      const ourTrip = dist(lead.t.center, dest.center);
      // The wave must be farther from its home than we are: we arrive first.
      const waveBack = Math.min(...walls.map((w) => dist(w.at, dest.center)));
      if (waveBack < ourTrip * 1.1) continue;
      const hold = this.foeHold(game, dest);
      const growth = this.travel(lead.t, dest) / SPAWN_INTERVAL;
      const need = Math.ceil((dest.health + hold + growth + this.seenIncoming(game, dest)) * COUNTER_EDGE) + 2;
      let got = 0;
      const used: { t: Territory; spare: number }[] = [];
      for (const f of froms) {
        if (got >= need) break;
        if (dist(f.t.center, dest.center) > ourTrip + PULL_SPAN) break;
        used.push(f);
        got += f.spare;
      }
      if (got < need) continue; // no clear advantage: don't gamble
      const score = got / need - ourTrip / (WORLD_W * 2);
      if (!best || score > best.score) best = { dest, froms: used, send: need, score };
    }
    if (!best) return false;
    let left = best.send;
    let sent = false;
    for (const f of best.froms) {
      if (left <= 0) break;
      const n = Math.min(left, f.spare);
      if (game.send(f.t.id, best.dest.id, "troop", n)) {
        this.markRaidCommit(game, best.dest, n, false);
        left -= n;
        sent = true;
      }
    }
    if (sent) this.counterAt.set(best.dest.id, game.clock + COUNTER_COOLDOWN);
    return sent;
  }

  private lands(game: Game): Territory[] {
    return game.territories.filter((t) => t.owner === this.self);
  }

  private foes(game: Game): Territory[] {
    return game.territories.filter(
      (t) => isFaction(t.owner) && t.owner !== this.self && game.fog.seesBase(this.self, t),
    );
  }

  private greys(game: Game): Territory[] {
    return game.territories.filter((t) => t.owner === "neutral" && game.fog.seesBase(this.self, t));
  }

  /** True when this side has revealed some base it does not own. */
  private knowsForeign(game: Game): boolean {
    for (const t of game.territories) {
      if (t.owner === this.self) continue;
      if (game.fog.seesBase(this.self, t)) return true;
    }
    return false;
  }

  /** Spears available for scouting — lighter home hold than attack `spare`. */
  private scoutSpare(game: Game, share = 0.5): number {
    const anchor = this.anchorHome(game);
    let n = 0;
    for (const t of this.lands(game)) {
      // Parked field troops are not "away" to the engine, but they are not home either.
      const free = game
        .freeGarrison(t.id)
        .filter((s) => s.kind === "troop" && s.wallId == null && !s.marchPt);
      if (free.length === 0) continue;
      const incoming = this.seenIncoming(game, t);
      if (incoming > 0) {
        n += Math.max(0, free.length - (incoming + this.peacetimeGarrison(game, t)));
        continue;
      }
      const garrison = game.garrison(t.id).filter((s) => !s.marchPt).length;
      // Home keeps the part of the garrison that is not scouting (>= 1 body).
      const keep =
        t.id === anchor?.id
          ? Math.max(1, Math.round(garrison * (1 - share)))
          : Math.max(1, this.peacetimeGarrison(game, t));
      n += Math.max(0, free.length - keep);
    }
    return n;
  }

  /** What the scouting rules see right now (see scoutShare in fog.ts). */
  private scoutSituation(game: Game): { mapSeen: number; foeKnown: boolean; underAttack: boolean; overwhelmed: boolean } {
    const mapSeen = game.fog.usefulSeen(this.self);
    const foeKnown = this.foes(game).length > 0;
    let underAttack = false;
    let overwhelmed = false;
    for (const t of this.lands(game)) {
      let threat = this.approach.get(t.id)?.length ?? 0;
      for (const s of game.soldiers) {
        if (s.owner === this.self || !isFaction(s.owner)) continue;
        if (!game.fog.sees(this.self, s.x, s.y)) continue;
        if (dist(s, t.center) < t.perimeterR * 3) threat += 1;
      }
      if (threat >= 2) underAttack = true;
      if (threat >= LAST_STAND_MIN) {
        let defense = game.incoming(t.id, this.self);
        for (const s of game.garrison(t.id)) defense += s.kind === "gunner" ? 2 : 1;
        if (threat >= defense * 0.85) overwhelmed = true;
      }
    }
    return { mapSeen, foeKnown, underAttack, overwhelmed };
  }

  /** Parties to field for the current share of the army. */
  private scoutPlan(game: Game): { parties: number; each: number } {
    const sit = this.scoutSituation(game);
    const share = this.claudeMode() ? claudeShare(sit) : scoutShare(sit);
    const troops = game.soldiers.filter((s) => s.owner === this.self && s.kind === "troop" && s.wallId == null).length;
    return scoutPartyPlan({
      troops,
      spare: this.scoutSpare(game, share),
      mapSeen: 0,
      share,
      out: this.scoutHeadcount(game),
    });
  }

  /**
   * More scouts out than the share allows: send whole parties home (nearest
   * home first, they arrive soonest). Small slack so it does not flap.
   */
  private trimScouts(game: Game, target: number): void {
    let head = this.scoutHeadcount(game);
    const slack = target === 0 ? 0 : 2;
    if (head <= target + slack) return;
    const mine = this.lands(game);
    const homeDist = (p: ScoutParty): number => {
      const ms = this.livingParty(game, p);
      if (ms.length === 0 || mine.length === 0) return 0;
      const c = this.partyCentroid(ms);
      return Math.min(...mine.map((t) => dist(c, t.center)));
    };
    const order = [...this.scoutParties].sort((a, b) => homeDist(a) - homeDist(b));
    for (const party of order) {
      if (head <= target) break;
      head -= party.ids.length;
      game.recallHome(party.ids);
      party.ids = [];
    }
    this.scoutParties = this.scoutParties.filter((p) => p.ids.length > 0);
  }

  /** True when scouting should stay lean (visible foes, incoming, or reclaim). */
  private scoutContested(game: Game): boolean {
    // A foe garrison idling at its own base is not pressure. Count foes that are
    // moving, or already near one of our bases; otherwise seeing any enemy fort
    // pinned scouting at its minimum for the rest of the match.
    const mine = this.lands(game);
    for (const f of this.visibleFoes(game)) {
      if (f.state === "march" || f.state === "strike") return true;
      for (const t of mine) {
        if (dist(f, t.center) < BASE_SIGHT * 2.2) return true;
      }
    }
    for (const t of this.lands(game)) {
      if (this.seenIncoming(game, t) > 0) return true;
    }
    if (this.recapture.size > 0) return true;
    return false;
  }

  /** Send parties along separate rays; size scales with army and map knowledge. */
  private scout(game: Game): boolean {
    if (!this.exploring()) return false;
    const lands = this.lands(game);
    if (lands.length === 0) return false;
    const plan = this.scoutPlan(game);
    if (plan.parties === 0) return false;
    // Same pacing as top-ups: a fully explored map should not rescan fog every frame.
    if (game.clock < this.scoutTopUpAt) return this.scoutParties.length > 0;
    this.quietRays = this.quietRays.filter((r) => r.until > game.clock);
    const home = [...lands].sort((a, b) => this.scoutSpareBase(game, b) - this.scoutSpareBase(game, a))[0];
    if (!home) return false;
    const launched = this.launchScoutParties(game, plan, home);
    const topped = this.topUpScoutParties(game, plan, home);
    this.scoutTopUpAt = game.clock + SCOUT_TOPUP_EVERY;
    return launched || topped || this.scoutParties.length > 0;
  }

  private scoutSpareBase(game: Game, t: Territory): number {
    const free = game
      .freeGarrison(t.id)
      .filter((s) => s.kind === "troop" && s.wallId == null && !s.marchPt);
    const anchor = this.anchorHome(game);
    const keep =
      t.id === anchor?.id
        ? Math.min(8, Math.max(2, Math.floor(game.garrison(t.id).filter((s) => !s.marchPt).length * 0.3)))
        : Math.max(1, this.peacetimeGarrison(game, t));
    return Math.max(0, free.length - keep);
  }

  private scoutHeadcount(game: Game): number {
    let n = 0;
    for (const party of [...this.scoutParties, ...this.pickets]) {
      for (const id of party.ids) {
        const s = game.soldiers.find((x) => x.id === id);
        if (s && s.owner === this.self && s.wallId == null) n += 1;
      }
    }
    return n;
  }

  private partyGoal(game: Game, party: ScoutParty): Point | null {
    for (const id of party.ids) {
      const s = game.soldiers.find((x) => x.id === id);
      if (s?.marchPt) return { x: s.marchPt.x, y: s.marchPt.y };
    }
    let x = 0;
    let y = 0;
    let c = 0;
    for (const id of party.ids) {
      const s = game.soldiers.find((x) => x.id === id);
      if (!s) continue;
      x += s.x;
      y += s.y;
      c += 1;
    }
    return c > 0 ? { x: x / c, y: y / c } : null;
  }

  private pruneScoutParties(game: Game): void {
    for (const party of this.scoutParties) {
      party.ids = party.ids.filter((id) => {
        const s = game.soldiers.find((x) => x.id === id);
        // Same rule as livingParty: a member marching back to a base has left the party.
        return s && s.owner === this.self && s.wallId == null && s.toId == null;
      });
    }
    this.scoutParties = this.scoutParties.filter((p) => p.ids.length > 0);
  }

  private launchScoutParties(game: Game, plan: { parties: number; each: number }, home: Territory): boolean {
    let launched = false;
    while (this.scoutParties.length < plan.parties) {
      const send = this.launchOneScoutParty(game, plan, home);
      if (!send) break;
      launched = true;
    }
    return launched;
  }

  private scoutAvoidPoints(game: Game, except?: ScoutParty): Point[] {
    const avoid = this.partyGoals(game, except);
    for (const party of this.scoutParties) {
      if (party === except) continue;
      for (const id of party.ids) {
        const s = game.soldiers.find((x) => x.id === id);
        if (s) avoid.push({ x: s.x, y: s.y });
      }
    }
    return avoid;
  }

  private scoutLegsFromHome(game: Game, party: ScoutParty, home: Territory): number {
    let x = 0;
    let y = 0;
    let n = 0;
    for (const id of party.ids) {
      const s = game.soldiers.find((x) => x.id === id);
      if (!s) continue;
      x += s.x;
      y += s.y;
      n += 1;
    }
    if (n === 0) return 0;
    return dist({ x: x / n, y: y / n }, home.center) / SCOUT_LEG;
  }

  private partyTargetSize(game: Game, party: ScoutParty, home: Territory, maxEach: number): number {
    return scoutPartySizeForLegs(this.scoutLegsFromHome(game, party, home), maxEach);
  }

  /** Live danger zones (expired ones dropped). */
  private danger(game: Game): { x: number; y: number; r: number }[] {
    this.dangerZones = this.dangerZones.filter((z) => z.until > game.clock);
    return this.dangerZones;
  }

  /** Own spearmen standing in the field on a hold point that no party owns. */
  private strayScouts(game: Game): Soldier[] {
    const owned = this.scoutIds();
    return game.soldiers.filter(
      (s) => s.owner === this.self && s.kind === "troop" && fieldParked(s) && !owned.has(s.id),
    );
  }

  /** Quiet rays become avoid points a leg out from home, so new parties skip them. */
  private quietAvoid(game: Game, from: Point): Point[] {
    const out: Point[] = [];
    for (const r of this.quietRays) {
      if (r.until <= game.clock) continue;
      for (const k of [1, 2]) {
        out.push({ x: from.x + Math.cos(r.bearing) * SCOUT_LEG * k, y: from.y + Math.sin(r.bearing) * SCOUT_LEG * k });
      }
    }
    return out;
  }

  /**
   * One whole party, sent to the nearest worthwhile frontier. Strays already in
   * the field are used first, so fewer bodies walk out across known ground.
   */
  private launchOneScoutParty(
    game: Game,
    plan: { parties: number; each: number },
    home: Territory,
    count = plan.each,
  ): boolean {
    const from = home.center;
    const used = [
      ...this.scoutParties.map((p) => p.bearing),
      ...this.quietRays.filter((r) => r.until > game.clock).map((r) => r.bearing),
    ];
    // Head for the biggest stretch of fog, not a fixed default direction.
    // First party: the biggest stretch of fog (head start into the open map).
    // Later parties: the widest gap between parties already out, so they fan out.
    const prefer =
      (used.length === 0 ? game.fog.emptiestBearing(this.self, from, used) : null) ??
      spreadBearings(used, 1)[0] ??
      null;
    const avoid = [...this.scoutAvoidPoints(game), ...this.quietAvoid(game, from)];
    const known = (x: number, y: number) => game.fog.explored(this.self, x, y);
    const danger = this.danger(game);
    // Straight down the emptiest bearing, one leg into the fog; frontier search
    // only if that ray is blocked (map edge, another party, a danger zone).
    let goal = prefer != null ? nextScoutPoint(known, from, prefer, avoid) : null;
    if (goal && danger.some((z) => dist(goal!, z) < z.r)) goal = null;
    goal ??= game.fog.frontierTarget(this.self, from, prefer, avoid, 48, danger);
    if (!goal) return false;
    const want = Math.max(1, count);
    const strays = this.strayScouts(game)
      .sort((a, b) => dist(a, goal) - dist(b, goal))
      .slice(0, want);
    const ids = strays.map((s) => s.id);
    if (ids.length > 0) game.redirectParty(ids, goal);
    if (ids.length < want) ids.push(...game.dispatchParty(home.id, goal, want - ids.length));
    if (ids.length === 0) return false;
    this.scoutParties.push({ bearing: Math.atan2(goal.y - from.y, goal.x - from.x), ids, planAt: game.clock + SCOUT_REPLAN });
    return true;
  }

  /**
   * Keep the scout count near plan. New parties leave whole; a party that lost
   * most of its members gets one grouped refill, never a single-unit trickle.
   */
  private topUpScoutParties(game: Game, plan: { parties: number; each: number }, home: Territory): boolean {
    if (game.clock < this.scoutTopUpAt) return false;
    this.scoutTopUpAt = game.clock + SCOUT_TOPUP_EVERY;
    this.pruneScoutParties(game);
    let changed = false;
    while (this.scoutParties.length < plan.parties) {
      if (!this.launchOneScoutParty(game, plan, home, plan.each)) break;
      changed = true;
    }
    for (const party of this.scoutParties) {
      if (party.watchUntil != null) continue;
      // Refill as soon as a party is short (was: only after losing half).
      if (party.ids.length >= plan.each) continue;
      const goal = this.partyGoal(game, party);
      if (!goal) continue;
      const missing = plan.each - party.ids.length;
      const strays = this.strayScouts(game)
        .sort((a, b) => dist(a, goal) - dist(b, goal))
        .slice(0, missing);
      const ids = strays.map((s) => s.id);
      if (ids.length > 0) game.redirectParty(ids, goal);
      if (ids.length < missing) ids.push(...game.dispatchParty(home.id, goal, missing - ids.length));
      if (ids.length === 0) continue;
      party.ids.push(...ids);
      changed = true;
    }
    return changed;
  }

  private rayQuiet(bearing: number, now: number): boolean {
    for (const ray of this.quietRays) {
      if (ray.until <= now) continue;
      const d = Math.abs(bearing - ray.bearing) % (Math.PI * 2);
      if (Math.min(d, Math.PI * 2 - d) < 0.7) return true;
    }
    return false;
  }

  private partyGoals(game: Game, except?: ScoutParty): { x: number; y: number }[] {
    const goals: { x: number; y: number }[] = [];
    for (const party of this.scoutParties) {
      if (party === except) continue;
      let x = 0;
      let y = 0;
      let n = 0;
      for (const id of party.ids) {
        const s = game.soldiers.find((u) => u.id === id);
        if (!s?.marchPt) continue;
        x += s.marchPt.x;
        y += s.marchPt.y;
        n += 1;
      }
      if (n > 0) goals.push({ x: x / n, y: y / n });
    }
    return goals;
  }

  /** Drop soldiers who left the party; peel uses Fall back, then watch for pursuit. */
  private retreatContactedParties(game: Game): void {
    const keep: ScoutParty[] = [];
    const mayRetreat = this.allows("fallback");
    for (const party of this.scoutParties) {
      const members = this.livingParty(game, party);
      if (members.length === 0) continue;
      const threat = this.partyThreat(game, members);
      party.ids = members.map((s) => s.id);
      if (party.watchUntil != null) {
        keep.push(party);
        continue;
      }
      if (mayRetreat && partyShouldRetreat(members.length, threat.count)) {
        this.startScoutProbe(game, party, members, threat);
        keep.push(party);
        continue;
      }
      keep.push(party);
    }
    this.scoutParties = keep;
  }

  private partyCentroid(members: Soldier[]): Point {
    let x = 0;
    let y = 0;
    for (const m of members) {
      x += m.x;
      y += m.y;
    }
    return { x: x / members.length, y: y / members.length };
  }

  /** Visible foes this party sees, plus count and nearest distance from its centroid. */
  private partyThreat(
    game: Game,
    members: Soldier[],
  ): { x: number; y: number; count: number; minDist: number } {
    const reach = UNIT_SIGHT * UNIT_SIGHT;
    const foes: Soldier[] = [];
    const seen = new Set<number>();
    for (const m of members) {
      for (const o of game.soldiers) {
        if (o.owner === this.self || seen.has(o.id)) continue;
        if (!isFaction(o.owner)) continue;
        if (!game.fog.sees(this.self, o.x, o.y)) continue;
        const dx = o.x - m.x;
        const dy = o.y - m.y;
        if (dx * dx + dy * dy > reach) continue;
        seen.add(o.id);
        foes.push(o);
      }
    }
    const c = this.partyCentroid(members);
    if (foes.length === 0) {
      return { x: c.x, y: c.y, count: 0, minDist: Infinity };
    }
    let tx = 0;
    let ty = 0;
    let minDist = Infinity;
    for (const o of foes) {
      tx += o.x;
      ty += o.y;
      minDist = Math.min(minDist, dist(c, o));
    }
    return { x: tx / foes.length, y: ty / foes.length, count: foes.length, minDist };
  }

  /** Step back and wait to see if the larger force chases. */
  private startScoutProbe(
    game: Game,
    party: ScoutParty,
    members: Soldier[],
    threat: { x: number; y: number; minDist: number },
  ): void {
    const c = this.partyCentroid(members);
    const goal = scoutWithdrawGoal(c, threat, party.bearing);
    game.redirectParty(
      members.map((s) => s.id),
      goal,
    );
    party.watchUntil = game.clock + SCOUT_PROBE_WAIT;
    party.watchFoeDist = threat.minDist;
    // Mark the spot so the next frontier pick goes around it, not back into it.
    this.dangerZones.push({ x: threat.x, y: threat.y, r: UNIT_SIGHT * 2.6, until: game.clock + 45 });
    party.threatBearing = Math.atan2(threat.y - c.y, threat.x - c.x);
    this.quietRays.push({ bearing: party.bearing, until: game.clock + 25 });
    this.noteStrategy("fallback");
  }

  private abortScoutProbe(game: Game, party: ScoutParty, members: Soldier[]): void {
    game.recallHome(members.map((s) => s.id));
    party.ids = [];
    party.watchUntil = undefined;
    party.watchFoeDist = undefined;
    party.threatBearing = undefined;
    this.noteStrategy("fallback");
  }

  private tickScoutProbes(game: Game): void {
    const keep: ScoutParty[] = [];
    for (const party of this.scoutParties) {
      if (party.watchUntil == null) {
        keep.push(party);
        continue;
      }
      const members = this.livingParty(game, party);
      if (members.length === 0) continue;
      party.ids = members.map((s) => s.id);
      const threat = this.partyThreat(game, members);
      const chase =
        threat.minDist < (party.watchFoeDist ?? Infinity) - SCOUT_CHASE_GAIN ||
        (partyShouldRetreat(members.length, threat.count) && threat.minDist < UNIT_SIGHT * 0.9);
      if (chase) {
        this.abortScoutProbe(game, party, members);
        continue;
      }
      if (game.clock < party.watchUntil) {
        keep.push(party);
        this.noteExplore();
        continue;
      }
      this.resumeScoutProbe(game, party, members);
      keep.push(party);
    }
    this.scoutParties = keep;
  }

  /**
   * No pursuit: scout somewhere else. Try the fog edge off each side of the
   * threat (outside every danger zone) and take the one farther from it, so
   * the party does not walk back into the same force.
   */
  private resumeScoutProbe(game: Game, party: ScoutParty, members: Soldier[]): void {
    party.watchUntil = undefined;
    party.watchFoeDist = undefined;
    const from = this.partyCentroid(members);
    const threat = party.threatBearing ?? party.bearing;
    party.threatBearing = undefined;
    const avoid = this.scoutAvoidPoints(game, party);
    const danger = this.danger(game);
    const threatPt = {
      x: from.x + Math.cos(threat) * UNIT_SIGHT * 1.5,
      y: from.y + Math.sin(threat) * UNIT_SIGHT * 1.5,
    };
    let next: Point | null = null;
    let bestAway = -Infinity;
    for (const side of [Math.PI / 2, -Math.PI / 2, Math.PI]) {
      const bearing = threat + side;
      if (side !== Math.PI && this.rayQuiet(bearing, game.clock)) continue;
      const p = game.fog.frontierTarget(this.self, from, bearing, avoid, 48, danger);
      if (!p) continue;
      const away = dist(p, threatPt);
      if (away > bestAway) {
        bestAway = away;
        next = p;
      }
    }
    if (!next) {
      this.noteStrategy("waiting");
      return;
    }
    party.bearing = Math.atan2(next.y - from.y, next.x - from.x);
    party.planAt = game.clock + SCOUT_REPLAN;
    game.redirectParty(party.ids, next);
    this.noteExplore();
  }

  private livingParty(game: Game, party: { ids: number[] }): Soldier[] {
    const out: Soldier[] = [];
    for (const id of party.ids) {
      const s = game.soldiers.find((x) => x.id === id);
      if (!s || s.owner !== this.self || s.wallId != null) continue;
      if (s.toId != null) continue;
      // Idle at a scout leg still belongs to the party — otherwise we lose them
      // off livingParty and they stand in the field while the slot stays "full".
      out.push(s);
    }
    return out;
  }

  /**
   * When a party's goal is revealed (or it has arrived), send it to the best
   * frontier from where it stands. No global "nearest fog" jump: that walked
   * deep parties back across explored land to fill holes near home.
   */
  private extendScoutParties(game: Game): void {
    for (const party of this.scoutParties) {
      if (party.watchUntil != null) continue;
      const members = this.livingParty(game, party);
      if (members.length === 0) continue;
      let gx = 0;
      let gy = 0;
      let n = 0;
      for (const s of members) {
        if (!s.marchPt) continue;
        gx += s.marchPt.x;
        gy += s.marchPt.y;
        n += 1;
      }
      const goal = n > 0 ? { x: gx / n, y: gy / n } : null;
      const goalKnown = !goal || game.fog.explored(this.self, goal.x, goal.y);
      const arrived = members.every((s) => s.state !== "march");
      if (!goalKnown && !arrived) continue;
      if ((party.planAt ?? 0) > game.clock) continue;
      party.planAt = game.clock + SCOUT_REPLAN;
      const from = this.partyCentroid(members);
      const next = game.fog.frontierTarget(
        this.self,
        from,
        party.bearing,
        this.scoutAvoidPoints(game, party),
        48,
        this.danger(game),
      );
      if (!next) {
        // Nothing left worth scouting: rejoin the army instead of standing in the field.
        if (arrived) {
          game.recallHome(party.ids);
          party.ids = [];
        }
        continue;
      }
      if (goal && !arrived && dist(goal, next) < 48) continue;
      party.bearing = Math.atan2(next.y - from.y, next.x - from.x);
      game.redirectParty(party.ids, next);
    }
    this.scoutParties = this.scoutParties.filter((p) => p.ids.length > 0);
  }

  private scoutIds(): Set<number> {
    const ids = new Set<number>(this.frontier.ids());
    for (const party of this.scoutParties) for (const id of party.ids) ids.add(id);
    for (const p of this.pickets) for (const id of p.ids) ids.add(id);
    for (const p of this.sacrifices) for (const id of p.ids) ids.add(id);
    return ids;
  }

  // ---------------- 10. Capture empty ----------------

  /**
   * Take a base nobody owns, only when calm: no seen attack, no enemy army in
   * the field in sight. Sends 10-15 (more when far or tough), keeps a reserve
   * that shrinks the closer the target is to the main base.
   */
  private captureNeutral(game: Game): boolean {
    if (!this.allows("captureNeutral")) return false;
    if (game.clock < this.captureAt) return false;
    this.captureAt = game.clock + 2;
    const mine = this.lands(game);
    if (mine.length === 0) return false;
    if (this.fieldFoes(game).length > 0) return false;
    if (mine.some((t) => this.seenIncoming(game, t) > 0)) return false;
    const anchor = this.anchorHome(game) ?? mine[0];
    let best: { from: Territory; to: Territory; n: number; d: number } | null = null;
    for (const to of this.greys(game)) {
      if (game.incoming(to.id, this.self) > 0) continue; // already on its way
      if (this.danger(game).some((z) => dist(to.center, z) < z.r)) continue;
      for (const from of mine) {
        const d = dist(from.center, to.center);
        // A known enemy base close to the sender or to the target: it could hit
        // either one, so keep more at home and leave more in the new base.
        const near = this.enemyNear(game, from, to);
        const n = Math.max(
          Math.ceil(to.health) + 3,
          Math.min(15, Math.round(10 + d / (500 * MAP_SCALE) + to.health * 0.3)),
        ) + Math.round(near.k * 4);
        // Closer to the main base = smaller reserve (more bases = big advantage).
        const k = Math.min(1.5, Math.max(0.4, dist(anchor.center, to.center) / (900 * MAP_SCALE)));
        const reserve = Math.round(6 * k) + near.extra;
        const free = game.freeGarrison(from.id).filter((s) => s.kind === "troop" && !s.marchPt && s.wallId == null).length;
        if (free - n < reserve) continue;
        if (!best || d < best.d) best = { from, to, n, d };
      }
    }
    if (!best) return false;
    return game.send(best.from.id, best.to.id, "troop", best.n);
  }

  /**
   * How close a known enemy base is to `from` or `to` (0 = far, 1 = right
   * there) and the extra reserve that calls for, sized to what that base holds
   * (as far as the AI knows).
   */
  private enemyNear(game: Game, from: Territory, to: Territory): { k: number; extra: number } {
    let k = 0;
    let hold = 0;
    for (const f of this.foes(game)) {
      const d = Math.min(dist(f.center, from.center), dist(f.center, to.center));
      const kk = Math.max(0, Math.min(1, (ENEMY_NEAR_R - d) / ENEMY_NEAR_R));
      if (kk > k) {
        k = kk;
        hold = this.foeHold(game, f);
      }
    }
    return { k, extra: Math.round(k * Math.min(15, 3 + hold * 0.5)) };
  }

  // ---------------- 12. Snipe contested base ----------------

  /**
   * The enemy is going for an empty base too (its units seen near it or
   * walking at it, or its health seen dropping): wait until the health is low,
   * then send just enough to take it (health + 2). Cheap, but risky: the enemy
   * is right there, so a fight often starts.
   */
  private snipe(game: Game): boolean {
    if (!this.allows("snipe")) return false;
    if (game.clock < this.snipeAt) return false;
    this.snipeAt = game.clock + 0.5;
    const mine = this.lands(game);
    if (mine.length === 0) return false;
    for (const to of this.greys(game)) {
      if (!game.fog.sees(this.self, to.center.x, to.center.y)) continue; // we must see it
      const first = this.greyHealth.get(to.id) ?? to.health;
      if (!this.greyHealth.has(to.id)) this.greyHealth.set(to.id, to.health);
      let foesNear = 0;
      for (const s of this.visibleFoes(game)) if (dist(s, to.center) < to.perimeterR * 3) foesNear++;
      const contested = foesNear > 0 || this.seenIncoming(game, to) > 0 || to.health < first - 0.5;
      if (!contested) continue;
      if (to.health > Math.max(2, first * SNIPE_HEALTH)) continue; // not worn down yet
      if (game.incoming(to.id, this.self) >= Math.ceil(to.health) + 2) continue; // enough on the way
      if ((this.snipeDone.get(to.id) ?? -1e9) > game.clock) continue;
      const n = Math.ceil(to.health) + 2;
      let best: { from: Territory; d: number } | null = null;
      for (const from of mine) {
        if (this.seenIncoming(game, from) > 0) continue;
        const free = game.freeGarrison(from.id).filter((s) => s.kind === "troop" && !s.marchPt && s.wallId == null).length;
        const near = this.enemyNear(game, from, to);
        if (free - n < 3 + near.extra) continue;
        const d = dist(from.center, to.center);
        if (!best || d < best.d) best = { from, d };
      }
      if (!best) continue;
      if (game.send(best.from.id, to.id, "troop", n)) {
        this.snipeDone.set(to.id, game.clock + 6);
        return true;
      }
    }
    return false;
  }

  // ---------------- 11. Sacrifice scouts ----------------

  /** Every ~75s: 1-3 units to a known enemy base, then a lap around it. */
  private sacrifice(game: Game): boolean {
    if (!this.allows("sacrifice")) return false;
    if (game.clock < this.sacrificeAt) return false;
    const mine = this.lands(game);
    if (mine.length === 0 || mine.some((t) => this.seenIncoming(game, t) > 0)) return false;
    const foes = this.foes(game);
    if (foes.length === 0) return false;
    // The base we know least about (never looked inside, or longest ago).
    const age = (f: Territory): number => game.clock - (this.foeSeen.get(f.id)?.at ?? -1e9);
    const foe = [...foes].sort((a, b) => age(b) - age(a))[0];
    const from = [...mine].sort((a, b) => game.freeGarrison(b.id).length - game.freeGarrison(a.id).length)[0];
    const free = game.freeGarrison(from.id).filter((s) => s.kind === "troop" && !s.marchPt && s.wallId == null).length;
    const n = free >= 20 ? 3 : free >= 10 ? 2 : 1;
    if (free - n < 5) return false;
    const d = Math.max(1, dist(from.center, foe.center));
    const ring = foe.perimeterR;
    const look = {
      x: foe.center.x + ((from.center.x - foe.center.x) / d) * ring * 1.3,
      y: foe.center.y + ((from.center.y - foe.center.y) / d) * ring * 1.3,
    };
    const ids = game.dispatchParty(from.id, look, n);
    if (ids.length === 0) return false;
    // Then a lap around the base, wide enough to spot neighbouring bases.
    const start = Math.atan2(look.y - foe.center.y, look.x - foe.center.x);
    const legs: Point[] = [];
    for (let k = 1; k <= 6; k++) {
      const a = start + (k * Math.PI * 2) / 6;
      legs.push({
        x: Math.max(20, Math.min(WORLD_W - 20, foe.center.x + Math.cos(a) * ring * 4)),
        y: Math.max(20, Math.min(WORLD_H - 20, foe.center.y + Math.sin(a) * ring * 4)),
      });
    }
    this.sacrifices.push({ ids, legs, goal: look });
    this.sacrificeAt = game.clock + SACRIFICE_EVERY;
    return true;
  }

  /** Walk each sacrifice party along its lap; done (or all dead): home. */
  private tickSacrifice(game: Game): void {
    if (this.sacrifices.length === 0) return;
    if (!this.allows("sacrifice")) {
      for (const p of this.sacrifices) game.recallHome(p.ids);
      this.sacrifices = [];
      return;
    }
    for (const p of this.sacrifices) {
      p.ids = p.ids.filter((id) => game.soldiers.some((s) => s.id === id && s.owner === this.self));
      const ms = p.ids.map((id) => game.soldiers.find((s) => s.id === id)!).filter(Boolean);
      if (ms.length === 0) continue;
      const c = this.partyCentroid(ms);
      if (dist(c, p.goal) > UNIT_SIGHT * 0.5 && ms.some((s) => s.state === "march")) continue;
      const next = p.legs.shift();
      if (!next) {
        game.recallHome(p.ids);
        p.ids = [];
        continue;
      }
      p.goal = next;
      game.redirectParty(p.ids, next);
    }
    this.sacrifices = this.sacrifices.filter((p) => p.ids.length > 0);
  }

  // ---------------- Claude explore ----------------

  /** Where a picket stands: just outside a foe base's sight, on the side facing us. */
  private picketPost(game: Game, foe: Territory): Point | null {
    const mine = this.lands(game);
    if (mine.length === 0) return null;
    const near = mine.reduce((a, b) => (dist(a.center, foe.center) <= dist(b.center, foe.center) ? a : b));
    const d = dist(near.center, foe.center);
    if (d < 1) return null;
    const off = Math.min(d * 0.6, foe.perimeterR + BASE_SIGHT + 60);
    const x = foe.center.x + ((near.center.x - foe.center.x) / d) * off;
    const y = foe.center.y + ((near.center.y - foe.center.y) / d) * off;
    return { x: Math.min(WORLD_W - 20, Math.max(20, x)), y: Math.min(WORLD_H - 20, Math.max(20, y)) };
  }

  /**
   * Pickets: one soldier watching each of the nearest known enemy bases, so a
   * wave is seen leaving (early warning) and the base never goes stale.
   * Steps back when foes march at it, returns when they are gone.
   */
  private tickPickets(game: Game, share: number): boolean {
    const alive = (id: number): Soldier | undefined => {
      const s = game.soldiers.find((x) => x.id === id);
      return s && s.owner === this.self && s.wallId == null ? s : undefined;
    };
    for (const p of this.pickets) p.ids = p.ids.filter((id) => alive(id));
    const foes = this.foes(game);
    this.pickets = this.pickets.filter((p) => {
      const ok = p.ids.length > 0 && foes.some((f) => f.id === p.foeId);
      if (!ok && p.ids.length > 0) game.recallHome(p.ids);
      return ok;
    });
    if (share <= 0) {
      for (const p of this.pickets) game.recallHome(p.ids);
      this.pickets = [];
      return false;
    }
    const mine = this.lands(game);
    if (mine.length === 0) return false;
    const nearestMine = (f: Territory): number => Math.min(...mine.map((t) => dist(t.center, f.center)));
    const watch = [...foes].sort((a, b) => nearestMine(a) - nearestMine(b)).slice(0, PICKET_MAX);
    let posted = false;
    for (const foe of watch) {
      if (this.pickets.some((p) => p.foeId === foe.id)) continue;
      const post = this.picketPost(game, foe);
      if (!post) continue;
      // Take one from the scout party closest to the post (never empty a party).
      let id: number | null = null;
      let bestD = Infinity;
      for (const party of this.scoutParties) {
        if (party.ids.length < 2) continue;
        for (const sid of party.ids) {
          const s = alive(sid);
          if (s && dist(s, post) < bestD) {
            bestD = dist(s, post);
            id = sid;
          }
        }
      }
      let ids: number[] = [];
      if (id != null) {
        for (const party of this.scoutParties) party.ids = party.ids.filter((x) => x !== id);
        ids = [id];
        game.redirectParty(ids, post);
      } else {
        const home = [...mine].sort((a, b) => this.scoutSpareBase(game, b) - this.scoutSpareBase(game, a))[0];
        if (home && this.scoutSpareBase(game, home) > 0) ids = game.dispatchParty(home.id, post, 1);
      }
      if (ids.length === 0) continue;
      this.pickets.push({ ids, foeId: foe.id, post, backUntil: 0 });
      posted = true;
    }
    // Step back from marching foes; return to post once clear.
    const foesNear = this.visibleFoes(game).filter((f) => f.state === "march" || f.state === "strike");
    for (const p of this.pickets) {
      const s = alive(p.ids[0]);
      if (!s) continue;
      const threat = foesNear.some((f) => dist(f, s) < UNIT_SIGHT);
      if (threat) {
        const home = mine.reduce((a, b) => (dist(a.center, s) <= dist(b.center, s) ? a : b));
        const d = Math.max(1, dist(home.center, s));
        const back = { x: s.x + ((home.center.x - s.x) / d) * 320, y: s.y + ((home.center.y - s.y) / d) * 320 };
        if (game.clock >= p.backUntil) game.redirectParty(p.ids, back);
        p.backUntil = game.clock + 8;
      } else if (game.clock >= p.backUntil && s.state !== "march" && dist(s, p.post) > 40) {
        game.redirectParty(p.ids, p.post);
      }
    }
    return posted;
  }

  private visibleFoes(game: Game): Soldier[] {
    const found: Soldier[] = [];
    for (const s of game.soldiers) {
      if (s.owner === this.self || !isFaction(s.owner)) continue;
      if (!game.fog.sees(this.self, s.x, s.y)) continue;
      found.push(s);
    }
    return found;
  }

  private ownForce(game: Game): number {
    let n = 0;
    for (const s of game.soldiers) if (s.owner === this.self) n += 1;
    return n;
  }

  /** Seen neutral with no enemy soldier inside its reveal bubble. */
  private visibleEmpty(game: Game): Territory[] {
    const seen = this.visibleFoes(game);
    return game.territories.filter((t) => {
      if (t.owner !== "neutral" || !game.fog.seesBase(this.self, t)) return false;
      for (const s of seen) {
        if (dist(s, t.center) <= BASE_SIGHT) return false;
      }
      return true;
    });
  }

  /**
   * Fall back, as a group. Marchers heading for the same target are one wave:
   * the wave looks at everything it can see around ANY of its members and
   * turns back together, or not at all. (Judging each unit alone turned a wave
   * around one body at a time as the front came into view.)
   * A wave only quits when it is clearly beaten (>= 1.6x and +4 foes): being a
   * little outnumbered still trades well, and a big enemy army is exactly
   * what needs thinning. Once at the target base it finishes the attack.
   */
  private waveMarchKey(s: Soldier): string | null {
    if (s.toId != null) return `b${s.toId}`;
    if (s.marchPt) return `p${Math.round(s.marchPt.x / 200)}:${Math.round(s.marchPt.y / 200)}`;
    return null;
  }

  private raidTargetPaused(game: Game, toId: number): boolean {
    const until = this.waveRaidPausedUntil.get(`b${toId}`) ?? 0;
    return game.clock < until;
  }

  private markRaidCommit(game: Game, to: Territory, troopCount: number, allIn: boolean): void {
    if (allIn || troopCount > 12) return;
    if (to.owner === "neutral" || to.owner === this.self) return;
    if (!this.allows("harass") || !this.allows("fallback")) return;
    this.waveCommitUntil.set(`b${to.id}`, game.clock + RAID_COMMIT_SEC);
  }

  private recallOutnumbered(game: Game): number {
    const R = UNIT_SIGHT * 1.6;
    const R2 = R * R;
    const foes = this.visibleFoes(game);
    if (foes.length === 0) return 0;
    const scouts = this.scoutIds();
    const waves = new Map<string, Soldier[]>();
    for (const s of game.soldiers) {
      if (s.owner !== this.self || s.state !== "march" || scouts.has(s.id)) continue;
      if (s.toId === s.homeId) continue;
      const key = this.waveMarchKey(s);
      if (!key) continue;
      const list = waves.get(key) ?? [];
      list.push(s);
      waves.set(key, list);
    }
    let recalled = 0;
    for (const [key, wave] of waves) {
      // The wave's middle is already at the target base: committed, it finishes.
      const dest = wave[0].toId != null ? game.territories[wave[0].toId] : null;
      // Reinforcements walking to a base of ours are the defense: never turn them away.
      if (dest?.owner === this.self) continue;
      if (dest) {
        let mx = 0;
        let my = 0;
        for (const s of wave) {
          mx += s.x;
          my += s.y;
        }
        if (dist({ x: mx / wave.length, y: my / wave.length }, dest.center) < dest.perimeterR * 1.4) continue;
      }
      const seen = new Set<number>();
      for (const f of foes) {
        for (const s of wave) {
          const dx = f.x - s.x;
          const dy = f.y - s.y;
          if (dx * dx + dy * dy < R2) {
            seen.add(f.id);
            break;
          }
        }
      }
      if (seen.size === 0) continue;
      let force = 0;
      for (const s of wave) force += s.kind === "gunner" ? 2 : 1;
      const committing = (this.waveCommitUntil.get(key) ?? 0) > game.clock;
      if (seen.size < waveRetreatThreshold(force, committing)) continue;
      recalled += game.recallHome(wave.map((s) => s.id));
      this.waveCommitUntil.delete(key);
      if (key.startsWith("b")) {
        this.waveRaidPausedUntil.set(key, game.clock + RAID_RECALL_PAUSE_SEC);
      }
    }
    return recalled;
  }

  /** Map is still dark: keep scouting. Plans label themselves when they idle. */
  private noteIdle(game: Game): void {
    if (!this.exploring()) {
      this.noteQuiet();
      return;
    }
    if (this.scout(game)) this.noteExplore();
    else this.noteStrategy("waiting");
  }

  /**
   * Fog playbook. Owns the tick only before any foreign base is known,
   * plus the outnumbered recall. After that, level / custom plans run.
   */
  private seek(game: Game): boolean {
    if (this.lands(game).length === 0) return false;
    const seen = this.visibleFoes(game);
    const empties = this.visibleEmpty(game);
    const call = seekCall(seen.length, this.ownForce(game), empties.length, game.rng());
    if (seekYieldsToPlan(this.knowsForeign(game), call)) return false;
    const scoutNow = (): boolean => {
      if (!this.exploring() || !this.scout(game)) return false;
      this.noteExplore();
      return true;
    };
    if (call === "fallback") {
      if (this.allows("fallback") && this.recallOutnumbered(game) > 0) {
        this.noteStrategy("fallback");
        return true;
      }
      return scoutNow();
    }
    if (call === "capture") {
      if (this.allows("capture")) {
        this.noteStrategy("capture");
        if (this.captureEmpty(game, empties)) return true;
      }
      return scoutNow();
    }
    if (call === "attack") {
      if (this.allows("attack")) {
        this.noteStrategy("strike");
        if (this.attackVisible(game, seen)) return true;
      }
      return scoutNow();
    }
    return scoutNow();
  }

  private captureEmpty(game: Game, empties: Territory[]): boolean {
    if (!this.allows("capture")) return false;
    const mine = this.lands(game);
    const target = [...empties].sort((a, b) => this.nearest(a, mine) - this.nearest(b, mine))[0];
    if (!target) return false;
    const home = this.closest(mine, target);
    if (!home) return false;
    const froms = this.fund(game, target, Math.max(1, target.health));
    if (!froms) return false;
    return this.commit(game, target, froms);
  }

  private attackVisible(game: Game, seen: Soldier[]): boolean {
    if (!this.allows("attack")) return false;
    if (seen.length === 0) return false;
    const mine = this.lands(game);
    const bases = this.foes(game).filter((t) => seen.some((s) => dist(s, t.center) <= BASE_SIGHT));
    if (bases.length > 0) {
      const target = [...bases].sort((a, b) => this.nearest(a, mine) - this.nearest(b, mine))[0];
      const froms = this.fund(game, target, Math.max(1, seen.length + 1));
      if (froms && this.commit(game, target, froms)) return true;
    }
    let x = 0;
    let y = 0;
    for (const s of seen) {
      x += s.x;
      y += s.y;
    }
    const goal = { x: x / seen.length, y: y / seen.length };
    let home: Territory | null = null;
    let best = Infinity;
    for (const t of mine) {
      const d = dist(t.center, goal);
      if (d < best) {
        best = d;
        home = t;
      }
    }
    if (!home) return false;
    const count = Math.min(this.spare(game, home), Math.max(1, seen.length + 1));
    return game.marchTroops(home.id, goal, count);
  }

  private nearest(t: Territory, others: Territory[]): number {
    if (others.length === 0) return 9999;
    let best = 9999;
    for (const o of others) {
      const d = dist(t.center, o.center);
      if (d < best) best = d;
    }
    return best;
  }

  private closest(from: Territory[], dest: Territory): Territory | null {
    if (from.length === 0) return null;
    return [...from].sort((a, b) => dist(a.center, dest.center) - dist(b.center, dest.center))[0];
  }

  private travel(from: Territory, to: Territory): number {
    return dist(from.center, to.center) / ARMY_SPEED;
  }

  private need(game: Game, dest: Territory, from: Territory): number {
    const selfIn = game.incoming(dest.id, this.self);
    // 0 once enough are already walking there: a paid-for capture needs nobody else.
    if (dest.owner === "neutral") {
      return Math.max(0, Math.ceil(dest.health + this.neutralContest(game, dest) - selfIn));
    }
    const foeIn = this.seenIncoming(game, dest);
    if (dest.owner === this.self) {
      return Math.max(1, Math.ceil(foeIn - this.have(game, dest) - selfIn + 1));
    }
    const hold = this.have(game, dest);
    const growth = this.travel(from, dest) / SPAWN_INTERVAL;
    return Math.max(1, Math.ceil(dest.health + hold + foeIn + growth - selfIn));
  }

  /**
   * Enemies really going for this neutral: it is the base their path points at
   * most squarely. An army only passing by (or heading at our base behind it)
   * used to count in full and made a 10-troop capture ask for the whole army.
   */
  private neutralContest(game: Game, g: Territory): number {
    let n = 0;
    for (const s of this.approach.get(g.id) ?? []) {
      const mine = this.aimScore(s, g);
      if (game.territories.some((t) => t.id !== g.id && this.approaching(s, t) && this.aimScore(s, t) < mine)) continue;
      n += 1;
    }
    return n;
  }

  /** How squarely a seen enemy's path points at `t` (lower = more), ties to the nearer base. */
  private aimScore(s: Soldier, t: Territory): number {
    const tr = this.foeTrack.get(s.id);
    if (!tr) return Infinity;
    const sp = Math.hypot(tr.vx, tr.vy) || 1;
    const perp = Math.abs(tr.vx * (t.center.y - s.y) - tr.vy * (t.center.x - s.x)) / sp;
    return perp * 3 + dist(s, t.center) * 0.2;
  }

  private threatened(game: Game, t: Territory): boolean {
    return this.seenIncoming(game, t) > 0;
  }

  private marchingFromBase(game: Game, homeId: number, toId: number): number {
    let n = 0;
    for (const s of game.soldiers) {
      if (s.owner !== this.self || s.homeId !== homeId) continue;
      if (s.state !== "march" && s.state !== "strike") continue;
      if (s.toId === toId) n += 1;
    }
    return n;
  }

  private foesNearBase(game: Game, t: Territory): number {
    let n = 0;
    for (const s of this.visibleFoes(game)) {
      if (dist(s, t.center) <= BASE_SIGHT * 2.2) n += 1;
    }
    return n;
  }

  private peacetimeGarrison(game: Game, t: Territory): number {
    const anchor = this.anchorHome(game);
    return anchor && t.id === anchor.id ? 2 : 1;
  }

  private spare(game: Game, t: Territory, expandTo?: Territory | null): number {
    if (t.owner !== this.self) return 0;
    const free = game.freeGarrison(t.id).length;
    const incoming = this.seenIncoming(game, t);
    if (incoming > 0) {
      const reserve = Math.max(this.level1Reserve(game, t), incoming + 2);
      if (free <= reserve) return 0;
      return free - reserve;
    }
    let reserve = this.peacetimeGarrison(game, t);
    if (expandTo?.owner === "neutral") {
      const anchor = this.anchorHome(game);
      const marchingOut = this.marchingFromBase(game, t.id, expandTo.id);
      reserve = Math.max(
        reserve,
        expandHomeReserve({
          travelSec: this.travel(t, expandTo),
          freeGarrison: free,
          marchingOut,
          isMainBase: (anchor?.id ?? t.id) === t.id,
          baseCount: this.lands(game).length,
          foesNearHome: this.foesNearBase(game, t),
        }),
      );
    }
    if (free <= reserve) return 0;
    return free - reserve;
  }

  private totalSpare(game: Game): number {
    let n = 0;
    for (const t of this.lands(game)) n += this.spare(game, t);
    return n;
  }

  private bestSpareBase(game: Game, min = 1): Territory | null {
    const lands = this.lands(game).filter((t) => this.spare(game, t) >= min);
    if (lands.length === 0) return null;
    return [...lands].sort((a, b) => this.spare(game, b) - this.spare(game, a))[0];
  }

  private fund(game: Game, dest: Territory, need: number): Territory[] | null {
    const expandCtx = dest.owner === "neutral" ? dest : undefined;
    const ranked = this.lands(game)
      .filter((t) => this.spare(game, t, expandCtx) > 0)
      .sort((a, b) => dist(a.center, dest.center) - dist(b.center, dest.center));
    if (ranked.length === 0) return null;
    if (game.difficulty === "easy") {
      const from = ranked[0];
      if (this.spare(game, from, expandCtx) < need) return null;
      return [from];
    }
    const picked: Territory[] = [];
    let got = 0;
    const near = dist(ranked[0].center, dest.center);
    for (const t of ranked) {
      if (dist(t.center, dest.center) > near + PULL_SPAN) break;
      picked.push(t);
      got += this.spare(game, t, expandCtx);
      if (got >= need) return picked;
    }
    return null;
  }

  private launch(game: Game, from: Territory, to: Territory, allIn = false, cap = Infinity): boolean {
    if (!allIn && to.owner !== "neutral" && to.owner !== this.self && this.raidTargetPaused(game, to.id)) {
      return false;
    }
    // One of our bases is short of defenders: nobody leaves to take or raid another.
    if (!allIn && to.owner !== this.self && game.clock < this.homeShortUntil) return false;
    if (!allIn && to.owner === "neutral") {
      const need = this.need(game, to, from);
      if (need <= 0) return false;
      cap = Math.min(cap, need + CAPTURE_SLACK);
    }
    // A wall facing an attack is still short: its feeder bases hold their troops.
    if (!allIn && to.owner !== this.self && this.wallBusy(game, from)) return false;
    const expandCtx = !allIn && to.owner === "neutral" ? to : undefined;
    const pool = allIn ? this.recaptureSpare(game, from) : this.spare(game, from, expandCtx);
    const have = Math.min(cap, pool);
    if (have < 1) return false;
    if (!game.send(from.id, to.id, "troop", have)) return false;
  this.markRaidCommit(game, to, have, allIn);
    if (to.id === this.lastTarget) this.repeats += 1;
    else this.repeats = 0;
    this.lastTarget = to.id;
    return true;
  }

  private commit(game: Game, dest: Territory, froms: Territory[], allIn = false): boolean {
    const repeatCap = game.difficulty === "easy" ? 1 : 3;
    if (!allIn && dest.id === this.lastTarget && this.repeats >= repeatCap) return false;
    let sent = false;
    const neutral = dest.owner === "neutral";
    for (const from of froms) {
      // Send what the target still needs (need() nets out troops already en route),
      // not the whole garrison. All-in reclaims still empty the bases on purpose.
      const need = this.need(game, dest, from);
      if (!allIn && need <= 0) break;
      let cap = allIn ? Infinity : need + 2;
      if (!allIn && neutral) {
        cap = Math.min(cap, this.spare(game, from, dest));
      }
      if (cap < 1) continue;
      if (this.launch(game, from, dest, allIn, cap)) sent = true;
    }
    return sent;
  }

  private recaptureSpare(game: Game, t: Territory): number {
    if (t.owner !== this.self) return 0;
    const free = game.freeGarrison(t.id).length;
    const incoming = this.seenIncoming(game, t);
    const keep = incoming > 0 ? incoming + 1 : 1;
    if (free <= keep) return 0;
    return free - keep;
  }

  private totalRecaptureSpare(game: Game): number {
    let n = 0;
    for (const t of this.lands(game)) n += this.recaptureSpare(game, t);
    return n;
  }

  private fundRecapture(game: Game, dest: Territory, need: number): Territory[] | null {
    const ranked = this.lands(game)
      .filter((t) => this.recaptureSpare(game, t) > 0)
      .sort((a, b) => dist(a.center, dest.center) - dist(b.center, dest.center));
    if (ranked.length === 0) return null;
    let got = 0;
    const picked: Territory[] = [];
    for (const t of ranked) {
      picked.push(t);
      got += this.recaptureSpare(game, t);
      if (got >= need) return picked;
    }
    return got >= 2 ? picked : null;
  }

  private anchorHome(game: Game): Territory | null {
    const mine = this.lands(game);
    if (mine.length === 0) return null;
    return [...mine].sort((a, b) => a.id - b.id)[0];
  }

  private syncOwnedBases(game: Game): void {
    const mine = this.lands(game);
    const current = new Set(mine.map((t) => t.id));
    if (this.ownedBaseIds.size === 0) {
      this.ownedBaseIds = current;
      return;
    }
    const anchor = this.anchorHome(game);
    for (const id of this.ownedBaseIds) {
      if (current.has(id)) continue;
      const t = game.territories[id];
      if (!t || t.owner === this.self || t.owner === "neutral") continue;
      if (this.recapture.has(id)) continue;
      const anchorDist = anchor ? dist(anchor.center, t.center) : 9999;
      const nearDist = mine.length > 0 ? this.nearest(t, mine) : anchorDist;
      const lossDist = Math.min(anchorDist, nearDist);
      const distant = !recaptureIsNear(lossDist);
      this.recapture.set(id, {
        phase: distant ? "buildup" : "brute",
        tries: 0,
        lostAt: this.age,
        distant,
        waveGoal: 0,
      });
    }
    for (const id of [...this.recapture.keys()]) {
      const t = game.territories[id];
      if (!t || t.owner === this.self) this.recapture.delete(id);
    }
    this.ownedBaseIds = current;
  }

  /** Three-step reclaim: mass from nearby forts, then all spare troops, then give up. */
  private tryRecapture(game: Game): boolean {
    if (this.recapture.size === 0) return false;
    const mine = this.lands(game);
    if (mine.length === 0) return false;

    let job: { id: number; dest: Territory; st: RecaptureTarget } | null = null;
    let bestD = Infinity;
    const anchor = this.anchorHome(game);
    for (const [id, st] of this.recapture) {
      if (st.phase === "abandoned") continue;
      const dest = game.territories[id];
      if (!dest || dest.owner === this.self) continue;
      const d = anchor ? dist(anchor.center, dest.center) : this.nearest(dest, mine);
      if (d < bestD) {
        bestD = d;
        job = { id, dest, st };
      }
    }
    if (!job) return false;

    const { id, dest, st } = job;
    const home = this.closest(mine, dest);
    if (!home) {
      this.recapture.delete(id);
      return false;
    }

    st.tries += 1;
    const need = this.need(game, dest, home);
    const travelSec = dist(home.center, dest.center) / ARMY_SPEED;

    if (st.phase === "buildup") {
      if (st.waveGoal <= 0) {
        st.waveGoal = recaptureWaveGoal(travelSec, need, dest.health, SPAWN_INTERVAL);
      }
      const pool = this.totalSpare(game);
      const marchReady = this.age - st.lostAt >= travelSec + 6;
      const troopsReady = pool >= st.waveGoal;
      if (!troopsReady && !marchReady) {
        if (game.rng() < RECAPTURE_MUSTER_CHANCE) {
          this.noteStrategy("recaptureMuster");
          this.wait = randRange(game.rng, RECAPTURE_BUILDUP_WAIT_LO, RECAPTURE_BUILDUP_WAIT_HI);
          return true;
        }
        if (st.tries < RECAPTURE_BUILDUP_TRIES) return false;
      }
      if (pool < Math.max(3, Math.ceil(st.waveGoal * 0.55)) && !marchReady) {
        if (st.tries >= RECAPTURE_BUILDUP_TRIES) {
          st.phase = "abandoned";
          this.recapture.delete(id);
          this.noteStrategy("recaptureDrop");
        }
        return false;
      }
      st.phase = "wave";
      st.tries = 0;
    }

    if (st.phase === "wave") {
      const troopGoal = Math.max(st.waveGoal || need, need);
      let froms = this.fundRecapture(game, dest, troopGoal);
      if (!froms) froms = this.fund(game, dest, troopGoal);
      const draft = froms?.reduce((n, t) => n + this.recaptureSpare(game, t), 0) ?? 0;
      if (!froms || draft < Math.min(troopGoal, Math.max(4, dest.health + 2))) {
        st.phase = "allin";
        st.tries = 0;
      } else if (this.commit(game, dest, froms, true)) {
        this.noteStrategy("recaptureWave");
        this.lastTarget = dest.id;
        this.wait = randRange(game.rng, travelSec * 0.35 + 0.5, travelSec * 0.55 + 1.2);
        return true;
      } else {
        st.phase = "allin";
        st.tries = 0;
      }
    }

    if (st.phase === "brute") {
      const troopGoal = Math.max(need, dest.health + 2);
      const froms = this.fund(game, dest, troopGoal);
      if (froms && this.commit(game, dest, froms)) {
        this.noteStrategy("recapture");
        this.lastTarget = dest.id;
        this.wait = randRange(game.rng, 0.75, 1.35);
        return true;
      }
      if (st.tries >= RECAPTURE_BRUTE_TRIES) {
        st.phase = "allin";
        st.tries = 0;
      }
      return false;
    }

    if (st.phase === "allin" && !this.allows("reclaimAllIn")) {
      // All-in is switched off: give the base up instead.
      st.phase = "abandoned";
      this.recapture.delete(id);
      this.noteStrategy("recaptureDrop");
      return false;
    }

    if (st.phase === "allin") {
      const pool = this.totalRecaptureSpare(game);
      let froms = this.fund(game, dest, need);
      if (!froms) froms = this.fundRecapture(game, dest, Math.max(need, pool));
      const draft =
        froms?.reduce((n, t) => n + this.recaptureSpare(game, t), 0) ??
        0;
      const minNeed = Math.min(need, Math.max(3, dest.health));
      if (!froms || draft < minNeed) {
        st.phase = "abandoned";
        this.recapture.delete(id);
        this.noteStrategy("recaptureDrop");
        return false;
      }
      if (this.commit(game, dest, froms, true)) {
        this.noteStrategy("recaptureAll");
        this.lastTarget = dest.id;
        this.wait = randRange(game.rng, 0.55, 1.1);
        return true;
      }
      if (st.tries >= RECAPTURE_ALLIN_TRIES) {
        st.phase = "abandoned";
        this.recapture.delete(id);
        this.noteStrategy("recaptureDrop");
      }
      return false;
    }

    return false;
  }

  private greyValue(game: Game, g: Territory, maxRange = GREY_RANGE): number {
    const secured =
      game.incoming(g.id, this.self) >= g.health + this.neutralContest(game, g);
    return scoreGrey(
      this.nearest(g, this.lands(game)),
      this.nearest(g, this.foes(game)),
      secured,
      maxRange,
    );
  }

  private bestGrey(game: Game, maxRange = GREY_RANGE): Territory | null {
    let best: { t: Territory; score: number } | null = null;
    for (const g of this.greys(game)) {
      const score = this.greyValue(game, g, maxRange);
      if (score < 0) continue;
      if (!best || score > best.score) best = { t: g, score };
    }
    return best?.t ?? null;
  }

  private arm(game: Game): void {
    if (!this.allows("bows")) return;
    // Never while any base is under attack.
    if (this.lands(game).some((t) => this.threatened(game, t))) return;
    const keep = game.difficulty === "easy" ? 12 : game.difficulty === "hard" ? 2 : 5;
    const cap = game.difficulty === "easy" ? 0 : game.difficulty === "hard" ? 2 : 1;
    const maxGuns = game.difficulty === "easy" ? 0 : game.difficulty === "hard" ? 8 : 3;
    let made = 0;
    const lands = this.lands(game)
      .filter((t) => !this.threatened(game, t))
      .sort((a, b) => game.freeGarrison(b.id).length - game.freeGarrison(a.id).length);
    for (const t of lands) {
      if (made >= cap) break;
      const guns = game.garrison(t.id).filter((s) => s.kind === "gunner").length;
      if (guns >= maxGuns) continue;
      if (game.freeGarrison(t.id).length < DEFENSE_COST + keep) continue;
      if (game.convertGunner(t.id, this.self)) made += 1;
    }
  }

  /**
   * Watch visible enemies move (every 0.25s). The AI judges an attack from what
   * it sees: units in sight whose motion points at a base. It never reads a
   * player's orders (where they clicked).
   */
  private trackFoes(game: Game): void {
    if (game.clock < this.trackAt) return;
    const now = game.clock;
    this.trackAt = now + 0.25;
    const live = new Set<number>();
    for (const s of game.soldiers) {
      if (s.owner === this.self || !isFaction(s.owner)) continue;
      if (!game.fog.sees(this.self, s.x, s.y)) continue;
      live.add(s.id);
      const prev = this.foeTrack.get(s.id);
      if (!prev) {
        this.foeTrack.set(s.id, { x: s.x, y: s.y, vx: 0, vy: 0, at: now });
        continue;
      }
      const dt = now - prev.at;
      if (dt <= 0) continue;
      const vx = (s.x - prev.x) / dt;
      const vy = (s.y - prev.y) / dt;
      prev.vx = prev.vx * 0.4 + vx * 0.6;
      prev.vy = prev.vy * 0.4 + vy * 0.6;
      prev.x = s.x;
      prev.y = s.y;
      prev.at = now;
    }
    for (const id of this.foeTrack.keys()) if (!live.has(id)) this.foeTrack.delete(id);
    this.approach.clear();
    for (const t of game.territories) {
      const list: Soldier[] = [];
      for (const s of game.soldiers) {
        if (live.has(s.id) && this.approaching(s, t)) list.push(s);
      }
      if (list.length > 0) this.approach.set(t.id, list);
    }
  }

  /** Seen motion heads at `t`: moving, pointed at it, and its line passes the ring. */
  private approaching(s: Soldier, t: Territory): boolean {
    const tr = this.foeTrack.get(s.id);
    if (!tr) return false;
    const sp = Math.hypot(tr.vx, tr.vy);
    if (sp < ARMY_SPEED * 0.35) return false;
    const dx = t.center.x - s.x;
    const dy = t.center.y - s.y;
    const d = Math.hypot(dx, dy);
    if (d > t.perimeterR * 9) return false;
    if (d < 1) return true;
    if ((tr.vx * dx + tr.vy * dy) / (sp * d) < 0.8) return false;
    return Math.abs(tr.vx * dy - tr.vy * dx) / sp < t.perimeterR * 1.6;
  }

  /** How many visible enemies are seen heading at `t` (replaces reading orders). */
  private seenIncoming(game: Game, t: Territory): number {
    void game;
    return this.approach.get(t.id)?.length ?? 0;
  }

  /**
   * Home first. A base with more seen attackers than defenders calls marching
   * troops back (nearest first) until it can hold, and blocks new sends.
   * Only marches about to land keep going: for a neutral, just the bodies the
   * capture still needs; any surplus turns around too.
   */
  private callMarchesHome(game: Game): boolean {
    if (game.clock < this.homeCallAt) return false;
    this.homeCallAt = game.clock + 0.5;
    const mine = this.lands(game);
    if (mine.length === 0) return false;
    const threats = [...this.assignApproach(game)]
      .map(([id, foes]) => ({ base: game.territories[id], foes: foes.length }))
      .filter((x) => x.foes >= HOME_CALL_MIN)
      .map((x) => {
        let defense = game.incoming(x.base.id, this.self);
        for (const s of game.garrison(x.base.id)) {
          // Parked out in the field: not home to defend.
          if (!fieldParked(s)) defense += s.kind === "gunner" ? 2 : 1;
        }
        return { ...x, short: Math.ceil(x.foes * 1.2) + 2 - defense, risk: x.foes / Math.max(1, defense) };
      })
      .filter((x) => x.short > 0)
      .sort((a, b) => b.risk - a.risk);
    if (threats.length === 0) return false;
    this.homeShortUntil = game.clock + HOME_CALL_HOLD;
    const scouts = new Set([...this.frontier.ids(), ...this.scoutIds()]);
    // Neutrals nearly taken keep exactly the bodies they still need (closest ones).
    const byDest = new Map<number, Soldier[]>();
    const pool: Soldier[] = [];
    for (const s of game.soldiers) {
      if (s.owner !== this.self || s.state !== "march" || s.wallId != null || s.mine || scouts.has(s.id)) continue;
      if (s.toId == null) {
        if (s.marchPt) pool.push(s);
        continue;
      }
      if (game.territories[s.toId]?.owner === this.self) continue;
      const list = byDest.get(s.toId) ?? [];
      list.push(s);
      byDest.set(s.toId, list);
    }
    const base = threats[0].base;
    for (const [id, list] of byDest) {
      const dest = game.territories[id];
      const landing = list
        .filter((s) => dist(s, dest.center) < dist(s, base.center) / 3)
        .sort((a, b) => dist(a, dest.center) - dist(b, dest.center));
      let keep = landing;
      if (dest.owner === "neutral") {
        const needed = Math.ceil(dest.health) + CAPTURE_SLACK;
        // Too few to finish it: they are worth more at home.
        keep = landing.length >= dest.health ? landing.slice(0, needed) : [];
      }
      const stay = new Set(keep.map((s) => s.id));
      pool.push(...list.filter((s) => !stay.has(s.id)));
    }
    let turned = false;
    for (const t of threats) {
      if (pool.length === 0) break;
      pool.sort((a, b) => dist(a, t.base.center) - dist(b, t.base.center));
      const back = pool.splice(0, t.short);
      if (game.redirectToBase(back.map((s) => s.id), t.base.id) > 0) turned = true;
    }
    return turned;
  }

  /**
   * Last stand: a seen attack big enough to take a base outranks everything.
   * Losing a base is close to losing the game, so every other base that is not
   * itself under attack sends ALL its spears (no reserve) to the one in danger.
   * Judged only from what is seen: foes heading at the base or sitting near it.
   */
  private lastStand(game: Game): boolean {
    if (game.clock < this.standCheckAt) return false;
    this.standCheckAt = game.clock + 1;
    const mine = this.lands(game);
    if (mine.length < 2) return false;
    // Each seen attacker counts against ONE base: the one its motion line
    // passes closest to (ties: nearer). One group used to count against every
    // base near its path, and bases fed troops back and forth.
    const threat = new Map<number, number>();
    for (const s of game.soldiers) {
      if (s.owner === this.self || !isFaction(s.owner)) continue;
      if (!game.fog.sees(this.self, s.x, s.y)) continue;
      let best: Territory | null = null;
      let bestScore = Infinity;
      for (const t of mine) {
        const heading = this.approaching(s, t);
        const d = dist(s, t.center);
        const close = d < t.perimeterR * 3;
        if (!heading && !close) continue;
        // Heading: how squarely its path points at this base (a base it is only
        // passing on the way is off-line); close-by foes count for the nearest.
        let score = d * 1.5;
        if (close) score = d * 0.5;
        else if (heading) {
          const tr = this.foeTrack.get(s.id)!;
          const sp = Math.hypot(tr.vx, tr.vy) || 1;
          const perp = Math.abs(tr.vx * (t.center.y - s.y) - tr.vy * (t.center.x - s.x)) / sp;
          score = perp * 3 + d * 0.2;
        }
        if (score < bestScore) {
          bestScore = score;
          best = t;
        }
      }
      if (best) threat.set(best.id, (threat.get(best.id) ?? 0) + 1);
    }
    // Keep a call alive briefly so the target does not flip between bases.
    let pick: Territory | null = null;
    if (this.stand && this.stand.until > game.clock) {
      pick = mine.find((t) => t.id === this.stand!.baseId) ?? null;
    }
    if (!pick) {
      let worst = 0;
      for (const t of mine) {
        const n = threat.get(t.id) ?? 0;
        if (n < LAST_STAND_MIN) continue;
        let defense = game.incoming(t.id, this.self);
        for (const s of game.garrison(t.id)) defense += s.kind === "gunner" ? 2 : 1;
        // Attackers this size beat the garrison and whatever wall it can post.
        if (n < defense * 0.85) continue;
        const ratio = n / Math.max(1, defense);
        if (ratio > worst) {
          worst = ratio;
          pick = t;
        }
      }
      if (!pick) {
        this.stand = null;
        return false;
      }
      this.stand = { baseId: pick.id, until: game.clock + 15 };
    }
    let sent = false;
    for (const o of mine) {
      if (o.id === pick.id) continue;
      if ((threat.get(o.id) ?? 0) >= 3) continue;
      if (game.send(o.id, pick.id, "troop")) sent = true;
    }
    return sent;
  }

  /**
   * Spear wall (reactive). When 3+ visible enemies are marching on one of our
   * bases, put a spear line across their path, between the base and them. It
   * slows and thins the attack so bowmen can reposition, help can arrive and
   * the base can spawn more. Rebuilt if the attack swings around; disbanded
   * (crew walks home) once no attacker has been seen for a while.
   */
  private reactSpearWalls(game: Game): boolean {
    const on = this.allows("wall");
    // Forget walls that are gone (crew killed or reassigned).
    for (const [baseId, list] of this.reactWalls) {
      const alive = list.filter((w) => game.walls.some((x) => x.id === w.wallId));
      if (alive.length > 0) this.reactWalls.set(baseId, alive);
      else this.reactWalls.delete(baseId);
    }
    if (!on) {
      this.wallNeeds = [];
      for (const list of this.reactWalls.values()) for (const w of list) game.disbandWall(w.wallId);
      this.reactWalls.clear();
      return false;
    }
    if (game.clock < this.wallCheckAt) return false;
    // Fast: a wall starts the moment a group is in sight.
    this.wallCheckAt = game.clock + 0.25;
    this.wallNeeds = [];
    let built = false;
    // One attack, one base: each seen attacker counts only for the base its
    // path points at most squarely, so neighbouring bases do not both wall up.
    const assigned = this.assignApproach(game);
    const active: { wallId: number; baseId: number; size: number }[] = [];
    const idle: { baseId: number; w: ReactWall }[] = [];
    for (const t of this.lands(game)) {
      const ring = t.perimeterR;
      const list = this.reactWalls.get(t.id) ?? [];
      // A wall stays up while foes are near the wall itself (moving or not).
      for (const w of list) {
        const wall = game.walls.find((x) => x.id === w.wallId);
        if (!wall) continue;
        const mid = wall.path[Math.floor(wall.path.length / 2)];
        let near = 0;
        for (const s of game.soldiers) {
          if (s.owner === this.self || !isFaction(s.owner)) continue;
          if (!game.fog.sees(this.self, s.x, s.y)) continue;
          if (dist(s, mid) < ring * 2.5) near += 1;
        }
        // Wall holds (7): attackers that stopped near it keep it up.
        if (near >= 2 && this.allows("wallLinger")) w.lastThreat = game.clock;
      }
      // Seen movement only, split into attack groups by direction.
      const groups = this.attackGroups(t, assigned.get(t.id) ?? [])
        .filter((g) => g.length >= 3)
        .slice(0, this.allows("wallMulti") ? WALL_MAX_PER_BASE : 1);
      // Spare spears: home keeps WALL_HOME_KEEP, nearby calm bases chip in.
      const homeFree = game
        .freeGarrison(t.id)
        .filter((s) => s.kind === "troop" && !s.marchPt && s.wallId == null);
      const spears = homeFree.slice(0, Math.max(0, homeFree.length - WALL_HOME_KEEP));
      if (groups.length > 0) {
        for (const o of this.lands(game)) {
          if (o.id === t.id || dist(o.center, t.center) > WALL_HELP_RANGE) continue;
          if ((assigned.get(o.id)?.length ?? 0) > 0) continue;
          const free = game
            .freeGarrison(o.id)
            .filter((s) => s.kind === "troop" && !s.marchPt && s.wallId == null);
          spears.push(...free.slice(0, Math.max(0, free.length - WALL_HOME_KEEP)));
        }
      }
      // Not enough for a wall bigger than the attack: call in every other calm
      // base (any distance) and the scouts.
      const wantAll = groups.reduce((n, g) => n + Math.max(3, Math.ceil(g.length * 1.5) + 2), 0);
      const posted = list.reduce((n, w) => n + game.soldiers.filter((s) => s.wallId === w.wallId).length, 0);
      if (groups.length > 0 && spears.length + posted < wantAll && this.allows("wallCallIn")) {
        for (const o of this.lands(game)) {
          if (o.id === t.id || dist(o.center, t.center) <= WALL_HELP_RANGE) continue;
          if ((assigned.get(o.id)?.length ?? 0) > 0) continue;
          const free = game
            .freeGarrison(o.id)
            .filter((s) => s.kind === "troop" && !s.marchPt && s.wallId == null);
          spears.push(...free.slice(0, Math.max(0, free.length - WALL_HOME_KEEP)));
        }
        if (spears.length + posted < wantAll) {
          const scouts = [...this.frontier.ids(), ...this.scoutIds()];
          if (scouts.length > 0 && game.clock >= this.scoutHoldUntil) {
            this.frontier.release(game);
            game.recallHome([...this.scoutIds()]);
            this.scoutParties = [];
          }
          this.scoutHoldUntil = game.clock + SCOUT_CALL_HOLD;
        }
      }
      const matched = new Set<ReactWall>();
      for (const grp of groups) {
        let cx = 0;
        let cy = 0;
        for (const a of grp) {
          cx += a.x;
          cy += a.y;
        }
        cx /= grp.length;
        cy /= grp.length;
        const toThreat = dist({ x: cx, y: cy }, t.center);
        const bearing = Math.atan2(cy - t.center.y, cx - t.center.x);
        // The wall already facing this group, if any.
        let m: ReactWall | null = null;
        let md = Infinity;
        for (const w of list) {
          if (matched.has(w)) continue;
          const d = angleGap(bearing, w.bearing);
          if (d < md) {
            md = d;
            m = w;
          }
        }
        if (m && md > 1.4) m = null;
        if (m) {
          matched.add(m);
          m.lastThreat = game.clock;
        }
        // Overwhelm: 1.5x the group +2, no cap (armies get large). Calm nearby
        // bases feed it, so the wall in front of the attack looks as big as possible.
        const want = Math.max(3, Math.ceil(grp.length * 1.5) + 2);
        const need = { baseId: t.id, want, crew: 0, size: grp.length, at: { x: cx, y: cy } };
        this.wallNeeds.push(need);
        if (m) need.crew = game.soldiers.filter((s) => s.wallId === m!.wallId).length;
        // Already at the ring: too late to post or move a line (the garrison holds).
        if (toThreat < ring * 1.35) {
          need.crew = Math.max(need.crew, game.garrison(t.id).length);
          continue;
        }
        const path = this.reactWallPath(game, t, grp, cx, cy, bearing, toThreat, want);
        if (m) {
          const crew = game.soldiers.filter((s) => s.wallId === m!.wallId);
          const fighting = crew.some((s) => s.state === "defend" || s.state === "strike");
          // Swung around: turn the SAME crew to face it (never mid-fight, never home).
          // Also re-fit the width when the attack's front changed a lot.
          const wall = game.walls.find((x) => x.id === m!.wallId);
          const perLine = wall ? Math.floor(wallLength(wall.path) / SOLDIER_GAP + 1e-6) + 1 : 1;
          const fitLine = Math.floor(wallLength(path) / SOLDIER_GAP + 1e-6) + 1;
          const refit = Math.abs(perLine - fitLine) >= 3;
          if ((md >= 0.8 || refit) && !fighting && validWallPath(path)) {
            if (game.moveWall(m.wallId, path, t.center)) {
              m.bearing = bearing;
              built = true;
            }
          }
          // More came into view: add to the back ranks, posted crew stay put.
          if (crew.length < want && spears.length > 0) {
            const extra = spears.splice(0, want - crew.length);
            // Extra crew stack as new rows behind; the wall never gets longer.
            if (game.growWall(m.wallId, extra, t.id, WALL_ANY_DEPTH) > 0) built = true;
            need.crew += extra.length;
          }
          active.push({ wallId: m.wallId, baseId: t.id, size: grp.length });
          continue;
        }
        const n = Math.min(want, spears.length);
        if (n < 3 || !validWallPath(path)) continue;
        const crew = spears.splice(0, n);
        if (!game.formWallFor(this.self, t.id, path, n, "troop", crew)) continue;
        need.crew = n;
        const wall = game.walls[game.walls.length - 1];
        // Helpers from other bases now belong to this base (they count here).
        for (const s of crew) s.homeId = t.id;
        // Ranks stack toward the base, whichever side the crew walked in from.
        game.moveWall(wall.id, path, t.center);
        const entry = { wallId: wall.id, bearing, lastThreat: game.clock };
        list.push(entry);
        matched.add(entry);
        active.push({ wallId: wall.id, baseId: t.id, size: grp.length });
        built = true;
      }
      // Short walls with no spare spears left nearby cannot grow: mark them stuck.
      if (spears.length === 0) for (const nd of this.wallNeeds) if (nd.baseId === t.id) nd.stuck = true;
      for (const w of list) if (!matched.has(w)) idle.push({ baseId: t.id, w });
      if (list.length > 0) this.reactWalls.set(t.id, list);
      else this.reactWalls.delete(t.id);
    }
    // Walls no attack group is heading for. If a wall is facing an attack right
    // now, their crews join it (one big wall); otherwise the 8s rule sends them home.
    const main = [...active].sort((a, b) => b.size - a.size)[0];
    for (const { baseId, w } of idle) {
      const crew = game.soldiers.filter((s) => s.wallId === w.wallId);
      const fighting = crew.some((s) => s.state === "defend" || s.state === "strike");
      let drop = false;
      if (main && !fighting && main.wallId !== w.wallId) {
        for (const s of crew) s.wallId = null;
        const mainSize = game.soldiers.filter((s) => s.wallId === main.wallId).length + crew.length;
        void mainSize;
        game.growWall(main.wallId, crew, main.baseId, WALL_ANY_DEPTH);
        game.disbandWall(w.wallId);
        drop = true;
        built = true;
      } else if (game.clock - w.lastThreat > (this.allows("wallLinger") ? 12 : 1)) {
        game.disbandWall(w.wallId);
        drop = true;
      }
      if (!drop) continue;
      const rest = (this.reactWalls.get(baseId) ?? []).filter((x) => x !== w);
      if (rest.length > 0) this.reactWalls.set(baseId, rest);
      else this.reactWalls.delete(baseId);
    }
    return built;
  }

  /**
   * Seen attackers (moving toward us) split between our bases: each one goes
   * to the single base its path points at most squarely (ties: nearer).
   */
  private assignApproach(game: Game): Map<number, Soldier[]> {
    const out = new Map<number, Soldier[]>();
    const mine = this.lands(game);
    const seen = new Set<number>();
    for (const t of mine) for (const s of this.approach.get(t.id) ?? []) seen.add(s.id);
    for (const s of game.soldiers) {
      if (!seen.has(s.id)) continue;
      const tr = this.foeTrack.get(s.id);
      if (!tr) continue;
      const sp = Math.hypot(tr.vx, tr.vy) || 1;
      let best: Territory | null = null;
      let bestScore = Infinity;
      for (const t of mine) {
        if (!this.approaching(s, t)) continue;
        const d = dist(s, t.center);
        const perp = Math.abs(tr.vx * (t.center.y - s.y) - tr.vy * (t.center.x - s.x)) / sp;
        const score = perp * 3 + d * 0.2;
        if (score < bestScore) {
          bestScore = score;
          best = t;
        }
      }
      if (!best) continue;
      const list = out.get(best.id) ?? [];
      list.push(s);
      out.set(best.id, list);
      seen.add(-1 - s.id); // mark assigned
    }
    // An enemy army parked in the field near a base is a threat too (not only
    // one walking at it): each goes to the nearest base within LURK_RINGS.
    for (const s of this.allows("wallParked") ? this.fieldFoes(game) : []) {
      if (seen.has(-1 - s.id)) continue;
      let best: Territory | null = null;
      let bestD = Infinity;
      for (const t of mine) {
        const d = dist(s, t.center);
        if (d < t.perimeterR * LURK_RINGS && d < bestD) {
          bestD = d;
          best = t;
        }
      }
      if (!best) continue;
      const list = out.get(best.id) ?? [];
      list.push(s);
      out.set(best.id, list);
    }
    return out;
  }

  /** Seen enemies out in the field (not inside one of their own base rings). */
  private fieldFoes(game: Game): Soldier[] {
    const homes = game.territories.filter((t) => isFaction(t.owner) && t.owner !== this.self);
    return this.visibleFoes(game).filter(
      (s) => !homes.some((t) => t.owner === s.owner && dist(s, t.center) < t.perimeterR * 1.6),
    );
  }

  /** Split seen attackers on one base into groups by bearing; biggest first. */
  private attackGroups(t: Territory, attackers: Soldier[]): Soldier[][] {
    if (attackers.length === 0) return [];
    const items = attackers
      .map((s) => ({ s, a: Math.atan2(s.y - t.center.y, s.x - t.center.x) }))
      .sort((x, y) => x.a - y.a);
    const groups: Soldier[][] = [[items[0].s]];
    for (let i = 1; i < items.length; i++) {
      if (items[i].a - items[i - 1].a > WALL_GROUP_GAP) groups.push([]);
      groups[groups.length - 1].push(items[i].s);
    }
    // Wrap: the last and first groups meet across +/-PI.
    if (groups.length > 1 && items[0].a + Math.PI * 2 - items[items.length - 1].a <= WALL_GROUP_GAP) {
      groups[0].push(...groups.pop()!);
    }
    return groups.sort((a, b) => b.length - a.length);
  }

  /**
   * Line across one attack group's path: as wide as the group (4+ spots,
   * grows wider and deeper with the crew, no size cap), between base and group, and inside bowman range
   * when the base has bowmen so they can shoot over it.
   */
  private reactWallPath(
    game: Game,
    t: Territory,
    grp: Soldier[],
    cx: number,
    cy: number,
    bearing: number,
    toThreat: number,
    crewN: number,
  ): Point[] {
    const ring = t.perimeterR;
    // Close to the base, just outside its ring: quick to man, and the base
    // backs it up. (It used to sit up to 1.9 rings out, toward the attack.)
    void toThreat;
    // Width: at least the attackers' front +1 a side; wider (up to ~1.4x their
    // front) when the crew can still make 2 rows; never wider than that.
    let lo0 = Infinity;
    let hi0 = -Infinity;
    {
      const px0 = -Math.sin(bearing);
      const py0 = Math.cos(bearing);
      for (const a of grp) {
        const side = (a.x - cx) * px0 + (a.y - cy) * py0;
        lo0 = Math.min(lo0, side);
        hi0 = Math.max(hi0, side);
      }
    }
    const enemyFront = Number.isFinite(lo0) ? Math.ceil((hi0 - lo0) / SOLDIER_GAP) + 1 : 1;
    const minFront = Math.max(WALL_MIN_FRONT, enemyFront + 2);
    const wideFront = Math.max(minFront, Math.ceil(enemyFront * 1.4) + 2);
    const fitFront = Math.min(wideFront, Math.max(minFront, Math.floor(crewN / 2)));
    const rows = Math.ceil(Math.max(1, crewN) / fitFront);
    // Between the inner ring and the 2nd (invisible) ring, and never inside the
    // visible ring: rows stack toward the base, so the back row must clear it.
    let reach = Math.max(ring * (1 + DEFENSE_OUTER_MUL) / 2, ring + rows * SOLDIER_GAP + SOLDIER_GAP);
    const bowmen = game.garrison(t.id).some((s) => s.kind === "gunner" && s.wallId == null);
    if (bowmen) reach = Math.max(ring + rows * SOLDIER_GAP + SOLDIER_GAP, Math.min(reach, ring * GUNNER_SIGHT_MUL - SOLDIER_GAP));
    const mx = t.center.x + Math.cos(bearing) * reach;
    const my = t.center.y + Math.sin(bearing) * reach;
    const px = -Math.sin(bearing);
    const py = Math.cos(bearing);
    let lo = Infinity;
    let hi = -Infinity;
    for (const a of grp) {
      const side = (a.x - cx) * px + (a.y - cy) * py;
      lo = Math.min(lo, side);
      hi = Math.max(hi, side);
    }
    const spread = Number.isFinite(lo) ? hi - lo : 0;
    // Width is fitFront (above). Bigger crews become more rows behind it, a
    // thicker line; a long thin wall left its ends too far out to help.
    void spread;
    const front = fitFront;
    // +1px so the engine's floor(length / gap) + 1 really gives `front` spots.
    const half = Math.max(MIN_WALL_LEN / 2, ((Math.min(front, crewN) - 1) * SOLDIER_GAP + 1) / 2);
    const clampX = (x: number) => Math.max(16, Math.min(WORLD_W - 16, x));
    const clampY = (y: number) => Math.max(16, Math.min(WORLD_H - 16, y));
    return this.outOfFoeRings(game, t, [
      { x: clampX(mx - px * half), y: clampY(my - py * half) },
      { x: clampX(mx), y: clampY(my) },
      { x: clampX(mx + px * half), y: clampY(my + py * half) },
    ]);
  }

  /** True if any point along the wall lies inside an enemy base's 2nd (outer) ring. */
  private inFoeRing(game: Game, path: readonly Point[]): boolean {
    const foes = game.territories.filter((f) => isFaction(f.owner) && f.owner !== this.self);
    if (foes.length === 0) return false;
    const step = SOLDIER_GAP * 0.5;
    for (let i = 0; i < path.length; i++) {
      const a = path[i];
      const b = path[Math.min(i + 1, path.length - 1)];
      const n = Math.max(1, Math.ceil(dist(a, b) / step));
      for (let k = 0; k <= n; k++) {
        const p = { x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n };
        for (const f of foes) {
          if (dist(p, f.center) < f.perimeterR * DEFENSE_OUTER_MUL) return true;
        }
      }
    }
    return false;
  }

  /**
   * AI walls may never sit inside an enemy's 2nd perimeter ring. Slide the line
   * back toward its own base until it clears; [] (invalid) if it never does.
   */
  private outOfFoeRings(game: Game, home: Territory, path: Point[]): Point[] {
    if (!this.inFoeRing(game, path)) return path;
    const mid = path[Math.floor(path.length / 2)];
    const d = dist(mid, home.center);
    if (d < 1) return [];
    const ux = (home.center.x - mid.x) / d;
    const uy = (home.center.y - mid.y) / d;
    // Never pull the line inside our own perimeter.
    const maxBack = d - home.perimeterR;
    for (let back = SOLDIER_GAP * 0.5; back <= maxBack; back += SOLDIER_GAP * 0.5) {
      const moved = path.map((p) => ({ x: p.x + ux * back, y: p.y + uy * back }));
      if (!this.inFoeRing(game, moved)) return moved;
    }
    return [];
  }

  /**
   * Bow guard: spend surplus spearmen on base-defense bowmen.
   * - One bowman per think at most, and a per-base cooldown: a burst is 6
   *   spears each and leaves the base thin.
   * - Never while the base is being hit, and only from true surplus: the base
   *   keeps a spear screen of 2 per bowman (+2) so bowmen are never the front.
   * - Frontier bases (closest to known enemies) get more; interior bases get 1.
   * - Bowmen at guarded bases orbit an inner ring behind the spears.
   */
  private bowGuard(game: Game): boolean {
    const on = this.allows("bowGuard");
    for (const t of game.territories) {
      if (t.owner === this.self) game.setBowGuard(t.id, on);
    }
    if (!on) return false;
    const mine = this.lands(game);
    if (mine.length === 0) return false;
    // Only spend from a real surplus across the whole side.
    const pool = this.totalSpare(game);
    if (pool < DEFENSE_COST + 4) return false;
    // Expansion first: free land on offer gets the troops before bowmen do.
    if (this.allows("capture")) {
      const open = this.level1OpenLand(game);
      const near = open ? this.closest(mine, open) : null;
      if (open && near && pool < this.need(game, open, near) + DEFENSE_COST + 4) return false;
    }
    const perBase = game.difficulty === "easy" ? 1 : game.difficulty === "hard" ? 5 : 3;
    const cooldown = game.difficulty === "hard" ? 6 : game.difficulty === "easy" ? 16 : 9;
    const foes = this.foes(game);
    const ranked = mine
      .map((t) => ({ t, front: foes.length > 0 ? this.nearest(t, foes) : 9999 }))
      .sort((a, b) => a.front - b.front);
    const frontD = ranked[0]?.front ?? 9999;
    for (const { t, front } of ranked) {
      if (this.threatened(game, t)) continue;
      if ((this.bowGuardAt.get(t.id) ?? 0) > game.clock) continue;
      const guns = game.garrison(t.id).filter((s) => s.kind === "gunner" && s.wallId == null).length;
      // Interior bases (well behind the front) only need a token guard.
      const interior = mine.length > 1 && front > frontD + 260 * MAP_SCALE;
      const cap = interior ? 1 : perBase;
      if (guns >= cap) continue;
      const spears = game
        .freeGarrison(t.id)
        .filter((s) => s.kind === "troop" && !s.marchPt).length;
      const screen = Math.max(this.peacetimeGarrison(game, t), (guns + 1) * 2 + 2);
      if (spears - DEFENSE_COST < screen) continue;
      if (!game.convertGunner(t.id, this.self)) continue;
      this.bowGuardAt.set(t.id, game.clock + cooldown);
      return true;
    }
    return false;
  }

  private easyPlan(game: Game, pace: AiPace): void {
    if (game.rng() < pace.planSkip && this.staleTier === 0) {
      this.noteIdle(game);
      return;
    }
    if (this.staleTier >= 2 && this.pushFoeBases(game, pace.attackRange + 140 * MAP_SCALE)) {
      this.noteStrategy("push");
      return;
    }
    if (this.staleTier >= 1 && game.rng() < 0.72 && this.pushFoeBases(game, pace.attackRange)) {
      this.noteStrategy("push");
      return;
    }
    const grey = this.bestGrey(game, pace.greyRange);
    if (this.allows("capture") && grey && game.rng() < 0.75 && this.staleTier === 0) {
      const home = this.closest(this.lands(game), grey);
      if (home && dist(home.center, grey.center) < pace.greyRange) {
        if (this.launch(game, home, grey)) {
          this.noteStrategy("grey");
          return;
        }
      }
    }
    const mine = this.lands(game);
    if (mine.length === 0) return;
    if (this.pushFoeBases(game, pace.attackRange)) this.noteStrategy("push");
    else this.noteIdle(game);
  }

  /** Level 1 — alternate offense when nothing favorable has happened for a while. */
  private level1StalePivot(game: Game): boolean {
    if (!this.allows("stale")) return false;
    const read = readPlayerTactics(game, this.self, (s, b) => this.approaching(s, b));
    const pushMin = this.staleTier >= 2 ? 2 : 4;
    switch (this.staleShift % 4) {
      case 0:
        return this.level1Push(game, pushMin);
      case 1:
        return this.attack(game);
      case 2:
        if (this.level1Bowmen(game, read)) return true;
        return this.level1Attack(game, read);
      default: {
        const target = pickHarassTarget(game, this.self);
        if (!target) return this.level1Push(game, pushMin);
        const home = this.closest(this.lands(game), target);
        if (!home) return this.level1Push(game, pushMin);
        const froms = this.fund(game, target, this.need(game, target, home));
        if (!froms) return this.level1Push(game, pushMin);
        return this.commit(game, target, froms);
      }
    }
  }

  /** Custom maps — expand, contest, or siege depending on stale shift. */
  private customStalePivot(game: Game): boolean {
    if (!this.allows("stale")) return false;
    switch (this.staleShift % 3) {
      case 0:
        return this.attack(game);
      case 1:
        return this.contest(game);
      default: {
        const grey = this.bestGrey(game);
        if (!grey) return this.attack(game);
        const home = this.closest(this.lands(game), grey);
        if (!home) return false;
        const froms = this.fund(game, grey, this.need(game, grey, home));
        if (!froms || !this.allows("capture")) return this.attack(game);
        return this.commit(game, grey, froms);
      }
    }
  }

  private pushFoeBases(game: Game, range: number): boolean {
    if (!this.allows("attack")) return false;
    const mine = this.lands(game);
    if (mine.length === 0) return false;
    const foes = [...this.foes(game)].sort(
      (a, b) => dist(a.center, mine[0].center) - dist(b.center, mine[0].center),
    );
    const holdCap = this.staleTier >= 2 ? 9 : 4;
    for (const to of foes) {
      const home = this.closest(mine, to);
      if (!home) continue;
      if (dist(home.center, to.center) > range) continue;
      if (this.have(game, to) > holdCap) continue;
      if (this.launch(game, home, to)) return true;
    }
    return false;
  }

  /** Empty neutral nobody is marching on, and we have not already paid for it. */
  private level1OpenLand(game: Game): Territory | null {
    return bestEmptyNeutral(
      game.territories,
      this.self,
      (id) => {
        const t = game.territories[id];
        return t ? this.have(game, t) : 0;
      },
      (t) => {
        if (!game.fog.seesBase(this.self, t)) return true;
        const foeIn = this.seenIncoming(game, t);
        if (foeIn > 0) return true;
        return game.incoming(t.id, this.self) >= t.health;
      },
    );
  }

  /** True when spare troops can take a player base outright. */
  private level1Crush(game: Game): boolean {
    const mine = this.lands(game);
    const spare = this.totalSpare(game);
    for (const to of this.foes(game)) {
      const home = this.closest(mine, to);
      if (!home) continue;
      if (canOverwhelm(spare, this.need(game, to, home), this.have(game, to))) return true;
    }
    return false;
  }

  private level1TakeEmpty(game: Game): boolean {
    if (!this.allows("capture")) return false;
    const empty = this.level1OpenLand(game);
    if (!empty) return false;
    const home = this.closest(this.lands(game), empty);
    if (!home) return false;
    const froms = this.fund(game, empty, this.need(game, empty, home));
    if (!froms) return false;
    return this.commit(game, empty, froms);
  }

  private level1Plan(game: Game): void {
    if (this.allows("capture") && this.level1OpenLand(game) && !this.level1Crush(game)) {
      if (this.level1TakeEmpty(game)) {
        this.noteStrategy("empty");
        return;
      }
      // Free land is the best deal on the map: bank for it instead of
      // spending the troops on raids or pivots (a capture also ends stagnation).
      this.noteStrategy("empty");
      return;
    }

    const front = frontNeutral(game, this.self);
    if (this.allows("capture") && front) {
      const home = this.closest(this.lands(game), front);
      if (home) {
        const froms = this.fund(game, front, this.need(game, front, home));
        if (froms && this.commit(game, front, froms)) {
          this.noteStrategy("expand");
          return;
        }
      }
    }

    if (this.staleTier >= 1 && this.level1StalePivot(game)) {
      this.noteStrategy("stale");
      return;
    }

    const read = readPlayerTactics(game, this.self, (s, b) => this.approaching(s, b));
    const scores = stagnationActionBoost(this.staleTier, scoreLevel1Actions(read, front == null));
    const scoreCut = this.staleTier >= 2 ? 0.2 : 0.32;
    const actions: { key: keyof typeof scores; score: number; act: () => boolean }[] = [
      { key: "attack", score: scores.attack, act: () => this.level1Attack(game, read) },
      { key: "bowmen", score: scores.bowmen, act: () => this.level1Bowmen(game, read) },
      { key: "bowmanWall", score: scores.bowmanWall, act: () => this.level1BowmanWall(game, read) },
    ];
    actions.sort((a, b) => b.score - a.score);

    let acted = 0;
    let pick: AiStrategy | null = null;
    const actCap = this.staleTier >= 2 ? 1 : this.staleTier >= 1 ? 2 : 3;
    for (const choice of actions) {
      if (choice.score < scoreCut) continue;
      if (!this.level1PlayOn(choice.key)) continue;
      if (choice.act()) {
        acted += 1;
        pick = this.level1ActionStrategy(choice.key);
      }
      if (acted >= actCap) break;
      if (acted >= 1 && this.staleTier === 0 && game.rng() < 0.25) break;
    }
    const pushMin = this.staleTier >= 2 ? 3 : this.staleTier >= 1 ? 5 : 6;
    const pushPool = this.staleTier >= 1 ? 8 : 12;
    if (acted === 0) {
      if (this.level1Push(game, pushMin)) pick = "push";
    } else if (this.totalSpare(game) >= pushPool && (this.harassCd <= 0 || this.staleTier >= 1)) {
      if (this.level1Push(game, pushMin)) pick = "push";
    }
    if (pick) this.noteStrategy(pick);
    else {
      const intent = actions.find((c) => c.score >= scoreCut && this.level1PlayOn(c.key));
      if (intent) this.noteStrategy(this.level1ActionStrategy(intent.key));
      else this.noteIdle(game);
    }
  }

  /** Committed attack when the AI has massed enough troops. */
  private level1Push(game: Game, minSpare = 6): boolean {
    if (!this.allows("attack") && !this.allows("snatch") && !this.allows("harass")) return false;
    if (this.totalSpare(game) < minSpare) return false;
    if (this.snatch(game)) return true;
    if (this.attack(game)) return true;
    if (!this.allows("harass")) return false;
    const target = pickHarassTarget(game, this.self);
    if (!target) return false;
    const from = this.bestSpareBase(game, 4);
    if (!from) return false;
    if (!this.launch(game, from, target)) return false;
    this.harassCd = randRange(game.rng, 3.5, 6);
    return true;
  }

  private level1Reserve(game: Game, base: Territory): number {
    if (this.threatened(game, base)) return 8;
    return 5;
  }

  private richestBase(game: Game): Territory | null {
    const lands = this.lands(game).filter((t) => this.spare(game, t) > 0);
    if (lands.length === 0) return null;
    return [...lands].sort((a, b) => this.spare(game, b) - this.spare(game, a))[0];
  }

  private level1Attack(game: Game, read: { aggressive: number; expander: number; defensive: number }): boolean {
    if (!this.allows("harass")) return false;
    if (this.harassCd > 0 && this.staleTier === 0) return false;
    const target = pickHarassTarget(game, this.self);
    if (!target) return false;
    const pool = this.totalSpare(game);
    const minSend = harassMinTroops(read, pool);
    const from = this.bestSpareBase(game, minSend);
    if (!from) return false;
    const spare = this.spare(game, from);
    // A raid no bigger than the garrison it hits only feeds the defender.
    if (spare <= this.have(game, target)) return false;
    const enRoute = game.incoming(target.id, this.self);
    if (enRoute >= minSend && spare < minSend) return false;
    const repeatCap = this.staleTier >= 2 ? 5 : 3;
    if (target.id === this.lastTarget && this.repeats >= repeatCap) return false;
    if (!this.launch(game, from, target)) return false;
    this.harassCd = randRange(game.rng, 3.5, 6);
    this.wait = randRange(game.rng, 1.4, 2.4);
    return true;
  }

  private level1Bowmen(game: Game, read: { aggressive: number; defensive: number }): boolean {
    if (!this.allows("bows")) return false;
    const base = this.richestBase(game);
    if (!base) return false;
    const spare = this.spare(game, base);
    const reserve = this.level1Reserve(game, base) + (read.aggressive > 0.45 ? 0 : 2);
    if (spare < DEFENSE_COST + reserve) return false;
    const guns = game.garrison(base.id).filter((s) => s.kind === "gunner").length;
    const cap = read.aggressive > 0.5 ? 3 : 2;
    if (guns >= cap) return false;
    return game.convertGunner(base.id, this.self);
  }

  private level1BowmanWall(game: Game, read: { aggressive: number; defensive: number }): boolean {
    if (!this.allows("bowWall")) return false;
    // Reactive spear walls are separate; only bowman/planned walls count here.
    const reactive = new Set([...this.reactWalls.values()].flat().map((w) => w.wallId));
    const existing = game.walls.filter((w) => w.owner === this.self && !reactive.has(w.id)).length;
    if (existing >= 2) return false;
    const base = this.richestBase(game);
    if (!base) return false;
    const guns = game
      .garrison(base.id)
      .filter((s) => s.owner === this.self && s.kind === "gunner" && s.wallId == null);
    if (guns.length < 1) return false;
    // Face the nearest known enemy base (was a fixed line 170px left of the base).
    const foes = this.foes(game);
    if (foes.length === 0) return false;
    const toward = [...foes].sort((a, b) => dist(a.center, base.center) - dist(b.center, base.center))[0];
    const bearing = Math.atan2(toward.center.y - base.center.y, toward.center.x - base.center.x);
    const reach = base.perimeterR * (read.aggressive > 0.55 ? 1.5 : 1.3);
    const half = Math.max(MIN_WALL_LEN / 2, ((guns.length - 1) * SOLDIER_GAP) / 2);
    const mx = base.center.x + Math.cos(bearing) * reach;
    const my = base.center.y + Math.sin(bearing) * reach;
    const px = -Math.sin(bearing) * half;
    const py = Math.cos(bearing) * half;
    const path = [
      { x: mx - px, y: my - py },
      { x: mx, y: my },
      { x: mx + px, y: my + py },
    ];
    const safe = this.outOfFoeRings(game, base, path);
    if (!validWallPath(safe)) return false;
    return game.formWallFor(this.self, base.id, safe, guns.length, "gunner");
  }

  private plan(game: Game): void {
    if (this.staleTier >= 1 && this.customStalePivot(game)) {
      this.noteStrategy("stale");
      return;
    }
    if (this.snatch(game)) {
      this.noteStrategy("snatch");
      return;
    }
    if (this.staleTier >= 2 && this.attack(game)) {
      this.noteStrategy("push");
      return;
    }
    const grey = this.bestGrey(game);
    if (this.allows("capture") && grey) {
      const home = this.closest(this.lands(game), grey);
      if (home) {
        const froms = this.fund(game, grey, this.need(game, grey, home));
        if (froms && this.commit(game, grey, froms)) {
          this.noteStrategy("grey");
          return;
        }
      }
    }
    if (this.contest(game)) {
      this.noteStrategy("contest");
      return;
    }
    if (this.attack(game)) this.noteStrategy("push");
    else if (grey && this.allows("capture")) this.noteStrategy("grey");
    else this.noteIdle(game);
  }

  private defend(game: Game): boolean {
    if (!this.allows("defend")) return false;
    const mine = this.lands(game);
    if (mine.length < 2) return false;
    let save: Territory | null = null;
    let danger = -1;
    let need = 0;
    for (const t of mine) {
      const incoming = this.seenIncoming(game, t);
      if (incoming <= 0) continue;
      const gap = incoming - this.have(game, t) - game.incoming(t.id, this.self);
      if (gap < 0) continue;
      const risk = gap + 400 / (this.nearest(t, this.foes(game)) + 40);
      if (risk > danger) {
        danger = risk;
        need = gap + 1;
        save = t;
      }
    }
    if (!save) return false;
    const froms: Territory[] = [];
    let got = 0;
    const rich = mine
      .filter((t) => t.id !== save.id && this.spare(game, t) > 0)
      .sort((a, b) => this.spare(game, b) - this.spare(game, a));
    for (const t of rich) {
      froms.push(t);
      got += this.spare(game, t);
      if (got >= need) break;
    }
    if (got < need || froms.length === 0) return false;
    return this.commit(game, save, froms);
  }

  private contest(game: Game): boolean {
    if (!this.allows("contest")) return false;
    if (game.difficulty === "easy") return false;
    const mine = this.lands(game);
    if (mine.length === 0) return false;
    let best: { dest: Territory; froms: Territory[]; score: number } | null = null;
    for (const g of this.greys(game)) {
      const foeIn = this.seenIncoming(game, g);
      if (foeIn <= 0) continue;
      const dSelf = this.nearest(g, mine);
      if (dSelf > CONTEST_RANGE) continue;
      const dFoe = this.nearest(g, this.foes(game));
      if (dFoe + 120 < dSelf) continue;
      const home = this.closest(mine, g);
      if (!home) continue;
      const need = this.need(game, g, home);
      if (need <= 0) continue;
      const froms = this.fund(game, g, need);
      if (!froms) continue;
      const score = foeIn + 240 / (dSelf + 40);
      if (!best || score > best.score) best = { dest: g, froms, score };
    }
    if (!best) return false;
    return this.commit(game, best.dest, best.froms);
  }

  private snatch(game: Game): boolean {
    if (!this.allows("snatch")) return false;
    if (game.difficulty === "easy") return false;
    const mine = this.lands(game);
    if (mine.length === 0) return false;
    let best: { dest: Territory; froms: Territory[]; score: number } | null = null;
    for (const to of this.foes(game)) {
      const home = this.closest(mine, to);
      if (!home) continue;
      const d = dist(home.center, to.center);
      if (d > SNATCH_RANGE) continue;
      const count = this.have(game, to);
      if (count > 2) continue;
      const need = this.need(game, to, home);
      const froms = this.fund(game, to, need);
      if (!froms) continue;
      const grey = this.bestGrey(game);
      if (grey && d > this.nearest(grey, mine) + 40) continue;
      const score = scoreAttack(d, count, to.health);
      if (!best || score > best.score) best = { dest: to, froms, score };
    }
    if (!best) return false;
    return this.commit(game, best.dest, best.froms);
  }

  private attack(game: Game): boolean {
    if (!this.allows("attack")) return false;
    const mine = this.lands(game);
    if (mine.length === 0) return false;
    let best: { dest: Territory; froms: Territory[]; score: number } | null = null;
    for (const to of this.foes(game)) {
      const home = this.closest(mine, to);
      if (!home) continue;
      const need = this.need(game, to, home);
      const froms = this.fund(game, to, need);
      if (!froms) continue;
      const d = dist(home.center, to.center);
      const count = this.have(game, to) + game.incoming(to.id, to.owner);
      const score = scoreAttack(d, count, to.health);
      if (!best || score > best.score) best = { dest: to, froms, score };
    }
    if (!best) return false;
    return this.commit(game, best.dest, best.froms);
  }
}
