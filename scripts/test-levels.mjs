function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

const LEVELS = [
  { id: 1, name: "First Contact", bots: 1, difficulty: "hard", fixed: true },
];

function levelDef(id) {
  return LEVELS.find((l) => l.id === id);
}

function resolveLevelStart(level, bots, difficulty) {
  const def = levelDef(level);
  if (def) {
    return { level: def.id, bots: def.bots, difficulty: def.difficulty };
  }
  return {
    level: Math.max(1, Math.min(99, Math.floor(level) || 1)),
    bots: Math.max(1, Math.min(4, bots)),
    difficulty,
  };
}

function aiPace(level, difficulty) {
  if (difficulty === "hard") {
    return { thinkLo: 0.45, thinkHi: 0.9, startupWait: 0.8, planSkip: 0 };
  }
  if (difficulty === "easy") {
    return { thinkLo: 3.5, thinkHi: 6.2, startupWait: 2.4, planSkip: 0.45 };
  }
  return { thinkLo: 1.15, thinkHi: 2.1, startupWait: 1.8, planSkip: 0 };
}

function frontNeutral(territories, selfOwner) {
  const home = territories.find((t) => t.owner === selfOwner);
  const player = territories.find((t) => t.owner === "player");
  if (!home) return null;
  let best = null;
  let bestD = Infinity;
  for (const t of territories) {
    if (t.owner !== "neutral") continue;
    const dAi = dist(t.center, home.center);
    const dPlayer = player ? dist(t.center, player.center) : Infinity;
    if (dAi >= dPlayer) continue;
    if (dAi >= bestD) continue;
    bestD = dAi;
    best = t;
  }
  return best;
}

function readPlayerTactics(territories, soldiers, walls) {
  const playerBases = territories.filter((t) => t.owner === "player").length;
  const playerWalls = walls.filter((w) => w.owner === "player").length;
  const playerGunners = soldiers.filter((s) => s.owner === "player" && s.kind === "gunner").length;
  let marchOnAi = 0;
  for (const s of soldiers) {
    if (s.owner !== "player" || !s.toAi) continue;
    if (s.state === "march" || s.state === "strike") marchOnAi += 1;
  }
  const aggressive = Math.min(1, marchOnAi * 0.22);
  const defensive = Math.min(1, playerWalls * 0.32 + playerGunners * 0.07);
  const expander = Math.min(1, Math.max(0, playerBases - 1) * 0.45);
  return { aggressive, defensive, expander };
}

function scoreLevel1Actions(read, ownsFront) {
  if (!ownsFront) return { attack: 0, bowmen: 0, wall: 0, bowmanWall: 0 };
  return {
    attack: 0.25 + read.aggressive * 0.55 + read.expander * 0.25 - read.defensive * 0.15,
    bowmen: 0.2 + read.aggressive * 0.45 + read.defensive * 0.15 - read.expander * 0.1,
    wall: 0.15 + read.aggressive * 0.35 + read.expander * 0.2 - read.defensive * 0.25,
    bowmanWall: 0.1 + read.aggressive * 0.58 + read.defensive * 0.12 - read.expander * 0.08,
  };
}

const level1 = resolveLevelStart(1, 4, "easy");
assert(level1.level === 1, "level 1 id");
assert(level1.bots === 1, "level 1 uses one bot");
assert(level1.difficulty === "hard", "level 1 forces hard ai");

const devLevel = resolveLevelStart(5, 2, "hard");
assert(devLevel.difficulty === "hard", "dev level keeps difficulty");

const pace = aiPace(1, "hard");
assert(pace.thinkLo < 1, "level 1 uses hard think pace");

const map = [
  { id: 0, owner: "player", center: { x: 100, y: 540 } },
  { id: 1, owner: "neutral", center: { x: 400, y: 540 } },
  { id: 2, owner: "neutral", center: { x: 1500, y: 540 } },
  { id: 3, owner: "ai1", center: { x: 1800, y: 540 } },
];
const front = frontNeutral(map, "ai1");
assert(front?.id === 2, "level 1 front neutral is on ai side");

const rush = readPlayerTactics(map, [{ owner: "player", kind: "troop", state: "march", toAi: true }], []);
const turtle = readPlayerTactics(map, [], [{ owner: "player" }, { owner: "player" }]);
assert(rush.aggressive > turtle.aggressive, "detects rushing player");
assert(turtle.defensive > rush.defensive, "detects walling player");

const open = scoreLevel1Actions(rush, true);
const closed = scoreLevel1Actions({ aggressive: 0, defensive: 0.9, expander: 0 }, true);
assert(open.wall > closed.wall, "walls answer aggression");
assert(open.bowmanWall > closed.bowmanWall, "bowman walls answer aggression");
assert(open.bowmanWall > open.wall, "bowman wall beats troop wall vs rusher");
assert(open.attack > 0.32, "attack stays viable vs rusher");

function harassMinTroops(read, totalSpare = 0) {
  let min = read.aggressive > 0.55 ? 3 : read.aggressive > 0.3 ? 4 : 5;
  if (totalSpare >= 14) min = Math.max(3, min - 1);
  if (totalSpare >= 22) min = 3;
  return min;
}
assert(harassMinTroops({ aggressive: 0, defensive: 0, expander: 0 }) === 5, "passive harass waits for mass");
assert(harassMinTroops({ aggressive: 0.6, defensive: 0, expander: 0 }) === 3, "rusher harass needs fewer troops");
assert(harassMinTroops({ aggressive: 0, defensive: 0, expander: 0 }, 24) === 3, "big army lowers harass floor");

function canOverwhelm(spare, need, hold) {
  return spare >= 16 && spare >= need && spare >= hold * 2 + 8;
}
assert(!canOverwhelm(12, 26, 10), "small army does not rush a full base");
assert(!canOverwhelm(20, 26, 10), "mid army still expands instead of attacking");
assert(canOverwhelm(30, 26, 10), "large army may attack");

function bestEmptyNeutral(territories, self) {
  const mine = territories.filter((t) => t.owner === self);
  const foes = territories.filter((t) => t.owner !== self && t.owner !== "neutral");
  let best = null;
  let bestScore = -Infinity;
  for (const t of territories) {
    if (t.owner !== "neutral") continue;
    const dSelf = Math.min(...mine.map((m) => dist(m.center, t.center)));
    const dFoe = Math.min(...foes.map((m) => dist(m.center, t.center)));
    const score = 1400 / (dSelf + 30) + Math.max(0, dFoe - dSelf) / 120;
    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }
  return best;
}
assert(bestEmptyNeutral(map, "ai1")?.id === 2, "empty land on the ai side comes first");
const playerLeftEmpty = map.map((t) => (t.id === 2 ? { ...t, owner: "ai1" } : t));
assert(bestEmptyNeutral(playerLeftEmpty, "ai1")?.id === 1, "untaken player-side base is the next capture");

console.log("level tests passed");
