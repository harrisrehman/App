const WORLD_W = 1920;
const WORLD_H = 1080;
const BASE_RADIUS = 32;
const PERIMETER_PAD = 25.6;

function ringRadius(baseRadius) {
  return (baseRadius + PERIMETER_PAD) * 1.4;
}

const HUD_BASE_PAD = ringRadius(BASE_RADIUS) + 14;

const REF_VIEWPORTS = [
  [320, 568],
  [360, 640],
  [360, 800],
  [390, 844],
  [412, 915],
  [430, 932],
  [1280, 720],
  [1366, 768],
  [1440, 900],
  [1920, 1080],
  [2560, 1440],
];

function hudFootprint(viewW) {
  if (viewW >= 900) {
    return { filterW: 210, filterH: 340, shopW: 300, shopH: 170, topH: 92, topW: 170, btn: 56, gap: 10, padBottom: 20 };
  }
  return { filterW: 125, filterH: 260, shopW: 220, shopH: 140, topH: 78, topW: 135, btn: 40, gap: 8, padBottom: 16 };
}

function bowmanTopScreenY(h, viewW) {
  const hud = hudFootprint(viewW);
  const safe = 34;
  return h - (hud.padBottom + safe + hud.btn + hud.gap + hud.btn);
}

function bowmanTopWorldY(w, h) {
  const cam = fitCamera(w, h);
  const sy = bowmanTopScreenY(h, w);
  const worldBottom = cam.oy + WORLD_H * cam.scale;
  if (sy >= worldBottom) return null;
  return toWorld(cam, 0, Math.max(cam.oy, sy)).y;
}

function computeMaxBaseCenterY() {
  let maxY = WORLD_H;
  for (const [w, h] of REF_VIEWPORTS) {
    const top = bowmanTopWorldY(w, h);
    if (top == null) continue;
    maxY = Math.min(maxY, top);
  }
  return maxY;
}

function fitCamera(w, h) {
  const scale = Math.min(w / WORLD_W, h / WORLD_H);
  const worldW = WORLD_W * scale;
  const worldH = WORLD_H * scale;
  return {
    scale,
    ox: (w - worldW) / 2,
    oy: (h - worldH) / 2,
    worldH,
  };
}

function toWorld(cam, sx, sy) {
  return { x: (sx - cam.ox) / cam.scale, y: (sy - cam.oy) / cam.scale };
}

const HUD_MAX_BASE_CENTER_Y = computeMaxBaseCenterY() - HUD_BASE_PAD;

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
    const hud = hudFootprint(w);
    const filter = screenHudOverlap(cam, w, h, 0, h - hud.filterH, hud.filterW, h);
    const shop = screenHudOverlap(cam, w, h, w / 2 - hud.shopW / 2, h - hud.shopH, w / 2 + hud.shopW / 2, h);
    const top = screenHudOverlap(cam, w, h, Math.max(0, w - hud.topW), 0, w, hud.topH);
    if (filter) raw.push(filter);
    if (shop) raw.push(shop);
    if (top) raw.push(top);
  }
  return raw;
}

function pointInHudZone(p, pad = HUD_BASE_PAD, zones = collectHudRects()) {
  if (p.y > HUD_MAX_BASE_CENTER_Y) return true;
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

function axisOffset(offset, view, span) {
  if (span <= view) return (view - span) / 2;
  return Math.max(view - span, Math.min(0, offset));
}
assert(axisOffset(0, 1920, 1849) === (1920 - 1849) / 2, "fitted map stays centered instead of shifting right");
assert(axisOffset(40, 400, 800) === 0, "zoomed view stays inside the left edge");
assert(axisOffset(-999, 400, 800) === -400, "zoomed view stays inside the right edge");

const zones = collectHudRects();
assert(zones.length >= 3, "expected HUD exclusion zones");

for (const r of zones) {
  assert(r.x0 >= 0 && r.y0 >= 0 && r.x1 <= WORLD_W && r.y1 <= WORLD_H, "zone out of world bounds");
}

assert(pointInHudZone({ x: 50, y: 1030 }), "bottom-left filter should block");
assert(pointInHudZone({ x: 960, y: 950 }), "below bowman line should block");
assert(!pointInHudZone({ x: 960, y: 540 }), "map center should stay clear");
assert(!pointInHudZone({ x: 960, y: HUD_MAX_BASE_CENTER_Y - 1 }), "just above bowman line ok");

console.log("hud zone tests passed");
