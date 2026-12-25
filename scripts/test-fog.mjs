function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const WORLD_W = 1920;
const WORLD_H = 1080;
const WORLD_SCALE = 0.8;
const FOG_CELL = 32;
const BASE_SIGHT = 140;
const UNIT_SIGHT = 100;

function ringRadius(baseRadius) {
  return (baseRadius + 32 * WORLD_SCALE) * 1.4;
}

const cols = Math.ceil(WORLD_W / FOG_CELL);
const rows = Math.ceil(WORLD_H / FOG_CELL);

function stampCircle(grid, x, y, radius) {
  const r2 = radius * radius;
  const c0 = Math.max(0, Math.floor((x - radius) / FOG_CELL));
  const c1 = Math.min(cols - 1, Math.floor((x + radius) / FOG_CELL));
  const r0 = Math.max(0, Math.floor((y - radius) / FOG_CELL));
  const r1 = Math.min(rows - 1, Math.floor((y + radius) / FOG_CELL));
  for (let row = r0; row <= r1; row++) {
    const cy = (row + 0.5) * FOG_CELL;
    for (let col = c0; col <= c1; col++) {
      const cx = (col + 0.5) * FOG_CELL;
      const dx = cx - x;
      const dy = cy - y;
      if (dx * dx + dy * dy <= r2) grid[row * cols + col] = 1;
    }
  }
}

function explored(grid, x, y) {
  const col = Math.floor(x / FOG_CELL);
  const row = Math.floor(y / FOG_CELL);
  return grid[row * cols + col] === 1;
}

function nearestHidden(grid, from) {
  let best = Infinity;
  let point = null;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      if (grid[row * cols + col]) continue;
      const x = (col + 0.5) * FOG_CELL;
      const y = (row + 0.5) * FOG_CELL;
      const dx = x - from.x;
      const dy = y - from.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < best) {
        best = d2;
        point = { x, y };
      }
    }
  }
  return point;
}

function edgeAlpha(grid) {
  const n = cols * rows;
  const src = new Float32Array(n);
  for (let i = 0; i < n; i++) src[i] = grid[i] ? 0 : 1;
  const blurred = new Float32Array(n);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      let sum = 0;
      let count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const rr = row + dy;
        if (rr < 0 || rr >= rows) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const cc = col + dx;
          if (cc < 0 || cc >= cols) continue;
          sum += src[rr * cols + cc];
          count += 1;
        }
      }
      blurred[row * cols + col] = sum / count;
    }
  }
  for (let i = 0; i < n; i++) if (grid[i]) blurred[i] = 0;
  return blurred;
}

const cy = WORLD_H * 0.5;
const inset = ringRadius(40 * WORLD_SCALE) + 28 * WORLD_SCALE + 40;
const lane = (WORLD_W - inset * 2) * 0.22;
const player = { x: inset, y: cy };
const neighbor = { x: inset + lane, y: cy };
const ai = { x: WORLD_W - inset, y: cy };

const playerFog = new Uint8Array(cols * rows);
stampCircle(playerFog, player.x, player.y, BASE_SIGHT);
assert(explored(playerFog, player.x, player.y), "own base starts explored");
assert(!explored(playerFog, neighbor.x, neighbor.y), "empty neighbor starts in the black");

const aiFog = new Uint8Array(cols * rows);
stampCircle(aiFog, ai.x, ai.y, BASE_SIGHT);
assert(explored(aiFog, ai.x, ai.y), "ai base starts explored");
assert(!explored(aiFog, player.x, player.y), "ai has not seen the player base");
const scout = nearestHidden(aiFog, ai);
assert(scout, "ai has black to walk into");
const scoutD = Math.hypot(scout.x - ai.x, scout.y - ai.y);
const playerD = Math.hypot(player.x - ai.x, player.y - ai.y);
assert(scoutD < playerD, "first move is toward nearby black, not the unseen player");
assert(!explored(aiFog, player.x, player.y), "unseen player base is not a shot target");

stampCircle(playerFog, neighbor.x, neighbor.y, UNIT_SIGHT);
assert(explored(playerFog, neighbor.x, neighbor.y), "a spear or bowman beside the empty base reveals it");
const revealed = playerFog.slice();
assert(explored(revealed, neighbor.x, neighbor.y), "revealed ground stays explored after the soldier leaves");

const alpha = edgeAlpha(playerFog);
const homeCol = Math.floor(player.x / FOG_CELL);
const homeRow = Math.floor(player.y / FOG_CELL);
assert(alpha[homeRow * cols + homeCol] === 0, "explored ground stays full brightness");
const farCol = Math.floor(ai.x / FOG_CELL);
const farRow = Math.floor(ai.y / FOG_CELL);
assert(alpha[farRow * cols + farCol] === 1, "unexplored ground stays black");

