function scoreGrey(dSelf, dFoe, secured, maxRange = 580) {
  if (secured) return -1;
  if (dSelf > maxRange) return -1;
  if (dFoe + 70 < dSelf && dSelf > 240) return -1;
  return 900 / (dSelf + 50) + (dFoe - dSelf) / 70;
}

function scoreAttack(travel, count, health) {
  return 1000 / (travel + 60) - count * 5 - health * 0.4;
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const nearOwn = scoreGrey(140, 720, false);
const farEnemy = scoreGrey(720, 140, false);
const mid = scoreGrey(320, 340, false);
assert(farEnemy < 0, "enemy-pocket grey should be skipped");
assert(nearOwn > mid, "nearby own-side grey should beat mid-map grey");
assert(scoreGrey(620, 620, false) < 0, "far grey should be skipped");
assert(scoreGrey(200, 200, true) < 0, "already-secured grey should be skipped");

const closeEmpty = scoreAttack(180, 0, 10);
const closeFull = scoreAttack(180, 10, 10);
const farEmpty = scoreAttack(700, 0, 10);
assert(closeEmpty > closeFull, "lower count should win");
assert(closeEmpty > farEmpty, "closer enemy should win");
assert(closeFull > scoreAttack(700, 10, 10), "close full still beats far full");

function progressMetrics(territories, self, baseHealth) {
  let lands = 0;
  let foeDamage = 0;
  for (const t of territories) {
    if (t.owner === self) lands += 1;
    else if (t.owner !== "neutral" && t.owner !== self) foeDamage += Math.max(0, baseHealth - t.health);
  }
  return { lands, foeDamage };
}

function tier(stale, t1, t2) {
  if (stale >= t2) return 2;
  if (stale >= t1) return 1;
  return 0;
}

const bases = [
  { owner: "ai1", health: 10 },
  { owner: "player", health: 7 },
  { owner: "neutral", health: 10 },
];
let m = progressMetrics(bases, "ai1", 10);
assert(m.lands === 1 && m.foeDamage === 3, "progress counts foe chip");
bases[1].health = 5;
m = progressMetrics(bases, "ai1", 10);
assert(m.foeDamage === 5, "progress tracks more damage");
bases.push({ owner: "ai1", health: 10 });
m = progressMetrics(bases, "ai1", 10);
assert(m.lands === 2, "progress tracks capture");

assert(tier(10, 28, 52) === 0, "stagnation tier idle");
assert(tier(30, 28, 52) === 1, "stagnation tier nudge");
assert(tier(60, 28, 52) === 2, "stagnation tier rush");

function favorable(prev, next) {
  return next.lands > prev.lands || next.foeDamage > prev.foeDamage;
}
assert(favorable({ lands: 1, foeDamage: 0 }, { lands: 2, foeDamage: 0 }), "capture counts");
assert(favorable({ lands: 1, foeDamage: 2 }, { lands: 1, foeDamage: 5 }), "chip counts");
assert(!favorable({ lands: 2, foeDamage: 5 }, { lands: 1, foeDamage: 5 }), "loss is not favorable");
assert(!favorable({ lands: 1, foeDamage: 0 }, { lands: 1, foeDamage: 0 }), "stall is not favorable");

function seekCall(seen, own, empty, roll) {
  if (seen > own) return "fallback";
  if (empty > 0 && roll < 0.85) return "capture";
  if (seen > 0 && seen < own) return "attack";
  if (seen === 0) return "explore";
  return "hold";
}
assert(seekCall(0, 8, 0, 0.1) === "explore", "nothing seen keeps exploring");
assert(seekCall(0, 8, 1, 0.2) === "capture", "empty base is usually taken");
assert(seekCall(0, 8, 1, 0.95) === "explore", "empty base is sometimes left while exploring");
assert(seekCall(12, 6, 1, 0.1) === "fallback", "a larger visible force means fall back");
assert(seekCall(3, 10, 0, 0.1) === "attack", "a smaller visible force is attacked");
assert(seekCall(6, 6, 0, 0.1) === "hold", "an even visible force is not attacked");

function seekYieldsToPlan(knowsForeign, call) {
  return knowsForeign && call !== "fallback";
}
assert(!seekYieldsToPlan(false, "explore"), "blind map keeps the fog playbook");
assert(seekYieldsToPlan(true, "explore"), "a revealed base hands the tick to macro plans");
assert(seekYieldsToPlan(true, "capture"), "revealed land is expanded by the mode plan");
assert(seekYieldsToPlan(true, "attack"), "revealed enemies are attacked by the mode plan");
assert(!seekYieldsToPlan(true, "fallback"), "being outnumbered still falls back first");
assert(scoreGrey(500, 500, false, 420) < 0, "easy grey range rejects a far neutral");
assert(scoreGrey(300, 400, false, 420) > 0, "easy grey range still scores a close neutral");

function recaptureIsNear(dist) {
  return dist < 500;
}
assert(recaptureIsNear(320), "captured neighbor uses rush reclaim");
assert(!recaptureIsNear(620), "distant loss uses muster wave");

function recaptureWaveGoal(travelSec, need, baseHealth, spawnInterval) {
  const marchSpawns = travelSec / spawnInterval;
  return Math.ceil(need + marchSpawns * 0.7 + baseHealth + 2);
}
const nearGoal = recaptureWaveGoal(4, 5, 10, 5);
const farGoal = recaptureWaveGoal(28, 8, 10, 5);
assert(farGoal > nearGoal, "distant reclaim banks a bigger wave");
assert(farGoal >= 8 + 10 + 2, "wave goal covers health and need");

function expandHomeReserve(opts) {
  const si = opts.spawnInterval ?? 5;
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

const shortHold = expandHomeReserve({
  travelSec: 3,
  freeGarrison: 14,
  marchingOut: 0,
  isMainBase: true,
  baseCount: 1,
  foesNearHome: 0,
});
const longHold = expandHomeReserve({
  travelSec: 26,
  freeGarrison: 14,
  marchingOut: 0,
  isMainBase: true,
  baseCount: 2,
  foesNearHome: 2,
});
assert(longHold > shortHold, "long neutral march keeps more defenders home");
assert(14 - longHold >= 1 && 14 - longHold < 10, "long march does not send the whole garrison");
assert(expandHomeReserve({ travelSec: 20, freeGarrison: 8, marchingOut: 6, isMainBase: true, baseCount: 1, foesNearHome: 0 }) <
    expandHomeReserve({ travelSec: 20, freeGarrison: 8, marchingOut: 0, isMainBase: true, baseCount: 1, foesNearHome: 0 }),
  "troops already marching reduce extra home paranoia",
);

console.log("ai tests passed");
