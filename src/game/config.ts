import type { AttackMove } from "./types";

/** 1 is the original 1920×1080 battlefield. */
export const MAP_SCALE = 1;
export const WORLD_W = 1920 * MAP_SCALE;
export const WORLD_H = 1080 * MAP_SCALE;

/** Display name shown in menu and HUD. */
export const GAME_NAME = "FATH";

export const COLORS = {
  bg: "#1a120c",
  panel: "#1c140e",
  text: "#f4ead4",
  muted: "#b5a27a",
  player: "#246ed1",
  ai: "#e20413",
  ai1: "#e20413",
  ai2: "#02cf44",
  ai3: "#9422f4",
  ai4: "#ff9a2e",
  neutral: "#8a8078",
  line: "#c5a15a",
} as const;

export const ARMY_SPEED = 47;
export const SPAWN_INTERVAL = 5;
export const BASE_HEALTH = 10;
export const SOLDIER_HEALTH = 1;

export type Rules = {
  baseHealth: number;
  soldierHealth: number;
};

const RULES_KEY = "annex-dev-rules";

export const rules: Rules = {
  baseHealth: BASE_HEALTH,
  soldierHealth: SOLDIER_HEALTH,
};

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export function loadRules(): Rules {
  try {
    const raw = localStorage.getItem(RULES_KEY);
    if (raw) {
      const data = JSON.parse(raw) as Partial<Rules>;
      if (typeof data.baseHealth === "number") rules.baseHealth = clamp(data.baseHealth, 1, 200);
      if (typeof data.soldierHealth === "number") rules.soldierHealth = clamp(data.soldierHealth, 1, 50);
    }
  } catch {
    /* keep defaults */
  }
  return rules;
}

export function saveRules(): void {
  try {
    localStorage.setItem(RULES_KEY, JSON.stringify(rules));
  } catch {
    /* ignore */
  }
}

export function nudgeRule(key: keyof Rules, delta: number): number {
  if (key === "baseHealth") rules.baseHealth = clamp(rules.baseHealth + delta, 1, 200);
  if (key === "soldierHealth") rules.soldierHealth = clamp(rules.soldierHealth + delta, 1, 50);
  saveRules();
  return rules[key];
}

loadRules();
export const START_TROOPS = 0;
export const NEUTRAL_TROOPS = 0;

/** Visual + collision scale for bases and units. */
export const WORLD_SCALE = 0.8;

export const PERIMETER_PAD = 32 * WORLD_SCALE;
export const BASE_RADIUS = 40 * WORLD_SCALE;
export const RING_GAP = 10;
export const RING_SPIN = 14 * WORLD_SCALE;

export function ringRadius(baseRadius: number): number {
  return (baseRadius + PERIMETER_PAD) * 1.4;
}

/** How fast the dashed ring expands when garrison grows (1/s). */
export const PERIMETER_GROW_RATE = 0.9;
/** How fast the ring shrinks when troops leave (1/s). */
export const PERIMETER_SHRINK_RATE = 1.35;

export const BASE_GAP = 2.35 * ringRadius(BASE_RADIUS * 1.15) + RING_GAP + 8;
export const BASE_COUNT_MIN = 12;
export const BASE_COUNT_MAX = 18;
export const START_MIN_DIST = 1230 * MAP_SCALE;

export const AI_MIN_WAIT = 1.15;
export const AI_MAX_WAIT = 2.1;
export const FIGHT_RADIUS = 16 * WORLD_SCALE;
/**
 * Spearmen stop and fight at about a spear's length (body + spear), so two
 * duelling units, their spears and whoosh lines don't overlap each other.
 * (They used to close to FIGHT_RADIUS, shorter than a spear.)
 */
export const DUEL_RANGE = 22 * WORLD_SCALE;
/** Alarm stays up until enemies leave this multiple of the visible ring. */
export const DEFENSE_OUTER_MUL = 2;
export const SPEAR_BASE_PAD = 12 * WORLD_SCALE;
export const SOLDIER_BASE_PAD = 12 * WORLD_SCALE;
/** Attacks to kill a healthy foe: the low count (50% health per hit), or one more half the time (33% per hit). */
export const KILL_HITS = 2;
export const KILL_EXTRA_CHANCE = 0.5;
/** Both killing hits due within this many seconds: too close to call, both die. */
export const TIE_SECS = 0.1;
/** Windup + thrust = one attack = half a second. */
export const SPEAR_WINDUP = 0.46;
export const SPEAR_THRUST = 0.04;
export const SPEAR_STRIKE = SPEAR_WINDUP + SPEAR_THRUST;
export const SPEAR_PULL = 8 * WORLD_SCALE;
export const SPEAR_STAB = -11 * WORLD_SCALE;

