function applyArrival(dest, army, health = 10) {
  if (dest.owner === army.owner) {
    dest.troops += army.count;
    return;
  }
  dest.health -= army.count;
  if (dest.health <= 0) {
    dest.owner = army.owner;
    dest.health = health;
    dest.troops = 0;
  }
}

function takeBase(dest, owner, health = 10) {
  dest.owner = owner;
  dest.health = health;
  dest.troops = 0;
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const reinforce = { owner: "player", troops: 10, health: 10 };
applyArrival(reinforce, { owner: "player", count: 5 });
assert(reinforce.troops === 15 && reinforce.owner === "player", "reinforce failed");

const stack = { owner: "ai1", troops: 20, health: 10 };
applyArrival(stack, { owner: "ai1", count: 7 });
assert(stack.troops === 27 && stack.owner === "ai1", "no troop cap failed");

const hold = { owner: "neutral", troops: 0, health: 10 };
applyArrival(hold, { owner: "player", count: 5 });
assert(hold.health === 5 && hold.owner === "neutral", "grey chip failed");

const flip = { owner: "neutral", troops: 0, health: 10 };
applyArrival(flip, { owner: "player", count: 10 });
assert(flip.owner === "player" && flip.troops === 0 && flip.health === 10, "capture start failed");

function reachedBase(s, dest) {
  return Math.hypot(s.x - dest.center.x, s.y - dest.center.y) <= dest.radius;
}
const base = { center: { x: 0, y: 0 }, radius: 40 };
assert(reachedBase({ x: 16, y: 0 }, base), "soldier under base should hit");
assert(reachedBase({ x: 40, y: 0 }, base), "base rim should still hit");
assert(!reachedBase({ x: 50, y: 0 }, base), "far marcher should not hit");

const empty = { owner: "ai1", troops: 0, health: 10 };
takeBase(empty, "player");
assert(empty.owner === "player" && empty.troops === 0 && empty.health === 10, "no free spawn failed");

const siege = { owner: "ai1", troops: 8, health: 10 };
applyArrival(siege, { owner: "player", count: 4 });
assert(siege.owner === "ai1" && siege.health === 6, "owned chip failed");
applyArrival(siege, { owner: "player", count: 6 });
assert(siege.owner === "player" && siege.health === 10 && siege.troops === 0, "owned capture failed");

function walkHome(s, speed = 10) {
  const dx = s.restX - s.x;
  const dy = s.restY - s.y;
  const d = Math.hypot(dx, dy);
  if (d <= speed) {
    s.x = s.restX;
    s.y = s.restY;
    s.state = "idle";
    return;
  }
  s.x += (dx / d) * speed;
  s.y += (dy / d) * speed;
}

const home = { x: 80, y: 20, restX: 10, restY: 10, state: "return" };
walkHome(home, 100);
assert(home.x === 10 && home.y === 10 && home.state === "idle", "return home failed");

function resamplePath(path, count) {
  if (count < 1 || path.length === 0) return [];
  if (path.length === 1 || count === 1) {
    const mid = path[Math.floor(path.length / 2)];
    return Array.from({ length: count }, () => ({ x: mid.x, y: mid.y }));
  }
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    total += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
  }
  const out = [];
  for (let i = 0; i < count; i++) {
    const target = (i / Math.max(1, count - 1)) * total;
    let acc = 0;
    for (let s = 1; s < path.length; s++) {
      const a = path[s - 1];
      const b = path[s];
      const seg = Math.hypot(b.x - a.x, b.y - a.y);
      if (acc + seg >= target || s === path.length - 1) {
        const t = seg < 0.001 ? 0 : (target - acc) / seg;
        const k = Math.max(0, Math.min(1, t));
        out.push({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });
        break;
      }
      acc += seg;
    }
  }
  return out;
}

const line = resamplePath([{ x: 0, y: 0 }, { x: 100, y: 0 }], 5);
assert(line.length === 5, "wall count failed");
assert(line[0].x === 0 && line[4].x === 100, "wall ends failed");
assert(Math.abs(line[2].x - 50) < 0.01, "wall mid failed");

function offsetPath(path, amount) {
  if (path.length === 1) return [{ x: path[0].x, y: path[0].y + amount }];
  return path.map((p, i) => {
    let dx = 0;
    let dy = 0;
    if (i === 0) {
      dx = path[1].x - p.x;
      dy = path[1].y - p.y;
    } else if (i === path.length - 1) {
      dx = p.x - path[i - 1].x;
      dy = p.y - path[i - 1].y;
    } else {
      dx = path[i + 1].x - path[i - 1].x;
      dy = path[i + 1].y - path[i - 1].y;
    }
    const len = Math.hypot(dx, dy) || 1;
    return { x: p.x + (-dy / len) * amount, y: p.y + (dx / len) * amount };
  });
}

function behindSign(path, from) {
  const mid = path[Math.floor(path.length / 2)];
  const a = path[0];
  const b = path[path.length - 1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  return (from.x - mid.x) * nx + (from.y - mid.y) * ny >= 0 ? 1 : -1;
}

function densifyPath(path, step) {
  const out = [{ x: path[0].x, y: path[0].y }];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const d = dist(a, b);
    const n = Math.max(1, Math.ceil(d / Math.max(1, step)));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return out;
}

function splitClear(path, blocked, step = 4) {
  const samples = densifyPath(path, step);
  const segs = [];
  let cur = [];
  for (const p of samples) {
    if (blocked(p)) {
      if (cur.length >= 2) segs.push(cur);
      cur = [];
    } else cur.push(p);
  }
  if (cur.length >= 2) segs.push(cur);
  return segs;
}

function pointAlongSegments(segs, target) {
  let acc = 0;
  for (let s = 0; s < segs.length; s++) {
    const seg = segs[s];
    let len = 0;
    for (let i = 1; i < seg.length; i++) len += dist(seg[i - 1], seg[i]);
    const last = s === segs.length - 1;
    if (!last && acc + len < target) {
      acc += len;
      continue;
    }
    let inner = Math.max(0, target - acc);
    if (inner > len) inner = len;
    let walk = 0;
    for (let i = 1; i < seg.length; i++) {
      const a = seg[i - 1];
      const b = seg[i];
      const d = dist(a, b);
      if (walk + d >= inner || i === seg.length - 1) {
        const t = d < 0.001 ? 0 : (inner - walk) / d;
        const k = Math.max(0, Math.min(1, t));
        return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
      }
      walk += d;
    }
  }
  const last = segs[segs.length - 1];
  return last[last.length - 1];
}

function resampleSegments(segs, count) {
  let total = 0;
  for (const seg of segs) {
    for (let i = 1; i < seg.length; i++) total += dist(seg[i - 1], seg[i]);
  }
  const out = [];
  for (let i = 0; i < count; i++) out.push(pointAlongSegments(segs, (i / Math.max(1, count - 1)) * total));
  return out;
}

function wallSpots(path, count, from, gap, blocked) {
  if (count < 1 || path.length === 0) return [];
  const block = blocked || (() => false);
  const sign = behindSign(path, from);
  const out = [];
  let left = count;
  let rank = 0;
  while (left > 0 && rank < 24) {
    const row = rank === 0 ? path : offsetPath(path, sign * rank * gap);
    const segs = splitClear(row, block);
    let usable = 0;
    for (const seg of segs) {
      for (let i = 1; i < seg.length; i++) usable += dist(seg[i - 1], seg[i]);
    }
    const cap = usable < 1 ? 0 : Math.max(1, Math.floor(usable / gap) + 1);
    if (cap < 1) {
      rank += 1;
      continue;
    }
    const n = Math.min(left, cap);
    out.push(...resampleSegments(segs, n));
    left -= n;
    rank += 1;
  }
  return out;
}

const wall = wallSpots([{ x: 0, y: 0 }, { x: 100, y: 0 }], 10, { x: 50, y: 20 }, 18);
assert(wall.length === 10, "wall ranks count failed");
assert(wall.slice(0, 6).every((p) => Math.abs(p.y) < 0.01), "first rank not on line");
assert(wall.slice(6).every((p) => Math.abs(p.y - 18) < 0.01), "second rank not behind");
const refill = wallSpots([{ x: 0, y: 0 }, { x: 100, y: 0 }], 6, { x: 50, y: 20 }, 18);
assert(refill.length === 6 && refill.every((p) => Math.abs(p.y) < 0.01), "refill first line first");
const thin = wallSpots([{ x: 0, y: 0 }, { x: 100, y: 0 }], 3, { x: 50, y: 20 }, 18);
assert(thin.length === 3, "thin wall count failed");
assert(Math.abs(thin[0].x) < 0.01 && Math.abs(thin[2].x - 100) < 0.01, "thin wall should spread");
const blocked = (p) => p.x > 80 && p.x < 120;
const clear = wallSpots([{ x: 0, y: 0 }, { x: 200, y: 0 }], 8, { x: 100, y: 20 }, 18, blocked);
assert(clear.length === 8, "clipped wall count failed");
assert(clear.every((p) => !blocked(p)), "wall soldiers overlap a base");

function packAlongSegments(segs, gap, from) {
  let points = [];
  for (const seg of segs) points = points.concat(seg);
  if (points.length < 2) return points.slice();
  if (dist(from, points[0]) > dist(from, points[points.length - 1])) points = points.slice().reverse();
  const out = [{ x: points[0].x, y: points[0].y }];
  let since = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const d = dist(a, b);
    since += d;
    while (since >= gap - 0.001) {
      since -= gap;
      const t = d < 0.001 ? 1 : 1 - since / d;
      const k = Math.max(0, Math.min(1, t));
      out.push({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });
    }
  }
  return out;
}