function scoutExplorePct(mapSeen, contested) {
  if (contested) return 0.05;
  if (mapSeen < 0.4) return 0.08;
  if (mapSeen < 0.65) return 0.1;
  if (mapSeen < 0.82) return 0.12;
  return 0.18;
}
function scoutExploreBudget(troops, spare, mapSeen, contested) {
  if (troops < 2 || spare < 1) return 0;
  const pct = scoutExplorePct(mapSeen, contested);
  let budget = Math.min(spare, Math.round(troops * pct));
  if (!contested && mapSeen < 0.5) return Math.max(1, budget);
  if (!contested) {
    if (troops >= 40) budget = Math.max(budget, Math.min(spare, Math.round(troops * 0.12)));
    else if (troops >= 20) budget = Math.max(budget, Math.min(spare, Math.max(4, Math.round(troops * 0.1))));
  }
  if (budget < 2 && spare >= 2 && troops >= 6) budget = 2;
  return budget < 2 ? 0 : budget;
}
function scoutPartyPlan(input) {
  const ctx =
    typeof input === "number"
      ? { troops: input, spare: input, mapSeen: 0, contested: false }
      : input;
  const { troops, spare, mapSeen, contested } = ctx;
  if (troops < 2 || spare < 1) return { parties: 0, each: 0 };
  const budget = scoutExploreBudget(troops, spare, mapSeen, contested);
  if (budget < 1) return { parties: 0, each: 0 };
  if (!contested && mapSeen < 0.5) {
    const maxRays = troops >= 22 ? 6 : mapSeen < 0.22 ? 6 : 4;
    const parties = Math.max(1, Math.min(maxRays, budget));
    return { parties, each: 1 };
  }
  if (budget < 2) return { parties: 0, each: 0 };
  const maxParties = mapSeen >= 0.7 ? 6 : troops >= 20 ? 4 : 3;
  const SCOUT_COUNT = 6;
  const maxEach = !contested && mapSeen >= 0.82 ? 10 : mapSeen >= 0.5 ? 6 : SCOUT_COUNT;
  const targetEach = !contested && mapSeen >= 0.82 ? 6 : mapSeen >= 0.45 ? SCOUT_COUNT : 3;
  let parties = Math.max(1, Math.min(maxParties, Math.floor(budget / targetEach)));
  let each = Math.max(2, Math.min(maxEach, Math.floor(budget / parties)));
  while (parties * each > budget && each > 2) each -= 1;
  while (parties * each > budget && parties > 1) parties -= 1;
  while (parties * each < budget && each < maxEach) each += 1;
  if (parties * each > budget) each = Math.max(2, Math.min(maxEach, Math.floor(budget / parties)));
  return { parties, each };
}
assert(scoutExplorePct(0.9, true) === 0.05, "contested map stays at five percent");
assert(scoutExplorePct(0.9, false) === 0.18, "quiet revealed map uses eighteen percent");
const solo = scoutPartyPlan({ troops: 10, spare: 6, mapSeen: 0.1, contested: false });
assert(solo.each === 1 && solo.parties >= 1, "early game allows solo scouts");
assert(scoutExploreBudget(24, 20, 0.2, false) >= 2, "mid early army sends multiple solos");
const late = scoutPartyPlan({ troops: 120, spare: 80, mapSeen: 0.88, contested: false });
assert(late.parties * late.each >= 12, "large quiet army fields a double-digit scout force");
assert(late.parties * late.each <= scoutExploreBudget(120, 80, 0.88, false), "plan stays inside budget");
function partyShouldRetreat(group, spotted) {
  return group > 0 && spotted > group;
}
assert(partyShouldRetreat(4, 5), "a party retreats when it sees a larger force");
assert(!partyShouldRetreat(4, 4), "an even contact does not send the party home");
assert(!partyShouldRetreat(4, 2), "a larger party keeps exploring");

const SCOUT_WITHDRAW_DIST = Math.round(UNIT_SIGHT * 1.55);
function scoutWithdrawGoal(from, threat, fallbackBearing) {
  let dx = from.x - threat.x;
  let dy = from.y - threat.y;
  let len = Math.hypot(dx, dy);
  if (len < 40) {
    dx = -Math.cos(fallbackBearing);
    dy = -Math.sin(fallbackBearing);
    len = 1;
  }
  const scale = SCOUT_WITHDRAW_DIST / len;
  return { x: from.x + dx * scale, y: from.y + dy * scale };
}
const from = { x: 400, y: 400 };
const threat = { x: 500, y: 400 };
const peel = scoutWithdrawGoal(from, threat, 0);
assert(Math.hypot(peel.x - from.x, peel.y - from.y) >= SCOUT_WITHDRAW_DIST * 0.95, "scout peel steps back from threat");