/** Chance that a unit blocks an enemy attack with its shield (no damage). */
export const COMBAT = { blockChance: 0.25 };
/**
 * The shield starts to rise this long before the blocked hit lands (from the
 * block preview: raise 0.26 s, brace, take the hit, lower).
 */
export const BLOCK_LEAD = 0.25;
const BLOCK_RAISE = 0.15;
const BLOCK_HOLD = BLOCK_LEAD + 0.05;
/** Whole block (raise, brace, hit, lower) = 0.45 s, under half a second. */
const BLOCK_DOWN = 0.15;

/** How far the shield is up (0..1), `since` seconds after it started to rise. */
export function blockPose(since: number): number {
  if (!(since >= 0)) return 0;
  if (since < BLOCK_RAISE) return 1 - (1 - since / BLOCK_RAISE) ** 3;
  const down = since - BLOCK_HOLD;
  if (down <= 0) return 1;
  const k = Math.min(1, down / BLOCK_DOWN);
  return 1 - (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);
}

/**
 * Spear pose: `pull` slides it along itself (+ back, - out), `turn` rotates it
 * round the hand (radians, clockwise), `yaw` turns the whole body WITH it.
 */
export type SpearPose = { pull: number; turn: number; yaw: number };
const REST_POSE: SpearPose = { pull: 0, turn: 0, yaw: 0 };
/**
 * The two attacks from the swing preview (spearman-swing-preview.html).
 * stab  = the first swing: short draw back, fast arc that reaches out.
 * swing = the swipe: long wind-back round the right shoulder, wide flat sweep.
 * Times are the preview's; one attack is scaled to SPEAR_STRIKE with the hit
 * landing on its last frame (where the engine resolves it).
 */
type Motion = { wind: number; swing: number; hitK: number; cocked: SpearPose; struck: SpearPose };
const MOTIONS: Record<AttackMove, Motion> = {
  stab: { wind: 0.48, swing: 0.16, hitK: 0.72, cocked: { yaw: -0.5, turn: 0.95, pull: 6.5 }, struck: { yaw: 0.3, turn: -0.55, pull: -8 } },
  swing: { wind: 0.62, swing: 0.17, hitK: 0.42, cocked: { yaw: 0.75, turn: 1.0, pull: 3 }, struck: { yaw: -0.7, turn: -0.75, pull: -2.5 } },
};
const mixPose = (a: SpearPose, b: SpearPose, k: number): SpearPose => ({
  pull: a.pull + (b.pull - a.pull) * k,
  turn: a.turn + (b.turn - a.turn) * k,
  yaw: a.yaw + (b.yaw - a.yaw) * k,
});
const easeInOut = (u: number): number => (u < 0.5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2);
const easeOutCubic = (u: number): number => 1 - (1 - u) ** 3;
function hitTime(m: Motion): number {
  return m.wind + m.swing * m.hitK;
}
/** Pose `a` seconds into a move (preview time), starting from `from`. */
function motionPose(m: Motion, a: number, from: SpearPose): SpearPose {
  if (a <= m.wind) {
    // Coil: eases in, then holds the cocked pose for a beat before releasing.
    const u = Math.min(1, a / m.wind / 0.85);
    return mixPose(from, m.cocked, easeInOut(u));
  }
  const v = Math.min(1, (a - m.wind) / m.swing);
  // Starts slow for a hair, then whips.
  const k = v < 0.25 ? (v / 0.25) ** 2 * 0.18 : 0.18 + easeOutCubic((v - 0.25) / 0.75) * 0.82;
  return mixPose(m.cocked, m.struck, k);
}
/** Spear pose `t` (0..1) into an attack. A follow-up starts from where `last` ended, never from rest. */
export function spearPose(t: number, move: AttackMove = "stab", last?: AttackMove): SpearPose {
  const u = Math.max(0, Math.min(1, t));
  const m = MOTIONS[move];
  const from = last ? motionPose(MOTIONS[last], hitTime(MOTIONS[last]), REST_POSE) : REST_POSE;
  return motionPose(m, u * hitTime(m), from);
}
/** After the hit: back to rest over this long (seconds). */
export const SPEAR_RECOVER = 0.12;
/** Pose `since` seconds after an attack ended (follow-through back to rest). */
export function spearRecoverPose(move: AttackMove, since: number): SpearPose {
  const m = MOTIONS[move];
  const end = motionPose(m, hitTime(m), REST_POSE);
  return mixPose(end, REST_POSE, easeInOut(Math.max(0, Math.min(1, since / SPEAR_RECOVER))));
}
/** Strike progress (0..1) where the whoosh line starts, and how much of it trails behind the tip. */
export function whooshWindow(move: AttackMove): { start: number; span: number } {
  const m = MOTIONS[move];
  const ht = hitTime(m);
  return { start: (m.wind + m.swing * 0.04) / ht, span: (move === "swing" ? 0.16 : 0.13) / ht };
}