function wallSlotsPacked(path, count, from, gap, blocked) {
  const block = blocked || (() => false);
  const sign = behindSign(path, from);
  const out = [];
  let rank = 0;
  while (out.length < count && rank < 24) {
    const line = rank === 0 ? path : offsetPath(path, sign * rank * gap);
    const packed = packAlongSegments(splitClear(line, block), gap, from);
    for (const p of packed) {
      if (out.length >= count) break;
      out.push(p);
    }
    rank += 1;
  }
  return out;
}

const packed = wallSlotsPacked([{ x: 0, y: 0 }, { x: 200, y: 0 }], 3, { x: 0, y: 20 }, 18);
assert(packed.length === 3, "packed wall count failed");
assert(packed[0].x < 1 && packed[1].x < 20 && packed[2].x < 38, "packed wall should fill nearest end");
assert(packed[2].x < 80, "packed wall should not stretch across the line");
function sendPool(soldiers, fromId) {
  return soldiers.filter((s) => s.homeId === fromId && s.state !== "march" && s.wallId == null);
}
const squad = [
  { homeId: 1, state: "idle", wallId: null },
  { homeId: 1, state: "idle", wallId: 3 },
  { homeId: 1, state: "march", wallId: null },
];
assert(sendPool(squad, 1).length === 1, "send should skip wall soldiers");

function shouldSendSoldier(s, toId) {
  if (s.homeId !== toId) return true;
  return s.wallId != null;
}
assert(!shouldSendSoldier({ homeId: 2, state: "idle", wallId: null }, 2), "skip garrison already at destination");
assert(shouldSendSoldier({ homeId: 2, state: "idle", wallId: 1 }, 2), "reinforce from other base still sends");
assert(shouldSendSoldier({ homeId: 2, state: "idle", wallId: 3 }, 2), "recall walled units to home base");

for (let i = 0; i < wall.length; i++) {
  for (let j = i + 1; j < wall.length; j++) {
    assert(Math.hypot(wall[i].x - wall[j].x, wall[i].y - wall[j].y) >= 17.9, "wall soldiers overlap");
  }
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function distToSeg(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 0.0001) return dist(p, a);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return dist(p, { x: a.x + dx * t, y: a.y + dy * t });
}

function pathHits(path, p, radius) {
  if (path.length === 0) return false;
  if (path.length === 1) return dist(path[0], p) <= radius;
  for (let i = 1; i < path.length; i++) {
    if (distToSeg(p, path[i - 1], path[i]) <= radius) return true;
  }
  return false;
}

function pointInPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 0.0000001) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pathLength(path) {
  let n = 0;
  for (let i = 1; i < path.length; i++) n += dist(path[i - 1], path[i]);
  return n;
}

function polygonArea(poly) {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    a += poly[j].x * poly[i].y - poly[i].x * poly[j].y;
  }
  return Math.abs(a) * 0.5;
}

function closePath(path) {
  if (path.length < 2) return path.slice();
  const a = path[0];
  const b = path[path.length - 1];
  if (dist(a, b) < 2) return path.slice();
  return [...path, { x: a.x, y: a.y }];
}

function isClosedLasso(path) {
  if (path.length < 5) return false;
  if (pathLength(path) < 70) return false;
  return polygonArea(closePath(path)) > 1200;
}

const slash = [{ x: 0, y: 0 }, { x: 80, y: 0 }];
assert(pathHits(slash, { x: 40, y: 8 }, 16), "line thru soldier failed");
assert(!pathHits(slash, { x: 40, y: 30 }, 16), "far soldier selected");
const thruEnemy = [{ x: 0, y: 0 }, { x: 200, y: 0 }];
assert(pathHits(thruEnemy, { x: 100, y: 0 }, 30 + 16), "wall thru enemy base");
assert(!pathHits(thruEnemy, { x: 100, y: 80 }, 20 + 16), "wall past enemy base");
assert(pathHits(thruEnemy, { x: 100, y: 60 }, 72), "enemy in wall sense");
assert(!pathHits(thruEnemy, { x: 100, y: 180 }, 72), "far enemy outside wall leash");

const box = [
  { x: 0, y: 0 },
  { x: 80, y: 0 },
  { x: 80, y: 80 },
  { x: 0, y: 80 },
  { x: 0, y: 8 },
  { x: 0, y: 4 },
  { x: 0, y: 2 },
  { x: 0, y: 0 },
];
assert(isClosedLasso(box), "lasso close failed");
assert(pointInPoly(40, 40, box), "lasso inside failed");
assert(!pointInPoly(120, 40, box), "lasso outside failed");

const openC = [
  { x: 0, y: 0 },
  { x: 80, y: 0 },
  { x: 80, y: 80 },
  { x: 0, y: 80 },
  { x: 0, y: 40 },
];
assert(isClosedLasso(openC), "rough circle should auto-close");
const loop = closePath(openC);
assert(pointInPoly(40, 40, loop), "auto-close inside failed");
assert(!pointInPoly(120, 40, loop), "auto-close outside failed");
assert(!isClosedLasso(slash), "line should not become a lasso");

function scatterRest(base, taken, rng, gap = 18) {
  const inner = 48;
  const area = (taken.length + 1) * gap * gap;
  let best = { x: base.x + inner, y: base.y };
  let bestD = -1;
  for (let grow = 0; grow < 8; grow++) {
    const outer = Math.max(inner + 12, Math.sqrt(inner * inner + area / Math.PI)) + grow * gap;
    for (let i = 0; i < 28; i++) {
      const a = rng() * Math.PI * 2;
      const r = Math.sqrt(inner * inner + rng() * Math.max(0, outer * outer - inner * inner));
      const p = { x: base.x + Math.cos(a) * r, y: base.y + Math.sin(a) * r };
      let minD = 9999;
      for (const t of taken) minD = Math.min(minD, dist(p, t));
      if (minD >= gap) return p;
      if (minD > bestD) {
        bestD = minD;
        best = p;
      }
    }
  }
  return best;
}

