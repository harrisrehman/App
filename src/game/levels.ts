import type { Difficulty } from "./types";

export type LevelDef = {
  id: number;
  name: string;
  bots: number;
  difficulty: Difficulty;
  /** Fixed handcrafted layout instead of procedural generation. */
  fixed: boolean;
};

/** Registered campaign levels. Dev can launch any id; unknown ids use procedural maps. */
export const LEVELS: LevelDef[] = [
  {
    id: 1,
    name: "First Contact",
    bots: 1,
    difficulty: "hard",
    fixed: true,
  },
];

export const DEV_LEVEL_MAX = 99;

export function levelDef(id: number): LevelDef | undefined {
  return LEVELS.find((l) => l.id === id);
}

export function hasFixedLayout(id: number): boolean {
  return levelDef(id)?.fixed === true;
}

export function levelBots(id: number, fallback = 1): number {
  return levelDef(id)?.bots ?? fallback;
}

export function levelName(id: number): string {
  return levelDef(id)?.name ?? `Level ${id}`;
}

export function clampDevLevel(id: number): number {
  return Math.max(1, Math.min(DEV_LEVEL_MAX, Math.floor(id) || 1));
}

export type LevelStart = {
  level: number;
  bots: number;
  difficulty: Difficulty;
};

export function resolveLevelStart(level: number, bots: number, difficulty: Difficulty): LevelStart {
  const def = levelDef(level);
  if (def) {
    return { level: def.id, bots: def.bots, difficulty: def.difficulty };
  }
  return {
    level: clampDevLevel(level),
    bots: Math.max(1, Math.min(4, bots)),
    difficulty,
  };
}
