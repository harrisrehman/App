import { STROKE_PICK_MS } from "./config";
import { dist } from "./geo";
import type { Camera } from "./camera";
import { panCamera, pinchCamera, toWorld } from "./camera";
import { territoryTapHit, type Game } from "./engine";
import type { SendFilter } from "./types";

/** Finger travel below this many screen pixels is a tap, not a drag-select. */
const TAP_PX = 24;

export function hitTerritory(game: Game, x: number, y: number): number | null {
  const p = { x, y };
  let best: { id: number; d: number } | null = null;
  for (const t of game.territories) {
    if (!game.seesBaseForTap(t)) continue;
    if (!territoryTapHit(p, t)) continue;
    const d = dist(p, t.center);
    if (!best || d < best.d) best = { id: t.id, d };
  }
  return best?.id ?? null;
}

function pair(e: TouchEvent, rect: DOMRect): { x: number; y: number; dist: number } | null {
  if (e.touches.length < 2) return null;
  const a = e.touches[0];
  const b = e.touches[1];
  return {
    x: (a.clientX + b.clientX) / 2 - rect.left,
    y: (a.clientY + b.clientY) / 2 - rect.top,
    dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
  };
}

function clientPoint(e: TouchEvent | MouseEvent): { x: number; y: number } | null {
  const p = "touches" in e ? e.changedTouches[0] ?? e.touches[0] : e;
  if (!p) return null;
  return { x: p.clientX, y: p.clientY };
}

/** Ask the HUD to open the right-click menu at a screen point. */
function openContextMenu(
  x: number,
  y: number,
  wallId: number | null,
  routeId: number | null = null,
  baseId: number | null = null,
): void {
  window.dispatchEvent(new CustomEvent("annex-context", { detail: { x, y, wallId, routeId, baseId } }));
}

function contextTargets(game: Game, p: { x: number; y: number }, cam: Camera): {
  wallId: number | null;
  routeId: number | null;
  baseId: number | null;
} {
  const wallId = game.wallAt(p, "player")?.id ?? null;
  const side = game.commandFaction() ?? "player";
  const routeId =
    wallId == null ? (game.routeAt(p, side, 12 / Math.max(0.05, cam.scale) + 4)?.id ?? null) : null;
  let baseId: number | null = null;
  if (wallId == null && routeId == null) {
    const tid = hitTerritory(game, p.x, p.y);
    if (tid != null) {
      const t = game.territories[tid];
      if (game.ownsCommand(t.owner)) baseId = tid;
    }
  }
  return { wallId, routeId, baseId };
}


function inRect(x: number, y: number, r: DOMRect): boolean {
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}

function filterAtPoint(clientX: number, clientY: number): SendFilter | null {
  for (const btn of document.querySelectorAll<HTMLButtonElement>("#filters button")) {
    const key = btn.dataset.filter || btn.dataset.count;
    if (key !== "all" && key !== "gunner" && key !== "troop") continue;
    if (inRect(clientX, clientY, btn.getBoundingClientRect())) return key;
  }
  return null;
}

function overHud(clientX: number, clientY: number): boolean {
  if (filterAtPoint(clientX, clientY)) return true;
  const hit = document.elementFromPoint(clientX, clientY);
  if (!hit) return false;
  if (hit.closest("#game, canvas")) return false;
  if (hit.closest("#error, #strategy-panel, .actions, #shop button, #filters button, #filters .chip, #mine-counter, #touch-bar, #touch-menu")) return true;
  return false;
}

type PickSnap = { selected: number[]; picked: number[]; grab: number[]; sendFilter: SendFilter };

function snapPick(game: Game): PickSnap {
  return {
    selected: [...game.selected],
    picked: [...game.picked],
    grab: [...game.grab],
    sendFilter: game.sendFilter,
  };
}

function restorePick(game: Game, snap: PickSnap): void {
  game.selected.clear();
  for (const id of snap.selected) game.selected.add(id);
  game.picked.clear();
  for (const id of snap.picked) game.picked.add(id);
  game.grab.clear();
  for (const id of snap.grab) game.grab.add(id);
  game.sendFilter = snap.sendFilter;
}