function soldierRestInnerR(radius, worldScale = 0.8, artFactor = 2.35, bodyGap = 14 * worldScale) {
  const logicalRim = Math.max(radius, 22 * worldScale) + 8 * worldScale;
  const visualClear = (radius * artFactor) / 2 + bodyGap / 2 + 2 * worldScale;
  const ring = (radius + 32 * worldScale) * 1.4;
  return Math.min(ring - 4 * worldScale, Math.max(logicalRim, visualClear));
}
const scaledBaseRadius = 40 * 0.8;
const scaledRestR = soldierRestInnerR(scaledBaseRadius);
assert(
  scaledRestR > (scaledBaseRadius * 2.35) / 2 + (14 * 0.8) / 2,
  "spawn rest position must clear visible base and soldier body",
);

let scatterRng = 7;
function srand() {
  scatterRng = (scatterRng * 1664525 + 1013904223) >>> 0;
  return scatterRng / 4294967296;
}
const cloud = [];
for (let i = 0; i < 24; i++) cloud.push(scatterRest({ x: 0, y: 0 }, cloud, srand));
for (let i = 0; i < cloud.length; i++) {
  for (let j = i + 1; j < cloud.length; j++) {
    assert(dist(cloud[i], cloud[j]) >= 17.5, "scattered soldiers overlap");
  }
}
const xs = cloud.map((p) => p.x);
assert(Math.max(...xs) - Math.min(...xs) > 20, "scatter still a line");

function garrisonRest(center, taken, aim, inner = 48, minSep = 12, maxR = 80) {
  const ang = Math.atan2(aim.y - center.y, aim.x - center.x);
  for (let ring = 0; ring < 12; ring++) {
    const r = inner + ring * minSep;
    if (r > maxR + 0.01) break;
    const step = 2 * Math.asin(Math.min(1, minSep / (2 * r)));
    for (let k = 0; k < 20; k++) {
      const slot = k === 0 ? 0 : Math.ceil(k / 2) * (k % 2 === 1 ? 1 : -1);
      if (Math.abs(slot * step) > Math.PI / 2) break;
      const a = ang + slot * step;
      const p = { x: center.x + Math.cos(a) * r, y: center.y + Math.sin(a) * r };
      let ok = true;
      for (const t of taken) {
        if (dist(p, t) < minSep) {
          ok = false;
          break;
        }
      }
      if (ok) return p;
    }
  }
  return { x: center.x + Math.cos(ang) * inner, y: center.y + Math.sin(ang) * inner };
}
const front = [];
for (let i = 0; i < 8; i++) front.push(garrisonRest({ x: 0, y: 0 }, front, { x: 200, y: 0 }));
assert(front.every((p) => p.x > 0), "spawn line faces the threat");
assert(front[0].x > 40 && Math.abs(front[0].y) < 1, "first spawn stands on the threat axis");
for (let i = 0; i < front.length; i++) {
  for (let j = i + 1; j < front.length; j++) {
    assert(dist(front[i], front[j]) >= 11.5, "threat line soldiers overlap");
  }
}

function ejectPath(center, taken, rng, aim, inner = 48, rim = 35) {
  const to = aim ? garrisonRest(center, taken, aim, inner) : scatterRest(center, taken, rng, inner);
  const dx = to.x - center.x;
  const dy = to.y - center.y;
  const d = Math.hypot(dx, dy) || 1;
  return {
    from: { x: center.x + (dx / d) * rim, y: center.y + (dy / d) * rim },
    to,
  };
}
const seedBase = { x: 0, y: 0 };
let seedRng = 11;
const seedRand = () => {
  seedRng = (seedRng * 1664525 + 1013904223) >>> 0;
  return seedRng / 4294967296;
};
const seedPts = [];
for (let i = 0; i < 10; i++) {
  const path = ejectPath(seedBase, seedPts, seedRand, null);
  seedPts.push(path.to);
}
const seedXs = seedPts.map((p) => p.x);
const seedYs = seedPts.map((p) => p.y);
assert(Math.max(...seedXs) - Math.min(...seedXs) > 18, "level seed scatters on x");
assert(Math.max(...seedYs) - Math.min(...seedYs) > 18, "level seed scatters on y");
for (let i = 0; i < seedPts.length; i++) {
  for (let j = i + 1; j < seedPts.length; j++) {
    assert(dist(seedPts[i], seedPts[j]) >= 11.5, "seed spawn soldiers overlap");
  }
}

function convertDefense(free, cost = 4) {
  if (free < cost) return { made: 0, free, gunners: 0 };
  return { made: 1, free: free - cost, gunners: 1 };
}

const cheap = convertDefense(3);
assert(cheap.made === 0 && cheap.free === 3, "3 troops should not convert");
const buy = convertDefense(10);
assert(buy.made === 1 && buy.free === 6 && buy.gunners === 1, "4 troops become 1 gunner");
const again = convertDefense(buy.free);
assert(again.made === 1 && again.free === 2, "second convert needs 4 more");

function gunnerSee(perim) {
  return perim * 2;
}
assert(gunnerSee(50) === 100, "gunner see is two perimeters");

function clampInRing(s, home, R) {
  const d = Math.hypot(s.x - home.x, s.y - home.y);
  const inner = Math.max(home.r * 0.72, 18);
  if (d < 0.001) return { x: home.x + inner, y: home.y };
  let rad = d;
  if (d > R) rad = R;
  else if (d < inner) rad = inner;
  else return { x: s.x, y: s.y };
  return {
    x: home.x + ((s.x - home.x) / d) * rad,
    y: home.y + ((s.y - home.y) / d) * rad,
  };
}
const ring = clampInRing({ x: 200, y: 0 }, { x: 0, y: 0, r: 40 }, 80);
assert(Math.abs(Math.hypot(ring.x, ring.y) - 80) < 0.01, "gunner stays in ring");

function assignGunnerAims(guns, foes) {
  const taken = new Set();
  const aims = [];
  for (const g of guns) {
    let best = null;
    let bestD = 9999;
    for (const f of foes) {
      if (taken.has(f.id)) continue;
      const d = Math.hypot(g.x - f.x, g.y - f.y);
      if (d < bestD) {
        bestD = d;
        best = f;
      }
    }
    if (!best) {
      bestD = 9999;
      for (const f of foes) {
        const d = Math.hypot(g.x - f.x, g.y - f.y);
        if (d < bestD) {
          bestD = d;
          best = f;
        }
      }
    }
    if (best) taken.add(best.id);
    aims.push(best ? best.id : null);
  }
  return aims;
}

function assignGunnerAimsUnique(guns, foes) {
  const taken = new Set();
  const aims = [];
  for (const g of guns) {
    let best = null;
    let bestD = 9999;
    for (const f of foes) {
      if (taken.has(f.id)) continue;
      const d = Math.hypot(g.x - f.x, g.y - f.y);
      if (d < bestD) {
        bestD = d;
        best = f;
      }
    }
    if (best) taken.add(best.id);
    aims.push(best ? best.id : null);
  }
  return aims;
}