function angleGap(a, b) {
  const d = Math.abs(a - b) % (Math.PI * 2);
  return Math.min(d, Math.PI * 2 - d);
}
function spreadBearings(used, count) {
  const out = [];
  const taken = [...used];
  for (let n = 0; n < count; n++) {
    let best = -Math.PI / 2;
    let bestGap = -1;
    if (taken.length === 0 && out.length === 0) {
      out.push(best);
      taken.push(best);
      continue;
    }
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      let gap = Math.PI;
      for (const u of taken) gap = Math.min(gap, angleGap(a, u));
      for (const u of out) gap = Math.min(gap, angleGap(a, u));
      if (gap > bestGap) {
        bestGap = gap;
        best = a;
      }
    }
    out.push(best);
    taken.push(best);
  }
  return out;
}
const rays = spreadBearings([], 8);
let minGap = Math.PI;
for (let i = 0; i < rays.length; i++) {
  for (let j = i + 1; j < rays.length; j++) minGap = Math.min(minGap, angleGap(rays[i], rays[j]));
}
assert(minGap > Math.PI / 8, "scout rays leave a gap between directions");

function nextScoutPoint(grid, from, bearing) {
  const cos = Math.cos(bearing);
  const sin = Math.sin(bearing);
  let pick = null;
  for (let d = FOG_CELL; d <= 220; d += FOG_CELL) {
    const x = from.x + cos * d;
    const y = from.y + sin * d;
    if (x < 8 || y < 8 || x >= WORLD_W - 8 || y >= WORLD_H - 8) break;
    if (explored(grid, x, y)) continue;
    pick = { x, y };
  }
  return pick;
}
const origin = { x: 400, y: 400 };
const disk = new Uint8Array(cols * rows);
stampCircle(disk, origin.x, origin.y, BASE_SIGHT);
const outward = nextScoutPoint(disk, origin, 0);
assert(outward, "a scout still has black ahead");
assert(outward.x > origin.x + BASE_SIGHT, "the leg reaches past already revealed ground");
assert(Math.abs(outward.y - origin.y) < FOG_CELL, "the leg stays on its bearing");
stampCircle(disk, origin.x, origin.y, 300);
assert(!nextScoutPoint(disk, origin, 0), "a fully known ray is not walked again");
const farBlack = nearestHidden(disk, origin);
assert(farBlack, "when a ray is exhausted, nearest hidden still finds fog elsewhere");

function forwardHiddenScore(from, bearing, p, minDist) {
  const dx = p.x - from.x;
  const dy = p.y - from.y;
  const d = Math.hypot(dx, dy);
  if (d < minDist) return null;
  const dot = (dx * Math.cos(bearing) + dy * Math.sin(bearing)) / Math.max(1, d);
  if (dot < 0.25) return null;
  return d * (1.15 - dot);
}
const here = { x: 500, y: 500 };
assert(forwardHiddenScore(here, 0, { x: 420, y: 500 }, 64) == null, "fog behind the scout is not the next leg");
assert(forwardHiddenScore(here, 0, { x: 540, y: 500 }, 64) == null, "a cell already in sight is not a new spot");
const ahead = forwardHiddenScore(here, 0, { x: 760, y: 520 }, 64);
const aside = forwardHiddenScore(here, 0, { x: 620, y: 760 }, 64);
assert(ahead != null && aside != null && ahead < aside, "a forward unseen cell beats a side cell");

function fogCellOnFrontier(x, y, cell, inWorld, explored) {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx * cell;
      const ny = y + dy * cell;
      if (!inWorld(nx, ny)) continue;
      if (!explored(nx, ny)) return true;
    }
  }
  return false;
}
const world = (x, y) => x >= 0 && y >= 0 && x < WORLD_W && y < WORLD_H;
const seen = () => true;
assert(!fogCellOnFrontier(16, 400, FOG_CELL, world, seen), "map edge is not a fog frontier");
assert(
  fogCellOnFrontier(400, 400, FOG_CELL, world, (x) => x < 400),
  "a hidden neighbor inside the map is a frontier",
);

function fogCoverage(explored, live, cols, rows, worldW, worldH, cell) {
  let total = 0;
  let seen = 0;
  let sight = 0;
  for (let row = 0; row < rows; row++) {
    if ((row + 0.5) * cell >= worldH) continue;
    for (let col = 0; col < cols; col++) {
      if ((col + 0.5) * cell >= worldW) continue;
      total += 1;
      const i = row * cols + col;
      if (explored[i]) seen += 1;
      if (live[i]) sight += 1;
    }
  }
  if (total === 0) return { seen: 0, sight: 0 };
  return { seen: seen / total, sight: sight / total };
}
const exploredGrid = new Uint8Array(cols * rows);
const liveGrid = new Uint8Array(cols * rows);
exploredGrid[0] = 1;
liveGrid[0] = 1;
exploredGrid[1] = 1;
const share = fogCoverage(exploredGrid, liveGrid, cols, rows, WORLD_W, WORLD_H, FOG_CELL);
assert(share.seen > share.sight, "remembered ground counts as seen but not in sight");
assert(share.sight > 0, "a live cell counts as in sight now");
assert(share.seen < 0.01, "two cells are a small share of the map");

console.log("fog tests passed");