/** Freehand sample spacing. Smaller keeps curves round; costs more points. */
export const STROKE_MIN_STEP = 4 * WORLD_SCALE;
/** Sample cap. Past this the stroke is thinned instead of losing its head. */
export const STROKE_MAX_POINTS = 320;
/** Gap between lasso hit-tests while dragging. */
export const STROKE_PICK_MS = 33;

export const SOLDIER_GAP = 18 * WORLD_SCALE;
export const SOLDIER_BODY_GAP = 14 * WORLD_SCALE;
/** Closer-to-foe ally within this gap counts as ahead in the combat file. */
export const COMBAT_FILE_GAP = SOLDIER_BODY_GAP * 0.9;
/** Crowd push weight against the route direction while steering. */
export const SEPARATION_W = 0.6;
/** Overlap relaxation passes per tick. */
export const RELAX_ITERS = 1;
/** Radians per second a body may swing its facing. Caps jitter from crowd shoves. */
export const TURN_RATE = 11;
/** Radians per second a marching body turns toward a new heading (visible but quick). */
export const MARCH_TURN_RATE = 6.5;
export const WALL_SENSE = 72 * WORLD_SCALE;
export const WALL_LEASH = 100 * WORLD_SCALE;
export const WALL_BASE_PAD = 16 * WORLD_SCALE;
export const DEFENSE_COST = 6;
export const DEFENSE_FIRE = 1;
export const DEFENSE_SHOT_SPEED = 520;
export const DEFENSE_HIT = 18 * WORLD_SCALE;
export const GUNNER_ORBIT = 0.26;
export const GUNNER_STEER = 12 * WORLD_SCALE;
/** Enemy spot range from home = perimeter ring × this (was 2). */
export const GUNNER_SIGHT_MUL = 1.75;
export const GUNNER_BARREL = 14 * WORLD_SCALE;
export const GUNNER_BARREL_W = 5.4 * WORLD_SCALE;
export const UNIT_DRAW_SCALE = WORLD_SCALE;
export const SOLDIER_DRAW_SIZE = 37.5 * WORLD_SCALE;
export const BASE_ART_FACTOR = 2.35;
export const MIN_BASE_RIM = 22 * WORLD_SCALE;
export const NEAR_BASE_DIST = 28 * WORLD_SCALE;
export const PICK_RADIUS_GUNNER = 28 * WORLD_SCALE;
export const PICK_RADIUS_TROOP = 20 * WORLD_SCALE;
export const BASE_TAP_PAD = 12 * WORLD_SCALE;
/** Clearance from world edge to the outer dashed base perimeter. */
export const MAP_EDGE_PAD = 44 * WORLD_SCALE;
export const MIN_WALL_LEN = 28 * WORLD_SCALE;
export const POP_LIFE = 0.2;
export const POP_CAP = 48;

export const THEME_URL = "./menu/theme.mp3";

/** Seconds of intro skipped on first play and on every loop. */
export const THEME_START = 13;

export const REMOTE_THEME_URL =
  "https://raw.githubusercontent.com/harrisrehman/App/cursor/annex-android-a9d2/dist/menu/theme.mp3";

export const CDN_THEME_URL =
  "https://cdn.jsdelivr.net/gh/harrisrehman/App@cursor/annex-android-a9d2/dist/menu/theme.mp3";

export const BASE_ART_URL = "./bases/base.png";
export const FACTION_BASE_ART = {
  player: "./bases/base-player.png",
  ai1: "./bases/base-ai1.png",
  ai2: "./bases/base-ai2.png",
  ai3: "./bases/base-ai3.png",
} as const;
export const SOLDIER_ART_URL = "./units/soldier.png";
export const SOLDIER_RUN_SHEET_URL = "./units/soldier-run.png";

export const SOLDIER_RUN_COLS = 8;
export const SOLDIER_RUN_ROWS = 9;
export const SOLDIER_RUN_FPS = 12;

export const LATEST_APK_URL =
  "https://github.com/harrisrehman/App/releases/download/latest/annex-5.344.apk";

export const APK_DOWNLOAD_URL = LATEST_APK_URL;

export const UPDATE_SOURCES = [
  {
    versionUrl:
      "https://raw.githubusercontent.com/harrisrehman/App/main/dist/version.json",
  },
  {
    versionUrl:
      "https://api.github.com/repos/harrisrehman/App/contents/dist/version.json?ref=main",
  },
] as const;
