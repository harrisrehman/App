import { clampCamera, fitCamera, panCamera, pinchCamera, toWorld, type Camera } from "./camera";
import {
  baseIndexAt,
  clampToWorld,
  crowded,
  defaultTroops,
  layoutBots,
  layoutJson,
  saveLayout,
  territoriesFromLayout,
  type LevelBase,
  type LevelLayout,
} from "./levelData";
import { renderEditor } from "./render";
import type { Owner, Point, Territory } from "./types";

export type EditorOpts = {
  board: HTMLCanvasElement;
  draw: CanvasRenderingContext2D;
  layout: LevelLayout;
  onExit: () => void;
  onToast: (text: string) => void;
};

export type EditorHandle = { stop: () => void };

type Spot = { x: number; y: number };

type Drag =
  | { kind: "none" }
  | { kind: "base"; index: number; dx: number; dy: number; moved: boolean }
  | { kind: "pan"; x: number; y: number; startX: number; startY: number; at: number }
  | { kind: "pinch"; x: number; y: number; dist: number };

const PAINT: { owner: Owner; label: string }[] = [
  { owner: "player", label: "You" },
  { owner: "ai1", label: "AI 1" },
  { owner: "ai2", label: "AI 2" },
  { owner: "ai3", label: "AI 3" },
  { owner: "ai4", label: "AI 4" },
  { owner: "neutral", label: "Free" },
];

function ownerLabel(owner: Owner): string {
  return PAINT.find((p) => p.owner === owner)?.label ?? owner;
}

function button(label: string, action: string): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = label;
  btn.dataset.editor = action;
  return btn;
}

