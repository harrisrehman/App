import { MINE_ART_SCALE, facingRotation } from "./gold";
import { mulberry32 } from "./rng";
import type { Depot } from "./types";

/**
 * Gold mine entrance: faceted sandstone outcrop, timber door, rails that run in
 * and fade to dark halfway, braziers, plus seeded rocks, nuggets and shrubs.
 * Art units: door points down (+y) at facing 270; the whole art is ~240 units
 * across including shrubs. Baked once per depot to an offscreen canvas.
 */

/** Half-size of the baked square, art units. */
const ART_HALF = 124;
/** Device pixels per art unit in the bake. */
const BAKE_PX = 3;

type Paint = { d: string; fill?: string; stroke?: string; width?: number };

const ROCK: Paint[] = [
  {
    d: "M-52 16 L-57 0 L-49 -16 L-52 -28 L-38 -38 L-26 -42 L-14 -53 L2 -47 L16 -51 L30 -41 L42 -40 L49 -26 L57 -12 L51 4 L55 20 L44 31 L30 39 L16 44 L-10 45 L-24 41 L-40 37 L-48 27 Z",
    fill: "#b89868",
    stroke: "#6a5438",
    width: 1.5,
  },
  { d: "M-40 -20 L-36 -34 L-24 -38 L-14 -48 L0 -42 L-10 -30 L-24 -26 Z", fill: "#d9bf94" },
  { d: "M4 -42 L16 -46 L28 -37 L40 -35 L30 -24 L14 -28 Z", fill: "#c4a77c" },
  { d: "M-48 18 L-52 2 L-44 -10 L-38 4 L-36 22 Z", fill: "#9a8058" },
  { d: "M42 -20 L50 -10 L46 4 L50 18 L40 26 L36 8 Z", fill: "#9a8058" },
  { d: "M-26 -6 L-14 -16 L4 -18 L20 -14 L28 -4", stroke: "#9a8058", width: 2 },
];

/** Door group, already moved 5 units forward (y) as approved. */
const DOOR: Paint[] = [
  { d: "M-20 51 L-20 7 L-4 8 L4 4 L20 6 L20 51 Z", fill: "#120c08" },
  { d: "M-20 51 H20 V54 H-20 Z", fill: "#1d1210" },
  { d: "M-20 54 H20 V57 H-20 Z", fill: "#2a1513" },
  { d: "M-20 57 H20 V59 H-20 Z", fill: "#331714" },
  // Rails inside the door: dark, fading out halfway up.
  { d: "M-6.6 27 L-6.8 35", stroke: "#20160e", width: 2 },
  { d: "M6.6 27 L6.8 35", stroke: "#20160e", width: 2 },
  { d: "M-6.8 35 L-7 43", stroke: "#2e2216", width: 2 },
  { d: "M6.8 35 L7 43", stroke: "#2e2216", width: 2 },
  { d: "M-7 43 L-7 53", stroke: "#3e3020", width: 2 },
  { d: "M7 43 L7 53", stroke: "#3e3020", width: 2 },
  { d: "M-10 32 L10 32", stroke: "#1d140c", width: 3 },
  { d: "M-10.5 42 L10.5 42", stroke: "#33261a", width: 3 },
  // Timber frame.
  { d: "M-21 4 L-4 7 L4 3 L21 5 L21 10 L4 8 L-4 12 L-21 9 Z", fill: "#6a5840" },
  { d: "M-21 7 L-15 7 L-14 59 L-21 59 Z", fill: "#6a5840" },
  { d: "M15 6 L21 6 L21 59 L14 59 Z", fill: "#6a5840" },
  // Rails outside.
  { d: "M-7 53 L-7 97", stroke: "#4a3c2a", width: 2 },
  { d: "M7 53 L7 97", stroke: "#4a3c2a", width: 2 },
  { d: "M-11 67 L11 67", stroke: "#6a5840", width: 3 },
  { d: "M-11 79 L11 79", stroke: "#6a5840", width: 3 },
  { d: "M-11 91 L11 91", stroke: "#6a5840", width: 3 },
];

const cache = new Map<number, Path2D>();
let nextKey = 0;
const keyOf = new Map<string, number>();
function path(d: string): Path2D {
  let k = keyOf.get(d);
  if (k === undefined) {
    k = nextKey++;
    keyOf.set(d, k);
    cache.set(k, new Path2D(d));
  }
  return cache.get(k)!;
}

