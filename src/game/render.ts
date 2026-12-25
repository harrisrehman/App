import {
  BASE_ART_FACTOR,
  BASE_ART_URL,
  COLORS,
  DEFENSE_FIRE,
  DEFENSE_OUTER_MUL,
  GUNNER_SIGHT_MUL,
  WALL_SENSE,
  FACTION_BASE_ART,
  RING_SPIN,
  SOLDIER_ART_URL,
  SOLDIER_DRAW_SIZE,
  SOLDIER_RUN_FPS,
  SOLDIER_RUN_SHEET_URL,
  UNIT_DRAW_SCALE,
  WORLD_H,
  WORLD_W,
  rules,
  blockPose,
  spearPose,
  spearRecoverPose,
  whooshWindow,
  SPEAR_RECOVER,
  BLOCK_LEAD,
  type SpearPose,
  SPEAR_STRIKE,
} from "./config";
import { aiFogShown, drawAiFog, drawFog, fogStrengthPeak, playerFogShown } from "./fog";
import {
  SOLDIER_IDLE_RECT,
  SOLDIER_RUN_FRAME_COUNT,
  SOLDIER_RUN_RECTS,
  SOLDIER_RUN_START_ROW,
  type SpriteRect,
} from "./soldierRunRects";
import { clampCamera, type Camera } from "./camera";
import { perimeterRadius, type Game } from "./engine";
import { mulberry32 } from "./rng";
import { doorPoint, MINE_ROCK_R } from "./gold";
import { MINE_WORLD_SIZE, bakedMine } from "./mineArt";
import type { AttackMove, Depot, Owner, Point, Pop, Shot, Soldier, Territory } from "./types";
import { isFaction } from "./types";

const DESERT = {
  ground: "#2a1e14",
  groundDark: "#1a120c",
  sand: "#3d2e22",
  stone: "#b89868",
  stoneMid: "#9a8058",
  stoneDark: "#6a5438",
  shadow: "rgba(0,0,0,0.38)",
  tunic: "#e8e0d0",
  helmRim: "#454544",
  helmLeft: "#a3a39c",
  helmRight: "#6c6c6a",
  helmRidge: "#e8e4d8",
  spear: "#6a5840",
  gold: "#c5a15a",
  goldSoft: "#e8d48a",
  text: "#f4ead4",
} as const;

let groundPattern: CanvasPattern | null = null;

function accent(owner: Owner): string {
  if (owner === "player") return COLORS.player;
  if (owner === "ai1") return COLORS.ai1;
  if (owner === "ai2") return COLORS.ai2;
  if (owner === "ai3") return COLORS.ai3;
  if (owner === "ai4") return COLORS.ai4;
  return COLORS.neutral;
}

function ensureGroundPattern(ctx: CanvasRenderingContext2D): CanvasPattern {
  if (groundPattern) return groundPattern;
  const tile = document.createElement("canvas");
  tile.width = 96;
  tile.height = 96;
  const t = tile.getContext("2d")!;
  t.fillStyle = DESERT.ground;
  t.fillRect(0, 0, 96, 96);
  const rng = mulberry32(0x414e4e45);
  for (let i = 0; i < 120; i++) {
    const x = rng() * 96;
    const y = rng() * 96;
    const tone = rng();
    t.fillStyle =
      tone < 0.35
        ? "rgba(26,18,12,0.45)"
        : tone < 0.7
          ? "rgba(61,46,34,0.35)"
          : "rgba(90,72,52,0.22)";
    t.fillRect(x, y, 1 + rng() * 2, 1 + rng() * 2);
  }
  groundPattern = ctx.createPattern(tile, "repeat")!;
  return groundPattern;
}

function soldierAngle(s: Soldier): number {
  if (Math.abs(s.faceX) + Math.abs(s.faceY) > 0.01) return Math.atan2(s.faceY, s.faceX);
  return Math.atan2(s.restY - s.y, s.restX - s.x);
}

function drawDesertGround(ctx: CanvasRenderingContext2D): void {
  ctx.fillStyle = ensureGroundPattern(ctx);
  ctx.fillRect(0, 0, WORLD_W, WORLD_H);
  const rng = mulberry32(90210);
  for (let i = 0; i < 140; i++) {
    const x = rng() * WORLD_W;
    const y = rng() * WORLD_H;
    if (rng() < 0.55) {
      ctx.fillStyle = rng() < 0.5 ? "#4a4030" : "#3a3028";
      ctx.beginPath();
      ctx.ellipse(x, y, 2 + rng() * 5, 1.5 + rng() * 3, rng() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.strokeStyle = "rgba(74,80,56,0.55)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + (rng() - 0.5) * 8, y - 4 - rng() * 6);
      ctx.stroke();
    }
  }
}

type ArtCache = { img: HTMLImageElement | null; loading: boolean };

const baseCaches = new Map<string, ArtCache>();
const soldierCache: ArtCache = { img: null, loading: false };
const soldierRunCache: ArtCache = { img: null, loading: false };

/** Static PNG art faces down-right in canvas space. */
const SOLDIER_ART_FACING = Math.PI / 4;

/** Sprite-sheet columns: SW, S, SE, E, NE, N, NW, W. */
const DIR_COLS: readonly { col: number; angle: number }[] = [
  { col: 0, angle: (3 * Math.PI) / 4 },
  { col: 1, angle: Math.PI / 2 },
  { col: 2, angle: Math.PI / 4 },
  { col: 3, angle: 0 },
  { col: 4, angle: -Math.PI / 4 },
  { col: 5, angle: -Math.PI / 2 },
  { col: 6, angle: (-3 * Math.PI) / 4 },
  { col: 7, angle: Math.PI },
];

function dirColForAngle(angle: number): number {
  let best = DIR_COLS[0];
  let bestD = Infinity;
  for (const entry of DIR_COLS) {
    let d = angle - entry.angle;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    d = Math.abs(d);
    if (d < bestD) {
      bestD = d;
      best = entry;
    }
  }
  return best.col;
}

function soldierSpriteRect(col: number, row: number): SpriteRect {
  const rect = SOLDIER_RUN_RECTS[row]?.[col];
  if (rect) return rect;
  for (let r = row - 1; r >= SOLDIER_RUN_START_ROW; r--) {
    const fallback = SOLDIER_RUN_RECTS[r]?.[col];
    if (fallback) return fallback;
  }
  return SOLDIER_IDLE_RECT;
}

function drawSpriteRect(
  ctx: CanvasRenderingContext2D,
  sheet: HTMLImageElement,
  rect: SpriteRect,
  size: number,
): void {
  const fit = size / Math.max(rect.w, rect.h);
  const drawW = rect.w * fit;
  const drawH = rect.h * fit;
  ctx.drawImage(sheet, rect.x, rect.y, rect.w, rect.h, -drawW / 2, -drawH / 2, drawW, drawH);
}

function soldierMoveAngle(s: Soldier, game: Game): number {
  if (s.state === "march" || s.state === "return") {
    if (Math.abs(s.faceX) + Math.abs(s.faceY) > 0.01) return Math.atan2(s.faceY, s.faceX);
  }
  if (s.state === "march" && s.toId !== null) {
    const dest = game.territories[s.toId];
    if (dest) return Math.atan2(dest.center.y - s.y, dest.center.x - s.x);
  }
  if (s.state === "return") return Math.atan2(s.restY - s.y, s.restX - s.x);
  if (s.state === "eject") return Math.atan2(s.toY - s.fromY, s.toX - s.fromX);
  if (Math.abs(s.faceX) + Math.abs(s.faceY) > 0.01) return Math.atan2(s.faceY, s.faceX);
  return Math.atan2(s.restY - s.y, s.restX - s.x);
}

function soldierRunning(s: Soldier): boolean {
  return s.state === "march" || s.state === "return";
}

function runFrameIndex(): number {
  return Math.floor((performance.now() / 1000) * SOLDIER_RUN_FPS) % SOLDIER_RUN_FRAME_COUNT;
}

function soldierSheetRect(s: Soldier, game: Game): SpriteRect {
  const col = dirColForAngle(soldierMoveAngle(s, game));
  if (!soldierRunning(s)) {
    return col === 7 ? SOLDIER_IDLE_RECT : soldierSpriteRect(col, 0);
  }
  return soldierSpriteRect(col, SOLDIER_RUN_START_ROW + runFrameIndex());
}

function keyBlackBackground(img: HTMLImageElement, done: (out: HTMLImageElement) => void): void {
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const t = canvas.getContext("2d");
  if (!t) {
    done(img);
    return;
  }
  t.drawImage(img, 0, 0);
  const data = t.getImageData(0, 0, canvas.width, canvas.height);
  const px = data.data;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i] < 28 && px[i + 1] < 28 && px[i + 2] < 28) px[i + 3] = 0;
  }
  t.putImageData(data, 0, 0);
  const out = new Image();
  out.onload = () => done(out);
  out.onerror = () => done(img);
  out.src = canvas.toDataURL("image/png");
}