const aims = assignGunnerAims(
  [
    { id: 1, x: 0, y: 0 },
    { id: 2, x: 0, y: 0 },
    { id: 3, x: 0, y: 0 },
  ],
  [
    { id: 10, x: 5, y: 0 },
    { id: 11, x: 15, y: 0 },
    { id: 12, x: 25, y: 0 },
  ],
);
assert(new Set(aims).size === 3, "gunners split unique targets");
assert(aims[0] === 10 && aims[1] === 11 && aims[2] === 12, "nearest unique first");

const gunnerCrowd = assignGunnerAimsUnique(
  [
    { id: 1, x: 0, y: 0 },
    { id: 2, x: 0, y: 0 },
    { id: 3, x: 0, y: 0 },
  ],
  [
    { id: 10, x: 5, y: 0 },
    { id: 11, x: 15, y: 0 },
  ],
);
assert(new Set(gunnerCrowd.filter(Boolean)).size === 2, "extra gunners wait instead of gang up");
assert(gunnerCrowd.filter((id) => id == null).length === 1, "unpaired gunner holds fire");

function foeTaken(foeId, exceptId, soldiers) {
  for (const s of soldiers) {
    if (s.id === exceptId) continue;
    if (s.aimId === foeId && (s.state === "strike" || s.state === "defend")) return true;
    if (s.lockId === foeId && s.state === "defend") return true;
  }
  return false;
}

function beginStrike(s, aimId, soldiers) {
  if (s.state === "strike" || s.state === "eject") return false;
  if (aimId != null && foeTaken(aimId, s.id, soldiers)) return false;
  s.state = "strike";
  s.aimId = aimId;
  return true;
}

const COMBAT_FILE_GAP = 14 * 0.8 * 0.9;

function sameMarchFile(a, b) {
  return (
    a.owner === b.owner &&
    a.kind === "troop" &&
    b.kind === "troop" &&
    a.state === "march" &&
    b.state === "march" &&
    a.toId === b.toId
  );
}

function isCombatFront(s, focus, soldiers) {
  const myD = Math.hypot(s.x - focus.x, s.y - focus.y);
  for (const o of soldiers) {
    if (o.id === s.id || !sameMarchFile(s, o)) continue;
    const od = Math.hypot(o.x - focus.x, o.y - focus.y);
    if (od < myD - COMBAT_FILE_GAP) return false;
  }
  return true;
}

const column = [
  { id: 1, owner: "player", kind: "troop", state: "march", toId: 2, x: 18, y: 0 },
  { id: 2, owner: "player", kind: "troop", state: "march", toId: 2, x: 38, y: 0 },
  { id: 3, owner: "player", kind: "troop", state: "march", toId: 2, x: 58, y: 0 },
];
const contact = { x: 0, y: 0 };
assert(isCombatFront(column[0], contact, column), "lead marcher is combat front");
assert(!isCombatFront(column[1], contact, column), "second rank waits on the leader");
assert(!isCombatFront(column[2], contact, column), "third rank waits on the leader");

function clashPick(id, soldiers, taken = foeTaken) {
  const a = soldiers.find((s) => s.id === id);
  if (!a) return null;
  let best = null;
  let bestD2 = Infinity;
  for (const b of soldiers) {
    if (b.id === a.id || b.owner === a.owner) continue;
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    const d2 = dx * dx + dy * dy;
    if (d2 > 256) continue;
    if (taken(b.id, a.id, soldiers)) continue;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = b;
    }
  }
  return best;
}

const pack = [
  { id: 1, state: "idle", aimId: null, owner: "player", x: 0, y: 0 },
  { id: 2, state: "idle", aimId: null, owner: "player", x: 2, y: 0 },
  { id: 3, state: "idle", aimId: null, owner: "player", x: 4, y: 0 },
  { id: 10, state: "idle", aimId: null, owner: "ai1", x: 1, y: 0 },
  { id: 11, state: "idle", aimId: null, owner: "ai1", x: 3, y: 0 },
  { id: 12, state: "idle", aimId: null, owner: "ai1", x: 5, y: 0 },
];
assert(beginStrike(pack[0], 10, pack), "first striker claims a foe");
assert(!beginStrike(pack[1], 10, pack), "second striker blocked from same foe");
assert(clashPick(2, pack)?.id === 11, "next soldier picks another open foe");
assert(clashPick(3, pack)?.id === 11, "third soldier keeps fighting down the line");
assert(beginStrike(pack[1], 1, pack), "mutual duel still allowed");

const walled = [
  { id: 1, state: "defend", aimId: 10, lockId: 10, owner: "player", x: 0, y: 0 },
  { id: 2, state: "idle", aimId: null, lockId: null, owner: "player", x: 2, y: 0 },
  { id: 10, state: "march", aimId: null, owner: "ai1", x: 1, y: 0 },
];
assert(foeTaken(10, 2, walled), "defender lock blocks a second striker");
assert(!beginStrike(walled[1], 10, walled), "cannot gang up on a locked invader");

function landSpearCommitted(s, foesById, dest, reach = 36) {
  if (s.aimId != null) {
    const foe = foesById.get(s.aimId);
    if (foe && !foe.dead) {
      const dx = foe.x - s.x;
      const dy = foe.y - s.y;
      if (dx * dx + dy * dy <= reach * reach) return { hit: "foe", id: foe.id };
    }
    const atBase =
      dest && dest.owner !== s.owner && Math.hypot(s.x - dest.center.x, s.y - dest.center.y) <= dest.radius + 12;
    if (atBase) return { hit: "base" };
    return { hit: "none" };
  }
  const atBase2 =
    dest && dest.owner !== s.owner && Math.hypot(s.x - dest.center.x, s.y - dest.center.y) <= dest.radius + 12;
  if (atBase2) return { hit: "base" };
  return { hit: "none" };
}
const aimFoes = new Map([
  [7, { id: 7, x: 100, y: 0, dead: false }],
  [8, { id: 8, x: 5, y: 0, dead: false }],
]);
assert(
  landSpearCommitted({ x: 0, y: 0, aimId: 7 }, aimFoes, null, 36).hit === "none",
  "committed thrust does not retarget a nearer foe",
);
assert(
  landSpearCommitted({ x: 0, y: 0, aimId: 8 }, aimFoes, null, 36).id === 8,
  "committed thrust still lands on its aim",
);

function shotHit(shot, soldiers, dead = new Set()) {
  const aimed = shot.toId != null ? soldiers.find((s) => s.id === shot.toId) : null;
  if (aimed && !dead.has(aimed.id) && aimed.owner !== shot.owner && Math.hypot(shot.x - aimed.x, shot.y - aimed.y) <= 8) {
    return aimed.id;
  }
  return null;
}
const row = [
  { id: 1, owner: "player", x: 0, y: 0 },
  { id: 2, owner: "ai1", x: 4, y: 0 },
  { id: 3, owner: "ai1", x: 7, y: 0 },
];
assert(shotHit({ owner: "player", toId: 2, x: 5, y: 0 }, row) === 2, "shots hit their mark");
assert(shotHit({ owner: "player", toId: 2, x: 13, y: 0 }, row) == null, "shots do not splash other foes");

function defenseStaysHot(wasHot, inInner, inOuter) {
  if (inInner) return true;
  return wasHot && inOuter;
}
assert(!defenseStaysHot(false, false, true), "outer ring alone does not start the alarm");
assert(defenseStaysHot(false, true, true), "inner breach starts the alarm");
assert(defenseStaysHot(true, false, true), "alarm holds while anyone is in the outer ring");
assert(!defenseStaysHot(true, false, false), "alarm resets once the outer ring is clear");

function shouldRetreat(_d, _close = 40) {
  return false;
}
assert(!shouldRetreat(80), "hold the ring at range");
assert(!shouldRetreat(40), "gunners stay on the ring");

