export type BotId = "ai1" | "ai2" | "ai3" | "ai4";
export type Faction = "player" | BotId;
export type Owner = Faction | "neutral";

export const BOTS: BotId[] = ["ai1", "ai2", "ai3", "ai4"];

export function isBot(owner: Owner): owner is BotId {
  return owner === "ai1" || owner === "ai2" || owner === "ai3" || owner === "ai4";
}

export function isFaction(owner: Owner): owner is Faction {
  return owner !== "neutral";
}

export type Point = { x: number; y: number };

export type SoldierState = "eject" | "idle" | "defend" | "return" | "march" | "strike" | "mine";

/** What a miner on a gold route is doing. */
export type MinerPhase = "out" | "dig" | "back" | "fetch" | "guard";

export type MinerJob = {
  routeId: number;
  phase: MinerPhase;
  /** Index of the route point the miner is walking to. */
  leg: number;
  /** Gold in hand. */
  carry: number;
  /** Seconds left digging. */
  t: number;
  /** Dropped pile this miner is walking to (phase "fetch"). */
  dropId: number | null;
  /** Detour to reach the route (around the fort or anything else in the way). */
  lead?: Point[] | null;
  /** Foe this miner is fighting off (phase "guard"). */
  foeId: number | null;
};
export type SoldierKind = "troop" | "gunner";
export type SendFilter = "all" | "gunner" | "troop";
export type Difficulty = "easy" | "medium" | "hard";
export type BaseShape = "circle" | "triangle" | "square" | "diamond" | "pentagon" | "hexagon";

export type Territory = {
  id: number;
  shape: BaseShape;
  poly: Point[];
  localPoly: Point[];
  center: Point;
  radius: number;
  owner: Owner;
  troops: number;
  health: number;
  spawnAcc: number;
  perimeterR: number;
  neighbors: number[];
};

export type Soldier = {
  id: number;
  owner: Faction;
  homeId: number;
  wallId: number | null;
  x: number;
  y: number;
  state: SoldierState;
  toId: number | null;
  /** Open-map march goal when `toId` is null. */
  marchPt?: Point | null;
  /** Closest this unit has come to `marchPt` on the current leg. */
  marchBest?: number;
  /** Seconds without getting closer to `marchPt`; settles the unit when blocked. */
  marchStall?: number;
  slot: number;
  ejectT: number;
  strikeT: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  restX: number;
  restY: number;
  hp: number;
  poly: Point[];
  kind: SoldierKind;
  shootAcc: number;
  aimId: number | null;
  faceX: number;
  faceY: number;
  avoidId: number | null;
  avoidSide: number;
  /** Foe this defender committed to, held until it dies or leaves reach. */
  lockId: number | null;
  /** Set while this unit works a gold route (state "mine"). */
  mine?: MinerJob | null;
};

/** A gold mine on the map. `gold` is never shown to players. */
export type Depot = {
  id: number;
  x: number;
  y: number;
  gold: number;
  /** Direction the door faces, degrees (270 = down the screen), multiple of 30. */
  facing: number;
  /** Seed for the rocks, shrubs and nuggets drawn around it. */
  seed: number;
};

/** Miners walk `path` from their base (path[0]) to the depot door (last point). */
export type GoldRoute = {
  id: number;
  owner: Faction;
  baseId: number;
  depotId: number;
  path: Point[];
  /** Miners this route keeps working. */
  want: number;
  /** Canceled or mine empty: carriers finish their trip, then the route is removed. */
  closing?: boolean;
  /** Clock time the route may draft its next miner. */
  recruitAt?: number;
};

/** Gold a miner dropped (fight or death). Any miner of that side can carry it home. */
export type GoldDrop = {
  id: number;
  owner: Faction;
  x: number;
  y: number;
  amount: number;
  routeId: number | null;
  /** Miner already walking to it. */
  claimId: number | null;
};

export type Shot = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  owner: Faction;
  life: number;
  toId: number | null;
};

export type Wall = {
  id: number;
  owner: Faction;
  path: Point[];
  from: Point;
  spots: Point[];
  /** Replenish: crew lost in combat is replaced from the nearest own base. */
  replenish?: boolean;
  /** Deaths not yet replaced (only deaths count, not units moved off the wall). */
  owed?: number;
  /** Unit kind the wall is made of. */
  kind?: "troop" | "gunner";
};

export type Army = {
  id: number;
  owner: Faction;
  count: number;
  x: number;
  y: number;
  toId: number;
  vx: number;
  vy: number;
};

export type Winner = "player" | "ai" | null;

export type Pop = {
  x: number;
  y: number;
  t: number;
};