function ensureArt(url: string, cache: ArtCache): HTMLImageElement | null {
  if (cache.img?.complete && cache.img.naturalWidth > 0) return cache.img;
  if (cache.loading) return null;
  cache.loading = true;
  const img = new Image();
  img.onload = () =>
    keyBlackBackground(img, (out) => {
      cache.img = out;
    });
  img.onerror = () => {
    cache.loading = false;
  };
  img.src = url;
  return null;
}

function artReady(cache: ArtCache): boolean {
  return Boolean(cache.img?.complete && cache.img.naturalWidth > 0);
}

function cacheForUrl(url: string): ArtCache {
  if (url === SOLDIER_ART_URL) return soldierCache;
  if (url === SOLDIER_RUN_SHEET_URL) return soldierRunCache;
  return baseCacheFor(url);
}

/** Every PNG the renderer may fetch during play. */
export function gameArtUrls(): string[] {
  return [BASE_ART_URL, SOLDIER_ART_URL, SOLDIER_RUN_SHEET_URL, ...Object.values(FACTION_BASE_ART)];
}

function loadRawImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function processArtImage(img: HTMLImageElement): Promise<HTMLImageElement> {
  return new Promise((resolve) => keyBlackBackground(img, resolve));
}

/** Decode PNGs and fill render caches before the first visible frame. */
export async function preloadGameArt(): Promise<void> {
  await Promise.all(
    gameArtUrls().map(async (url) => {
      const cache = cacheForUrl(url);
      if (artReady(cache)) return;
      cache.loading = true;
      const raw = await loadRawImage(url);
      if (!raw) {
        cache.loading = false;
        return;
      }
      cache.img = await processArtImage(raw);
      cache.loading = false;
    }),
  );
}

function baseArtUrl(owner: Owner): string {
  if (isFaction(owner) && owner in FACTION_BASE_ART) {
    return FACTION_BASE_ART[owner as keyof typeof FACTION_BASE_ART];
  }
  return BASE_ART_URL;
}

function baseCacheFor(url: string): ArtCache {
  let cache = baseCaches.get(url);
  if (!cache) {
    cache = { img: null, loading: false };
    baseCaches.set(url, cache);
  }
  return cache;
}

function ensureBaseArt(owner: Owner): HTMLImageElement | null {
  return ensureArt(baseArtUrl(owner), baseCacheFor(baseArtUrl(owner)));
}

function ensureSoldierArt(): HTMLImageElement | null {
  return ensureArt(SOLDIER_ART_URL, soldierCache);
}

function ensureSoldierRunSheet(): HTMLImageElement | null {
  return ensureArt(SOLDIER_RUN_SHEET_URL, soldierRunCache);
}

/** Painted fort sits above the PNG center. Bias is a fraction of the drawn size. */
const BASE_ART_BIAS_X = -1 / 1024;
const BASE_ART_BIAS_Y = -24 / 1024;

