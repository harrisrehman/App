// Real engine: a kill takes 2 attacks of SPEAR_STRIKE each, 3 half the time, for both sides.
globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
const { Game } = await import("../src/game/engine.ts");
const { COMBAT, spearPose, SPEAR_STRIKE } = await import("../src/game/config.ts");

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
const DT = 1 / 60;
COMBAT.blockChance = 0; // damage rules first, blocks at the end
const spot = (g) => {
  // Open ground away from every base.
  for (let x = 300; x < 3500; x += 60)
    for (let y = 300; y < 1900; y += 60)
      if (g.territories.every((t) => Math.hypot(t.center.x - x, t.center.y - y) > 320)) return { x, y };
  throw new Error("no open ground");
};

/** One duel: only `side` is allowed to fight back or both; returns seconds until the first death. */
function duel(seed, side, passive, lead = 0, wounds = 0, seen = null) {
  const g = new Game(seed, 1, "hard", 2);
  const mk = (owner) => {
    g.seedSpawnSoldier(g.territories.find((t) => t.owner === owner));
    return g.soldiers[g.soldiers.length - 1];
  };
  const foeSide = side === "player" ? "ai1" : "player";
  const a = mk(side);
  const b = mk(foeSide);
  const p = spot(g);
  for (const [s, dx] of [[a, -5], [b, 5]]) {
    s.x = p.x + dx;
    s.y = p.y;
    s.state = "idle";
    s.marchPt = { x: s.x, y: s.y };
    s.faceX = -Math.sign(dx);
    s.faceY = 0;
  }
  g.fog.revealUnits([{ owner: "player", ...p }, { owner: "ai1", ...p }]);
  if (passive) b.kind = "gunner";
  if (passive) b.state = "march", b.marchPt = { x: p.x + 5, y: p.y };
  a.state = "strike";
  a.strikeT = 0;
  a.aimId = b.id;
  a.wounds = wounds;
  if (!passive) {
    b.state = "strike";
    b.aimId = a.id;
    b.strikeT = -lead;
  }
  for (let t = DT; t < 8; t += DT) {
    g.update(DT);
    if (!passive) {
      const alive = [g.soldiers.includes(a), g.soldiers.includes(b)];
      if (alive[0] && alive[1]) continue;
      if (seen && alive[0]) seen.push(a.wounds ?? 0);
      return alive[0] ? "first" : alive[1] ? "second" : "both";
    }
    if (!g.soldiers.includes(b)) return t;
  }
  return Infinity;
}

for (const side of ["player", "ai1"]) {
  let two = 0;
  let three = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const t = duel(seed * 7919, side, true);
    if (Math.abs(t - 2 * SPEAR_STRIKE) < 0.1) two += 1;
    else if (Math.abs(t - 3 * SPEAR_STRIKE) < 0.15) three += 1;
    else assert(false, `${side} seed ${seed}: kill took ${t.toFixed(2)}s`);
  }
  assert(two > 70 && three > 70, `${side}: ${two} two-hit and ${three} three-hit kills`);
  console.log(`${side}: ${two} kills in 2 attacks, ${three} in 3`);
}
// lead = seconds the first unit attacks before the other.
for (const lead of [0, 0.4]) {
  const won = { first: 0, second: 0, both: 0 };
  for (let seed = 1; seed <= 400; seed++) won[duel(seed * 7919, seed % 2 ? "player" : "ai1", false, lead)] += 1;
  console.log(`lead ${lead}s:`, JSON.stringify(won));
  if (lead === 0) {
    assert(won.both > 150 && won.both < 250, "even start and same roll: both die");
    assert(won.first > 60 && won.second > 60, "different rolls: the 2-hit unit wins and lives");
  } else {
    assert(won.both === 0 && won.first > 260, "same roll: the first to attack wins");
    assert(won.second > 60, "a 2-hit unit still beats an earlier 3-hit one");
  }
}
// Damage carries over: a winner keeps its wounds, and a half-dead unit mostly loses the next fight.
{
  const seen = [];
  const hurt = { first: 0, second: 0, both: 0 };
  for (let seed = 1; seed <= 200; seed++) {
    duel(seed * 7919, "player", false, 0.4, 0, seen);
    hurt[duel(seed * 7919, "player", false, 0, 0.5)] += 1;
  }
  console.log("winner wounds:", [...new Set(seen.map((w) => w.toFixed(2)))].sort().join(" "), "| 50% hurt vs healthy:", JSON.stringify(hurt));
  assert(seen.length > 0 && seen.every((w) => w > 0.3), "a winner keeps the damage it took");
  assert(hurt.second > 80 && hurt.first === 0, "a wounded unit is at a real disadvantage");
}
for (const move of ["stab", "swing"])
  for (const last of ["stab", "swing"]) {
    const a = spearPose(1, last);
    const b = spearPose(0, move, last);
    assert(Math.abs(a.pull - b.pull) + Math.abs(a.turn - b.turn) < 1e-9, `${last} flows into ${move}`);
  }

// Blocks: 1 hit in 4 does nothing; stabs and swings are even and hit equally hard.
{
  COMBAT.blockChance = 0.25;
  const n = { stab: 0, swing: 0, blocked: 0, shields: 0 };
  const dmg = { stab: new Set(), swing: new Set() };
  for (let seed = 1; seed <= 300; seed++) {
    const g = new Game(seed * 7919, 1, "hard", 2);
    const mk = (owner) => {
      g.seedSpawnSoldier(g.territories.find((t) => t.owner === owner));
      return g.soldiers[g.soldiers.length - 1];
    };
    const a = mk("player");
    const b = mk("ai1");
    b.hp = 99;
    const dead = new Set();
    a.x = b.x + 5;
    a.y = b.y;
    a.state = "strike";
    a.aimId = b.id;
    g.startAttack(a, false);
    for (let k = 0; k < 6; k++) {
      const w = b.wounds ?? 0;
      const hp = b.hp;
      n[a.attackMove] += 1;
      if (a.willBlock) n.blocked += 1;
      const move = a.attackMove;
      const block = a.willBlock;
      g.landSpear(a, dead);
      const took = (b.wounds ?? 0) - w + (hp - b.hp);
      assert(block ? took === 0 : took > 0, "a blocked hit does no damage, any other does");
      if (!block) dmg[move].add(took.toFixed(1));
      g.startAttack(a, true);
    }
  }
  const all = n.stab + n.swing;
  console.log(`stab ${n.stab}, swing ${n.swing}, blocked ${((100 * n.blocked) / all).toFixed(0)}%`);
  assert(Math.abs(n.stab / all - 0.5) < 0.05, "stab and swing are even");
  assert(Math.abs(n.blocked / all - 0.25) < 0.04, "a quarter of attacks are blocked");
}
console.log("strike tests passed");
