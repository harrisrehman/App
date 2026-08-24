import { WORLD_H, WORLD_W, ringRadius, BASE_RADIUS } from "./config";
import { fitCamera } from "./camera";
import type { Point } from "./types";

export type Rect = { x0: number; y0: number; x1: number; y1: number };

/** Reference viewports at min zoom; union keeps bases tappable at full zoom-out. */
const REF_VIEWPORTS: [number, number][] = [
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

function hudFootprint(viewW: number): {
  filterW: number;
  filterH: number;
  shopW: number;
  shopH: number;
  topH: number;
  topW: number;
  btn: number;
  gap: number;
  padBottom: number;
} {
  if (viewW >= 900) {
    return { filterW: 210, filterH: 340, shopW: 300, shopH: 170, topH: 92, topW: 170, btn: 56, gap: 10, padBottom: 20 };
  }
  return { filterW: 125, filterH: 260, shopW: 220, shopH: 140, topH: 78, topW: 135, btn: 40, gap: 8, padBottom: 16 };
}

/** Screen Y of bowman button top edge (second row from bottom). */
function bowmanTopScreenY(h: number, viewW: number): number {
  const hud = hudFootprint(viewW);
  const safe = 34;
  const fromBottom = hud.padBottom + safe + hud.btn + hud.gap + hud.btn;
  return h - fromBottom;
}

function bowmanTopWorldY(w: number, h: number): number | null {
  const cam = fitCamera(w, h);
  const sy = bowmanTopScreenY(h, w);
  const worldBottom = cam.oy + WORLD_H * cam.scale;
  if (sy >= worldBottom) return null;
  return toWorld(cam, 0, Math.max(cam.oy, sy)).y;
}

function computeMaxBaseCenterY(): number {
  let maxY = WORLD_H;
  for (const [w, h] of REF_VIEWPORTS) {
    const top = bowmanTopWorldY(w, h);
    if (top == null) continue;
    maxY = Math.min(maxY, top);
  }
  return maxY;
}

function toWorld(cam: ReturnType<typeof fitCamera>, sx: number, sy: number): Point {
  return {
    x: (sx - cam.ox) / cam.scale,
    y: (sy - cam.oy) / cam.scale,
  };
}

function clipRect(x0: number, y0: number, x1: number, y1: number): Rect | null {
  const r = {
    x0: Math.max(0, Math.min(x0, x1)),
    y0: Math.max(0, Math.min(y0, y1)),
    x1: Math.min(WORLD_W, Math.max(x0, x1)),
    y1: Math.min(WORLD_H, Math.max(y0, y1)),
  };
  if (r.x1 <= r.x0 || r.y1 <= r.y0) return null;
  return r;
}

function screenHudOverlap(cam: ReturnType<typeof fitCamera>, sx0: number, sy0: number, sx1: number, sy1: number): Rect | null {
  const worldBottom = cam.oy + WORLD_H * cam.scale;
  const oy0 = Math.max(sy0, cam.oy);
  const oy1 = Math.min(sy1, worldBottom);
  if (oy1 <= oy0) return null;
  const tl = toWorld(cam, sx0, oy0);
  const br = toWorld(cam, sx1, oy1);
  return clipRect(tl.x, tl.y, br.x, br.y);
}

function mergeRects(list: Rect[]): Rect[] {
  const out: Rect[] = [];
  for (const r of list) {
    let merged = false;
    for (let i = 0; i < out.length; i++) {
      const a = out[i];
      const overlap =
        r.x0 <= a.x1 && r.x1 >= a.x0 && r.y0 <= a.y1 && r.y1 >= a.y0;
      if (!overlap) continue;
      out[i] = {
        x0: Math.min(a.x0, r.x0),
        y0: Math.min(a.y0, r.y0),
        x1: Math.max(a.x1, r.x1),
        y1: Math.max(a.y1, r.y1),
      };
      merged = true;
      break;
    }
    if (!merged) out.push({ ...r });
  }
  return out.length < list.length ? mergeRects(out) : out;
}

function collectHudRects(): Rect[] {
  const raw: Rect[] = [];
  for (const [w, h] of REF_VIEWPORTS) {
    const cam = fitCamera(w, h);
    const hud = hudFootprint(w);
    const filter = screenHudOverlap(cam, 0, h - hud.filterH, hud.filterW, h);
    const shop = screenHudOverlap(cam, w / 2 - hud.shopW / 2, h - hud.shopH, w / 2 + hud.shopW / 2, h);
    const top = screenHudOverlap(cam, Math.max(0, w - hud.topW), 0, w, hud.topH);
    if (filter) raw.push(filter);
    if (shop) raw.push(shop);
    if (top) raw.push(top);
  }
  return mergeRects(raw);
}

/** World-space HUD footprints at full zoom-out (union of common phones). */
export const HUD_EXCLUSION_ZONES: Rect[] = collectHudRects();

/** Keep base rings outside HUD overlays so taps reach bases at min zoom. */
export const HUD_BASE_PAD = ringRadius(BASE_RADIUS) + 14;

/** No base center below bowman button top (full map width). */
export const HUD_MAX_BASE_CENTER_Y = computeMaxBaseCenterY() - HUD_BASE_PAD;

export function pointInHudZone(p: Point, pad = HUD_BASE_PAD): boolean {
  if (p.y > HUD_MAX_BASE_CENTER_Y) return true;
  for (const r of HUD_EXCLUSION_ZONES) {
    if (p.x >= r.x0 - pad && p.x <= r.x1 + pad && p.y >= r.y0 - pad && p.y <= r.y1 + pad) {
      return true;
    }
  }
  return false;
}

export function pushPointFromHudZones(p: Point, pad = HUD_BASE_PAD): void {
  if (p.y > HUD_MAX_BASE_CENTER_Y) p.y = HUD_MAX_BASE_CENTER_Y;
  for (const r of HUD_EXCLUSION_ZONES) {
    const left = r.x0 - pad;
    const right = r.x1 + pad;
    const top = r.y0 - pad;
    const bottom = r.y1 + pad;
    if (p.x < left || p.x > right || p.y < top || p.y > bottom) continue;

    const dl = p.x - left;
    const dr = right - p.x;
    const dt = p.y - top;
    const db = bottom - p.y;
    const min = Math.min(dl, dr, dt, db);

    if (min === db) p.y = bottom + 1;
    else if (min === dt) p.y = top - 1;
    else if (min === dl) p.x = left - 1;
    else p.x = right + 1;
  }
}