function paint(ctx: CanvasRenderingContext2D, list: Paint[]): void {
  ctx.lineJoin = "round";
  ctx.lineCap = "butt";
  for (const p of list) {
    const shape = path(p.d);
    if (p.fill) {
      ctx.fillStyle = p.fill;
      ctx.fill(shape);
    }
    if (p.stroke) {
      ctx.strokeStyle = p.stroke;
      ctx.lineWidth = p.width ?? 1;
      ctx.stroke(shape);
    }
  }
}

function circle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

function brazier(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  circle(ctx, x, y, 6, "#6a5840");
  circle(ctx, x, y, 3.5, "#e8d48a");
}

const ROCK_FILLS = ["#a88f6a", "#9a8058", "#b89868", "#8f7650"];
const SHRUB_FILLS = ["#66733e", "#5a6636", "#7a8650"];

function rubble(ctx: CanvasRenderingContext2D, R: () => number, cx: number, cy: number, r: number, big: boolean): void {
  const n = 6 + Math.floor(R() * 3);
  const a0 = R() * Math.PI * 2;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const a = a0 + (i / n) * Math.PI * 2 + (R() - 0.5) * 0.5;
    const rr = r * (0.72 + R() * 0.4);
    const x = cx + Math.cos(a) * rr;
    const y = cy + Math.sin(a) * rr * 0.85;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = ROCK_FILLS[Math.floor(R() * ROCK_FILLS.length)];
  ctx.fill();
  ctx.strokeStyle = "#6a5438";
  ctx.lineWidth = big ? 1.5 : 1.1;
  ctx.lineJoin = "round";
  ctx.stroke();
  if (big || r > 5) {
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.5, cy - r * 0.25);
    ctx.lineTo(cx - r * 0.1, cy - r * 0.55);
    ctx.lineTo(cx + r * 0.35, cy - r * 0.35);
    ctx.strokeStyle = "#c4a77c";
    ctx.lineWidth = big ? 2.2 : 1.4;
    ctx.lineCap = "round";
    ctx.stroke();
  }
}

function shrub(ctx: CanvasRenderingContext2D, R: () => number, x: number, y: number, s: number): void {
  circle(ctx, x, y, s, "#4f5a30");
  const k = 3 + Math.floor(R() * 2);
  for (let i = 1; i < k; i++) {
    const a = R() * Math.PI * 2;
    const d = s * (0.4 + R() * 0.5);
    circle(ctx, x + Math.cos(a) * d, y + Math.sin(a) * d, s * (0.45 + R() * 0.3), SHRUB_FILLS[Math.floor(R() * 3)]);
  }
}

const inBody = (x: number, y: number, pad: number): boolean => (x / (56 + pad)) ** 2 + ((y + 4) / (50 + pad)) ** 2 < 1;
const inRails = (x: number, y: number, pad: number): boolean => Math.abs(x) < 14 + pad && y > 38;

type Spot = [number, number, number];

function pick(tries: number, fn: () => Spot | null): Spot | null {
  for (let i = 0; i < tries; i++) {
    const p = fn();
    if (p) return p;
  }
  return null;
}

