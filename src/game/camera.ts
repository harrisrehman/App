import { WORLD_H, WORLD_W, MAP_SCALE } from "./config";
import type { Point } from "./types";

/** Fit zoom times this still matches the old closest unit size. */
export const ZOOM_MAX = 8 * MAP_SCALE;

export type Camera = {
  scale: number;
  ox: number;
  oy: number;
  width: number;
  height: number;
};

export function minScale(width: number, height: number): number {
  return Math.min(width / WORLD_W, height / WORLD_H);
}

/** Keep a fitted map in the middle. A wider or taller view used to pin it to the right and bottom. */
function axisOffset(offset: number, view: number, span: number): number {
  if (span <= view) return (view - span) / 2;
  return Math.max(view - span, Math.min(0, offset));
}

export function fitCamera(width: number, height: number): Camera {
  const scale = minScale(width, height);
  const worldW = WORLD_W * scale;
  const worldH = WORLD_H * scale;
  return {
    scale,
    ox: (width - worldW) / 2,
    oy: (height - worldH) / 2,
    width,
    height,
  };
}

/** Zoom that fills the screen. Pinching out still reaches the full-map fit. */
export function coverScale(width: number, height: number): number {
  if (width <= 0 || height <= 0) return 1;
  return Math.max(width / WORLD_W, height / WORLD_H);
}

/** Open on a base, filling the screen, instead of a corner of the fitted map. */
export function frameCamera(cam: Camera, focus: Point): void {
  cam.scale = coverScale(cam.width, cam.height);
  cam.ox = cam.width / 2 - focus.x * cam.scale;
  cam.oy = cam.height / 2 - focus.y * cam.scale;
  clampCamera(cam);
}

/** Lock contain-fit at min zoom so the map meets screen edges (no letterbox gap). */
function snapMinZoomFit(cam: Camera): void {
  const byW = cam.width / WORLD_W;
  const byH = cam.height / WORLD_H;
  if (byW <= byH) {
    cam.scale = byW;
    cam.ox = 0;
    cam.oy = (cam.height - WORLD_H * cam.scale) / 2;
  } else {
    cam.scale = byH;
    cam.ox = (cam.width - WORLD_W * cam.scale) / 2;
    cam.oy = 0;
  }
}

export function clampCamera(cam: Camera): void {
  const min = minScale(cam.width, cam.height);
  if (min <= 0) return;
  cam.scale = Math.max(min, Math.min(min * ZOOM_MAX, cam.scale));
  if (cam.scale <= min + 1e-9) {
    snapMinZoomFit(cam);
    return;
  }
  cam.ox = axisOffset(cam.ox, cam.width, WORLD_W * cam.scale);
  cam.oy = axisOffset(cam.oy, cam.height, WORLD_H * cam.scale);
}

export function panCamera(cam: Camera, dx: number, dy: number): void {
  cam.ox += dx;
  cam.oy += dy;
  clampCamera(cam);
}

export function pinchCamera(
  cam: Camera,
  from: { x: number; y: number; dist: number },
  to: { x: number; y: number; dist: number },
): void {
  const world = toWorld(cam, from.x, from.y);
  if (from.dist > 8 && to.dist > 8) cam.scale *= to.dist / from.dist;
  cam.ox = to.x - world.x * cam.scale;
  cam.oy = to.y - world.y * cam.scale;
  clampCamera(cam);
}

export function toWorld(cam: Camera, x: number, y: number): Point {
  return {
    x: (x - cam.ox) / cam.scale,
    y: (y - cam.oy) / cam.scale,
  };
}

export function toScreen(cam: Camera, x: number, y: number): Point {
  return {
    x: cam.ox + x * cam.scale,
    y: cam.oy + y * cam.scale,
  };
}
