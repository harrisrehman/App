// Real engine + Commander: captures send only what they need, and marches come home when a base is hit.
globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
const { Game } = await import("../src/game/engine.ts");
const { Commander, setAllPlays } = await import("../src/game/ai.ts");

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const DT = 1 / 30;
setAllPlays(true);

function setup(level, seed, own, foes) {
  const game = new Game(seed, 1, "hard", level);
  const ai = game.territories.find((t) => t.owner === "ai1");
  const player = game.territories.find((t) => t.owner === "player");
  for (let i = 0; i < own; i++) game.seedSpawnSoldier(ai);
  for (let i = 0; i < foes; i++) game.seedSpawnSoldier(player);
  game.fog.revealUnits(game.territories.map((t) => ({ owner: "ai1", x: t.center.x, y: t.center.y })));
  return { game, cmd: new Commander("ai1"), ai, player };
}

for (const seed of [3, 11, 42]) {
  const { game, cmd } = setup(1, seed, 60, 5);
  let peak = 0;
  for (let t = 0; t < 40; t += DT) {
    cmd.tick(game, DT);
    game.update(DT);
    for (const n of game.territories) {
      if (n.owner === "neutral") peak = Math.max(peak, game.incoming(n.id, "ai1"));
    }
  }
  assert(peak >= 10 && peak <= 14, `seed ${seed}: 10-health neutral drew ${peak} troops`);
}

for (const seed of [3, 11, 42]) {
  const { game, cmd, ai, player } = setup(2, seed, 41, 45);
  const target = game.territories
    .filter((t) => t.owner === "neutral")
    .sort((a, b) => d(b.center, ai.center) - d(a.center, ai.center))[1];
  for (let i = 0; i < 30; i++) game.update(DT);
  game.send(ai.id, target.id, "troop", 35);
  const out = game.soldiers.filter((s) => s.toId === target.id);
  out.forEach((s, i) => {
    const f = 0.3 + (0.6 * i) / out.length;
    s.x = ai.center.x + (target.center.x - ai.center.x) * f;
    s.y = ai.center.y + (target.center.y - ai.center.y) * f;
  });
  const a = Math.atan2(player.center.y - ai.center.y, player.center.x - ai.center.x);
  game.soldiers.filter((s) => s.owner === "player").forEach((s, i) => {
    s.x = ai.center.x + Math.cos(a) * 500 + (i % 7) * 14;
    s.y = ai.center.y + Math.sin(a) * 500 + Math.floor(i / 7) * 14;
    s.state = "march";
    s.toId = ai.id;
  });
  let back = 0;
  for (let t = 0; t < 10; t += DT) {
    cmd.tick(game, DT);
    game.update(DT);
    back = Math.max(back, out.filter((s) => s.toId === ai.id).length);
  }
  assert(back >= 20, `seed ${seed}: only ${back}/35 turned back for the base under attack`);
}
console.log("ai home defense tests passed");