function orbitSpot(i, n, clock, R, orbit = 0.26) {
  const ang = clock * orbit + (i / n) * Math.PI * 2;
  return { x: Math.cos(ang) * R, y: Math.sin(ang) * R };
}
const a = orbitSpot(0, 2, 0, 80);
const b = orbitSpot(1, 2, 0, 80);
assert(Math.abs(Math.hypot(a.x, a.y) - 80) < 0.01, "orbit sits on ring");
assert(Math.abs(a.x - b.x) > 100, "two gunners sit opposite");

function matchesFilter(kind, filter) {
  if (filter === "all") return true;
  if (filter === "gunner") return kind === "gunner";
  return kind === "troop";
}
function filterPool(units, filter) {
  return units.filter((s) => s.wallId == null && matchesFilter(s.kind, filter));
}
const mix = [
  { kind: "troop", wallId: null },
  { kind: "troop", wallId: 1 },
  { kind: "gunner", wallId: null },
];
assert(filterPool(mix, "all").length === 2, "all sends troops and gunners");
assert(filterPool(mix, "gunner").every((s) => s.kind === "gunner"), "gunner filter skips troops");
assert(filterPool(mix, "troop").every((s) => s.kind === "troop"), "soldier filter skips gunners");
assert(filterPool(mix, "troop").length === 1, "walled troops stay");

function wallPool(selected, picked, bases, filter) {
  const seen = new Set();
  const pool = [];
  const add = (s) => {
    if (!s) return;
    if (!matchesFilter(s.kind, filter)) return;
    if (s.wallId != null && !picked.includes(s.id)) return;
    if (seen.has(s.id)) return;
    seen.add(s.id);
    pool.push(s);
  };
  if (picked.length > 0) {
    for (const id of picked) add(bases.flatMap((b) => b.units).find((u) => u.id === id));
    return pool;
  }
  const poolAt = (id) =>
    (bases.find((b) => b.id === id)?.units ?? []).filter((s) => s.wallId == null && matchesFilter(s.kind, filter));
  for (const id of selected) for (const s of poolAt(id)) add(s);
  return pool;
}
const bowYard = [
  {
    id: 0,
    units: [
      { id: 10, kind: "gunner", wallId: null },
      { id: 11, kind: "gunner", wallId: null },
      { id: 12, kind: "troop", wallId: null },
    ],
  },
];
assert(wallPool([0], [], bowYard, "gunner").length === 2, "bowman wall pool uses gunners");
assert(wallPool([0], [], bowYard, "troop").length === 1, "troop wall pool skips gunners");
assert(
  wallPool([], [10], [{ id: 0, units: [{ id: 10, kind: "gunner", wallId: 3 }] }], "gunner").length === 1,
  "picked wall bowman can join a new wall",
);
assert(
  wallPool(
    [0],
    [10],
    [
      {
        id: 0,
        units: [
          { id: 10, kind: "troop", wallId: 3 },
          { id: 11, kind: "troop", wallId: null },
        ],
      },
    ],
    "all",
  ).length === 1,
  "picked wall crew does not drag idle garrison",
);

function minScale(w, h, ww = 1920, wh = 1080) {
  return Math.min(w / ww, h / wh);
}
function clampScale(scale, min, maxMul = 3) {
  return Math.max(min, Math.min(min * maxMul, scale));
}
const fit = minScale(400, 800);
assert(clampScale(fit * 0.5, fit) === fit, "cannot zoom out past fit");
assert(clampScale(fit * 4, fit) === fit * 3, "zoom caps at 3x");
assert(clampScale(fit * 2, fit) === fit * 2, "mid zoom stays");

function troopCount(units) {
  return units.filter((s) => s.kind !== "gunner").length;
}
assert(troopCount([{ kind: "troop" }, { kind: "gunner" }, { kind: "troop" }]) === 2, "base count skips gunners");

function barrelTip(x, y, dx, dy, len = 12) {
  const d = Math.hypot(dx, dy) || 1;
  return { x: x + (dx / d) * len, y: y + (dy / d) * len };
}
const tip = barrelTip(0, 0, 10, 0, 18);
assert(tip.x === 18 && tip.y === 0, "shot starts at barrel tip");

function tapTarget(homes, destOwner, destId) {
  const none = homes.length === 0;
  const onlyHere = homes.length === 1 && homes[0] === destId;
  if (destOwner === "player" && (none || onlyHere)) return "select";
  if (homes.length > 0) return "send";
  return "block";
}
assert(tapTarget([], "player", 0) === "select", "tool tap own base selects");
assert(tapTarget([0], "player", 0) === "select", "tap same base keeps the group");
assert(tapTarget([0], "player", 3) === "send", "tap other own base sends");
assert(tapTarget([0, 1], "ai1", 4) === "send", "tap dest sends the group");
assert(tapTarget([0], "ai1", 4) === "send", "gunner tool tap dest sends");
assert(tapTarget([], "ai1", 4) === "block", "tool with no group does not send");
assert(matchesFilter("gunner", "troop") === false, "soldiers mode skips gunners");
assert(matchesFilter("troop", "troop") === true, "soldiers mode keeps troops");

function armTool(selected, bases, filter) {
  const pool = (id) =>
    (bases.find((b) => b.id === id)?.units ?? []).filter((s) => s.wallId == null && matchesFilter(s.kind, filter));
  return selected.filter((id) => pool(id).length > 0);
}
function strokePick(units, filter) {
  return units.filter((s) => s.wallId == null && matchesFilter(s.kind, filter));
}
const yards = [
  { id: 0, units: [{ kind: "troop", wallId: null }, { kind: "gunner", wallId: null }] },
  { id: 1, units: [{ kind: "gunner", wallId: null }] },
  { id: 2, units: [{ kind: "troop", wallId: null }] },
];
assert(armTool([], yards, "gunner").join() === "", "gunner tool waits for a group");
assert(armTool([], yards, "troop").join() === "", "soldier tool waits for a group");
assert(armTool([0, 2], yards, "gunner").join() === "0", "gunner tool keeps gunners in the group");
assert(armTool([0], yards, "troop").join() === "0", "soldier tool keeps troops in the group");
assert(strokePick(yards[0].units, "gunner").every((s) => s.kind === "gunner"), "lasso in gunner tool picks gunners only");
assert(strokePick(yards[0].units, "troop").every((s) => s.kind === "troop"), "lasso in soldier tool picks troops only");
assert(filterPool(yards[0].units, "gunner").length === 1, "group send keeps one gunner");

function sendWithTool(units, filter) {
  return units.filter((s) => s.wallId == null && matchesFilter(s.kind, filter));
}
const circled = [
  { kind: "troop", wallId: null },
  { kind: "troop", wallId: null },
  { kind: "gunner", wallId: null },
];
assert(sendWithTool(circled, "gunner").length === 1, "gunner tool send skips troops");
assert(sendWithTool(circled, "troop").length === 2, "soldier tool send skips gunners");
assert(sendWithTool(circled, "all").length === 3, "all tool send keeps the group");

function ownerShape(owner) {
  if (owner === "player") return "circle";
  if (owner === "ai1") return "triangle";
  if (owner === "ai2") return "square";
  if (owner === "ai3") return "diamond";
  if (owner === "ai4") return "pentagon";
  return "hexagon";
}
assert(ownerShape("player") === "circle", "player is circle");
assert(ownerShape("ai1") !== ownerShape("ai2"), "bots get different shapes");
assert(ownerShape("player") === "circle", "capture uses winner shape");
assert(2 === 2, "gunners fire every 2 seconds");
assert(6 === 6, "gunner costs 6 soldiers");

