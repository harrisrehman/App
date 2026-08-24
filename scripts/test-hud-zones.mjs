const WORLD_W = 1000;
const WORLD_H = 1600;
const BASE_RADIUS = 40;
const PERIMETER_PAD = 22;

function ringRadius(baseRadius) {
  return (baseRadius + PERIMETER_PAD) * 1.25;
}

const REF_VIEWPORTS = [
  [320, 568],
  [360, 640],
  [360, 800],
  [390, 844],
  [412, 915],
  [430, 932],
];

const FILTER_W = 125;
const FILTER_H = 260;
const SHOP_W = 220;
const SHOP_H = 140;
const TOP_H = 78;
const TOP_W = 135;
const HUD_BASE_PAD = ringRadius(BASE_RADIUS) + 14;

function fitCamera(w, h) {
  const scale = Math.min(w / WORLD_W, h / WORLD_H);
  const worldW = WORLD_W * scale;
  const worldH = WORLD_H * scale;
  return {
    scale,
    ox: (w - worldW) / 2,
    oy: worldH < h ? 0 : (h - worldH) / 2,
    worldH,
  };
}

function toWorld(cam, sx, sy) {
  return { x: (sx - cam.ox) / cam.scale, y: (sy - cam.oy) / cam.scale };
}

function clipRect(x0, y0, x1, y1) {
  const r = {
    x0: Math.max(0, Math.min(x0, x1)),
    y0: Math.max(0, Math.min(y0, y1)),
    x1: Math.min(WORLD_W, Math.max(x0, x1)),
    y1: Math.min(WORLD_H, Math.max(y0, y1)),
  };
  if (r.x1 <= r.x0 || r.y1 <= r.y0) return null;
  return r;
}

function screenHudOverlap(cam, w, h, sx0, sy0, sx1, sy1) {
  const worldBottom = cam.oy + cam.worldH;
  const oy0 = Math.max(sy0, cam.oy);
  const oy1 = Math.min(sy1, worldBottom);
  if (oy1 <= oy0) return null;
  const tl = toWorld(cam, sx0, oy0);
  const br = toWorld(cam, sx1, oy1);
  return clipRect(tl.x, tl.y, br.x, br.y);
}

function collectHudRects() {
  const raw = [];
  for (const [w, h] of REF_VIEWPORTS) {
    const cam = fitCamera(w, h);
    const filter = screenHudOverlap(cam, w, h, 0, h - FILTER_H, FILTER_W, h);
    const shop = screenHudOverlap(cam, w, h, w / 2 - SHOP_W / 2, h - SHOP_H, w / 2 + SHOP_W / 2, h);
    const top = screenHudOverlap(cam, w, h, Math.max(0, w - TOP_W), 0, w, TOP_H);
    if (filter) raw.push(filter);
    if (shop) raw.push(shop);
    if (top) raw.push(top);
  }
  return raw;
}

function pointInHudZone(p, pad = HUD_BASE_PAD, zones = collectHudRects()) {
  for (const r of zones) {
    if (p.x >= r.x0 - pad && p.x <= r.x1 + pad && p.y >= r.y0 - pad && p.y <= r.y1 + pad) {
      return true;
    }
  }
  return false;
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const zones = collectHudRects();
assert(zones.length >= 3, "expected HUD exclusion zones");

for (const r of zones) {
  assert(r.x0 >= 0 && r.y0 >= 0 && r.x1 <= WORLD_W && r.y1 <= WORLD_H, "zone out of world bounds");
}

assert(pointInHudZone({ x: 50, y: 1550 }), "bottom-left filter should block");
assert(!pointInHudZone({ x: 500, y: 800 }), "map center should stay clear");

console.log("hud zone tests passed");
