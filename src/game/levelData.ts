import {
  BASE_RADIUS,
  MAP_EDGE_PAD,
  MAP_SCALE,
  NEUTRAL_TROOPS,
  RING_GAP,
  START_TROOPS,
  WORLD_H,
  WORLD_W,
  ringRadius,
  rules,
} from "./config";
import { levelDef, levelName } from "./levels";
import { applyShape, createMap } from "./map";
import { isBot, type Difficulty, type Owner, type Point, type Territory } from "./types";

export type LevelBase = {
  x: number;
  y: number;
  owner: Owner;
  troops: number;
};

export type LevelLayout = {
  id: number;
  name: string;
  difficulty: Difficulty;
  bases: LevelBase[];
};

export type SaveResult = { where: "file" | "local"; file?: string };

const OWNERS: Owner[] = ["player", "ai1", "ai2", "ai3", "ai4", "neutral"];
const LEVEL_SEED = 20260815;
const EDGE = ringRadius(BASE_RADIUS) + MAP_EDGE_PAD;

/** Closest two bases may sit before their rings collide. */
export const BASE_MIN_GAP = 2 * ringRadius(BASE_RADIUS) + RING_GAP;

function storeKey(id: number): string {
  return `annex-level-${id}`;
}

function endpoint(id: number): string {
  return `/__levels/${id}`;
}

function round(n: number): number {
  return Math.round(n);
}

export function defaultTroops(owner: Owner): number {
  return owner === "neutral" ? NEUTRAL_TROOPS : START_TROOPS;
}

export function emptyLayout(id: number): LevelLayout {
  return {
    id,
    name: levelName(id),
    difficulty: levelDef(id)?.difficulty ?? "medium",
    bases: [],
  };
}

/** Bot count a layout needs, read from which AI factions own bases. */
export function layoutBots(layout: LevelLayout): number {
  const seen = new Set<Owner>();
  for (const b of layout.bases) if (isBot(b.owner)) seen.add(b.owner);
  return Math.max(1, Math.min(4, seen.size));
}

/** Snapshot of whatever the level currently generates, as an editable starting point. */
export function deriveLayout(id: number): LevelLayout {
  const def = levelDef(id);
  const bots = def?.bots ?? 1;
  const difficulty = def?.difficulty ?? "medium";
  const territories = createMap(LEVEL_SEED, bots, difficulty, id);
  return {
    id,
    name: levelName(id),
    difficulty,
    bases: territories.map((t) => ({
      x: round(t.center.x),
      y: round(t.center.y),
      owner: t.owner,
      troops: round(t.troops) || defaultTroops(t.owner),
    })),
  };
}

export function territoriesFromLayout(bases: LevelBase[]): Territory[] {
  return bases.map((b, id) => {
    const t: Territory = {
      id,
      shape: "hexagon",
      poly: [],
      localPoly: [],
      center: { x: b.x, y: b.y },
      radius: BASE_RADIUS,
      owner: b.owner,
      troops: b.troops,
      health: rules.baseHealth,
      spawnAcc: 0,
      perimeterR: ringRadius(BASE_RADIUS),
      neighbors: [],
    };
    applyShape(t);
    return t;
  });
}

export function clampToWorld(p: Point): Point {
  return {
    x: Math.min(WORLD_W - EDGE, Math.max(EDGE, p.x)),
    y: Math.min(WORLD_H - EDGE, Math.max(EDGE, p.y)),
  };
}

/** Index of the base under a world point, or -1. */
export function baseIndexAt(bases: LevelBase[], p: Point): number {
  const reach = ringRadius(BASE_RADIUS) * 0.9;
  let best = -1;
  let bestD = reach;
  for (let i = 0; i < bases.length; i++) {
    const d = Math.hypot(bases[i].x - p.x, bases[i].y - p.y);
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

export function crowded(bases: LevelBase[], p: Point, ignore: number): boolean {
  for (let i = 0; i < bases.length; i++) {
    if (i === ignore) continue;
    if (Math.hypot(bases[i].x - p.x, bases[i].y - p.y) < BASE_MIN_GAP) return true;
  }
  return false;
}

export function layoutJson(layout: LevelLayout): string {
  return JSON.stringify({ ...layout, mapScale: MAP_SCALE }, null, 2);
}

function isOwner(value: unknown): value is Owner {
  return typeof value === "string" && OWNERS.includes(value as Owner);
}

function isDifficulty(value: unknown): value is Difficulty {
  return value === "easy" || value === "medium" || value === "hard";
}

function parseLayout(id: number, raw: unknown): LevelLayout | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Partial<LevelLayout>;
  if (!Array.isArray(data.bases)) return null;
  // Layouts remember the map size they were made on; older ones (no mapScale)
  // were 1920x1080, so their bases are stretched onto the current map.
  const madeAt = typeof (raw as { mapScale?: unknown }).mapScale === "number" ? (raw as { mapScale: number }).mapScale : 1;
  const k = madeAt > 0 ? MAP_SCALE / madeAt : 1;
  const bases: LevelBase[] = [];
  for (const entry of data.bases) {
    if (!entry || typeof entry !== "object") continue;
    const b = entry as Partial<LevelBase>;
    if (typeof b.x !== "number" || typeof b.y !== "number" || !isOwner(b.owner)) continue;
    const troops = typeof b.troops === "number" ? Math.max(0, round(b.troops)) : defaultTroops(b.owner);
    bases.push({ x: round(b.x * k), y: round(b.y * k), owner: b.owner, troops });
  }
  return {
    id,
    name: typeof data.name === "string" && data.name.trim() ? data.name : levelName(id),
    difficulty: isDifficulty(data.difficulty) ? data.difficulty : (levelDef(id)?.difficulty ?? "medium"),
    bases,
  };
}

function writeLocal(layout: LevelLayout): void {
  try {
    localStorage.setItem(storeKey(layout.id), layoutJson(layout));
  } catch {
    /* private mode, nothing to do */
  }
}

function readLocal(id: number): LevelLayout | null {
  try {
    const raw = localStorage.getItem(storeKey(id));
    if (!raw) return null;
    return parseLayout(id, JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

/** Writes to the repo when the dev server is up, otherwise browser storage. */
export async function saveLayout(layout: LevelLayout): Promise<SaveResult> {
  writeLocal(layout);
  try {
    const res = await fetch(endpoint(layout.id), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: layoutJson(layout),
    });
    if (res.ok) {
      const data = (await res.json()) as { file?: string };
      return { where: "file", file: data.file };
    }
  } catch {
    /* no dev server, local copy already written */
  }
  return { where: "local" };
}

export async function loadLayout(id: number): Promise<LevelLayout | null> {
  try {
    const res = await fetch(endpoint(id), { cache: "no-store" });
    if (res.ok) {
      const parsed = parseLayout(id, (await res.json()) as unknown);
      if (parsed && parsed.bases.length > 0) return parsed;
    }
  } catch {
    /* no dev server, fall through to local */
  }
  return readLocal(id);
}