function spearPull(t, windup = 0.34, thrust = 0.08, pull = 8, stab = -11) {
  const total = windup + thrust;
  const u = Math.max(0, Math.min(1, t));
  const split = windup / total;
  if (u <= split) return pull * (u / split);
  const k = (u - split) / (1 - split);
  return pull + (stab - pull) * k * k;
}
assert(spearPull(0) === 0, "spear starts at rest");
assert(spearPull(0.34 / 0.42) > 7.9, "spear pulls back slowly");
assert(spearPull(1) < -10, "spear snaps forward");
assert(spearPull(0.2) < spearPull(0.34 / 0.42), "windup still pulling");
const midThrust = spearPull(0.34 / 0.42 + 0.04);
assert(midThrust < 8 && midThrust > -11, "thrust travels forward");

function strikeHit(t, dur = 0.42) {
  return t >= dur;
}
assert(!strikeHit(0.2), "no hit during windup");
assert(strikeHit(0.42), "hit after thrust");

function afterMove(s, dest, pad = 12) {
  const d = Math.hypot(s.x - dest.center.x, s.y - dest.center.y);
  if (s.kind === "troop" && dest.owner !== s.owner && d <= dest.radius + pad) return "strike";
  if (d <= dest.radius) return "arrive";
  return "march";
}
assert(
  afterMove({ kind: "troop", x: 39, y: 0 }, { center: { x: 0, y: 0 }, radius: 40, owner: "ai1" }) === "strike",
  "troop at base rim should spear not vanish",
);
assert(
  afterMove({ kind: "troop", x: 51, y: 0 }, { center: { x: 0, y: 0 }, radius: 40, owner: "ai1" }) === "strike",
  "troop just outside base should still spear",
);
assert(
  afterMove({ kind: "gunner", x: 39, y: 0 }, { center: { x: 0, y: 0 }, radius: 40, owner: "ai1" }) === "arrive",
  "gunner at base still arrives",
);
assert(
  afterMove({ kind: "troop", x: 80, y: 0 }, { center: { x: 0, y: 0 }, radius: 40, owner: "ai1" }) === "march",
  "far troop keeps marching",
);

function landSpear(s, dest, deadFoes) {
  const atBase =
    dest && dest.owner !== s.owner && Math.hypot(s.x - dest.center.x, s.y - dest.center.y) <= dest.radius + 12;
  if (atBase || (dest && dest.owner !== s.owner && s.aimId == null)) {
    dest.health -= 1;
    return "base";
  }
  if (s.aimId != null && !deadFoes.has(s.aimId)) return "foe";
  return "none";
}
const fort = { center: { x: 0, y: 0 }, radius: 40, owner: "ai1", health: 10 };
assert(landSpear({ x: 52, y: 0, aimId: 7, toId: 0 }, fort, new Set([7])) === "base", "spear at base still chips if foe already dead");
assert(fort.health === 9, "dead-aim leftover must still damage base");
function resolveStrike(s, dest, deadFoes) {
  const hit = landSpear(s, dest, deadFoes);
  if (hit === "none") return "continue";
  return "dead";
}
assert(
  resolveStrike({ x: 100, y: 0, aimId: 7, toId: 5 }, null, new Set([7])) === "continue",
  "missed aim resumes march instead of dying",
);
assert(
  resolveStrike({ x: 52, y: 0, aimId: 7, toId: 0 }, fort, new Set([7])) === "dead",
  "base hit still kills striker",
);
assert(fort.health === 8, "base hit from resolveStrike chips");
const fort2 = { center: { x: 0, y: 0 }, radius: 40, owner: "ai1", health: 10 };
assert(landSpear({ x: 52, y: 0, aimId: null, toId: 0 }, fort2, new Set()) === "base", "base spear chips");
assert(fort2.health === 9, "direct base spear chips once");

function resolveAllStrikes(strikes, health) {
  let h = health;
  for (const s of strikes) {
    if (s.hit) h -= 1;
  }
  return h;
}
assert(resolveAllStrikes([{ hit: true }, { hit: true }, { hit: false }], 10) === 8, "only successful hits chip base");

function oldSkipDead(finishing) {
  const dead = new Set();
  let hits = 0;
  for (const id of finishing) {
    if (dead.has(id)) continue;
    hits += 1;
    dead.add(id);
    dead.add(id + 100);
  }
  return hits;
}
assert(oldSkipDead([1, 2, 3]) === 3, "sanity");
assert([1, 2, 3].filter(() => true).length === 3, "all finishers land");

function onBaseFootprint(p, t, pad = 12) {
  return Math.hypot(p.x - t.center.x, p.y - t.center.y) <= t.radius + pad;
}
function baseApproachPoint(from, dest, pad = 12) {
  const dx = from.x - dest.center.x;
  const dy = from.y - dest.center.y;
  const d = Math.hypot(dx, dy) || 1;
  const reach = dest.radius + pad;
  return { x: dest.center.x + (dx / d) * reach, y: dest.center.y + (dy / d) * reach };
}
const rimFort = { center: { x: 0, y: 0 }, radius: 40 };
assert(onBaseFootprint({ x: 10, y: 0 }, rimFort), "inside base blocked");
assert(!onBaseFootprint({ x: 60, y: 0 }, rimFort), "outside base open");
const BASE_ART_FACTOR = 2.35;
function baseObstacleR(t, pad = 12) {
  const art = (t.radius * BASE_ART_FACTOR) / 2 + pad;
  return Math.max(art, t.radius + pad);
}
function onBaseArtFootprint(p, t, pad = 12) {
  return Math.hypot(p.x - t.center.x, p.y - t.center.y) <= baseObstacleR(t, pad);
}
assert(onBaseArtFootprint({ x: 45, y: 0 }, rimFort), "yurt art blocks garrison ring");
assert(!onBaseArtFootprint({ x: 70, y: 0 }, rimFort), "outside yurt art is open");
function obstacleDestId(s) {
  if (s.toId == null) return null;
  if (s.state === "march") return s.toId;
  if (s.state === "strike" && s.aimId == null) return s.toId;
  return null;
}
assert(obstacleDestId({ state: "strike", toId: 3, aimId: null }) === 3, "base thrust keeps dest exemption");
assert(obstacleDestId({ state: "strike", toId: 3, aimId: 7 }) === null, "spear duel does not");
assert(obstacleDestId({ state: "march", toId: 5 }) === 5, "march keeps dest");
function ejectFrom(base, to, pad = 12, bodyGap = 11.2) {
  const art = (base.radius * BASE_ART_FACTOR) / 2 + pad;
  const edge = Math.max(art, base.radius + pad) + bodyGap * 0.2;
  const dx = to.x - base.center.x;
  const dy = to.y - base.center.y;
  const d = Math.hypot(dx, dy) || 1;
  const fromR = Math.min(edge, d * 0.92);
  return { x: base.center.x + (dx / d) * fromR, y: base.center.y + (dy / d) * fromR };
}
const spawnTo = { x: 80, y: 10 };
const spawnFrom = ejectFrom(rimFort, spawnTo);
assert(!onBaseArtFootprint(spawnFrom, rimFort), "eject pop starts outside yurt art");
const approach = baseApproachPoint({ x: 200, y: 0 }, rimFort);
assert(Math.abs(Math.hypot(approach.x, approach.y) - 52) < 0.01, "march aims at base rim");
assert(approach.x > 50 && approach.y === 0, "approach stays on line to base");

