import { WORLD_H, WORLD_W } from "./config";
import type { Point } from "./types";

export const ZOOM_MAX = 3;

export type ViewportInset = {
  top: number;
  bottom: number;
  left: number;
  right: number;
};

export const ZERO_INSET: ViewportInset = { top: 0, bottom: 0, left: 0, right: 0 };

export type Camera = {
  scale: number;
  ox: number;
  oy: number;
  width: number;
  height: number;
  inset: ViewportInset;
};

function playable(width: number, height: number, inset: ViewportInset): { w: number; h: number } {
  return {
    w: Math.max(1, width - inset.left - inset.right),
    h: Math.max(1, height - inset.top - inset.bottom),
  };
}

export function minScale(width: number, height: number): number {
  return Math.min(width / WORLD_W, height / WORLD_H);
}

export function fitCamera(
  width: number,
  height: number,
  inset: ViewportInset = ZERO_INSET,
): Camera {
  const { w, h } = playable(width, height, inset);
  const scale = minScale(w, h);
  const worldW = WORLD_W * scale;
  const worldH = WORLD_H * scale;
  return {
    scale,
    ox: inset.left + (w - worldW) / 2,
    oy: inset.top,
    width,
    height,
    inset,
  };
}

export function clampCamera(cam: Camera): void {
  const inset = cam.inset ?? ZERO_INSET;
  const { w, h } = playable(cam.width, cam.height, inset);
  const min = minScale(w, h);
  if (min <= 0) return;
  cam.scale = Math.max(min, Math.min(min * ZOOM_MAX, cam.scale));
  const worldW = WORLD_W * cam.scale;
  const worldH = WORLD_H * cam.scale;
  cam.ox = Math.max(inset.left + w - worldW, Math.min(inset.left, cam.ox));
  cam.oy = Math.max(inset.top + h - worldH, Math.min(inset.top, cam.oy));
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
