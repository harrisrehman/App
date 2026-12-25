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
  spearPull,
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
import type { Depot, Owner, Point, Pop, Shot, Soldier, Territory } from "./types";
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

function fillUnitShield(ctx: CanvasRenderingContext2D): void {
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
let bakePx = 0;

/** Bake resolution, rounded up so a blit is never upscaled past its source. */
function syncUnitBakes(px: number): void {
  const bucket = Math.min(6, Math.max(0.5, Math.ceil(px * 2) / 2));
  if (bucket === bakePx) return;
  bakePx = bucket;
  spearBakes.clear();
  bowBakes.clear();
  carryBakes.clear();
}

function bakedUnit(pose: "spear" | "bow" | "carry", owner: Owner): HTMLCanvasElement | null {
  const store = pose === "spear" ? spearBakes : pose === "carry" ? carryBakes : bowBakes;
  const hit = store.get(owner);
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
  if (pose === "spear") spearmanBody(c, accent(owner), 0);
  else if (pose === "carry") spearmanBody(c, accent(owner), 0, true);
  else bowmanBody(c, accent(owner), 0);
  store.set(owner, cv);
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
function spearmanBody(ctx: CanvasRenderingContext2D, trim: string, pull: number, carry = false): void {
  ctx.fillStyle = DESERT.shadow;
  ctx.beginPath();
  ctx.ellipse(2, 3, 7, 4.5, 0, 0, Math.PI * 2);
  ctx.fill();

  if (carry) {
    carrierBody(ctx, trim);
    return;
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

  ctx.fillStyle = trim;
  ctx.strokeStyle = DESERT.stoneDark;
  ctx.lineWidth = 0.5;
  fillUnitShield(ctx);

  ctx.fillStyle = DESERT.tunic;
  ctx.beginPath();
  ctx.ellipse(0, 1, 5, 4.2, 0, 0, Math.PI * 2);
  ctx.fill();

  drawUnitHelm(ctx, -Math.PI / 2);
}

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
  const pull = striking ? spearPull(s.strikeT) : 0;

  const baked = pull === 0 && pop === 1 ? bakedUnit(carrying ? "carry" : "spear", s.owner) : null;
  if (baked) {
    blitUnit(ctx, baked, s.x, s.y, rot);
  } else {
    const sc = pop * UNIT_DRAW_SCALE;
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(rot);
    ctx.scale(sc, sc);
    spearmanBody(ctx, accent(s.owner), pull, carrying);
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
function bowmanBody(ctx: CanvasRenderingContext2D, trim: string, pull: number): void {
  const bowFront = 15;
  const nockX = 5 - pull * 7;

  ctx.fillStyle = DESERT.shadow;
  ctx.beginPath();
  ctx.ellipse(2, 3, 7, 4.5, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = DESERT.spear;
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(4, -5);
  ctx.quadraticCurveTo(bowFront, 0, 4, 5);
  ctx.stroke();

  ctx.fillStyle = trim;
  ctx.strokeStyle = DESERT.stoneDark;
  ctx.lineWidth = 0.5;
  fillUnitShield(ctx);

  ctx.fillStyle = DESERT.tunic;
  ctx.beginPath();
  ctx.ellipse(0, 1, 5, 4.2, 0, 0, Math.PI * 2);
  ctx.fill();

  drawUnitHelm(ctx, 0);

  ctx.strokeStyle = DESERT.goldSoft;
  ctx.lineWidth = pull > 0.05 ? 1.1 : 0.9;
  ctx.beginPath();
  ctx.moveTo(nockX, 0);
  ctx.lineTo(bowFront - 0.5, 0);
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

  const baked = pull === 0 && pop === 1 ? bakedUnit("bow", s.owner) : null;
  if (baked) {
    blitUnit(ctx, baked, s.x, s.y, angle);
  } else {
    const sc = pop * UNIT_DRAW_SCALE;
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(angle);
    ctx.scale(sc, sc);
    bowmanBody(ctx, accent(s.owner), pull);
    ctx.restore();
  }
  if (selected) drawSelectionMark(ctx, s.x, s.y + FEET_MARK_Y * pop, pop);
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
    if (s.state !== "march" && s.state !== "strike") {
      if (s.kind === "gunner") drawBowmanUnit(ctx, s, soldierPicked(game, s), game);
      else drawSpearman(ctx, s, soldierPicked(game, s), game);
    }
  }
  for (const s of game.soldiers) {
    if (s.state === "march" || s.state === "strike") {
      if (s.kind === "gunner") drawBowmanUnit(ctx, s, soldierPicked(game, s), game);
      else drawSpearman(ctx, s, soldierPicked(game, s), game);
    }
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