/** Draws one mine centered at (0,0) in art units. */
export function drawMineArt(ctx: CanvasRenderingContext2D, facing: number, seed: number): void {
  const R = mulberry32(seed >>> 0);
  const rot = facingRotation(facing);
  const taken: Spot[] = [];
  const free = (x: number, y: number, r: number): boolean => taken.every((t) => Math.hypot(t[0] - x, t[1] - y) > t[2] + r);

  ctx.save();
  ctx.rotate(rot);
  // Behind and beside the rock: 1-2 big boulders, 3-5 small rocks (drawn first, under the rock).
  const bigN = 1 + Math.floor(R() * 2);
  for (let b = 0; b < bigN; b++) {
    const p = pick(40, () => {
      const a = ((200 + R() * 140) * Math.PI) / 180;
      const d = 54 + R() * 12;
      const x = Math.cos(a) * d;
      const y = Math.sin(a) * d;
      const r = 10 + R() * 5;
      return free(x, y, r) ? [x, y, r] : null;
    });
    if (p) {
      taken.push(p);
      rubble(ctx, R, p[0], p[1], p[2], true);
    }
  }
  const behind = 3 + Math.floor(R() * 3);
  for (let b = 0; b < behind; b++) {
    const p = pick(40, () => {
      const a = ((185 + R() * 170) * Math.PI) / 180;
      const d = 50 + R() * 20;
      const x = Math.cos(a) * d;
      const y = Math.sin(a) * d;
      const r = 2.5 + R() * 4.5;
      return free(x, y, r) ? [x, y, r] : null;
    });
    if (p) {
      taken.push(p);
      rubble(ctx, R, p[0], p[1], p[2], false);
    }
  }
  paint(ctx, ROCK);
  paint(ctx, DOOR);
  circle(ctx, 0, 7, 3.5, "#c5a15a");
  ctx.strokeStyle = "#8a6a30";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(0, 7, 3.5, 0, Math.PI * 2);
  ctx.stroke();
  brazier(ctx, -46, 26);
  brazier(ctx, 46, 32);
  // Rocks of mixed size around the entrance, off the rails.
  const front = 5 + Math.floor(R() * 4);
  for (let b = 0; b < front; b++) {
    const p = pick(40, () => {
      const side = R() < 0.5 ? -1 : 1;
      const x = side * (17 + R() * 36);
      const y = 36 + R() * 36;
      const r = 2.2 + R() * (b < 2 ? 5 : 3.5);
      return !inRails(x, y, r) && free(x, y, r) ? [x, y, r] : null;
    });
    if (p) {
      taken.push(p);
      rubble(ctx, R, p[0], p[1], p[2], false);
    }
  }
  // A few loose nuggets (always 2-3, so they never hint at how much is inside).
  const nuggets = 2 + Math.floor(R() * 2);
  for (let g = 0; g < nuggets; g++) {
    const p = pick(40, () => {
      const side = R() < 0.5 ? -1 : 1;
      const x = side * (15 + R() * 24);
      const y = 52 + R() * 38;
      return !inRails(x, y, 3) && free(x, y, 4) ? [x, y, 4] : null;
    });
    if (p) {
      taken.push(p);
      ctx.fillStyle = g % 2 ? "#e8d48a" : "#c5a15a";
      ctx.beginPath();
      ctx.ellipse(p[0], p[1], 3 + R() * 1.5, 2.2 + R(), 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();

  // Shrubs stay upright: 1-2 close, 1-2 middle, 1 far, never on the rock or rails.
  const plan: Spot[] = [];
  const close = 1 + Math.floor(R() * 2);
  const mid = 1 + Math.floor(R() * 2);
  for (let k = 0; k < close; k++) plan.push([62, 74, 5 + R() * 3]);
  for (let k = 0; k < mid; k++) plan.push([78, 92, 5 + R() * 4]);
  plan.push([94, 104, 4 + R() * 3]);
  const placed: Spot[] = [];
  const c = Math.cos(-rot);
  const s = Math.sin(-rot);
  for (const [lo, hi, size] of plan) {
    const p = pick(60, () => {
      const a = R() * Math.PI * 2;
      const d = lo + R() * (hi - lo);
      const x = Math.cos(a) * d;
      const y = Math.sin(a) * d * 1.1;
      const lx = x * c - y * s;
      const ly = x * s + y * c;
      if (inBody(lx, ly, size) || inRails(lx, ly, size + 4)) return null;
      if (!placed.every((t) => Math.hypot(t[0] - x, t[1] - y) > t[2] + size + 6)) return null;
      return [x, y, size];
    });
    if (p) {
      placed.push(p);
      shrub(ctx, R, p[0], p[1], p[2]);
    }
  }
}

type Baked = { canvas: HTMLCanvasElement; key: string };
const baked = new Map<number, Baked>();

/** Offscreen bake of a depot's art; null where there is no DOM (headless tests). */
export function bakedMine(d: Depot): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const key = `${d.facing}:${d.seed}`;
  const hit = baked.get(d.id);
  if (hit && hit.key === key) return hit.canvas;
  const size = Math.ceil(ART_HALF * 2 * BAKE_PX);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.translate(size / 2, size / 2);
  ctx.scale(BAKE_PX, BAKE_PX);
  drawMineArt(ctx, d.facing, d.seed);
  baked.set(d.id, { canvas, key });
  return canvas;
}

/** World-space size of the baked square. */
export const MINE_WORLD_SIZE = ART_HALF * 2 * MINE_ART_SCALE;

export function clearMineBakes(): void {
  baked.clear();
}