/** Dest tap should send a standing pick, not re-select wall bodies on that base. */
function sendOnTap(game: Game, destId: number, held: PickSnap): boolean {
  if (held.picked.length === 0 && held.selected.length === 0) return false;
  const dest = game.territories[destId];
  if (!dest) return false;
  if (!game.ownsCommand(dest.owner)) return true;
  const homes = new Set<number>();
  let onWall = false;
  let enRoute = false;
  for (const sid of held.picked) {
    const s = game.soldiers.find((x) => x.id === sid);
    if (!s) continue;
    homes.add(s.homeId);
    if (s.wallId != null) onWall = true;
    if (s.state === "march" || s.state === "strike") enRoute = true;
  }
  if (homes.size === 0) return false;
  const onlyHere = homes.size === 1 && homes.has(destId);
  return !onlyHere || onWall || enRoute;
}

/**
 * Phone controls (touch only; the mouse is untouched):
 * - one finger drags the camera, unless Select is armed;
 * - Select (HUD button) arms ONE selection: the next tap or drag selects, then it disarms;
 * - hold a finger still ~half a second for the action menu;
 * - a quick two-finger tap deselects.
 */
export const touchUi = {
  selectArmed: false,
};

/** Arm or disarm the one-shot Select (HUD calls this; input disarms after use). */
export function setSelectArmed(on: boolean): void {
  touchUi.selectArmed = on;
  window.dispatchEvent(new CustomEvent("annex-select-armed", { detail: { on } }));
}

const LONG_PRESS_MS = 520;
const TWO_TAP_MS = 320;