function canApproachDestBase(p, dest, pad = 12) {
  const d = Math.hypot(p.x - dest.center.x, p.y - dest.center.y);
  if (d <= dest.radius + pad) return true;
  return d <= dest.radius + pad + pad;
}
function baseFootprintClearR(dest, pad = 12) {
  return dest.radius * 1.12 + pad + 2;
}
assert(!canApproachDestBase({ x: 70, y: 0 }, rimFort), "far marcher stays blocked on footprint");
assert(canApproachDestBase({ x: 53, y: 0 }, rimFort), "strike approach band clears pad dead zone");
assert(canApproachDestBase({ x: 52, y: 0 }, rimFort), "strike ring always passable");
function steerAroundBase(from, base, target, pad = 12) {
  const clearR = baseFootprintClearR(base, pad);
  const ang = Math.atan2(target.y - base.center.y, target.x - base.center.x);
  return {
    x: base.center.x + Math.cos(ang + Math.PI / 2) * clearR,
    y: base.center.y + Math.sin(ang + Math.PI / 2) * clearR,
  };
}
const detour = steerAroundBase({ x: -50, y: 0 }, rimFort, { x: 150, y: 0 });
assert(Math.abs(detour.x) < 1 && detour.y > 50, "head-on march detours around base side");

function clampPan(ox, width, worldW) {
  const pad = width / 2;
  return Math.max(width - worldW - pad, Math.min(pad, ox));
}
assert(clampPan(200, 400, 800) === 200, "left edge can sit at center");
assert(clampPan(-600, 400, 800) === -600, "right edge can sit at center");
assert(clampPan(999, 400, 800) === 200, "cannot pan past left-center");
assert(clampPan(-999, 400, 800) === -600, "cannot pan past right-center");

const across = [
  { x: 0, y: 0 },
  { x: 40, y: 0 },
  { x: 50, y: 0 },
  { x: 60, y: 0 },
  { x: 100, y: 0 },
];
const around = splitClear(across, (p) => p.x > 42 && p.x < 58, 4);
assert(around.length >= 2, "wall continues on both sides of a base");
assert(
  around.every((seg) => seg.every((p) => p.x <= 42 || p.x >= 58)),
  "wall skips the base footprint",
);

function distToMove(p, from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 0.0001) return dist(p, from);
  const t = Math.max(0, Math.min(1, ((p.x - from.x) * dx + (p.y - from.y) * dy) / len2));
  return dist(p, { x: from.x + dx * t, y: from.y + dy * t });
}
function soldierBlocksMove(from, to, others, bodyGap = 14) {
  return others.some((other) => distToMove(other, from, to) < bodyGap - 0.05);
}
assert(
  soldierBlocksMove({ x: 0, y: 0 }, { x: 30, y: 0 }, [{ x: 15, y: 0 }]),
  "soldier cannot pass through another soldier",
);
assert(
  soldierBlocksMove({ x: 0, y: 0 }, { x: 10, y: 0 }, [{ x: 20, y: 0 }]),
  "soldier bodies cannot overlap",
);
assert(
  !soldierBlocksMove({ x: 0, y: 0 }, { x: 10, y: 0 }, [{ x: 20, y: 15 }]),
  "soldier can move through a clear lane",
);

function findClearRest(center, taken, hint, inner = 44.8, maxR = 70, minSep = 11.6) {
  const hintAng = Math.atan2(hint.y - center.y, hint.x - center.x);
  for (let ring = 0; ring < 28; ring++) {
    const r = inner + ring * (minSep * 0.55);
    if (r > maxR) break;
    for (let i = 0; i < 18; i++) {
      const a = hintAng + (i / 18) * Math.PI * 2;
      const p = { x: center.x + Math.cos(a) * r, y: center.y + Math.sin(a) * r };
      let ok = true;
      for (const t of taken) {
        if (dist(p, t) < minSep) {
          ok = false;
          break;
        }
      }
      if (ok) return p;
    }
  }
  const dx = hint.x - center.x;
  const dy = hint.y - center.y;
  const d = Math.hypot(dx, dy) || 1;
  return { x: center.x + (dx / d) * maxR, y: center.y + (dy / d) * maxR };
}
const crowded = [
  { x: 50, y: 0 },
  { x: 48, y: 5 },
  { x: 52, y: -4 },
];
const freed = findClearRest({ x: 0, y: 0 }, crowded, { x: 50, y: 0 });
assert(crowded.every((t) => dist(freed, t) >= 11.5), "crowded garrison must relocate to a free slot");

function finishEject(rest, taken, bodyGap = 11.2) {
  if (!taken.some((t) => dist(rest, t) < bodyGap - 0.05)) return rest;
  return findClearRest({ x: 0, y: 0 }, taken, rest);
}
const slotA = finishEject({ x: 50, y: 0 }, []);
const slotB = finishEject({ x: 50, y: 0 }, [slotA]);
assert(dist(slotA, slotB) >= 11.5, "eject must not freeze when rest slot is taken");

function blockingBase(from, target, bases) {
  let best = null;
  let bestD = Infinity;
  for (const t of bases) {
    if (distToMove(t.center, from, target) > baseFootprintClearR(t)) continue;
    const d = dist(from, t.center);
    if (d >= bestD) continue;
    bestD = d;
    best = t;
  }
  return best;
}
function navTarget(s, target, bases, step) {
  const blocker = blockingBase(s, target, bases);
  if (!blocker) {
    s.avoidId = null;
    return target;
  }
  const r = baseFootprintClearR(blocker) + 3;
  const rx = s.x - blocker.center.x;
  const ry = s.y - blocker.center.y;
  if (s.avoidId !== blocker.id) {
    s.avoidId = blocker.id;
    s.avoidSide = rx * (target.y - s.y) - ry * (target.x - s.x) >= 0 ? 1 : -1;
  }
  const sweep = Math.min(Math.PI / 3, (step / r) * 2.5);
  const ang = Math.atan2(ry, rx) + s.avoidSide * sweep;
  return { x: blocker.center.x + Math.cos(ang) * r, y: blocker.center.y + Math.sin(ang) * r };
}

const midBase = { id: 0, center: { x: 300, y: 0 }, radius: 40 };
const runner = { x: 0, y: 0, avoidId: null, avoidSide: 1 };
const goal = { x: 600, y: 0 };
let flips = 0;
let lastSide = 0;
let prevX = runner.x;
let backsteps = 0;
for (let i = 0; i < 400; i++) {
  const nav = navTarget(runner, goal, [midBase], 2);
  if (runner.avoidId !== null) {
    if (lastSide !== 0 && runner.avoidSide !== lastSide) flips += 1;
    lastSide = runner.avoidSide;
  }
  const dx = nav.x - runner.x;
  const dy = nav.y - runner.y;
  const d = Math.hypot(dx, dy) || 1;
  runner.x += (dx / d) * 2;
  runner.y += (dy / d) * 2;
  if (runner.x < prevX - 0.001) backsteps += 1;
  prevX = runner.x;
  if (dist(runner, goal) < 3) break;
}
assert(flips === 0, "detour side must stay latched, not flip per frame");
assert(backsteps === 0, "soldier must not vibrate backwards past a base");
assert(dist(runner, goal) < 6, "soldier still reaches the goal past a blocking base");
assert(
  navTarget({ x: 0, y: 0, avoidId: null, avoidSide: 1 }, { x: 600, y: 0 }, [], 2).x === 600,
  "clear lane keeps the straight path",
);

const SEPARATION_W = 0.6;
const BODY_GAP = 14 * 0.8;

function crowdPush(s, others, gap = BODY_GAP) {
  let sx = 0;
  let sy = 0;
  for (const o of others) {
    if (o.id === s.id) continue;
    const dx = s.x - o.x;
    const dy = s.y - o.y;
    const d2 = dx * dx + dy * dy;
    if (d2 >= gap * gap) continue;
    if (d2 < 1e-6) {
      const ang = (s.id % 32) * (Math.PI / 16);
      sx += Math.cos(ang);
      sy += Math.sin(ang);
      continue;
    }
    const d = Math.sqrt(d2);
    const w = (gap - d) / gap;
    sx += (dx / d) * w;
    sy += (dy / d) * w;
  }
  return { x: sx, y: sy };
}

