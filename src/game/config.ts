export const WORLD_W = 1920;
export const WORLD_H = 1080;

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
export const START_TROOPS = 10;
export const NEUTRAL_TROOPS = 0;

/** Visual + collision scale for bases and units. */
export const WORLD_SCALE = 0.8;

export const PERIMETER_PAD = 22 * WORLD_SCALE;
export const BASE_RADIUS = 40 * WORLD_SCALE;
export const RING_GAP = 10;
export const RING_SPIN = 14 * WORLD_SCALE;

export function ringRadius(baseRadius: number): number {
  return (baseRadius + PERIMETER_PAD) * 1.25;
}

export const BASE_GAP = 2.35 * ringRadius(BASE_RADIUS * 1.15) + RING_GAP + 8;
export const BASE_COUNT_MIN = 12;
export const BASE_COUNT_MAX = 18;
export const START_MIN_DIST = 1230;

export const AI_MIN_WAIT = 1.15;
export const AI_MAX_WAIT = 2.1;
export const FIGHT_RADIUS = 16 * WORLD_SCALE;
export const SPEAR_BASE_PAD = 12 * WORLD_SCALE;
export const SOLDIER_BASE_PAD = 12 * WORLD_SCALE;
export const SPEAR_WINDUP = 0.34;
export const SPEAR_THRUST = 0.08;
export const SPEAR_STRIKE = SPEAR_WINDUP + SPEAR_THRUST;
export const SPEAR_PULL = 8 * WORLD_SCALE;
export const SPEAR_STAB = -11 * WORLD_SCALE;

/** Spear local-Y shift. Positive pulls back, negative stabs forward. */
export function spearPull(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  const split = SPEAR_WINDUP / SPEAR_STRIKE;
  if (u <= split) return SPEAR_PULL * (u / split);
  const k = (u - split) / (1 - split);
  return SPEAR_PULL + (SPEAR_STAB - SPEAR_PULL) * k * k;
}

export const SOLDIER_GAP = 18 * WORLD_SCALE;
export const SOLDIER_BODY_GAP = 14 * WORLD_SCALE;
/** Crowd push weight against the route direction while steering. */
export const SEPARATION_W = 0.6;
/** Overlap relaxation passes per tick. */
export const RELAX_ITERS = 1;
/** Radians per second a body may swing its facing. Caps jitter from crowd shoves. */
export const TURN_RATE = 11;
export const WALL_SENSE = 72 * WORLD_SCALE;
export const WALL_LEASH = 100 * WORLD_SCALE;
export const WALL_BASE_PAD = 16 * WORLD_SCALE;
export const DEFENSE_COST = 6;
export const DEFENSE_FIRE = 2;
export const DEFENSE_SHOT_SPEED = 520;
export const DEFENSE_HIT = 18 * WORLD_SCALE;
export const GUNNER_ORBIT = 0.26;
export const GUNNER_STEER = 12 * WORLD_SCALE;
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
export const MAP_EDGE_PAD = 28 * WORLD_SCALE;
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
  "https://github.com/harrisrehman/App/releases/download/latest/annex-5.137.apk";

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