export function bindInput(canvas: HTMLCanvasElement, game: Game, cam: Camera): () => void {
  /** Right click: wall / route / default chip menu — never the owned-base auto-transfer menu. */
  const openNormalContextMenu = (e: MouseEvent): boolean => {
    const finger = clientPoint(e);
    if (!finger || overHud(finger.x, finger.y)) return false;
    const p = pos(e);
    const { wallId, routeId } = contextTargets(game, p, cam);
    openContextMenu(e.clientX, e.clientY, wallId, routeId, null);
    return true;
  };

  const pos = (e: TouchEvent | MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    const p = "touches" in e ? e.changedTouches[0] ?? e.touches[0] : e;
    return toWorld(cam, p.clientX - rect.left, p.clientY - rect.top);
  };

  let lastTouch = 0;
  /** One-finger touch is moving the camera (Select not armed). */
  let touchPan: { x: number; y: number } | null = null;
  /** Finger down, waiting to see if it becomes a long press. */
  let pressTimer = 0;
  let pressAt: { x: number; y: number } | null = null;
  /** The long press fired: ignore the rest of this touch. */
  let longPressed = false;
  /** Two-finger tap tracking: when the pinch began and whether it really moved. */
  let twoAt = 0;
  let twoMoved = false;
  let twoStart: { x: number; y: number; dist: number } | null = null;
  const clearPress = (): void => {
    if (pressTimer) window.clearTimeout(pressTimer);
    pressTimer = 0;
  };
  let dragged = false;
  let picking = false;
  let lassoed = false;
  let pinching = false;
  let panning = false;
  let panMoved = false;
  /** Index of the gold-route point being dragged, or -1. */
  let routeDrag = -1;
  /** Right click: drop the selection, any stroke in progress, the mine counter and route editing. */
  const deselectAll = (): void => {
    game.endStroke();
    game.stroke = [];
    start = null;
    dragged = false;
    picking = false;
    lassoed = false;
    game.releaseSelection();
    game.closeDepotUi();
    game.endRouteEdit();
  };
  /** Middle click: owned-base menu when over your fort; otherwise the normal action menu. */
  const openMenuAt = (e: MouseEvent): void => {
    const finger = clientPoint(e);
    if (finger && overHud(finger.x, finger.y)) return;
    const p = pos(e);
    const { wallId, routeId, baseId } = contextTargets(game, p, cam);
    const menuBase = wallId == null && routeId == null ? baseId : null;
    openContextMenu(e.clientX, e.clientY, wallId, routeId, menuBase);
  };
  let panLast: { x: number; y: number } | null = null;
  let pinch: { x: number; y: number; dist: number } | null = null;
  let start: { x: number; y: number } | null = null;
  let held: PickSnap = { selected: [], picked: [], grab: [], sendFilter: "all" };
  let lastPick = 0;

  const repick = (): void => {
    game.selectFromStroke(game.stroke);
    lassoed = game.selected.size > 0 || game.picked.size > 0;
    if (!lassoed) restorePick(game, held);
  };

  const startPinch = (e: TouchEvent): void => {
    pinching = true;
    game.endStroke();
    game.stroke = [];
    start = null;
    dragged = false;
    picking = false;
    lassoed = false;
    pinch = pair(e, canvas.getBoundingClientRect());
  };

  const startPan = (e: MouseEvent): void => {
    panning = true;
    panMoved = false;
    panLast = { x: e.clientX, y: e.clientY };
    canvas.style.cursor = "grabbing";
    game.endStroke();
    game.stroke = [];
    start = null;
    dragged = false;
    picking = false;
    lassoed = false;
  };

  const endPan = (): void => {
    panning = false;
    panLast = null;
    canvas.style.cursor = "";
  };

  const clearWallHover = (): void => {
    game.clearWallHover();
  };

  const syncWallHover = (e: MouseEvent): void => {
    if (panning || start !== null || game.wallMode || game.winner) {
      clearWallHover();
      return;
    }
    const finger = clientPoint(e);
    if (finger && overHud(finger.x, finger.y)) {
      clearWallHover();
      return;
    }
    const pad = 10 / Math.max(0.05, cam.scale) + 6;
    const hit = game.wallLineAt(pos(e), "player", pad);
    game.hoverWallId = hit?.id ?? null;
  };

  const down = (e: TouchEvent | MouseEvent): void => {
    if ("touches" in e) {
      e.preventDefault();
      if (e.touches.length >= 2) {
        clearPress();
        touchPan = null;
        if (!pinching) {
          twoAt = performance.now();
          twoMoved = false;
          twoStart = pair(e, canvas.getBoundingClientRect());
        }
        startPinch(e);
        return;
      }
      longPressed = false;
      touchPan = null;
      const t = e.touches[0];
      if (t) {
        pressAt = { x: t.clientX, y: t.clientY };
        clearPress();
        // Hold still: the action menu (walls, routes, drawing a wall).
        pressTimer = window.setTimeout(() => {
          pressTimer = 0;
          if (!pressAt || pinching || touchPan || routeDrag >= 0 || game.wallMode) return;
          if (overHud(pressAt.x, pressAt.y)) return;
          longPressed = true;
          game.endStroke();
          game.stroke = [];
          start = null;
          dragged = false;
          picking = false;
          lassoed = false;
          restorePick(game, held);
          const rect = canvas.getBoundingClientRect();
          const wp = toWorld(cam, pressAt.x - rect.left, pressAt.y - rect.top);
          const { wallId, routeId, baseId } = contextTargets(game, wp, cam);
          window.dispatchEvent(
            new CustomEvent("annex-touch-menu", { detail: { x: pressAt.x, y: pressAt.y, wallId, routeId, baseId } }),
          );
        }, LONG_PRESS_MS);
      }
    } else {
      if (e.button === 2) {
        e.preventDefault();
        const finger = clientPoint(e);
        if (finger && overHud(finger.x, finger.y)) return;
        startPan(e);
        return;
      }
      // Middle click: open the action menu here (left click stays the move
      // order, right click deselects). preventDefault stops the browser's autoscroll.
      if (e.button === 1) {
        e.preventDefault();
        const finger = clientPoint(e);
        if (finger && overHud(finger.x, finger.y)) return;
        openMenuAt(e);
        return;
      }
      if (e.button !== 0) return;
    }
    const finger = clientPoint(e);
    if (finger) {
      const mode = filterAtPoint(finger.x, finger.y);
      if (mode) {
        game.refineSelection(mode);
        return;
      }
      if (overHud(finger.x, finger.y)) return;
    }
    if (game.winner || pinching || panning) return;
    clearWallHover();
    if (game.editRouteId != null) {
      // Editing a route: grab a point to drag it; a press anywhere else ends editing.
      // Fingers get a bigger grab area than the mouse.
      const reachPx = "touches" in e ? 30 : 16;
      const hit = game.routeHandleAt(pos(e), reachPx / Math.max(0.05, cam.scale));
      if (hit >= 0) routeDrag = hit;
      else game.endRouteEdit();
      return;
    }
    game.closeDepotUi();
    const p = pos(e);
    start = p;
    dragged = false;
    picking = false;
    lassoed = false;
    held = snapPick(game);
    game.beginStroke(p);
  };

  const move = (e: TouchEvent | MouseEvent): void => {
    if ("touches" in e) {
      e.preventDefault();
      if (e.touches.length >= 2) {
        if (!pinching) startPinch(e);
        const next = pair(e, canvas.getBoundingClientRect());
        if (pinch && next) pinchCamera(cam, pinch, next);
        if (twoStart && next && (Math.hypot(next.x - twoStart.x, next.y - twoStart.y) > 12 || Math.abs(next.dist - twoStart.dist) > 12)) {
          twoMoved = true;
        }
        pinch = next;
        return;
      }
      if (pinching || longPressed) return;
      const t = e.touches[0];
      if (t && pressAt && Math.hypot(t.clientX - pressAt.x, t.clientY - pressAt.y) > TAP_PX) clearPress();
      // One finger, Select not armed: the drag moves the camera instead of selecting.
      if (t && !touchUi.selectArmed && !game.wallMode && routeDrag < 0) {
        if (touchPan) {
          panCamera(cam, t.clientX - touchPan.x, t.clientY - touchPan.y);
          touchPan = { x: t.clientX, y: t.clientY };
          return;
        }
        if (pressAt && Math.hypot(t.clientX - pressAt.x, t.clientY - pressAt.y) > TAP_PX) {
          game.endStroke();
          game.stroke = [];
          start = null;
          dragged = false;
          picking = false;
          lassoed = false;
          restorePick(game, held);
          panCamera(cam, t.clientX - pressAt.x, t.clientY - pressAt.y);
          touchPan = { x: t.clientX, y: t.clientY };
          return;
        }
      }
    }
    if (routeDrag >= 0) {
      game.moveRoutePoint(routeDrag, pos(e));
      return;
    }
    if (panning || !start) return;
    const p = pos(e);
    game.extendStroke(p);
    if (dist(p, start) * cam.scale > TAP_PX) dragged = true;
    if (game.wallMode || !dragged) return;
    if (!picking) picking = true;
    const now = performance.now();
    if (now - lastPick < STROKE_PICK_MS) return;
    lastPick = now;
    repick();
  };

  const up = (e: TouchEvent | MouseEvent): void => {
    if ("touches" in e) {
      e.preventDefault();
      lastTouch = Date.now();
      clearPress();
      if (pinching) {
        if (e.touches.length < 2) {
          pinching = false;
          pinch = null;
          // Quick two-finger tap that did not pan or zoom: deselect.
          if (!twoMoved && performance.now() - twoAt < TWO_TAP_MS) deselectAll();
          twoStart = null;
        }
        return;
      }
      if (longPressed) {
        longPressed = false;
        pressAt = null;
        return;
      }
      pressAt = null;
      if (touchPan) {
        touchPan = null;
        return;
      }
      // The armed Select is used up by this touch, whatever it turns out to be.
      if (touchUi.selectArmed) setSelectArmed(false);
    } else {
      if (e.button === 2) {
        if (panning) {
          if (!panMoved) {
            if (!openNormalContextMenu(e)) deselectAll();
          }
          endPan();
        }
        return;
      }
      if (panning) {
        endPan();
        return;
      }
      if (Date.now() - lastTouch < 600) {
        game.endStroke();
        start = null;
        dragged = false;
        picking = false;
        lassoed = false;
        return;
      }
    }
    if (routeDrag >= 0) {
      game.moveRoutePoint(routeDrag, pos(e));
      routeDrag = -1;
      return;
    }
    const finger = clientPoint(e);
    if (finger && overHud(finger.x, finger.y)) {
      game.endStroke();
      start = null;
      dragged = false;
      picking = false;
      lassoed = false;
      return;
    }
    const press = start;
    if (game.wallMode) {
      const path = game.stroke.slice();
      game.endStroke();
      start = null;
      dragged = false;
      picking = false;
      game.formWall(path);
      lassoed = false;
      return;
    }
    game.endStroke();
    start = null;
    if (game.winner) {
      dragged = false;
      picking = false;
      lassoed = false;
      return;
    }
    if (!press) return;
    const release = pos(e);
    // Aim at the press. A finger lifts a few pixels off the fort, and that used to miss the order.
    const tapLike = dist(release, press) * cam.scale <= TAP_PX;
    const aim = tapLike ? press : release;
    if (tapLike) {
      restorePick(game, held);
      dragged = false;
      picking = false;
      lassoed = false;
    }
    // Tap on a found gold mine: with bases selected, open its miner counter.
    const depot = tapLike ? game.depotAt(aim) : null;
    if (depot) {
      game.openDepot(depot.id);
      dragged = false;
      picking = false;
      lassoed = false;
      return;
    }
    const destId = hitTerritory(game, aim.x, aim.y);
    if (tapLike && game.autoTransferPickFrom != null && destId != null) {
      if (game.toggleAutoTransferPickDest(destId)) {
        window.dispatchEvent(new CustomEvent("annex-auto-transfer-paint"));
        dragged = false;
        picking = false;
        lassoed = false;
        return;
      }
    }
    // Tapping one of your units inside your own ring picks just that unit;
    // the base (whole garrison) is selected by tapping the fort itself.
    if (tapLike && destId !== null && game.unitUnderTap(aim.x, aim.y, destId) && game.pickAt(aim.x, aim.y)) {
      dragged = false;
      picking = false;
      lassoed = false;
      return;
    }
    if (tapLike && destId !== null) {
      game.tapTarget(destId);
      dragged = false;
      picking = false;
      lassoed = false;
      return;
    }
    if (destId !== null && sendOnTap(game, destId, held)) {
      restorePick(game, held);
      game.tapTarget(destId);
      dragged = false;
      picking = false;
      lassoed = false;
      return;
    }
    if (dragged) repick();
    const canSend = game.selected.size > 0 || game.picked.size > 0;
    if (dragged && lassoed) {
      /* keep lasso selection */
    } else if (canSend && destId !== null) {
      game.tapTarget(destId);
    } else if (!game.pickAt(aim.x, aim.y)) {
      if (!dragged) {
        if (canSend) {
          if (destId !== null) game.tapTarget(destId);
          else game.sendToPoint(aim);
        } else if (destId !== null) {
          game.tapTarget(destId);
        } else {
          game.tapTarget(null);
        }
      }
    }
    dragged = false;
    picking = false;
    lassoed = false;
  };

  const cancel = (): void => {
    clearPress();
    touchPan = null;
    longPressed = false;
    pressAt = null;
    game.endStroke();
    start = null;
    dragged = false;
    picking = false;
    lassoed = false;
    pinching = false;
    pinch = null;
    endPan();
  };

  const wheel = (e: WheelEvent): void => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const from = { x, y, dist: 100 };
    const to = { x, y, dist: e.deltaY < 0 ? 108 : 100 / 1.08 };
    pinchCamera(cam, from, to);
  };

  const panMove = (e: MouseEvent): void => {
    if (!panning || !panLast) return;
    const dx = e.clientX - panLast.x;
    const dy = e.clientY - panLast.y;
    if (dx * dx + dy * dy > 16) panMoved = true;
    panCamera(cam, dx, dy);
    panLast = { x: e.clientX, y: e.clientY };
  };

  const panUp = (e: MouseEvent): void => {
    if (!panning) return;
    if (e.button === 2 || e.buttons === 0) {
      if (e.button === 2 && !panMoved) {
        if (!openNormalContextMenu(e)) deselectAll();
      }
      endPan();
    }
  };

  const blockMenu = (e: Event): void => {
    e.preventDefault();
  };

  const opts = { passive: false } as const;
  canvas.addEventListener("touchstart", down, opts);
  canvas.addEventListener("touchmove", move, opts);
  canvas.addEventListener("touchend", up, opts);
  canvas.addEventListener("touchcancel", cancel);
  canvas.addEventListener("mousedown", down);
  canvas.addEventListener("mousemove", move);
  canvas.addEventListener("mousemove", syncWallHover);
  canvas.addEventListener("mouseleave", clearWallHover);
  canvas.addEventListener("mouseup", up);
  window.addEventListener("mousemove", panMove);
  window.addEventListener("mouseup", panUp);
  canvas.addEventListener("contextmenu", blockMenu);
  canvas.addEventListener("wheel", wheel, opts);

  return () => {
    canvas.removeEventListener("touchstart", down);
    canvas.removeEventListener("touchmove", move);
    canvas.removeEventListener("touchend", up);
    canvas.removeEventListener("touchcancel", cancel);
    canvas.removeEventListener("mousedown", down);
    canvas.removeEventListener("mousemove", move);
    canvas.removeEventListener("mousemove", syncWallHover);
    canvas.removeEventListener("mouseleave", clearWallHover);
    canvas.removeEventListener("mouseup", up);
    window.removeEventListener("mousemove", panMove);
    window.removeEventListener("mouseup", panUp);
    canvas.removeEventListener("contextmenu", blockMenu);
    canvas.removeEventListener("wheel", wheel);
    endPan();
  };
}
