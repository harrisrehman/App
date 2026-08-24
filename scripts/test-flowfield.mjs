function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const FLOW_CELL = 24;
const FLOW_COLS = 80;
const FLOW_ROWS = 45;
const SPEAR_BASE_PAD = 12;
const SOLDIER_BASE_PAD = 12;

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function onFootprint(p, t, pad = SOLDIER_BASE_PAD) {
  return dist(p, t.center) <= t.radius + pad;
}

function strikeR(dest) {
  return dest.radius + SPEAR_BASE_PAD;
}

function atStrike(p, dest) {
  return dist(p, dest.center) <= strikeR(dest);
}

function canApproach(p, t) {
  const d = dist(p, t.center);
  if (d <= strikeR(t)) return true;
  return d <= strikeR(t) + SOLDIER_BASE_PAD;
}

function cellCenter(cx, cy) {
  return { x: cx * FLOW_CELL + FLOW_CELL * 0.5, y: cy * FLOW_CELL + FLOW_CELL * 0.5 };
}

function idx(cx, cy) {
  return cy * FLOW_COLS + cx;
}

function cellWalkable(p, territories, destId) {
  for (const t of territories) {
    if (!onFootprint(p, t)) continue;
    if (t.id === destId) {
      if (!canApproach(p, t)) return false;
    } else {
      return false;
    }
  }
  return true;
}

function buildBaseFlowField(territories, destId) {
  const dest = territories[destId];
  const size = FLOW_COLS * FLOW_ROWS;
  const cost = new Float32Array(size);
  cost.fill(Number.POSITIVE_INFINITY);
  const queue = [];
  for (let cy = 0; cy < FLOW_ROWS; cy++) {
    for (let cx = 0; cx < FLOW_COLS; cx++) {
      const p = cellCenter(cx, cy);
      if (!cellWalkable(p, territories, destId)) continue;
      if (!atStrike(p, dest)) continue;
      const i = idx(cx, cy);
      cost[i] = 0;
      queue.push(i);
    }
  }
  const neigh = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  for (let head = 0; head < queue.length; head++) {
    const i = queue[head];
    const cx = i % FLOW_COLS;
    const cy = (i / FLOW_COLS) | 0;
    const base = cost[i];
    for (const [dx, dy] of neigh) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= FLOW_COLS || ny >= FLOW_ROWS) continue;
      const ni = idx(nx, ny);
      if (cost[ni] !== Number.POSITIVE_INFINITY) continue;
      const p = cellCenter(nx, ny);
      if (!cellWalkable(p, territories, destId)) continue;
      cost[ni] = base + 1;
      queue.push(ni);
    }
  }
  return { cost, dest };
}

const blocker = { id: 0, center: { x: 480, y: 540 }, radius: 40 };
const goal = { id: 1, center: { x: 960, y: 540 }, radius: 40 };
const territories = [blocker, goal];
const field = buildBaseFlowField(territories, 1);

const startCx = Math.floor(120 / FLOW_CELL);
const startCy = Math.floor(540 / FLOW_CELL);
const startCost = field.cost[idx(startCx, startCy)];
assert(Number.isFinite(startCost), "start cell reachable");

const overCx = Math.floor(480 / FLOW_CELL);
const overCy = Math.floor(540 / FLOW_CELL);
assert(!Number.isFinite(field.cost[idx(overCx, overCy)]), "blocker cell stays blocked");

const topCx = overCx;
const topCy = overCy - 3;
const sideCx = overCx + 3;
const sideCy = overCy;
assert(field.cost[idx(topCx, topCy)] < startCost, "flow routes over blocker");
assert(field.cost[idx(sideCx, sideCy)] < startCost, "flow routes around blocker");

console.log("flowfield tests passed");