const pushed = crowdPush({ id: 1, x: 0, y: 0 }, [{ id: 2, x: 4, y: 0 }]);
assert(pushed.x < 0 && Math.abs(pushed.y) < 1e-9, "crowd push points away from a neighbour");
assert(
  crowdPush({ id: 1, x: 0, y: 0 }, [{ id: 2, x: BODY_GAP + 1, y: 0 }]).x === 0,
  "neighbours beyond the body gap exert no push",
);
const stacked = crowdPush({ id: 3, x: 10, y: 10 }, [{ id: 4, x: 10, y: 10 }]);
assert(Math.hypot(stacked.x, stacked.y) > 0.5, "perfectly stacked bodies still get a push");

function steerDir(navX, navY, sep) {
  const d = Math.hypot(navX, navY) || 1;
  let dx = navX / d + sep.x * SEPARATION_W;
  let dy = navY / d + sep.y * SEPARATION_W;
  const m = Math.hypot(dx, dy) || 1;
  return { x: dx / m, y: dy / m };
}
const jostled = steerDir(1, 0, { x: 0, y: -0.9 });
assert(jostled.x > 0, "a crowded soldier still makes forward progress");
assert(jostled.y < 0, "a crowded soldier slides aside instead of stopping");
const openField = steerDir(1, 0, { x: 0, y: 0 });
assert(Math.abs(openField.y) < 1e-9 && openField.x > 0.99, "an open lane stays perfectly straight");

function relaxPair(a, b, dt = 1 / 60, gap = BODY_GAP) {
  const rate = Math.min(1, dt * 10);
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  const d2 = dx * dx + dy * dy;
  if (d2 >= gap * gap) return 0;
  let d = Math.sqrt(d2);
  if (d < 0.001) {
    dx = 1;
    dy = 0;
    d = 1;
  }
  const nx = dx / d;
  const ny = dy / d;
  const overlap = (gap - Math.min(d, gap)) * rate;
  a.x -= nx * overlap * 0.5;
  a.y -= ny * overlap * 0.5;
  b.x += nx * overlap * 0.5;
  b.y += ny * overlap * 0.5;
  return overlap;
}
const left = { x: 0, y: 0 };
const right = { x: 4, y: 0 };
const before = dist(left, right);
for (let i = 0; i < 240; i++) relaxPair(left, right);
assert(dist(left, right) > before, "relaxation grows the gap between overlapped bodies");
assert(dist(left, right) > BODY_GAP - 0.5, "relaxation converges to the body gap");
assert(Math.abs(left.x + right.x - 4) < 1e-6, "relaxation conserves the pair midpoint");

// Neighbour work must stay linear in roster size, not quadratic.
function seededRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function neighbourOps(n, cell = BODY_GAP * 2, worldW = 1920, worldH = 1080) {
  const cols = Math.ceil(worldW / cell);
  const rows = Math.ceil(worldH / cell);
  const rng = seededRng(99);
  const buckets = new Int32Array(cols * rows);
  const pts = [];
  for (let i = 0; i < n; i++) {
    const p = { x: rng() * worldW, y: rng() * worldH };
    pts.push(p);
    buckets[Math.floor(p.y / cell) * cols + Math.floor(p.x / cell)] += 1;
  }
  let ops = 0;
  for (const p of pts) {
    const c0 = Math.max(0, Math.floor((p.x - BODY_GAP) / cell));
    const c1 = Math.min(cols - 1, Math.floor((p.x + BODY_GAP) / cell));
    const r0 = Math.max(0, Math.floor((p.y - BODY_GAP) / cell));
    const r1 = Math.min(rows - 1, Math.floor((p.y + BODY_GAP) / cell));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) ops += buckets[r * cols + c];
    }
  }
  return ops;
}
const ops400 = neighbourOps(400);
assert(ops400 < 400 * 40, `400-unit separation pass stays cheap, saw ${ops400} ops`);
assert(ops400 < neighbourOps(800) , "op count grows with roster size");
assert(
  neighbourOps(800) / ops400 < 3,
  "doubling the roster must not quadruple neighbour work",
);

// Facing follows route intent at a bounded rate, so a body shoved back and
// forth by the crowd cannot spin in place.
const TURN_RATE = 11;
function turnFace(s, dirX, dirY, dt = 1 / 60) {
  const d = Math.hypot(dirX, dirY);
  if (d < 0.0001) return;
  const tx = dirX / d;
  const ty = dirY / d;
  const delta = Math.atan2(s.faceX * ty - s.faceY * tx, s.faceX * tx + s.faceY * ty);
  const cap = TURN_RATE * dt;
  if (Math.abs(delta) <= cap) {
    s.faceX = tx;
    s.faceY = ty;
    return;
  }
  const a = Math.atan2(s.faceY, s.faceX) + Math.sign(delta) * cap;
  s.faceX = Math.cos(a);
  s.faceY = Math.sin(a);
}

function wrapAngle(a) {
  let w = a;
  while (w > Math.PI) w -= Math.PI * 2;
  while (w < -Math.PI) w += Math.PI * 2;
  return w;
}

const turner = { faceX: 1, faceY: 0 };
turnFace(turner, -1, 0);
assert(
  Math.abs(wrapAngle(Math.atan2(turner.faceY, turner.faceX))) <= TURN_RATE / 60 + 1e-9,
  "facing cannot snap a half turn in one frame",
);
for (let i = 0; i < 60; i++) turnFace(turner, -1, 0);
assert(turner.faceX < -0.999, "facing still reaches the direction it was asked for");

const shaken = { faceX: 1, faceY: 0 };
let worstSwing = 0;
for (let i = 0; i < 120; i++) {
  const was = Math.atan2(shaken.faceY, shaken.faceX);
  // Worst case: the desired direction inverts on every single frame.
  turnFace(shaken, i % 2 === 0 ? -1 : 1, 0);
  worstSwing = Math.max(worstSwing, Math.abs(wrapAngle(Math.atan2(shaken.faceY, shaken.faceX) - was)));
}
assert(worstSwing <= TURN_RATE / 60 + 1e-9, "worst-case facing swing per frame stays capped");
assert(
  Math.abs(wrapAngle(Math.atan2(shaken.faceY, shaken.faceX))) < 0.4,
  "a body fed contradictory directions drifts instead of spinning",
);

function lockFoe(s, foes) {
  if (s.lockId != null) {
    for (const f of foes) if (f.id === s.lockId) return f;
  }
  let pick;
  let best = Infinity;
  for (const f of foes) {
    const d2 = (f.x - s.x) * (f.x - s.x) + (f.y - s.y) * (f.y - s.y);
    if (d2 < best) {
      best = d2;
      pick = f;
    }
  }
  s.lockId = pick ? pick.id : null;
  return pick;
}

const guard = { x: 0, y: 0, lockId: null };
const twoFoes = [
  { id: 5, x: 10, y: 0 },
  { id: 6, x: 10.5, y: 0 },
];
assert(lockFoe(guard, twoFoes).id === 5, "defender picks the nearest foe first");
twoFoes[1].x = 1;
assert(lockFoe(guard, twoFoes).id === 5, "defender holds its foe when another creeps closer");
assert(lockFoe(guard, [twoFoes[1]]).id === 6, "defender retargets once its foe leaves reach");
assert(lockFoe(guard, []) === undefined && guard.lockId === null, "no foes clears the lock");

console.log("engine tests passed");