function drawFort(ctx: CanvasRenderingContext2D, t: Territory): void {
  const { x: cx, y: cy } = t.center;
  const r = t.radius;
  const art = ensureBaseArt(t.owner);
  const size = r * BASE_ART_FACTOR;

  if (art?.complete && art.naturalWidth > 0) {
    ctx.drawImage(
      art,
      cx - size / 2 - size * BASE_ART_BIAS_X,
      cy - size / 2 - size * BASE_ART_BIAS_Y,
      size,
      size,
    );
  } else {
    ctx.fillStyle = DESERT.stone;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawBaseCenter(ctx: CanvasRenderingContext2D, t: Territory): void {
  const { x: cx, y: cy } = t.center;
  const size = t.radius * BASE_ART_FACTOR;
  const barW = 34;
  const barH = 4;
  const barX = cx - barW / 2;
  const ratio = Math.max(0, Math.min(1, t.health / rules.baseHealth));
  const hudY = cy + size * 0.54;

  if (t.owner === "player") {
    const count = Math.floor(t.troops);
    ctx.fillStyle = DESERT.text;
    ctx.font = '700 17px Cinzel, "Palatino Linotype", Palatino, serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.shadowColor = "rgba(0,0,0,0.75)";
    ctx.shadowBlur = 4;
    ctx.fillText(String(count), cx, hudY);
    ctx.shadowBlur = 0;
  }

  const barY = t.owner === "player" ? hudY + 12 : hudY;
  ctx.fillStyle = "rgba(0,0,0,0.55)";
  ctx.fillRect(barX - 1, barY - 1, barW + 2, barH + 2);
  ctx.fillStyle = "#120c08";
  ctx.fillRect(barX, barY, barW, barH);
  ctx.fillStyle = accent(t.owner);
  ctx.fillRect(barX, barY, barW * ratio, barH);
}

function drawBase(ctx: CanvasRenderingContext2D, t: Territory, selected: boolean): void {
  drawFort(ctx, t);
  drawBaseCenter(ctx, t);

  if (t.owner !== "neutral") {
    const spin = (performance.now() / 1000) * RING_SPIN;
    const dir = t.id % 2 === 0 ? 1 : -1;
    ctx.save();
    ctx.strokeStyle = accent(t.owner);
    ctx.globalAlpha = 0.82;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 5]);
    ctx.lineDashOffset = dir * -spin;
    ctx.beginPath();
    ctx.arc(t.center.x, t.center.y, perimeterRadius(t), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  if (selected) {
    ctx.strokeStyle = DESERT.goldSoft;
    ctx.lineWidth = 1.8;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(t.center.x, t.center.y, t.radius * 1.14, 0, Math.PI * 2);
    ctx.stroke();
  }
}

const FEET_MARK_Y = 7 * UNIT_DRAW_SCALE;
const FEET_MARK_SCALE = 0.7;

function drawSoldierSprite(
  ctx: CanvasRenderingContext2D,
  s: Soldier,
  selected: boolean,
  game: Game,
  scale = 1,
): void {
  const size = SOLDIER_DRAW_SIZE * scale;
  const runSheet = ensureSoldierRunSheet();
  const staticArt = ensureSoldierArt();

  ctx.save();
  ctx.translate(s.x, s.y);

  ctx.fillStyle = DESERT.shadow;
  ctx.beginPath();
  ctx.ellipse(0, size * 0.18, size * 0.22, size * 0.1, 0, 0, Math.PI * 2);
  ctx.fill();

  if (runSheet) {
    const rect = soldierSheetRect(s, game);
    drawSpriteRect(ctx, runSheet, rect, size);
  } else if (staticArt) {
    const angle = s.kind === "gunner" ? Math.atan2(s.faceY, s.faceX) : soldierAngle(s);
    ctx.rotate(angle - SOLDIER_ART_FACING);
    ctx.drawImage(staticArt, -size / 2, -size / 2, size, size);
  } else {
    ctx.fillStyle = DESERT.tunic;
    ctx.beginPath();
    ctx.arc(0, 0, 6, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
  if (selected) drawSelectionMark(ctx, s.x, s.y + FEET_MARK_Y * scale, scale);
}

/** Screen-space feet bracket; stays horizontal as units rotate. */
function drawSelectionMark(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  unitScale = 1,
): void {
  const mark = FEET_MARK_SCALE * unitScale;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(mark, mark);
  ctx.strokeStyle = DESERT.goldSoft;
  ctx.fillStyle = DESERT.goldSoft;
  ctx.lineWidth = 1.2;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(-6, 7);
  ctx.lineTo(-6, 10);
  ctx.lineTo(6, 10);
  ctx.lineTo(6, 7);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-8, 9);
  ctx.lineTo(-6, 7);
  ctx.moveTo(8, 9);
  ctx.lineTo(6, 7);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 10, 1.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** `raise` 0..1 carries the shield round to the front to block; `arc` is how far round that is. */
function fillUnitShield(ctx: CanvasRenderingContext2D, raise = 0, arc = 1.4): void {
  if (raise > 0) {
    ctx.save();
    ctx.rotate(arc * raise);
    ctx.translate(-2.4 * raise, 0);
    fillUnitShield(ctx);
    ctx.restore();
    return;
  }
  const inner = -4;
  const outer = -6;
  const top = -5.5;
  const bot = 6.5;
  const mid = (top + bot) / 2;
  const sagitta = 1.8;
  const ctrl = sagitta * 2;
  ctx.beginPath();
  ctx.moveTo(inner, top);
  ctx.quadraticCurveTo(inner - ctrl, mid, inner, bot);
  ctx.lineTo(outer, bot);
  ctx.quadraticCurveTo(outer - ctrl, mid, outer, top);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
}

/** Low-poly bascinet; ridge points along frontAxis. */
function drawUnitHelm(ctx: CanvasRenderingContext2D, frontAxis: number): void {
  const cx = 0;
  const cy = -1;
  const back = 1.6;
  const rx = 3.75;
  const ry = 3.3;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(frontAxis);
  ctx.translate(-back, 0);

  ctx.fillStyle = DESERT.helmRim;
  ctx.beginPath();
  ctx.ellipse(0.12, 0, rx + 0.55, ry + 0.42, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = DESERT.helmLeft;
  ctx.fillRect(-rx - 1, -ry - 1, rx * 2 + 2, ry + 1);
  ctx.fillStyle = DESERT.helmRight;
  ctx.fillRect(-rx - 1, 0, rx * 2 + 2, ry + 1);
  ctx.restore();

  ctx.fillStyle = DESERT.helmRidge;
  ctx.beginPath();
  ctx.moveTo(rx * 0.96, 0);
  ctx.lineTo(rx * 0.12, -0.82);
  ctx.lineTo(-rx * 0.72, -1.12);
  ctx.lineTo(-rx * 0.92, 0);
  ctx.lineTo(-rx * 0.72, 1.12);
  ctx.lineTo(rx * 0.12, 0.82);
  ctx.closePath();
  ctx.fill();

  ctx.restore();
}

/**
 * Run cycle. `arm` (-1..1): spear arm forward / shield arm back, and the other
 * way round. `bob` (0..1): the small lift of each step. Zero = standing.
 */
type RunPose = { arm: number; bob: number };
const NO_RUN: RunPose = { arm: 0, bob: 0 };
/** World px covered by one full cycle (two steps). */
const RUN_STRIDE = 27;
/** Seconds to ease into and out of the run. */
const RUN_EASE = 0.16;
/** Baked frames in one cycle. */
const RUN_FRAMES = 16;
type RunState = { x: number; y: number; at: number; speed: number; phase: number; amt: number };
const runStates = new Map<number, RunState>();

function runPoseAt(phase: number, amt: number): RunPose {
  const a = Math.sin(phase * Math.PI * 2);
  return { arm: a * amt, bob: a * a * amt };
}

/**
 * Advance a unit's run from how far it really moved, so arms keep pace with the
 * feet and a unit that is held up in a crowd stands still. Looks only.
 */
function stepRun(s: Soldier, game: Game): RunState {
  let r = runStates.get(s.id);
  const gap = r ? game.clock - r.at : -1;
  if (!r || gap < 0 || gap > 0.5) {
    if (runStates.size > 4000) runStates.clear();
    // Own starting step per unit: a group does not march in lockstep.
    r = { x: s.x, y: s.y, at: game.clock, speed: 0, phase: (s.id * 0.618) % 1, amt: 0 };
    runStates.set(s.id, r);
    return r;
  }
  if (gap === 0) return r;
  const v = Math.min(80, Math.hypot(s.x - r.x, s.y - r.y) / gap);
  r.speed += (v - r.speed) * Math.min(1, gap / 0.08);
  const go = s.state !== "strike" && s.state !== "eject" && r.speed > 14;
  const step = gap / RUN_EASE;
  r.amt = go ? Math.min(1, r.amt + step) : Math.max(0, r.amt - step);
  if (r.amt > 0) r.phase = (r.phase + (Math.max(r.speed, 20) * gap) / RUN_STRIDE) % 1;
  r.x = s.x;
  r.y = s.y;
  r.at = game.clock;
  return r;
}

/**
 * Units are the bulk of the frame: tracing ten paths plus a clipped helm for
 * every body costs far more than blitting one bitmap. Each faction/kind pose is
 * baked once at the current zoom and then rotated into place. Only poses that
 * animate their geometry -- a spear mid-thrust, a drawn bow, an ejecting body's
 * scale pop -- still take the path-tracing route, and there are few of those.
 */
const UNIT_BAKE_HALF = 17;
// Keyed by owner rather than a composed string; this is a per-unit lookup on
// every frame, so it must not allocate.
const spearBakes = new Map<Owner, HTMLCanvasElement>();
const bowBakes = new Map<Owner, HTMLCanvasElement>();
/** Miner hauling gold: spear put away, gold held out in front. */
const carryBakes = new Map<Owner, HTMLCanvasElement>();
type UnitPoseKind = "spear" | "bow" | "carry";
/** Full-run frames, baked like the standing poses (index = step of the cycle). */
const runBakes: Record<UnitPoseKind, Map<Owner, HTMLCanvasElement[]>> = {
  spear: new Map(),
  bow: new Map(),
  carry: new Map(),
};
let bakePx = 0;

/** Bake resolution, rounded up so a blit is never upscaled past its source. */
function syncUnitBakes(px: number): void {
  const bucket = Math.min(6, Math.max(0.5, Math.ceil(px * 2) / 2));
  if (bucket === bakePx) return;
  bakePx = bucket;
  spearBakes.clear();
  bowBakes.clear();
  carryBakes.clear();
  runBakes.spear.clear();
  runBakes.bow.clear();
  runBakes.carry.clear();
}

function bakedUnit(pose: UnitPoseKind, owner: Owner, frame = -1): HTMLCanvasElement | null {
  const store = pose === "spear" ? spearBakes : pose === "carry" ? carryBakes : bowBakes;
  const hit = frame < 0 ? store.get(owner) : runBakes[pose].get(owner)?.[frame];
  if (hit) return hit;
  if (bakePx <= 0) return null;
  const side = Math.ceil(UNIT_BAKE_HALF * 2 * UNIT_DRAW_SCALE * bakePx);
  if (side < 4 || side > 1024) return null;
  const cv = document.createElement("canvas");
  cv.width = side;
  cv.height = side;
  const c = cv.getContext("2d");
  if (!c) return null;
  c.translate(side / 2, side / 2);
  const s = bakePx * UNIT_DRAW_SCALE;
  c.scale(s, s);
  const run = frame < 0 ? NO_RUN : runPoseAt(frame / RUN_FRAMES, 1);
  if (pose === "bow") bowmanBody(c, accent(owner), 0, 0, run);
  else spearmanBody(c, accent(owner), 0, pose === "carry", 0, 0, 0, 0, run);
  if (frame < 0) {
    store.set(owner, cv);
  } else {
    const frames = runBakes[pose].get(owner) ?? [];
    frames[frame] = cv;
    runBakes[pose].set(owner, frames);
  }
  return cv;
}

function blitUnit(
  ctx: CanvasRenderingContext2D,
  art: HTMLCanvasElement,
  x: number,
  y: number,
  rot: number,
): void {
  const w = UNIT_BAKE_HALF * 2 * UNIT_DRAW_SCALE;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.drawImage(art, -w / 2, -w / 2, w, w);
  ctx.restore();
}

/** Spearman body in local art units. Caller owns translate/rotate/scale. */
function spearmanBody(
  ctx: CanvasRenderingContext2D,
  trim: string,
  pull: number,
  carry = false,
  turn = 0,
  block = 0,
  yaw = 0,
  recoil = 0,
  run: RunPose = NO_RUN,
): void {
  ctx.fillStyle = DESERT.shadow;
  ctx.beginPath();
  ctx.ellipse(2, 3, 7, 4.5, 0, 0, Math.PI * 2);
  ctx.fill();

  if (carry) {
    // Both hands hold the gold: just the bobble and a little sway.
    ctx.save();
    ctx.scale(1 + 0.045 * run.bob, 1 + 0.045 * run.bob);
    ctx.translate(run.arm * 0.35, 0);
    ctx.rotate(-0.07 * run.arm);
    carrierBody(ctx, trim);
    ctx.restore();
    return;
  }
  // Block (shield preview): turn a little toward the blow, lean into it, tuck
  // the spear back, swing the shield from the left side round to the front.
  // A blow on the shield shoves him back a touch and jolts it.
  // Run: spear arm and shield arm swing opposite ways, shoulders follow them.
  yaw += 0.22 * block - 0.08 * run.arm;
  turn += 0.45 * block;
  pull += 4 * block - 2.4 * run.arm;
  const shieldAng = 1.35 * block + (recoil > 0 ? Math.sin(recoil * 22) * 0.2 * recoil : 0);
  ctx.save(); // body frame (the shadow above does not turn)
  ctx.translate(0, recoil * 4.5 - block * 0.72);
  if (run.bob > 0) ctx.scale(1 + 0.045 * run.bob, 1 + 0.045 * run.bob);
  if (yaw !== 0) ctx.rotate(yaw);
  ctx.save();
  if (turn !== 0) {
    // Swing: the spear turns around the hand that holds it.
    ctx.translate(4, 1);
    ctx.rotate(turn);
    ctx.translate(-4, -1);
  }
  ctx.strokeStyle = DESERT.spear;
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(4, 7 + pull);
  ctx.lineTo(4, -12 + pull);
  ctx.stroke();
  ctx.fillStyle = "#8a7860";
  ctx.beginPath();
  ctx.moveTo(4, -14 + pull);
  ctx.lineTo(5.1, -10.5 + pull);
  ctx.lineTo(2.9, -10.5 + pull);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  const drawShield = (): void => {
    ctx.save();
    ctx.translate(0, 1 + 2.1 * run.arm);
    ctx.rotate(shieldAng);
    ctx.translate(0, -1);
    ctx.fillStyle = trim;
    ctx.strokeStyle = DESERT.stoneDark;
    ctx.lineWidth = 0.5;
    fillUnitShield(ctx);
    ctx.restore();
  };
  // Round the front, the shield is drawn over the body.
  const shieldFront = shieldAng > 0.6;
  if (!shieldFront) drawShield();

  ctx.fillStyle = DESERT.tunic;
  ctx.beginPath();
  ctx.ellipse(0, 1, 5, 4.2, 0, 0, Math.PI * 2);
  ctx.fill();

  // Head stays on the road ahead while the shoulders turn.
  drawUnitHelm(ctx, -Math.PI / 2 + 0.08 * run.arm);
  if (shieldFront) drawShield();
  ctx.restore();
}

/** Spear tip in the body-local art frame for a pose (matches spearmanBody). */
function spearTipLocal(p: SpearPose): { x: number; y: number } {
  // Tip at (4, -14 + pull), turned about the hand (4, 1), then the body yaw.
  const lx = 0;
  const ly = -15 + p.pull;
  const ct = Math.cos(p.turn);
  const st = Math.sin(p.turn);
  const hx = 4 + lx * ct - ly * st;
  const hy = 1 + lx * st + ly * ct;
  const cy = Math.cos(p.yaw);
  const sy = Math.sin(p.yaw);
  return { x: hx * cy - hy * sy, y: hx * sy + hy * cy };
}

/**
 * Whoosh line behind the spear tip during the fast part of an attack (art
 * frame). Starts exactly at the tip and trails where it has been, widening
 * inward toward the hand, never out in front.
 */
function drawWhoosh(ctx: CanvasRenderingContext2D, s: Soldier, after = -1, moveIn?: AttackMove, lastIn?: AttackMove): void {
  const move = moveIn ?? s.attackMove ?? "stab";
  const w = whooshWindow(move);
  // `after` >= 0: seconds since the hit; the line stays a moment and fades.
  const fade = after < 0 ? 1 : Math.max(0, 1 - after / WHOOSH_LINGER);
  if (fade <= 0) return;
  const head = after < 0 ? s.strikeT : 1;
  if (head < w.start) return;
  const tail = Math.max(w.start, head - w.span);
  const N = 12;
  const pts: { x: number; y: number }[] = [];
  const hands: { x: number; y: number }[] = [];
  for (let i = 0; i <= N; i++) {
    const p = spearPose(tail + ((head - tail) * i) / N, move, moveIn ? lastIn : s.restrike ? s.lastMove : undefined);
    pts.push(spearTipLocal(p));
    const c = Math.cos(p.yaw);
    const sn = Math.sin(p.yaw);
    hands.push({ x: 4 * c - 1 * sn, y: 4 * sn + 1 * c });
  }
  const left: { x: number; y: number }[] = [];
  const right: { x: number; y: number }[] = [];
  // Wide and bright enough to read at game zoom.
  const wide = move === "swing" ? 4.6 : 3.4;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    let nx = -(b.y - a.y);
    let ny = b.x - a.x;
    const L = Math.hypot(nx, ny) || 1;
    nx /= L;
    ny /= L;
    if (nx * (hands[i].x - pts[i].x) + ny * (hands[i].y - pts[i].y) < 0) {
      nx = -nx;
      ny = -ny;
    }
    const wd = 0.15 + wide * (i / (pts.length - 1)) ** 1.6;
    left.push({ x: pts[i].x + nx * wd, y: pts[i].y + ny * wd });
    right.push({ x: pts[i].x - nx * 0.12, y: pts[i].y - ny * 0.12 });
  }
  const g = ctx.createLinearGradient(pts[0].x, pts[0].y, pts[N].x, pts[N].y);
  g.addColorStop(0, "rgba(255,248,230,0)");
  g.addColorStop(0.45, `rgba(255,248,230,${0.55 * fade})`);
  g.addColorStop(1, `rgba(255,253,245,${1 * fade})`);
  ctx.beginPath();
  ctx.moveTo(left[0].x, left[0].y);
  for (const q of left) ctx.lineTo(q.x, q.y);
  for (let i = right.length - 1; i >= 0; i--) ctx.lineTo(right[i].x, right[i].y);
  ctx.closePath();
  // thin dark edge so it reads on light sand too
  ctx.strokeStyle = `rgba(40,24,10,${0.35 * fade})`;
  ctx.lineWidth = 0.6;
  ctx.stroke();
  ctx.fillStyle = g;
  ctx.fill();
  // bright core along the tip's path
  ctx.strokeStyle = `rgba(255,255,250,${0.9 * fade})`;
  ctx.lineWidth = 0.7;
  ctx.lineCap = "round";
  ctx.beginPath();
  const from = Math.floor(N * 0.35);
  ctx.moveTo(pts[from].x, pts[from].y);
  for (let i = from + 1; i <= N; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();
}
/** Seconds the whoosh stays after the hit, fading. */
const WHOOSH_LINGER = 0.15;

/** Sparks on the shield face when a blocked blow lands (art frame). */
function drawShieldSparks(ctx: CanvasRenderingContext2D, since: number, block: number): void {
  if (since < 0 || since > 0.18) return;
  const k = since / 0.18;
  // Shield face centre, swung round with the block, plus the lean.
  const a = 1.35 * block;
  const x0 = -5.5 * Math.cos(a) - 0.2 * Math.sin(a);
  const y0 = -5.5 * Math.sin(a) + 0.2 * Math.cos(a) + 1;
  const yw = 0.22 * block;
  const x = x0 * Math.cos(yw) - y0 * Math.sin(yw);
  const y = x0 * Math.sin(yw) + y0 * Math.cos(yw) - block * 0.72;
  ctx.save();
  ctx.translate(x, y);
  ctx.lineCap = "round";
  ctx.lineWidth = 0.55;
  for (let i = 0; i < 9; i++) {
    const ang = -Math.PI / 2 + (i - 4) * 0.36 + (i % 2 ? 0.08 : -0.05);
    const r0 = 0.8 + k * 2.5;
    const r1 = 2.2 + k * 6.5;
    ctx.strokeStyle = i % 3 === 0 ? `rgba(255,214,120,${1 - k})` : `rgba(255,244,214,${1 - k})`;
    ctx.beginPath();
    ctx.moveTo(Math.cos(ang) * r0, Math.sin(ang) * r0);
    ctx.lineTo(Math.cos(ang) * r1, Math.sin(ang) * r1);
    ctx.stroke();
  }
  ctx.strokeStyle = `rgba(255,248,230,${0.8 * (1 - k)})`;
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  ctx.arc(0, 0, 1 + k * 3.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

/** Last attack each spearman finished, for the follow-through back to rest. */
const strikeEnds = new Map<number, { move: AttackMove; at: number }>();

/** Miner with a load: no spear, both hands out front holding the gold (front is -y). */
function carrierBody(ctx: CanvasRenderingContext2D, trim: string): void {
  ctx.fillStyle = trim;
  ctx.strokeStyle = DESERT.stoneDark;
  ctx.lineWidth = 0.5;
  fillUnitShield(ctx);

  ctx.fillStyle = DESERT.tunic;
  ctx.beginPath();
  ctx.ellipse(0, 1, 5, 4.2, 0, 0, Math.PI * 2);
  ctx.fill();
  // Arms reaching forward.
  ctx.beginPath();
  ctx.ellipse(-3.4, -4.6, 1.5, 2.4, 0.25, 0, Math.PI * 2);
  ctx.ellipse(3.4, -4.6, 1.5, 2.4, -0.25, 0, Math.PI * 2);
  ctx.fill();

  drawUnitHelm(ctx, -Math.PI / 2);

  // The load, held in front.
  ctx.strokeStyle = "rgba(70,48,14,0.85)";
  ctx.lineWidth = 0.6;
  const lumps: [number, number, number, number, string][] = [
    [-1.9, -7.4, 2.4, 1.8, DESERT.gold],
    [1.9, -7.6, 2.3, 1.7, DESERT.gold],
    [0, -8.9, 2.2, 1.6, DESERT.goldSoft],
    [0.2, -6.6, 1.9, 1.3, DESERT.goldSoft],
  ];
  for (const [x, y, rx, ry, fill] of lumps) {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
}

function drawSpearman(ctx: CanvasRenderingContext2D, s: Soldier, selected: boolean, game: Game): void {
  // Inside the mine: out of sight.
  if (s.mine?.phase === "dig") return;
  const carrying = !!s.mine && s.mine.carry > 0 && s.state !== "strike";
  const running = soldierRunning(s);
  const striking = s.state === "strike";
  const facing = striking || running ? (striking ? soldierAngle(s) : soldierMoveAngle(s, game)) : soldierAngle(s);
  const rot = facing + Math.PI / 2;
  const pop = s.state === "eject" ? 0.55 + s.ejectT * 0.45 : 1;
  let pose: SpearPose | null = striking ? spearPose(s.strikeT, s.attackMove, s.restrike ? s.lastMove : undefined) : null;
  if (striking) {
    strikeEnds.set(s.id, { move: s.attackMove ?? "stab", at: game.clock });
  } else {
    const end = strikeEnds.get(s.id);
    if (end) {
      const since = game.clock - end.at;
      if (since < SPEAR_RECOVER && since >= 0) pose = spearRecoverPose(end.move, since);
      else strikeEnds.delete(s.id);
    }
    if (strikeEnds.size > 4000) strikeEnds.clear();
  }
  const pull = pose?.pull ?? 0;
  const turn = pose?.turn ?? 0;
  const yaw = pose?.yaw ?? 0;
  const blockSince = game.clock - (s.blockAt ?? -9);
  const block = blockPose(blockSince);
  // The blocked blow lands BLOCK_LEAD after the shield starts up.
  const hitSince = blockSince - BLOCK_LEAD;
  const recoil = hitSince >= 0 && hitSince < 0.22 ? 1 - hitSince / 0.22 : 0;

  const gait = stepRun(s, game);
  const plain = pull === 0 && turn === 0 && yaw === 0 && block === 0 && pop === 1 && (gait.amt === 0 || gait.amt === 1);
  const frame = gait.amt === 1 ? Math.floor(gait.phase * RUN_FRAMES) % RUN_FRAMES : -1;
  const baked = plain ? bakedUnit(carrying ? "carry" : "spear", s.owner, frame) : null;
  if (baked) {
    blitUnit(ctx, baked, s.x, s.y, rot);
  } else {
    const sc = pop * UNIT_DRAW_SCALE;
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(rot);
    ctx.scale(sc, sc);
    spearmanBody(ctx, accent(s.owner), pull, carrying, turn, block, yaw, recoil, runPoseAt(gait.phase, gait.amt));
    if (striking) {
      // Straight into another attack: the last one's whoosh keeps fading out.
      if (s.restrike && s.lastMove) drawWhoosh(ctx, s, s.strikeT * SPEAR_STRIKE, s.lastMove);
      drawWhoosh(ctx, s);
    } else if (strikeEnds.has(s.id)) drawWhoosh(ctx, s, game.clock - strikeEnds.get(s.id)!.at);
    if (block > 0) drawShieldSparks(ctx, hitSince, block);
    ctx.restore();
  }
  if (selected) drawSelectionMark(ctx, s.x, s.y + FEET_MARK_Y * pop, pop);
}

function bowDrawPhase(s: Soldier): number {
  if (s.state !== "defend" || s.aimId == null) return 0;
  const windup = 0.5;
  const t = (s.shootAcc - (DEFENSE_FIRE - windup)) / windup;
  return Math.max(0, Math.min(1, t));
}

/** Bowman body in local art units. Caller owns translate/rotate/scale. */
function bowmanBody(ctx: CanvasRenderingContext2D, trim: string, pull: number, block = 0, run: RunPose = NO_RUN): void {
  const bowFront = 15;
  const nockX = 5 - pull * 7;

  ctx.fillStyle = DESERT.shadow;
  ctx.beginPath();
  ctx.ellipse(2, 3, 7, 4.5, 0, 0, Math.PI * 2);
  ctx.fill();

  // Run: bow arm one way, shield the other (front is +x here).
  const bowX = 1.7 * run.arm;
  ctx.save();
  if (run.bob > 0) ctx.scale(1 + 0.045 * run.bob, 1 + 0.045 * run.bob);
  if (run.arm !== 0) ctx.rotate(-0.08 * run.arm);

  ctx.strokeStyle = DESERT.spear;
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(4 + bowX, -5);
  ctx.quadraticCurveTo(bowFront + bowX, 0, 4 + bowX, 5);
  ctx.stroke();

  ctx.fillStyle = trim;
  ctx.strokeStyle = DESERT.stoneDark;
  ctx.lineWidth = 0.5;
  ctx.save();
  ctx.translate(-1.5 * run.arm, 0);
  fillUnitShield(ctx, block, 2.7);
  ctx.restore();

  ctx.fillStyle = DESERT.tunic;
  ctx.beginPath();
  ctx.ellipse(0, 1, 5, 4.2, 0, 0, Math.PI * 2);
  ctx.fill();

  drawUnitHelm(ctx, 0.08 * run.arm);

  ctx.strokeStyle = DESERT.goldSoft;
  ctx.lineWidth = pull > 0.05 ? 1.1 : 0.9;
  ctx.beginPath();
  ctx.moveTo(nockX + bowX, 0);
  ctx.lineTo(bowFront - 0.5 + bowX, 0);
  ctx.stroke();

  if (pull > 0.05) {
    ctx.strokeStyle = DESERT.spear;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(nockX, 0);
    ctx.lineTo(bowFront - 1, 0);
    ctx.stroke();
    ctx.fillStyle = "#8a7860";
    ctx.beginPath();
    ctx.moveTo(bowFront - 1, 0);
    ctx.lineTo(bowFront - 4.5, -1.6);
    ctx.lineTo(bowFront - 4.5, 1.6);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function drawBowman(ctx: CanvasRenderingContext2D, s: Soldier, selected: boolean, game: Game): void {
  const facing = Math.abs(s.faceX) + Math.abs(s.faceY) > 0.01;
  const angle = facing
    ? Math.atan2(s.faceY, s.faceX)
    : soldierRunning(s)
      ? soldierMoveAngle(s, game)
      : soldierAngle(s);
  const pop = s.state === "eject" ? 0.55 + s.ejectT * 0.45 : 1;
  const pull = bowDrawPhase(s);
  const block = blockPose(game.clock - (s.blockAt ?? -9));

  const gait = stepRun(s, game);
  const frame = gait.amt === 1 ? Math.floor(gait.phase * RUN_FRAMES) % RUN_FRAMES : -1;
  const plain = pull === 0 && block === 0 && pop === 1 && (gait.amt === 0 || gait.amt === 1);
  const baked = plain ? bakedUnit("bow", s.owner, frame) : null;
  if (baked) {
    blitUnit(ctx, baked, s.x, s.y, angle);
  } else {
    const sc = pop * UNIT_DRAW_SCALE;
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(angle);
    ctx.scale(sc, sc);
    bowmanBody(ctx, accent(s.owner), pull, block, runPoseAt(gait.phase, gait.amt));
    ctx.restore();
  }
  if (selected) drawSelectionMark(ctx, s.x, s.y + FEET_MARK_Y * pop, pop);
}

/** Seconds a hit unit is shoved back for, and how far (world px at the peak). */
const KNOCK_SECS = 0.24;
const KNOCK_PX = 7 * UNIT_DRAW_SCALE;
/** White hit flash length (seconds). */
const FLASH_SECS = 0.16;

/**
 * Any unit (either side) that takes a hit: shoved back away from the hitter
 * (fast out, eases back) and flashes white. Looks only; the engine keeps the
 * real position.
 */
function drawUnitWithFx(ctx: CanvasRenderingContext2D, s: Soldier, game: Game): void {
  const since = game.clock - (s.hitAt ?? -9);
  const draw = (): void => {
    if (s.kind === "gunner") drawBowmanUnit(ctx, s, soldierPicked(game, s), game);
    else drawSpearman(ctx, s, soldierPicked(game, s), game);
  };
  if (!(since >= 0 && since < KNOCK_SECS)) {
    draw();
    return;
  }
  const k = since / KNOCK_SECS;
  // Out in the first ~15%, then slides back.
  const shove = k < 0.15 ? 1 - (1 - k / 0.15) ** 2 : (1 - (k - 0.15) / 0.85) ** 2;
  const ox = (s.hitDx ?? 0) * KNOCK_PX * shove;
  const oy = (s.hitDy ?? 0) * KNOCK_PX * shove;
  ctx.save();
  ctx.translate(ox, oy);
  draw();
  ctx.restore();
  if (since < FLASH_SECS) {
    const a = 1 - since / FLASH_SECS;
    ctx.save();
    ctx.globalAlpha = 0.85 * a;
    ctx.fillStyle = "#fff6e0";
    ctx.beginPath();
    ctx.ellipse(s.x + ox, s.y + oy, 7.5 * UNIT_DRAW_SCALE, 6.8 * UNIT_DRAW_SCALE, 0, 0, Math.PI * 2);
    ctx.fill();
    // a red tick of the wound, toward the side it came from
    ctx.globalAlpha = 0.9 * a;
    ctx.fillStyle = "#b3151a";
    ctx.beginPath();
    ctx.arc(s.x + ox - (s.hitDx ?? 0) * 3, s.y + oy - (s.hitDy ?? 0) * 3, 1.6 * UNIT_DRAW_SCALE, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

function drawBowmanUnit(ctx: CanvasRenderingContext2D, s: Soldier, selected: boolean, game: Game): void {
  drawBowman(ctx, s, selected, game);
}

function soldierPicked(game: Game, s: Soldier): boolean {
  return game.picked.has(s.id) && game.matchesFilter(s);
}

/**
 * Dev overlays. Bow range matches the engine: a base bowman engages foes within
 * perimeter × GUNNER_SIGHT_MUL of its base center; a wall bowman measures from
 * itself. The outer ring is perimeter × DEFENSE_OUTER_MUL (alarm release line).
 */
function drawDevOverlays(ctx: CanvasRenderingContext2D, game: Game): void {
  if (!game.showBowRange && !game.showOuterRing) return;
  ctx.save();
  ctx.lineWidth = 1.2;
  if (game.showOuterRing) {
    ctx.setLineDash([2, 6]);
    for (const t of game.territories) {
      if (t.owner === "neutral") continue;
      ctx.strokeStyle = accent(t.owner);
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      ctx.arc(t.center.x, t.center.y, perimeterRadius(t) * DEFENSE_OUTER_MUL, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  if (game.showBowRange) {
    ctx.setLineDash([8, 5]);
    const baseDone = new Set<number>();
    for (const s of game.soldiers) {
      if (s.kind !== "gunner" || s.state === "eject" || s.state === "march") continue;
      const home = game.territories[s.homeId];
      if (s.wallId == null) {
        if (!home || baseDone.has(home.id)) continue;
        baseDone.add(home.id);
      }
      const r = home ? perimeterRadius(home) * GUNNER_SIGHT_MUL : WALL_SENSE * GUNNER_SIGHT_MUL;
      const c = s.wallId == null && home ? home.center : s;
      ctx.strokeStyle = accent(s.owner);
      ctx.fillStyle = accent(s.owner);
      ctx.globalAlpha = 0.07;
      ctx.beginPath();
      ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 0.6;
      ctx.stroke();
    }
  }
  ctx.restore();
}

/**
 * Frontier Claude exploring, made visible (Paths or AI fog on): each scout's
 * line to the frontier spot it is heading for, and the spots marked dangerous.
 */
function drawFrontierDebug(ctx: CanvasRenderingContext2D, game: Game): void {
  if (game.frontierDebug.size === 0) return;
  if (!game.showPathfinding && !aiFogShown()) return;
  ctx.save();
  ctx.lineCap = "round";
  for (const dbg of game.frontierDebug.values()) {
    const color = accent(dbg.owner);
    for (const d of dbg.danger) {
      ctx.fillStyle = "rgba(200, 40, 30, 0.12)";
      ctx.strokeStyle = "rgba(220, 60, 40, 0.55)";
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    for (const sc of dbg.scouts) {
      ctx.globalAlpha = 0.7;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(sc.from.x, sc.from.y);
      ctx.lineTo(sc.to.x, sc.to.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 0.9;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(sc.to.x, sc.to.y, 7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(sc.to.x, sc.to.y, 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawPathfinding(ctx: CanvasRenderingContext2D, game: Game): void {
  const lines = game.pathfindingLines();
  if (lines.length === 0) return;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.setLineDash([5, 4]);
  for (const line of lines) {
    const { points } = line;
    ctx.strokeStyle = accent(line.owner);
    ctx.fillStyle = accent(line.owner);
    ctx.globalAlpha = 0.72;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
    ctx.stroke();
    ctx.setLineDash([]);
    for (let i = 3; i < points.length; i += 4) {
      const a = points[i - 1];
      const b = points[i];
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(angle);
      ctx.beginPath();
      ctx.moveTo(3.5, 0);
      ctx.lineTo(-2.5, -2.2);
      ctx.lineTo(-2.5, 2.2);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    ctx.setLineDash([5, 4]);
  }
  ctx.restore();
}

function drawEditorGrid(ctx: CanvasRenderingContext2D): void {
  const step = 120;
  ctx.save();
  ctx.strokeStyle = "rgba(197,161,90,0.16)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = step; x < WORLD_W; x += step) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, WORLD_H);
  }
  for (let y = step; y < WORLD_H; y += step) {
    ctx.moveTo(0, y);
    ctx.lineTo(WORLD_W, y);
  }
  ctx.stroke();
  ctx.strokeStyle = DESERT.gold;
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = 2;
  ctx.strokeRect(0, 0, WORLD_W, WORLD_H);
  ctx.restore();
}

function drawEditorTag(ctx: CanvasRenderingContext2D, t: Territory): void {
  const label = t.owner === "player" ? "YOU" : t.owner === "neutral" ? "FREE" : t.owner.toUpperCase();
  const y = t.center.y - t.radius * BASE_ART_FACTOR * 0.5;
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.shadowColor = "rgba(0,0,0,0.8)";
  ctx.shadowBlur = 4;
  ctx.fillStyle = accent(t.owner);
  ctx.font = '700 13px Cinzel, "Palatino Linotype", Palatino, serif';
  ctx.fillText(label, t.center.x, y);
  ctx.fillStyle = DESERT.text;
  ctx.font = '700 12px Cinzel, "Palatino Linotype", Palatino, serif';
  ctx.fillText(`${Math.round(t.troops)}`, t.center.x, y - 14);
  ctx.restore();
}

/** Level editor view: same bases as a match, plus placement grid and owner tags. */
export function renderEditor(
  ctx: CanvasRenderingContext2D,
  territories: Territory[],
  cam: Camera,
  selectedId: number,
): void {
  const { width, height } = cam;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = DESERT.groundDark;
  ctx.fillRect(0, 0, width, height);

  ctx.save();
  ctx.translate(cam.ox, cam.oy);
  ctx.scale(cam.scale, cam.scale);

  drawDesertGround(ctx);
  drawEditorGrid(ctx);
  for (const t of territories) drawBase(ctx, t, t.id === selectedId);
  for (const t of territories) drawEditorTag(ctx, t);

  ctx.restore();
}

export function render(ctx: CanvasRenderingContext2D, game: Game, cam: Camera): void {
  const cw = ctx.canvas.clientWidth;
  const ch = ctx.canvas.clientHeight;
  if (cw > 0 && ch > 0 && (Math.abs(cam.width - cw) > 0.5 || Math.abs(cam.height - ch) > 0.5)) {
    cam.width = cw;
    cam.height = ch;
    clampCamera(cam);
  }
  const { width, height } = cam;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = DESERT.ground;
  ctx.fillRect(0, 0, width, height);

  // Device pixels per world unit, so baked units match on-screen size.
  syncUnitBakes(cam.scale * (ctx.canvas.width / Math.max(1, width)));

  ctx.save();
  ctx.translate(cam.ox, cam.oy);
  ctx.scale(cam.scale, cam.scale);

  drawDesertGround(ctx);
  drawDepots(ctx, game);
  drawRoutes(ctx, game, cam);
  drawDrops(ctx, game);

  for (const t of game.territories) {
    drawBase(ctx, t, game.baseHighlighted(t.id));
  }

  drawPathfinding(ctx, game);
  drawFrontierDebug(ctx, game);
  drawDevOverlays(ctx, game);

  for (const s of game.soldiers) {
    if (s.state !== "march" && s.state !== "strike") drawUnitWithFx(ctx, s, game);
  }
  for (const s of game.soldiers) {
    if (s.state === "march" || s.state === "strike") drawUnitWithFx(ctx, s, game);
  }

  for (const shot of game.shots) drawShot(ctx, shot);
  for (const p of game.pops) drawPop(ctx, p);
  drawHoveredWall(ctx, game);
  drawStroke(ctx, game);

  ctx.restore();
  const aiFog = aiFogShown();
  drawFog(
    ctx,
    game.fog,
    "player",
    cam,
    aiFog ? (x, y) => game.fog.explored(aiFog, x, y) : undefined,
  );
  if (aiFog) drawAiFog(ctx, game.fog, aiFog, cam);
}

function depotFogSamples(d: Depot): Point[] {
  const door = doorPoint(d);
  const pts: Point[] = [door, { x: d.x, y: d.y }];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const r = MINE_ROCK_R * 0.72;
    pts.push({ x: d.x + Math.cos(a) * r, y: d.y + Math.sin(a) * r });
  }
  return pts;
}

/** Gold mines emerge through the fog like bases: draw under the soft frontier, not on a snap. */
function drawDepots(ctx: CanvasRenderingContext2D, game: Game): void {
  const side = game.commandFaction() ?? "player";
  const size = MINE_WORLD_SIZE;
  const fogOn = playerFogShown();
  const fog = game.fog;
  const edge = fogOn ? fog.edgeAlpha(side) : null;
  for (const d of game.depots) {
    let emerge = 1;
    if (fogOn && edge) {
      const samples = depotFogSamples(d);
      const black = fogStrengthPeak(edge, fog.cols, fog.rows, samples);
      if (black > 0.992) continue;
      emerge = 1 - black;
    }
    const art = bakedMine(d);
    if (!art) continue;
    ctx.save();
    if (fogOn && emerge < 0.98) {
      const dim = 0.2 + emerge * 0.8;
      ctx.globalAlpha = Math.min(1, 0.28 + emerge * 0.9);
      ctx.filter = `brightness(${dim})`;
    }
    ctx.drawImage(art, d.x - size / 2, d.y - size / 2, size, size);
    ctx.restore();
    if (game.depotUi?.depotId === d.id) {
      ctx.save();
      ctx.strokeStyle = DESERT.goldSoft;
      ctx.lineWidth = 1.8;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.arc(d.x, d.y, size * 0.34, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }
}

/** Your gold routes; the one being edited shows draggable points. */
function drawRoutes(ctx: CanvasRenderingContext2D, game: Game, cam: Camera): void {
  const side = game.commandFaction() ?? "player";
  for (const r of game.routes) {
    if (r.owner !== side || r.path.length < 2) continue;
    const editing = game.editRouteId === r.id;
    ctx.save();
    ctx.strokeStyle = editing ? DESERT.goldSoft : DESERT.gold;
    ctx.globalAlpha = r.closing ? 0.25 : editing ? 0.95 : 0.6;
    ctx.lineWidth = editing ? 2.4 : 1.8;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    // One line; miners keep to one side of it going out and the other coming back.
    ctx.setLineDash([7, 6]);
    ctx.lineDashOffset = -((performance.now() / 1000) * 10) % 13;
    ctx.beginPath();
    ctx.moveTo(r.path[0].x, r.path[0].y);
    for (let i = 1; i < r.path.length; i++) ctx.lineTo(r.path[i].x, r.path[i].y);
    ctx.stroke();
    ctx.restore();
    if (!editing) continue;
    const hr = 6 / Math.max(0.01, cam.scale);
    ctx.save();
    for (let i = 1; i < r.path.length - 1; i++) {
      const p = r.path[i];
      ctx.fillStyle = DESERT.goldSoft;
      ctx.strokeStyle = "#3a2a18";
      ctx.lineWidth = 1.5 / Math.max(0.01, cam.scale);
      ctx.beginPath();
      ctx.arc(p.x, p.y, hr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
}

function nugget(ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, light: boolean): void {
  ctx.fillStyle = light ? DESERT.goldSoft : DESERT.gold;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fill();
}

/** Gold dropped in a fight, waiting for a miner. */
function drawDrops(ctx: CanvasRenderingContext2D, game: Game): void {
  for (const d of game.drops) {
    ctx.save();
    ctx.strokeStyle = "rgba(60,40,12,0.8)";
    ctx.lineWidth = 0.8;
    nugget(ctx, d.x - 2.2, d.y + 0.6, 2.4, 1.7, false);
    nugget(ctx, d.x + 1.8, d.y + 1.1, 2.1, 1.5, true);
    nugget(ctx, d.x, d.y - 1.4, 2.0, 1.4, false);
    ctx.restore();
  }
}

function drawShot(ctx: CanvasRenderingContext2D, shot: Shot): void {
  const ang = Math.atan2(shot.vy, shot.vx);
  ctx.save();
  ctx.translate(shot.x, shot.y);
  ctx.rotate(ang);
  ctx.strokeStyle = DESERT.spear;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(-7, 0);
  ctx.lineTo(5, 0);
  ctx.stroke();
  ctx.fillStyle = accent(shot.owner);
  ctx.beginPath();
  ctx.moveTo(6, 0);
  ctx.lineTo(2.5, -1.8);
  ctx.lineTo(2.5, 1.8);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = DESERT.goldSoft;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(-7, 0);
  ctx.lineTo(-5, -2);
  ctx.moveTo(-7, 0);
  ctx.lineTo(-5, 2);
  ctx.stroke();
  ctx.restore();
}

/** Traces the samples as quadratics through segment midpoints, so curves read round. */
function traceSmooth(ctx: CanvasRenderingContext2D, pts: Point[]): void {
  ctx.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 2) {
    ctx.lineTo(pts[1].x, pts[1].y);
    return;
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = (pts[i].y + pts[i + 1].y) / 2;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  const tail = pts[pts.length - 1];
  const prev = pts[pts.length - 2];
  ctx.quadraticCurveTo(prev.x, prev.y, tail.x, tail.y);
}

function drawHoveredWall(ctx: CanvasRenderingContext2D, game: Game): void {
  const id = game.hoverWallId;
  if (id == null) return;
  const wall = game.walls.find((w) => w.id === id && w.owner === "player");
  if (!wall || wall.path.length < 2) return;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  traceSmooth(ctx, wall.path);
  ctx.strokeStyle = "rgba(36, 110, 209, 0.35)";
  ctx.lineWidth = 10;
  ctx.stroke();
  ctx.strokeStyle = COLORS.player;
  ctx.lineWidth = 3.5;
  ctx.stroke();
  ctx.restore();
}

function drawStroke(ctx: CanvasRenderingContext2D, game: Game): void {
  if (game.stroke.length < 2) return;
  const fade = 1 - game.strokeFade;
  const wallLine = game.wallMode || game.strokeWall;
  if (!wallLine) {
    const a = game.stroke[0];
    const b = game.stroke[game.stroke.length - 1];
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const w = Math.abs(b.x - a.x);
    const h = Math.abs(b.y - a.y);
    ctx.globalAlpha = 0.14 * fade;
    ctx.fillStyle = COLORS.player;
    ctx.fillRect(x, y, w, h);
    ctx.globalAlpha = 0.9 * fade;
    ctx.strokeStyle = COLORS.player;
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    return;
  }
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  traceSmooth(ctx, game.stroke);
  ctx.globalAlpha = 0.88 * fade;
  ctx.strokeStyle = DESERT.goldSoft;
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function drawPop(ctx: CanvasRenderingContext2D, p: Pop): void {
  const u = p.t;
  ctx.globalAlpha = 1 - u;
  ctx.fillStyle = DESERT.goldSoft;
  ctx.beginPath();
  ctx.arc(p.x, p.y, 2.5 + u * 12, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
}
