// Real engine: at most 2 units attack one enemy at once, and only once no free enemy is near.
globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
const { Game } = await import("../src/game/engine.ts");
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
const DT = 1 / 30;

/** `att` player units march on a base held by `def` AI units. */
function battle(seed, att, def) {
  const g = new Game(seed, 1, "hard", 1);
  const ai = g.territories.find((t) => t.owner === "ai1");
  const pl = g.territories.find((t) => t.owner === "player");
  for (let i = 0; i < def; i++) g.seedSpawnSoldier(ai);
  for (let i = 0; i < att; i++) g.seedSpawnSoldier(pl);
  for (let i = 0; i < 40; i++) g.update(DT);
  const side = ai.center.x > pl.center.x ? -1 : 1;
  g.soldiers.filter((s) => s.owner === "player").forEach((s, i) => {
    s.x = ai.center.x + side * (220 + (i % 5) * 15);
    s.y = ai.center.y + (Math.floor(i / 5) - 2) * 15;
    s.state = "march";
    s.toId = ai.id;
    s.marchPt = null;
  });
  const start = new Set(g.soldiers.map((s) => s.id));
  let most = 0;
  let doubled = 0;
  for (let t = 0; t < 40; t += DT) {
    g.update(DT);
    const on = new Map();
    for (const s of g.soldiers) if (s.state === "strike" && s.aimId != null) on.set(s.aimId, (on.get(s.aimId) ?? 0) + 1);
    for (const n of on.values()) {
      most = Math.max(most, n);
      if (n === 2) doubled += 1;
    }
  }
  const left = (o) => g.soldiers.filter((s) => start.has(s.id) && s.owner === o).length;
  return { most, doubled, player: left("player"), ai: left("ai1") };
}
let doubled = 0;
for (const [att, def] of [[20, 20], [24, 12], [12, 24]]) {
  const sum = { player: 0, ai: 0 };
  for (const seed of [3, 11, 42, 77, 101]) {
    const r = battle(seed, att, def);
    assert(r.most <= 2, `${r.most} units on one enemy`);
    doubled += r.doubled;
    sum.player += r.player;
    sum.ai += r.ai;
  }
  console.log(`${att} attackers vs ${def} defenders: average left ${sum.player / 5} vs ${sum.ai / 5}`);
}
assert(doubled > 0, "units do double up when no free enemy is near");
console.log("gang tests passed");