export function startEditor(opts: EditorOpts): EditorHandle {
  const { board, draw, layout, onExit, onToast } = opts;
  const bases: LevelBase[] = layout.bases.map((b) => ({ ...b }));
  const pointers = new Map<number, Spot>();
  const cam: Camera = fitCamera(1, 1);

  let territories: Territory[] = territoriesFromLayout(bases);
  let selected = -1;
  let paint: Owner = "player";
  let drag: Drag = { kind: "none" };
  let alive = true;
  let dirty = false;
  let snapFullMap = true;

  const hud = document.createElement("div");
  hud.id = "editor";
  const title = document.createElement("span");
  title.className = "editor-title";
  const count = document.createElement("span");
  count.className = "editor-count";
  const saveBtn = button("Save", "save");
  const exitBtn = button("Exit", "exit");
  const top = document.createElement("div");
  top.className = "editor-bar editor-top";
  top.append(title, count, saveBtn, exitBtn);

  const palette = document.createElement("div");
  palette.className = "editor-bar editor-paint";
  for (const entry of PAINT) {
    const btn = button(entry.label, "owner");
    btn.dataset.owner = entry.owner;
    palette.appendChild(btn);
  }

  const selLabel = document.createElement("span");
  selLabel.className = "editor-sel-label";
  const troopsVal = document.createElement("span");
  troopsVal.className = "editor-troops";
  const minus = button("−", "troops");
  minus.dataset.delta = "-1";
  const plus = button("+", "troops");
  plus.dataset.delta = "1";
  const delBtn = button("Delete", "delete");
  const clearBtn = button("Clear", "clear");
  const bottom = document.createElement("div");
  bottom.className = "editor-bar editor-sel";
  bottom.append(selLabel, minus, troopsVal, plus, delBtn, clearBtn);

  hud.append(top, palette, bottom);
  document.body.appendChild(hud);

  function rebuild(): void {
    territories = territoriesFromLayout(bases);
    syncHud();
  }

  function syncHud(): void {
    const bots = layoutBots({ ...layout, bases });
    title.textContent = `Level ${layout.id}${dirty ? " •" : ""}`;
    count.textContent = `${bases.length} bases · ${bots} bot${bots === 1 ? "" : "s"}`;
    const base = selected >= 0 ? bases[selected] : undefined;
    selLabel.textContent = base ? `${ownerLabel(base.owner)} base` : "Tap ground to add";
    troopsVal.textContent = base ? String(base.troops) : "—";
    minus.disabled = !base;
    plus.disabled = !base;
    delBtn.disabled = !base;
    clearBtn.disabled = bases.length === 0;
    for (const btn of palette.querySelectorAll<HTMLButtonElement>("[data-owner]")) {
      btn.classList.toggle("on", btn.dataset.owner === paint);
    }
  }

  function markDirty(): void {
    dirty = true;
    syncHud();
  }

  function addBase(world: Point): void {
    const spot = clampToWorld(world);
    if (crowded(bases, spot, -1)) {
      onToast("Too close to another base.");
      return;
    }
    bases.push({
      x: Math.round(spot.x),
      y: Math.round(spot.y),
      owner: paint,
      troops: defaultTroops(paint),
    });
    selected = bases.length - 1;
    markDirty();
    rebuild();
  }

  function setOwner(owner: Owner): void {
    paint = owner;
    if (selected >= 0) {
      const base = bases[selected];
      base.owner = owner;
      base.troops = defaultTroops(owner);
      markDirty();
      rebuild();
      return;
    }
    syncHud();
  }

  function nudgeTroops(delta: number): void {
    if (selected < 0) return;
    const base = bases[selected];
    base.troops = Math.max(0, Math.min(99, base.troops + delta));
    markDirty();
    rebuild();
  }

  function removeSelected(): void {
    if (selected < 0) return;
    bases.splice(selected, 1);
    selected = -1;
    markDirty();
    rebuild();
  }

  function clearAll(): void {
    bases.length = 0;
    selected = -1;
    markDirty();
    rebuild();
  }

  async function save(): Promise<void> {
    const next: LevelLayout = { ...layout, bases: bases.map((b) => ({ ...b })) };
    const json = layoutJson(next);
    const res = await saveLayout(next);
    dirty = false;
    syncHud();
    try {
      await navigator.clipboard.writeText(json);
    } catch {
      /* clipboard blocked, console copy still available */
    }
    console.log(`[level ${next.id}]\n${json}`);
    onToast(res.where === "file" ? `Saved ${res.file}` : "Saved on device — JSON copied");
  }

  function localPoint(e: PointerEvent): Spot {
    const rect = board.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function pinchNow(): Drag {
    const [a, b] = [...pointers.values()];
    return {
      kind: "pinch",
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      dist: Math.hypot(a.x - b.x, a.y - b.y),
    };
  }

  function onDown(e: PointerEvent): void {
    e.preventDefault();
    board.setPointerCapture(e.pointerId);
    const spot = localPoint(e);
    pointers.set(e.pointerId, spot);
    if (pointers.size >= 2) {
      drag = pinchNow();
      return;
    }
    const world = toWorld(cam, spot.x, spot.y);
    const hit = baseIndexAt(bases, world);
    if (hit >= 0) {
      selected = hit;
      drag = {
        kind: "base",
        index: hit,
        dx: world.x - bases[hit].x,
        dy: world.y - bases[hit].y,
        moved: false,
      };
      syncHud();
      return;
    }
    drag = { kind: "pan", x: spot.x, y: spot.y, startX: spot.x, startY: spot.y, at: performance.now() };
  }

  function onMove(e: PointerEvent): void {
    if (!pointers.has(e.pointerId)) return;
    const spot = localPoint(e);
    pointers.set(e.pointerId, spot);
    if (pointers.size >= 2) {
      const next = pinchNow();
      if (drag.kind === "pinch" && next.kind === "pinch") pinchCamera(cam, drag, next);
      drag = next;
      return;
    }
    if (drag.kind === "base") {
      const world = toWorld(cam, spot.x, spot.y);
      const want = clampToWorld({ x: world.x - drag.dx, y: world.y - drag.dy });
      const base = bases[drag.index];
      base.x = Math.round(want.x);
      base.y = Math.round(want.y);
      drag.moved = true;
      rebuild();
      return;
    }
    if (drag.kind === "pan") {
      panCamera(cam, spot.x - drag.x, spot.y - drag.y);
      drag.x = spot.x;
      drag.y = spot.y;
    }
  }

  function onUp(e: PointerEvent): void {
    const spot = pointers.get(e.pointerId) ?? localPoint(e);
    pointers.delete(e.pointerId);
    if (drag.kind === "pan") {
      const shift = Math.hypot(spot.x - drag.startX, spot.y - drag.startY);
      if (shift < 10 && performance.now() - drag.at < 500) addBase(toWorld(cam, spot.x, spot.y));
    }
    if (drag.kind === "base" && drag.moved) {
      const base = bases[drag.index];
      if (crowded(bases, base, drag.index)) onToast("Bases overlap here.");
      markDirty();
    }
    drag = pointers.size >= 2 ? pinchNow() : { kind: "none" };
  }

  function onWheel(e: WheelEvent): void {
    e.preventDefault();
    const rect = board.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const world = toWorld(cam, x, y);
    cam.scale *= Math.exp(-e.deltaY * 0.0016);
    cam.ox = x - world.x * cam.scale;
    cam.oy = y - world.y * cam.scale;
    clampCamera(cam);
  }

  function onHudClick(e: Event): void {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>("[data-editor]");
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const action = btn.dataset.editor;
    if (action === "owner" && btn.dataset.owner) {
      setOwner(btn.dataset.owner as Owner);
      return;
    }
    if (action === "troops") {
      nudgeTroops(Number(btn.dataset.delta || 0));
      return;
    }
    if (action === "delete") {
      removeSelected();
      return;
    }
    if (action === "clear") {
      clearAll();
      return;
    }
    if (action === "save") {
      void save();
      return;
    }
    if (action === "exit") {
      stop();
      onExit();
    }
  }

  function resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth;
    const h = window.innerHeight;
    board.width = Math.floor(w * dpr);
    board.height = Math.floor(h * dpr);
    board.style.width = `${w}px`;
    board.style.height = `${h}px`;
    draw.setTransform(dpr, 0, 0, dpr, 0, 0);
    const next = fitCamera(w, h);
    cam.width = next.width;
    cam.height = next.height;
    if (snapFullMap) {
      cam.scale = next.scale;
      cam.ox = next.ox;
      cam.oy = next.oy;
      snapFullMap = false;
    }
    clampCamera(cam);
  }

  function loop(): void {
    if (!alive) return;
    renderEditor(draw, territories, cam, selected);
    requestAnimationFrame(loop);
  }

  function stop(): void {
    if (!alive) return;
    alive = false;
    board.removeEventListener("pointerdown", onDown);
    board.removeEventListener("pointermove", onMove);
    board.removeEventListener("pointerup", onUp);
    board.removeEventListener("pointercancel", onUp);
    board.removeEventListener("wheel", onWheel);
    hud.removeEventListener("click", onHudClick);
    window.removeEventListener("resize", resize);
    hud.remove();
  }

  board.addEventListener("pointerdown", onDown);
  board.addEventListener("pointermove", onMove);
  board.addEventListener("pointerup", onUp);
  board.addEventListener("pointercancel", onUp);
  board.addEventListener("wheel", onWheel, { passive: false });
  hud.addEventListener("click", onHudClick);
  window.addEventListener("resize", resize);

  resize();
  syncHud();
  requestAnimationFrame(loop);

  return { stop };
}
