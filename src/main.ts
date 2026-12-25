import { clampCamera, fitCamera, frameCamera, toScreen, type Camera } from "./game/camera";
import { MINE_WORLD_SIZE } from "./game/mineArt";
import { GAME_NAME } from "./game/config";
import { clampDevLevel, LEVELS, levelDef, levelName, resolveLevelStart, type LevelStart } from "./game/levels";
import type { Difficulty, SendFilter } from "./game/types";
import {
  Commander,
  PLAYBOOK,
  allPlaysActive,
  anyPlayActive,
  playActive,
  setAllPlays,
  setPlayActive,
  setActivePlays,
  activePlayIds,
  type PlayId,
} from "./game/ai";
import { startEditor, type EditorHandle } from "./game/editor";
import { deriveLayout, emptyLayout, loadLayout } from "./game/levelData";
import { Game } from "./game/engine";
import { BOTS } from "./game/types";
import { bindInput, setSelectArmed, touchUi } from "./game/input";
import { render, preloadGameArt } from "./game/render";
import { bindTheme, themeToMatch, themeToMenu } from "./game/audio";
import { AI_FOG_NAME, aiFogShown, playerFogShown, setAiFogShown, setPlayerFogShown } from "./game/fog";
import { localVersion } from "./game/update";
import { clearLegacyOtaCache } from "./version";

declare global {
  interface Window {
    __annexStop?: () => void;
    __annexJustUpdated?: string;
    __annexHudBound?: boolean;
    __annexOnHudClick?: (e: Event) => boolean;
    __annexHudActions?: {
      wall?: () => void;
      paths?: () => void;
      bowRange?: () => void;
      outerRing?: () => void;
      addMe?: () => void;
      addAi?: () => void;
      fog?: () => void;
      aiFog?: () => void;
      aiControl?: () => void;
      defense?: () => void;
      restart?: () => void;
    };
    __annexGame?: Game;
  }
}

function makeEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  id?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (id) el.id = id;
  if (text) el.textContent = text;
  if (tag === "button") el.setAttribute("type", "button");
  return el;
}

/** Top-bar buttons that live in the Menu grid (everything but Strategies). */
const TOOL_BUTTON_IDS = [
  "ai-control-btn",
  "path-btn",
  "range-btn",
  "add-me-btn",
  "add-ai-btn",
  "ring2-btn",
  "reset-btn",
  "fog-btn",
  "ai-fog-btn",
];

/**
 * One Menu button opens a grid of the dev/view buttons. The buttons keep
 * their ids, so their existing click handling is unchanged. The grid stays
 * open while you toggle things; a tap outside or on Menu closes it.
 */
function groupToolButtons(actions: Element): void {
  let wrap = actions.querySelector<HTMLElement>("#tools-menu");
  if (!wrap) {
    wrap = document.createElement("div");
    wrap.id = "tools-menu";
    const toggle = makeEl("button", "tools-toggle", "Menu") as HTMLButtonElement;
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-controls", "tools-panel");
    toggle.title = "View and test tools";
    const panel = document.createElement("div");
    panel.id = "tools-panel";
    panel.className = "tools-panel";
    panel.hidden = true;
    wrap.append(toggle, panel);
    actions.prepend(wrap);
    const setOpen = (open: boolean): void => {
      panel.hidden = !open;
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      toggle.classList.toggle("on", open);
    };
    toggle.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      // hidden can also be "until-found" in newer DOM types; treat any truthy value as closed.
      setOpen(panel.hidden !== false);
    });
    // Reset starts a new match: close the grid behind it.
    panel.addEventListener("click", (e) => {
      if ((e.target as HTMLElement | null)?.closest("#reset-btn")) setOpen(false);
    });
    document.addEventListener("click", (e) => {
      if (panel.hidden) return;
      if ((e.target as HTMLElement | null)?.closest("#tools-menu")) return;
      setOpen(false);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") setOpen(false);
    });
  }
  const panel = wrap.querySelector<HTMLElement>("#tools-panel");
  if (!panel) return;
  for (const id of TOOL_BUTTON_IDS) {
    const btn = actions.querySelector(`#${id}`);
    if (btn && btn.parentElement !== panel) panel.appendChild(btn);
  }
}

function ensureHud(): void {
  if (!document.querySelector("#game")) {
    document.body.prepend(makeEl("canvas", "game"));
  }
  let hud = document.querySelector("#hud");
  if (!hud) {
    hud = makeEl("div", "hud");
    document.body.appendChild(hud);
  }
  let top = hud.querySelector(".top");
  if (!top) {
    top = document.createElement("div");
    top.className = "top";
    hud.prepend(top);
  }
  if (!top.querySelector("#title")) {
    const brand = document.createElement("div");
    brand.className = "brand";
    brand.append(makeEl("span", "title", GAME_NAME), makeEl("span", "version", "v"));
    top.prepend(brand);
  }
  if (!top.querySelector("#version")) {
    (top.querySelector(".brand") ?? top).appendChild(makeEl("span", "version", "v"));
  }
  document.querySelector("#score")?.remove();
  document.querySelector("#gold-count")?.remove();
  if (!top.querySelector("#gold-total")) {
    const gold = makeEl("span", "gold-total", "0");
    gold.title = "Gold brought home";
    (top.querySelector(".brand") ?? top).after(gold);
  }
  let actions = top.querySelector(".actions");
  if (!actions) {
    actions = document.createElement("div");
    actions.className = "actions";
    top.appendChild(actions);
  }
  if (!actions.querySelector("#path-btn")) {
    const paths = makeEl("button", "path-btn", "Paths");
    paths.setAttribute("type", "button");
    paths.setAttribute("title", "Toggle pathfinding debug lines");
    actions.appendChild(paths);
  }
  // Dev overlays: bowman attack range, and the hidden outer defense ring.
  for (const [id, label, title] of [
    ["range-btn", "Bow range", "Show how far bowmen can shoot"],
    ["ring2-btn", "Outer ring", "Show each base's outer defense ring (the alarm stays on until enemies leave it)"],
    ["add-ai-btn", "+10 AI", "Dev: +10 spearmen at each AI base"],
    ["add-me-btn", "+10 Me", "Dev: +10 spearmen at each of your bases"],
  ] as const) {
    if (actions.querySelector(`#${id}`)) continue;
    const btn = makeEl("button", id, label);
    btn.setAttribute("type", "button");
    btn.setAttribute("title", title);
    btn.setAttribute("aria-pressed", "false");
    const paths = actions.querySelector("#path-btn");
    if (paths?.nextSibling) actions.insertBefore(btn, paths.nextSibling);
    else actions.appendChild(btn);
  }
  if (!actions.querySelector("#ai-control-btn")) {
    const aiCtl = makeEl("button", "ai-control-btn", "AI control");
    aiCtl.setAttribute("type", "button");
    aiCtl.setAttribute("title", "Take manual control of enemy bots for testing");
    aiCtl.setAttribute("aria-pressed", "false");
    const paths = actions.querySelector("#path-btn");
    if (paths) actions.insertBefore(aiCtl, paths);
    else actions.appendChild(aiCtl);
  }
  if (!actions.querySelector("#reset-btn")) {
    const reset = makeEl("button", "reset-btn", "Reset");
    reset.setAttribute("type", "button");
    reset.setAttribute("title", "Start this match over with a new map");
    const fog = actions.querySelector("#fog-btn");
    if (fog) actions.insertBefore(reset, fog);
    else actions.appendChild(reset);
  }
  if (!actions.querySelector("#ai-fog-btn")) {
    const aiFog = makeEl("button", "ai-fog-btn", "AI fog");
    aiFog.setAttribute("type", "button");
    aiFog.setAttribute("title", "Show an enemy's fog. Dark is unseen. Mid tint is explored and still shows what is happening. Light tint is covered by a base or unit now.");
    aiFog.setAttribute("aria-pressed", "false");
    const fog = actions.querySelector("#fog-btn");
    if (fog?.nextSibling) actions.insertBefore(aiFog, fog.nextSibling);
    else actions.appendChild(aiFog);
  }
  if (!actions.querySelector("#fog-btn")) {
    const fog = makeEl("button", "fog-btn", "Fog");
    fog.setAttribute("type", "button");
    fog.classList.add("on");
    fog.setAttribute("title", "Toggle fog of war on the player view");
    fog.setAttribute("aria-pressed", "true");
    const paths = actions.querySelector("#path-btn");
    if (paths?.nextSibling) actions.insertBefore(fog, paths.nextSibling);
    else actions.appendChild(fog);
  }
  if (!actions.querySelector("#strategy-menu")) {
    const menu = document.createElement("div");
    menu.id = "strategy-menu";
    const toggle = makeEl("button", "strategy-toggle");
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-controls", "strategy-panel");
    toggle.title = "Choose which enemy strategies are active";
    const word = document.createElement("span");
    word.className = "strategy-word";
    word.textContent = "Strategies";
    toggle.appendChild(word);
    const panel = document.createElement("div");
    panel.id = "strategy-panel";
    panel.className = "strategy-panel";
    panel.hidden = true;
    menu.append(toggle, panel);
    actions.appendChild(menu);
  }
  const strategyToggle = actions.querySelector("#strategy-toggle");
  let mind = actions.querySelector("#ai-strategy");
  if (!mind) {
    mind = makeEl("span", "ai-strategy");
    mind.setAttribute("aria-live", "polite");
    mind.setAttribute("title", "Enemy strategy");
  }
  if (strategyToggle && !strategyToggle.contains(mind)) strategyToggle.appendChild(mind);
  fillStrategyPanel(actions.querySelector("#strategy-panel"));
  groupToolButtons(actions);
  document.querySelector("#update-btn")?.remove();
  stripPlayDev();
  if (!hud.querySelector("#toast")) hud.appendChild(makeEl("div", "toast"));
  document.querySelector("#hint")?.remove();
  let shop = hud.querySelector("#shop");
  if (!shop) {
    shop = document.createElement("nav");
    shop.id = "shop";
    shop.className = "bottom";
    hud.appendChild(shop);
  }
  let filters = document.querySelector<HTMLElement>("#filters");
  if (!filters) {
    filters = buildFilters();
    hud.appendChild(filters);
  } else {
    rebuildFilters(filters);
  }
  for (const extra of document.querySelectorAll("#filters")) {
    if (extra !== filters) extra.remove();
  }
  let wallBtn = document.querySelector<HTMLButtonElement>("#wall-btn");
  if (!wallBtn) {
    wallBtn = makeEl("button", "wall-btn", "Wall");
    wallBtn.type = "button";
  }
  if (filters.firstElementChild !== wallBtn) filters.insertBefore(wallBtn, filters.firstChild);
  if (!shop.querySelector("#defense-btn")) {
    const btn = makeEl("button", "defense-btn");
    const name = document.createElement("span");
    name.className = "shop-name";
    name.textContent = "Bowman";
    const cost = document.createElement("span");
    cost.className = "shop-cost";
    cost.textContent = "6";
    btn.append(name, cost);
    shop.appendChild(btn);
  }
  if (!document.querySelector("#error")) {
    const box = makeEl("div", "error");
    box.classList.add("hidden");
    const card = document.createElement("div");
    card.className = "error-card";
    card.append(makeEl("h2", undefined, "Can't wall there"), makeEl("p", "error-text"), makeEl("button", "error-ok", "OK"));
    box.appendChild(card);
    document.body.appendChild(box);
  }
  if (!document.querySelector("#overlay")) {
    const overlay = makeEl("div", "overlay");
    overlay.classList.add("hidden");
    const actions = document.createElement("div");
    actions.className = "end-actions";
    actions.append(makeEl("button", "restart-btn", "Again"), makeEl("button", "menu-btn", "Menu"));
    overlay.append(makeEl("h1", "result"), actions);
    document.body.appendChild(overlay);
  } else {
    const overlay = document.querySelector("#overlay");
    if (overlay && !overlay.querySelector("#menu-btn")) {
      let actions = overlay.querySelector(".end-actions");
      if (!actions) {
        actions = document.createElement("div");
        actions.className = "end-actions";
        const again = overlay.querySelector("#restart-btn");
        if (again) actions.appendChild(again);
        overlay.appendChild(actions);
      }
      actions.appendChild(makeEl("button", "menu-btn", "Menu"));
    }
  }
  if (!document.querySelector("#menu")) {
    const menu = makeEl("div", "menu");
    menu.append(makeEl("h1", undefined, GAME_NAME), makeEl("p", "menu-ver", "v"));
    const home = makeEl("div", "menu-home");
    home.append(makeEl("button", "start-btn", "Start"));
    const bots = makeEl("div", "menu-bots");
    bots.classList.add("hidden");
    bots.appendChild(makeEl("p", undefined, "How many bots?"));
    const picks = document.createElement("div");
    picks.className = "bot-picks";
    for (let i = 1; i <= 4; i++) {
      const b = makeEl("button", undefined, String(i));
      b.dataset.bots = String(i);
      picks.appendChild(b);
    }
    bots.append(picks, makeEl("button", "menu-back", "Back"));
    menu.append(home, bots);
    document.body.appendChild(menu);
  }
  const menu = document.querySelector("#menu");
  document.querySelector("#menu-update-btn")?.remove();
  ensureMenuDev();
  ensureMenuFlow();
  if (menu && !menu.querySelector("#menu-diff")) {
    const diff = makeEl("div", "menu-diff");
    diff.classList.add("hidden");
    diff.appendChild(makeEl("p", undefined, "Difficulty"));
    const picks = document.createElement("div");
    picks.className = "bot-picks";
    for (const [id, label] of [
      ["easy", "Easy"],
      ["medium", "Medium"],
      ["hard", "Hard"],
    ] as const) {
      const b = makeEl("button", undefined, label);
      b.dataset.diff = id;
      picks.appendChild(b);
    }
    diff.append(picks, makeEl("button", "menu-diff-back", "Back"));
    menu.appendChild(diff);
  }
  dressMenu();
}

function ensureMenuFlow(): void {
  const frame = document.querySelector(".menu-frame");
  if (!frame) return;
  if (!frame.querySelector("#menu-mode")) {
    const mode = makeEl("div", "menu-mode");
    mode.classList.add("hidden");
    mode.append(
      makeEl("p", undefined, "Choose mode"),
      makeEl("button", "menu-levels-btn", "Levels"),
      makeEl("button", "menu-custom-btn", "Custom Game"),
      makeEl("button", "menu-mode-back", "Back"),
    );
    frame.appendChild(mode);
  }
  if (!frame.querySelector("#menu-levels")) {
    const panel = makeEl("div", "menu-levels");
    panel.classList.add("hidden");
    panel.appendChild(makeEl("p", undefined, "Levels"));
    const grid = document.createElement("div");
    grid.id = "level-tiles";
    grid.className = "level-tiles";
    panel.append(grid, makeEl("button", "menu-levels-back", "Back"));
    frame.appendChild(panel);
  }
  renderLevelTiles();
}

function renderLevelTiles(): void {
  const grid = document.querySelector("#level-tiles");
  if (!grid) return;
  grid.replaceChildren();
  for (const def of LEVELS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "level-tile";
    btn.dataset.level = String(def.id);
    const num = document.createElement("span");
    num.className = "level-tile-num";
    num.textContent = String(def.id);
    const name = document.createElement("span");
    name.className = "level-tile-name";
    name.textContent = def.name;
    btn.append(num, name);
    grid.appendChild(btn);
  }
}

function hideMenuPanels(): void {
  for (const id of ["menu-home", "menu-mode", "menu-levels", "menu-bots", "menu-diff", "menu-dev", "menu-editor"]) {
    document.querySelector(`#${id}`)?.classList.add("hidden");
  }
}

function ensureMenuDev(): void {
  const frame = document.querySelector(".menu-frame");
  if (!frame) return;
  if (!frame.querySelector("#menu-dev-btn")) {
    const btn = makeEl("button", "menu-dev-btn", "Dev");
    btn.setAttribute("type", "button");
    const home = frame.querySelector("#menu-home");
    if (home) home.appendChild(btn);
    else frame.appendChild(btn);
  }
  if (!frame.querySelector("#menu-dev")) {
    const dev = makeEl("div", "menu-dev");
    dev.classList.add("hidden");
    dev.appendChild(makeEl("p", undefined, "Dev test"));
    const levelRow = document.createElement("div");
    levelRow.className = "dev-row";
    const levelLabel = document.createElement("span");
    levelLabel.textContent = "Level";
    const minus = makeEl("button", undefined, "−");
    minus.dataset.levelDelta = "-1";
    const val = document.createElement("span");
    val.dataset.levelValue = "1";
    val.textContent = "1";
    const plus = makeEl("button", undefined, "+");
    plus.dataset.levelDelta = "1";
    levelRow.append(levelLabel, minus, val, plus);
    const name = makeEl("p", "menu-level-name");
    name.dataset.levelName = "1";
    name.textContent = levelName(1);
    const botsRow = document.createElement("div");
    botsRow.className = "dev-row";
    const botsLabel = document.createElement("span");
    botsLabel.textContent = "Bots";
    const botMinus = makeEl("button", undefined, "−");
    botMinus.dataset.devBotsDelta = "-1";
    const botVal = document.createElement("span");
    botVal.dataset.devBotsValue = "1";
    botVal.textContent = "1";
    const botPlus = makeEl("button", undefined, "+");
    botPlus.dataset.devBotsDelta = "1";
    botsRow.append(botsLabel, botMinus, botVal, botPlus);
    const diffRow = document.createElement("div");
    diffRow.className = "dev-row dev-diff";
    for (const [id, label] of [
      ["easy", "Easy"],
      ["medium", "Med"],
      ["hard", "Hard"],
    ] as const) {
      const b = makeEl("button", undefined, label);
      b.dataset.devDiff = id;
      if (id === "medium") b.classList.add("on");
      diffRow.appendChild(b);
    }
    dev.append(
      levelRow,
      name,
      botsRow,
      diffRow,
      makeEl("button", "dev-start-btn", "Test level"),
      makeEl("button", "dev-editor-btn", "In-game dev"),
      makeEl("button", "menu-dev-close", "Close"),
    );
    frame.appendChild(dev);
  }
  ensureEditorMenu();
  syncDevPanel();
}

function ensureEditorMenu(): void {
  const frame = document.querySelector(".menu-frame");
  if (!frame || frame.querySelector("#menu-editor")) return;
  const panel = makeEl("div", "menu-editor");
  panel.classList.add("hidden");
  panel.appendChild(makeEl("p", undefined, "Level editor"));

  const row = document.createElement("div");
  row.className = "dev-row";
  const label = document.createElement("span");
  label.textContent = "Level";
  const minus = makeEl("button", undefined, "−");
  minus.dataset.editLevelDelta = "-1";
  const val = document.createElement("span");
  val.dataset.editLevelValue = "1";
  val.textContent = "1";
  const plus = makeEl("button", undefined, "+");
  plus.dataset.editLevelDelta = "1";
  row.append(label, minus, val, plus);

  const status = makeEl("p", "editor-status");
  status.textContent = "";

  panel.append(
    row,
    status,
    makeEl("button", "editor-open-btn", "Edit level"),
    makeEl("button", "editor-blank-btn", "Blank level"),
    makeEl("button", "menu-editor-close", "Back"),
  );
  frame.appendChild(panel);
}

function syncEditorPanel(): void {
  const val = document.querySelector("[data-edit-level-value]");
  if (val) val.textContent = String(pendingEditLevel);
  const status = document.querySelector("#editor-status");
  if (!status) return;
  status.textContent = `${levelName(pendingEditLevel)} — loading…`;
  const want = pendingEditLevel;
  void loadLayout(want).then((saved) => {
    if (want !== pendingEditLevel) return;
    const note = saved ? `${saved.bases.length} bases saved` : "no saved layout yet";
    status.textContent = `${levelName(want)} — ${note}`;
  });
}

function syncDevPanel(): void {
  document.querySelector("[data-level-value]")!.textContent = String(pendingLevel);
  const name = document.querySelector("[data-level-name]");
  if (name) name.textContent = levelName(pendingLevel);
  document.querySelector("[data-dev-bots-value]")!.textContent = String(pendingDevBots);
  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-dev-diff]")) {
    btn.classList.toggle("on", btn.dataset.devDiff === pendingDevDiff);
  }
}

function dressMenu(): void {
  const menu = document.querySelector("#menu");
  if (!menu) return;
  if (!menu.querySelector(".menu-veil")) {
    const veil = document.createElement("div");
    veil.className = "menu-veil";
    veil.setAttribute("aria-hidden", "true");
    menu.prepend(veil);
  }
  if (!menu.querySelector(".menu-stars")) {
    const stars = document.createElement("div");
    stars.className = "menu-stars";
    stars.setAttribute("aria-hidden", "true");
    menu.prepend(stars);
  }
  let frame = menu.querySelector(".menu-frame");
  if (!frame) {
    frame = document.createElement("div");
    frame.className = "menu-frame";
    const move = [...menu.children].filter(
      (el) => !el.classList.contains("menu-stars") && !el.classList.contains("menu-veil"),
    );
    for (const kid of move) frame.appendChild(kid);
    menu.appendChild(frame);
  }
  if (!frame.querySelector(".menu-ornament")) {
    const orn = document.createElement("div");
    orn.className = "menu-ornament";
    orn.setAttribute("aria-hidden", "true");
    orn.innerHTML =
      '<span class="orn-c tl"></span><span class="orn-c tr"></span><span class="orn-c bl"></span><span class="orn-c br"></span><span class="orn-m n"></span><span class="orn-m e"></span><span class="orn-m s"></span><span class="orn-m w"></span>';
    frame.prepend(orn);
  }
  if (!frame.querySelector(".menu-mark")) {
    const mark = document.createElement("div");
    mark.className = "menu-mark";
    mark.setAttribute("aria-hidden", "true");
    const title = frame.querySelector("h1");
    if (title) title.before(mark);
    else frame.prepend(mark);
  }
  paintMenuMark(frame.querySelector(".menu-mark"));
  if (!frame.querySelector(".menu-kicker")) {
    const kicker = document.createElement("p");
    kicker.className = "menu-kicker";
    kicker.textContent = "Swords · Horses · Kingdoms";
    const title = frame.querySelector("h1");
    const mark = frame.querySelector(".menu-mark");
    if (title) title.before(kicker);
    else if (mark) mark.after(kicker);
    else frame.prepend(kicker);
  }
  const tag = frame.querySelector(".menu-tag") ?? document.createElement("p");
  tag.className = "menu-tag";
  tag.textContent = "Rise. Build. Conquer.";
  if (!tag.parentElement) {
    const title = frame.querySelector("h1");
    const ver = frame.querySelector("#menu-ver");
    if (title) title.after(tag);
    else if (ver) ver.before(tag);
    else frame.prepend(tag);
  }
  const menuTitle = frame.querySelector("h1");
  if (menuTitle) menuTitle.textContent = GAME_NAME;
  const hudTitle = document.querySelector("#title");
  if (hudTitle) hudTitle.textContent = GAME_NAME;
  document.title = GAME_NAME;
}

function paintMenuMark(el: Element | null): void {
  if (!el) return;
  el.innerHTML = `<svg viewBox="0 0 80 80" fill="none">
    <circle cx="40" cy="40" r="37" stroke="#c5a15a" stroke-width="2"/>
    <circle cx="40" cy="40" r="31" fill="#f6ead0" stroke="#8a6a2f" stroke-width="1.4"/>
    <path d="M48 18a14 14 0 1 0 0 22 11 11 0 1 1 0-22z" fill="#3b2416"/>
    <path d="M40 34 42.4 41.2 50 42.2 42.4 43.6 40 51 37.6 43.6 30 42.2 37.6 41.2Z" fill="#c5a15a"/>
  </svg>`;
}

function stripPlayDev(): void {
  document.querySelector("#dev-btn")?.remove();
  document.querySelector("#dev-panel")?.remove();
  document.querySelector("#update-btn")?.remove();
  const stack = document.querySelector(".action-stack");
  if (!stack) return;
  stack.remove();
}

function showError(text: string): void {
  const box = document.querySelector("#error");
  const msg = document.querySelector("#error-text");
  if (!box || !msg) return;
  msg.textContent = text;
  box.classList.remove("hidden");
}

function hideError(): void {
  document.querySelector("#error")?.classList.add("hidden");
}

let goldShown = -1;
let counterTimer: number | undefined;

function stopCounterRepeat(): void {
  if (counterTimer !== undefined) window.clearTimeout(counterTimer);
  counterTimer = undefined;
}

/** Press: one step now; hold: repeats, faster the longer it is held. */
function startCounterRepeat(delta: number): void {
  stopCounterRepeat();
  const game = window.__annexGame;
  if (!game) return;
  game.adjustMiners(delta);
  let wait = 340;
  const tick = (): void => {
    const g = window.__annexGame;
    if (!g || !g.depotUi || !g.adjustMiners(delta)) {
      stopCounterRepeat();
      return;
    }
    wait = Math.max(45, wait * 0.78);
    counterTimer = window.setTimeout(tick, wait);
  };
  counterTimer = window.setTimeout(tick, wait);
}

function mineCounter(): HTMLElement {
  let box = document.querySelector<HTMLElement>("#mine-counter");
  if (box) return box;
  box = makeEl("div", "mine-counter");
  box.className = "hidden";
  const minus = makeEl("button", "", "−");
  minus.className = "mc-btn mc-minus";
  minus.setAttribute("aria-label", "Fewer miners");
  const count = makeEl("span", "", "0");
  count.className = "mc-count";
  const plus = makeEl("button", "", "+");
  plus.className = "mc-btn mc-plus";
  plus.setAttribute("aria-label", "More miners");
  const label = makeEl("span", "", "miners");
  label.className = "mc-label";
  box.append(minus, count, plus, label);
  const pairs: [HTMLElement, number][] = [
    [minus, -1],
    [plus, 1],
  ];
  for (const [btn, delta] of pairs) {
    btn.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      btn.setPointerCapture?.(e.pointerId);
      startCounterRepeat(delta);
    });
    for (const ev of ["pointerup", "pointercancel", "lostpointercapture"]) btn.addEventListener(ev, stopCounterRepeat);
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
  }
  box.addEventListener("mousedown", (e) => e.stopPropagation());
  box.addEventListener("contextmenu", (e) => e.preventDefault());
  document.body.appendChild(box);
  return box;
}

/** Gold total in the top bar, and the miner counter floating above the open mine. */
function syncGoldHud(game: Game, cam: Camera, board: HTMLCanvasElement): void {
  const total = Math.floor(game.goldOf(game.commandFaction() ?? "player"));
  if (total !== goldShown) {
    goldShown = total;
    const el = document.querySelector("#gold-total");
    if (el) el.textContent = String(total);
  }
  const box = mineCounter();
  const ui = game.depotUi;
  const depot = ui ? game.depots[ui.depotId] : undefined;
  if (!ui || !depot) {
    if (!box.classList.contains("hidden")) {
      box.classList.add("hidden");
      stopCounterRepeat();
    }
    return;
  }
  box.classList.remove("hidden");
  const rect = board.getBoundingClientRect();
  const p = toScreen(cam, depot.x, depot.y - MINE_WORLD_SIZE * 0.32);
  box.style.left = `${rect.left + p.x}px`;
  box.style.top = `${rect.top + p.y}px`;
  const count = box.querySelector(".mc-count");
  const n = String(game.depotUiCount());
  if (count && count.textContent !== n) count.textContent = n;
}

function showToast(text: string): void {
  const box = document.querySelector("#toast");
  if (!box) return;
  box.textContent = text;
  box.classList.add("show");
  window.setTimeout(() => box.classList.remove("show"), 2200);
}

let pendingBots = 1;
let pendingLevel = 1;
let pendingEditLevel = 1;
let editor: EditorHandle | null = null;
let pendingDevBots = 1;
let pendingDevDiff: Difficulty = "medium";
let lastHudTap = { key: "", at: 0 };

function freshHudTap(key: string): boolean {
  const now = performance.now();
  if (key && lastHudTap.key === key && now - lastHudTap.at < 400) return false;
  lastHudTap = { key, at: now };
  return true;
}

function fillStrategyPanel(panel: Element | null): void {
  if (!panel) return;
  if (!panel.querySelector("[data-play-all]")) {
    panel.replaceChildren();
    const bar = document.createElement("div");
    bar.className = "strategy-allbar";
    const label = document.createElement("span");
    label.textContent = "All strategies";
    const onBtn = makeEl("button", undefined, "All on");
    onBtn.dataset.playAll = "on";
    onBtn.title = "Turn every strategy on";
    const offBtn = makeEl("button", undefined, "All off");
    offBtn.dataset.playAll = "off";
    offBtn.title = "Turn every strategy off";
    bar.append(label, onBtn, offBtn);
    panel.appendChild(bar);
    // Saved strategy groups: apply in one click, overwrite, delete, or add new.
    const groups = document.createElement("div");
    groups.className = "strategy-groups";
    panel.appendChild(groups);
    const head = document.createElement("div");
    head.className = "strategy-row strategy-head";
    for (const text of ["Strategy", "What it does", "Active"]) {
      const cell = document.createElement("span");
      cell.textContent = text;
      head.appendChild(cell);
    }
    panel.appendChild(head);
    for (const play of PLAYBOOK) {
      const row = document.createElement("div");
      row.className = "strategy-row";
      const name = document.createElement("span");
      name.className = "strategy-name";
      name.textContent = play.name;
      const blurb = document.createElement("span");
      blurb.className = "strategy-blurb";
      blurb.textContent = play.blurb;
      const toggle = makeEl("button");
      toggle.className = "strategy-on";
      toggle.dataset.play = play.id;
      toggle.title = `${play.name}: on or off`;
      row.append(name, blurb, toggle);
      panel.appendChild(row);
    }
  }
  paintStrategyToggles();
}

type PlayGroup = { name: string; plays: PlayId[]; split?: number };

/**
 * Spear wall and Reinforce were split into parts. Groups saved before that
 * get the new parts turned on with their parent, so they play the same.
 */
const PLAY_SPLIT = 2;
/** [split version, parents (any one on turns the parts on), parts]. */
const SPLIT_PARTS: [number, PlayId[], PlayId[]][] = [
  [1, ["wall"], ["wallParked", "wallHelp", "wallCallIn", "wallFirst"]],
  [1, ["defend"], ["lastStand"]],
  [2, ["frontierClaude"], ["scoutReserve", "scoutRecall", "scoutResponse", "scoutDanger", "scoutSpotted"]],
  [2, ["defend", "fallback"], ["callHome"]],
  [2, ["recapture"], ["reclaimAllIn"]],
];
function migrateGroup(g: PlayGroup): PlayGroup {
  const from = g.split ?? 0;
  if (from >= PLAY_SPLIT) return g;
  const plays = [...g.plays];
  for (const [ver, parents, parts] of SPLIT_PARTS) {
    if (ver <= from) continue;
    if (parents.some((p) => plays.includes(p))) for (const p of parts) if (!plays.includes(p)) plays.push(p);
  }
  return { name: g.name, plays, split: PLAY_SPLIT };
}
const PLAY_GROUPS_KEY = "annex-play-groups";

function loadPlayGroups(): PlayGroup[] {
  try {
    const raw = JSON.parse(localStorage.getItem(PLAY_GROUPS_KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    const groups = raw
      .filter((g): g is PlayGroup => !!g && typeof g.name === "string" && Array.isArray(g.plays))
      .map(migrateGroup)
      .map((g) => ({ name: g.name, plays: g.plays.filter((id) => PLAYBOOK.some((p) => p.id === id)), split: PLAY_SPLIT }));
    if (raw.some((g) => !g || (g as PlayGroup).split !== PLAY_SPLIT)) savePlayGroups(groups);
    return groups;
  } catch {
    return [];
  }
}

function savePlayGroups(groups: PlayGroup[]): void {
  try {
    localStorage.setItem(PLAY_GROUPS_KEY, JSON.stringify(groups));
  } catch {
    /* storage unavailable: groups last until reload */
  }
}

/** Groups list inside the strategy panel (rebuilt after every change). */
function paintPlayGroups(): void {
  let box = document.querySelector<HTMLElement>("#strategy-panel .strategy-groups");
  if (!box) {
    const bar = document.querySelector("#strategy-panel .strategy-allbar");
    if (!bar) return;
    box = document.createElement("div");
    box.className = "strategy-groups";
    bar.after(box);
  }
  const groups = loadPlayGroups();
  const now = activePlayIds().join(",");
  const typed = box.querySelector<HTMLInputElement>("#play-group-name")?.value ?? "";
  box.replaceChildren();
  const title = document.createElement("span");
  title.className = "strategy-groups-title";
  title.textContent = groups.length ? "Groups" : "Groups (none yet)";
  box.appendChild(title);
  groups.forEach((g, i) => {
    const row = document.createElement("div");
    row.className = "strategy-group";
    const apply = makeEl("button", undefined, g.plays.length ? g.name : `${g.name} (empty)`) as HTMLButtonElement;
    apply.className = "strategy-group-apply";
    apply.dataset.groupApply = String(i);
    apply.title = `Use only: ${g.plays.map((id) => PLAYBOOK.find((p) => p.id === id)?.name ?? id).join(", ") || "nothing"}`;
    apply.classList.toggle("on", g.plays.join(",") === now);
    const update = makeEl("button", undefined, "Save") as HTMLButtonElement;
    update.dataset.groupUpdate = String(i);
    update.title = `Replace "${g.name}" with the strategies that are on now`;
    const del = makeEl("button", undefined, "\u2715") as HTMLButtonElement;
    del.dataset.groupDelete = String(i);
    del.title = `Delete "${g.name}"`;
    row.append(apply, update, del);
    box.appendChild(row);
  });
  const add = document.createElement("div");
  add.className = "strategy-group strategy-group-new";
  const input = document.createElement("input");
  input.id = "play-group-name";
  input.type = "text";
  input.maxLength = 24;
  input.placeholder = "New group name";
  input.value = typed;
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") document.querySelector<HTMLButtonElement>("[data-group-new]")?.click();
  });
  const save = makeEl("button", undefined, "Save as group") as HTMLButtonElement;
  save.dataset.groupNew = "1";
  save.title = "Save the strategies that are on now as a new group";
  add.append(input, save);
  box.appendChild(add);
}

/** Group buttons in the strategy panel. True when the click was one of them. */
function onPlayGroupClick(t: HTMLElement): boolean {
  const groups = loadPlayGroups();
  if (t.dataset.groupApply != null) {
    const g = groups[Number(t.dataset.groupApply)];
    if (g && g.plays.length === 0) {
      showToast(`"${g.name}" is empty: turn strategies on, then press its Save.`);
    } else if (g) {
      setActivePlays(g.plays);
      showToast(`Strategies: ${g.name} (${g.plays.length} on)`);
    }
  } else if (t.dataset.groupUpdate != null) {
    const g = groups[Number(t.dataset.groupUpdate)];
    if (g && activePlayIds().length === 0) {
      showToast("Turn on the strategies you want first, then press Save.");
      return true;
    }
    if (g) {
      g.plays = activePlayIds();
      g.split = PLAY_SPLIT;
      savePlayGroups(groups);
      showToast(`"${g.name}" saved.`);
    }
  } else if (t.dataset.groupDelete != null) {
    const i = Number(t.dataset.groupDelete);
    const g = groups[i];
    if (g) {
      groups.splice(i, 1);
      savePlayGroups(groups);
      showToast(`"${g.name}" deleted.`);
    }
  } else if (t.dataset.groupNew != null) {
    const input = document.querySelector<HTMLInputElement>("#play-group-name");
    if (activePlayIds().length === 0) {
      showToast("Turn on the strategies you want first, then save the group.");
      return true;
    }
    const name = (input?.value ?? "").trim() || `Group ${groups.length + 1}`;
    const same = groups.findIndex((g) => g.name.toLowerCase() === name.toLowerCase());
    const entry = { name, plays: activePlayIds(), split: PLAY_SPLIT };
    if (same >= 0) groups[same] = entry;
    else groups.push(entry);
    savePlayGroups(groups);
    if (input) input.value = "";
    showToast(`"${name}" saved.`);
  } else {
    return false;
  }
  paintStrategyToggles();
  return true;
}

function paintStrategyToggles(): void {
  paintPlayGroups();
  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-play]")) {
    const id = btn.dataset.play as PlayId;
    if (PLAYBOOK.some((row) => row.id === id)) paintPlayToggle(btn, id);
  }
  const every = allPlaysActive();
  const none = !anyPlayActive();
  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-play-all]")) {
    const pressed = btn.dataset.playAll === "on" ? every : none;
    btn.classList.toggle("on", pressed);
    btn.setAttribute("aria-pressed", pressed ? "true" : "false");
  }
}

function paintPlayToggle(btn: HTMLButtonElement, id: PlayId): void {
  const on = playActive(id);
  btn.textContent = on ? "On" : "Off";
  btn.classList.toggle("on", on);
  btn.setAttribute("aria-pressed", on ? "true" : "false");
}

function setStrategyOpen(open: boolean): void {
  const panel = document.querySelector<HTMLElement>("#strategy-panel");
  const toggle = document.querySelector("#strategy-toggle");
  if (!panel) return;
  panel.hidden = !open;
  toggle?.setAttribute("aria-expanded", open ? "true" : "false");
}

function onHudClick(e: Event): boolean {
  const target = e.target as HTMLElement | null;
  const menu = document.querySelector("#strategy-menu");
  const panel = document.querySelector<HTMLElement>("#strategy-panel");
  if (panel && !panel.hidden && menu && target && !menu.contains(target)) setStrategyOpen(false);
  const t = target?.closest("button");
  if (!t) return false;
  if (t.dataset.editor) return false;
  if (t.id === "strategy-toggle") {
    e.preventDefault();
    e.stopImmediatePropagation();
    const open = document.querySelector<HTMLElement>("#strategy-panel");
    setStrategyOpen(!!open?.hidden);
    return true;
  }
  if (
    t.dataset.groupApply != null ||
    t.dataset.groupUpdate != null ||
    t.dataset.groupDelete != null ||
    t.dataset.groupNew != null
  ) {
    e.preventDefault();
    e.stopImmediatePropagation();
    onPlayGroupClick(t);
    return true;
  }
  const all = t.dataset.playAll;
  if (all === "on" || all === "off") {
    e.preventDefault();
    e.stopImmediatePropagation();
    setAllPlays(all === "on");
    paintStrategyToggles();
    return true;
  }
  const play = t.dataset.play as PlayId | undefined;
  if (play && PLAYBOOK.some((row) => row.id === play)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    setPlayActive(play, !playActive(play));
    paintStrategyToggles();
    return true;
  }
  const tapKey =
    t.id ||
    t.dataset.filter ||
    t.dataset.count ||
    t.dataset.diff ||
    t.dataset.bots ||
    t.dataset.levelDelta ||
    t.dataset.devBotsDelta ||
    t.dataset.devDiff ||
    t.dataset.level ||
    "";
  if (tapKey && !freshHudTap(tapKey)) return true;
  if (t.id === "start-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    showModePick();
    return true;
  }
  if (t.id === "menu-levels-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    showLevelPick();
    return true;
  }
  if (t.id === "menu-custom-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    showBotPick();
    return true;
  }
  if (t.id === "menu-mode-back") {
    e.preventDefault();
    e.stopImmediatePropagation();
    showMenuHome();
    return true;
  }
  if (t.id === "menu-levels-back") {
    e.preventDefault();
    e.stopImmediatePropagation();
    showModePick();
    return true;
  }
  const levelId = Number(t.dataset.level || 0);
  if (levelId >= 1 && levelDef(levelId)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    startLevel(resolveLevelStart(levelId, pendingBots, pendingDevDiff));
    return true;
  }
  if (t.id === "menu-dev-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    document.querySelector("#menu-home")?.classList.add("hidden");
    document.querySelector("#menu-dev")?.classList.remove("hidden");
    syncDevPanel();
    return true;
  }
  if (t.id === "menu-dev-close") {
    e.preventDefault();
    e.stopImmediatePropagation();
    showMenuHome();
    return true;
  }
  if (t.id === "dev-start-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    startLevel(resolveLevelStart(pendingLevel, pendingDevBots, pendingDevDiff));
    return true;
  }
  if (t.id === "dev-editor-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    showEditorPick();
    return true;
  }
  if (t.id === "menu-editor-close") {
    e.preventDefault();
    e.stopImmediatePropagation();
    hideMenuPanels();
    document.querySelector("#menu-dev")?.classList.remove("hidden");
    syncDevPanel();
    return true;
  }
  if (t.dataset.editLevelDelta) {
    e.preventDefault();
    e.stopImmediatePropagation();
    pendingEditLevel = clampDevLevel(pendingEditLevel + Number(t.dataset.editLevelDelta));
    syncEditorPanel();
    return true;
  }
  if (t.id === "editor-open-btn" || t.id === "editor-blank-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    void startEditorSession(pendingEditLevel, t.id === "editor-blank-btn");
    return true;
  }
  if (t.dataset.levelDelta) {
    e.preventDefault();
    e.stopImmediatePropagation();
    pendingLevel = clampDevLevel(pendingLevel + Number(t.dataset.levelDelta));
    syncDevPanel();
    return true;
  }
  if (t.dataset.devBotsDelta) {
    e.preventDefault();
    e.stopImmediatePropagation();
    pendingDevBots = Math.max(1, Math.min(4, pendingDevBots + Number(t.dataset.devBotsDelta)));
    syncDevPanel();
    return true;
  }
  const devDiff = t.dataset.devDiff;
  if (devDiff === "easy" || devDiff === "medium" || devDiff === "hard") {
    e.preventDefault();
    e.stopImmediatePropagation();
    pendingDevDiff = devDiff;
    syncDevPanel();
    return true;
  }
  if (t.id === "menu-back") {
    e.preventDefault();
    e.stopImmediatePropagation();
    showModePick();
    return true;
  }
  if (t.id === "menu-diff-back") {
    e.preventDefault();
    e.stopImmediatePropagation();
    showBotPick();
    return true;
  }
  if (t.id === "menu-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    showMenu();
    return true;
  }
  if (t.id === "error-ok") {
    e.preventDefault();
    e.stopImmediatePropagation();
    hideError();
    return true;
  }
  if (t.id === "cancel-wall-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    const game = window.__annexGame;
    const id = Number(document.querySelector<HTMLElement>("#filters")?.dataset.wallId);
    closeCtxMenu();
    if (!game || !game.walls.some((w) => w.id === id)) return true;
    game.disbandWall(id);
    showToast("Wall canceled. Crew heading home.");
    return true;
  }
  if (t.id === "edit-route-btn" || t.id === "cancel-route-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    const game = window.__annexGame;
    const id = Number(document.querySelector<HTMLElement>("#filters")?.dataset.routeId);
    closeCtxMenu();
    if (!game || !Number.isFinite(id)) return true;
    if (t.id === "edit-route-btn") {
      if (game.beginRouteEdit(id)) showToast("Drag the points to reshape the route. Click anywhere else when done.");
    } else if (game.cancelRoute(id)) {
      showToast("Route canceled. Miners finish their trip and head home.");
    }
    return true;
  }
  if (t.id === "auto-transfer-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    const game = window.__annexGame;
    const id = Number(document.querySelector<HTMLElement>("#filters")?.dataset.baseId);
    closeCtxMenu();
    if (!game || !Number.isFinite(id)) return true;
    const r = game.toggleAutoTransferSetup(id);
    if (r === "off") showToast("Auto-transfer off.");
    else if (r === "done") showToast("Auto-transfer on.");
    else openAutoTransferPanel(game);
    return true;
  }
  if (t.dataset.autoTransferDest != null) {
    e.preventDefault();
    e.stopImmediatePropagation();
    const game = window.__annexGame;
    const dest = Number(t.dataset.autoTransferDest);
    if (game?.toggleAutoTransferPickDest(dest)) paintAutoTransferPanel(game);
    return true;
  }
  if (t.id === "auto-transfer-done") {
    e.preventDefault();
    e.stopImmediatePropagation();
    const game = window.__annexGame;
    if (game?.commitAutoTransferPick()) showToast("Auto-transfer on.");
    closeAutoTransferPanel();
    return true;
  }
  if (t.id === "auto-transfer-cancel") {
    e.preventDefault();
    e.stopImmediatePropagation();
    closeAutoTransferPanel();
    return true;
  }
  if (t.id === "replenish-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    const game = window.__annexGame;
    const id = Number(document.querySelector<HTMLElement>("#filters")?.dataset.wallId);
    const wall = game?.walls.find((w) => w.id === id);
    closeCtxMenu();
    if (!game || !wall) return true;
    const on = !wall.replenish;
    game.setWallReplenish(wall.id, on);
    showToast(on ? "Wall will be replenished from the nearest base." : "Wall replenish off.");
    return true;
  }
  if (t.id === "wall-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    closeCtxMenu();
    window.__annexHudActions?.wall?.();
    return true;
  }
  if (t.id === "path-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    window.__annexHudActions?.paths?.();
    return true;
  }
  if (t.id === "range-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    window.__annexHudActions?.bowRange?.();
    return true;
  }
  if (t.id === "ring2-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    window.__annexHudActions?.outerRing?.();
    return true;
  }
  if (t.id === "add-me-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    window.__annexHudActions?.addMe?.();
    return true;
  }
  if (t.id === "add-ai-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    window.__annexHudActions?.addAi?.();
    return true;
  }
  if (t.id === "fog-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    window.__annexHudActions?.fog?.();
    return true;
  }
  if (t.id === "ai-fog-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    window.__annexHudActions?.aiFog?.();
    return true;
  }
  if (t.id === "ai-control-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    window.__annexHudActions?.aiControl?.();
    return true;
  }
  if (t.id === "reset-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    window.__annexHudActions?.restart?.();
    return true;
  }
  if (t.id === "defense-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    window.__annexHudActions?.defense?.();
    return true;
  }
  if (t.id === "restart-btn") {
    e.preventDefault();
    e.stopImmediatePropagation();
    window.__annexHudActions?.restart?.();
    return true;
  }
  const diff = t.dataset.diff;
  if (diff === "easy" || diff === "medium" || diff === "hard") {
    e.preventDefault();
    e.stopImmediatePropagation();
    startMatch(pendingBots, diff);
    return true;
  }
  const filterKey = t.dataset.filter || t.dataset.count;
  if (filterKey) {
    e.preventDefault();
    e.stopImmediatePropagation();
    const game = window.__annexGame;
    if (!game || game.winner) return true;
    const filter = filterKey as SendFilter;
    if (filter !== "all" && filter !== "gunner" && filter !== "troop") return true;
    game.refineSelection(filter);
    syncFilterHud(game);
    closeCtxMenu();
    return true;
  }
  const bots = Number(t.dataset.bots || 0);
  if (bots >= 1 && bots <= 4) {
    e.preventDefault();
    e.stopImmediatePropagation();
    pendingBots = bots;
    showDiffPick();
    return true;
  }
  return false;
}

function chipLabel(kind: "troop" | "gunner", n: number): string {
  const name = kind === "gunner" ? "Bowmen" : "Spearmen";
  return n > 0 ? `${name} (${n})` : name;
}

/**
 * Middle-click menu (mouse). The #filters box (Wall / Spearmen / Bowmen) opens
 * at the click point; picking an option, clicking outside it or Esc closes it.
 * On touch screens the box stays docked bottom-left (no right click there).
 */
function closeAutoTransferPanel(): void {
  const panel = document.querySelector<HTMLElement>("#auto-transfer-panel");
  panel?.classList.add("hidden");
  panel?.setAttribute("hidden", "");
  window.__annexGame?.cancelAutoTransferPick();
}

function paintAutoTransferPanel(game: Game): void {
  const panel = document.querySelector<HTMLElement>("#auto-transfer-panel");
  const box = document.querySelector<HTMLElement>("#auto-transfer-choices");
  const fromId = game.autoTransferPickFrom;
  if (!panel || !box || fromId == null) {
    closeAutoTransferPanel();
    return;
  }
  box.replaceChildren();
  for (const id of game.autoTransferDestOptions(fromId)) {
    const t = game.territories[id];
    if (!t) continue;
    const n = game.baseMenuIndex(id);
    const btn = makeEl("button", undefined, n >= 0 ? `Base ${n + 1}` : `Base`) as HTMLButtonElement;
    btn.type = "button";
    btn.dataset.autoTransferDest = String(id);
    btn.classList.toggle("on", game.autoTransferPickDests.has(id));
    box.appendChild(btn);
  }
  panel.classList.remove("hidden");
  panel.removeAttribute("hidden");
}

function openAutoTransferPanel(game: Game): void {
  paintAutoTransferPanel(game);
}

function openCtxMenu(
  x: number,
  y: number,
  wallId: number | null = null,
  routeId: number | null = null,
  baseId: number | null = null,
): void {
  const box = document.querySelector<HTMLElement>("#filters");
  if (!box) return;
  const game = window.__annexGame;
  if (game) syncFilterHud(game);
  // Over one of your walls: show the wall's options instead.
  let rep = box.querySelector<HTMLButtonElement>("#replenish-btn");
  if (!rep) {
    rep = makeEl("button", "replenish-btn", "Replenish wall");
    rep.type = "button";
    box.appendChild(rep);
  }
  let cancel = box.querySelector<HTMLButtonElement>("#cancel-wall-btn");
  if (!cancel) {
    cancel = makeEl("button", "cancel-wall-btn", "Cancel wall");
    cancel.type = "button";
    box.appendChild(cancel);
  }
  // Over one of your gold routes: edit or cancel it.
  if (!box.querySelector("#edit-route-btn")) box.appendChild(makeEl("button", "edit-route-btn", "Edit route"));
  if (!box.querySelector("#cancel-route-btn")) box.appendChild(makeEl("button", "cancel-route-btn", "Cancel route"));
  let autoBtn = box.querySelector<HTMLButtonElement>("#auto-transfer-btn");
  if (!autoBtn) {
    autoBtn = makeEl("button", "auto-transfer-btn", "Auto-transfer to") as HTMLButtonElement;
    autoBtn.type = "button";
    autoBtn.id = "auto-transfer-btn";
    box.appendChild(autoBtn);
  }
  const wall = wallId != null ? game?.walls.find((w) => w.id === wallId) : undefined;
  const route = !wall && routeId != null ? game?.routes.find((r) => r.id === routeId && !r.closing) : undefined;
  const base =
    !wall && !route && baseId != null && game?.territories[baseId] && game.ownsCommand(game.territories[baseId].owner)
      ? game.territories[baseId]
      : undefined;
  box.classList.toggle("wall-mode", !!wall);
  box.classList.toggle("route-mode", !!route);
  box.classList.toggle("base-mode", !!base);
  if (route) box.dataset.routeId = String(route.id);
  else delete box.dataset.routeId;
  if (wall) {
    box.dataset.wallId = String(wall.id);
    rep.textContent = wall.replenish ? "Replenish wall: On" : "Replenish wall: Off";
    rep.classList.toggle("on", !!wall.replenish);
    rep.setAttribute("aria-pressed", wall.replenish ? "true" : "false");
  } else {
    delete box.dataset.wallId;
  }
  if (base && game) {
    box.dataset.baseId = String(base.id);
    autoBtn.textContent = game.autoTransferMenuLabel(base.id);
    autoBtn.classList.toggle("on", game.autoTransferActive(base.id));
    autoBtn.setAttribute("aria-pressed", game.autoTransferActive(base.id) ? "true" : "false");
  } else {
    delete box.dataset.baseId;
    autoBtn.classList.remove("on");
  }
  if (ctxCloseTimer) {
    clearTimeout(ctxCloseTimer);
    ctxCloseTimer = 0;
  }
  box.classList.remove("ctx-shown");
  box.classList.add("ctx-open");
  // Radial menu: round buttons spaced evenly on a circle around the cursor,
  // first one straight up. The centre is nudged in so nothing leaves the screen.
  const items = Array.from(box.querySelectorAll<HTMLElement>(":scope > button")).filter(
    (b) => getComputedStyle(b).display !== "none",
  );
  const n = Math.max(1, items.length);
  const btn = 66;
  const ring = n <= 2 ? 46 : 54;
  const reach = ring + btn / 2 + 6;
  const cx = Math.max(reach, Math.min(window.innerWidth - reach, x));
  const cy = Math.max(reach, Math.min(window.innerHeight - reach, y));
  items.forEach((b, i) => {
    const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
    b.style.setProperty("--rx", `${Math.cos(a) * ring}px`);
    b.style.setProperty("--ry", `${Math.sin(a) * ring}px`);
    b.style.setProperty("--i", String(i));
    b.style.setProperty("--ri", String(n - 1 - i));
  });
  box.style.setProperty("--ctx-x", `${cx}px`);
  box.style.setProperty("--ctx-y", `${cy}px`);
  box.style.setProperty("--ctx-ring", `${ring}px`);
  // Start collapsed on the cursor, then fly out (CSS transition, staggered).
  void box.offsetWidth;
  box.classList.add("ctx-shown");
}

let ctxCloseTimer = 0;

/** Reverse of the open: buttons fly back into the cursor, then the menu hides. */
function closeCtxMenu(): void {
  const box = document.querySelector<HTMLElement>("#filters");
  if (!box || !box.classList.contains("ctx-open")) return;
  box.classList.remove("ctx-shown");
  if (ctxCloseTimer) clearTimeout(ctxCloseTimer);
  ctxCloseTimer = window.setTimeout(() => {
    ctxCloseTimer = 0;
    if (!box.classList.contains("ctx-shown")) box.classList.remove("ctx-open", "wall-mode", "route-mode", "base-mode");
  }, 220);
}

function ctxMenuOpen(): boolean {
  return !!document.querySelector("#filters.ctx-shown");
}

function makeChip(kind: "troop" | "gunner"): HTMLButtonElement {
  const btn = makeEl("button");
  btn.className = "chip on";
  btn.dataset.filter = kind;
  btn.textContent = chipLabel(kind, 0);
  btn.setAttribute("aria-label", kind === "gunner" ? "Bowmen" : "Soldiers");
  return btn;
}

function buildFilters(): HTMLElement {
  const filters = document.createElement("nav");
  filters.id = "filters";
  filters.className = "side pick-chips hidden";
  filters.append(makeChip("troop"), makeChip("gunner"));
  return filters;
}

function rebuildFilters(filters: HTMLElement): void {
  if (filters.classList.contains("pick-chips") && filters.querySelector("[data-filter='troop']")) return;
  const next = buildFilters();
  filters.replaceWith(next);
}

function syncFilterHud(game: Game): void {
  const filters = document.querySelector<HTMLElement>("#filters");
  if (!filters) return;
  const { troop, gunner } = game.grabCounts();
  const troopBtn = filters.querySelector<HTMLButtonElement>("[data-filter='troop']");
  const gunnerBtn = filters.querySelector<HTMLButtonElement>("[data-filter='gunner']");
  if (troopBtn) {
    troopBtn.textContent = chipLabel("troop", troop);
    troopBtn.classList.remove("gone");
    troopBtn.classList.toggle("on", game.sendFilter === "troop" || game.sendFilter === "all");
    troopBtn.setAttribute("aria-pressed", game.sendFilter === "troop" || game.sendFilter === "all" ? "true" : "false");
  }
  if (gunnerBtn) {
    gunnerBtn.textContent = chipLabel("gunner", gunner);
    gunnerBtn.classList.remove("gone");
    gunnerBtn.classList.toggle("on", game.sendFilter === "gunner" || game.sendFilter === "all");
    gunnerBtn.setAttribute("aria-pressed", game.sendFilter === "gunner" || game.sendFilter === "all" ? "true" : "false");
  }
  filters.classList.remove("hidden");
}

function bindHudClicks(): void {
  window.__annexOnHudClick = onHudClick;
  if (window.__annexHudBound) return;
  window.__annexHudBound = true;
  const dispatch = (e: Event): void => {
    window.__annexOnHudClick?.(e);
  };
  const onTouchButton = (e: Event): void => {
    const btn = (e.target as HTMLElement | null)?.closest("button");
    if (!btn) return;
    if (window.__annexOnHudClick?.(e)) e.preventDefault();
  };
  document.addEventListener("click", dispatch, true);
  document.addEventListener("touchend", onTouchButton, { capture: true, passive: false });
  // A middle click while the menu is open only closes it (no re-open).
  let rightClosed = false;
  window.addEventListener("annex-context", (e) => {
    if (rightClosed) {
      rightClosed = false;
      return;
    }
    if (ctxMenuOpen()) {
      closeCtxMenu();
      return;
    }
    const d = (
      e as CustomEvent<{
        x: number;
        y: number;
        wallId: number | null;
        routeId?: number | null;
        baseId?: number | null;
      }>
    ).detail;
    openCtxMenu(d.x, d.y, d.wallId, d.routeId ?? null, d.baseId ?? null);
  });
  window.addEventListener("annex-auto-transfer-paint", () => {
    const game = window.__annexGame;
    if (game) paintAutoTransferPanel(game);
  });
  // Any press outside the menu closes it (the press still does its own thing).
  document.addEventListener(
    "mousedown",
    (e) => {
      rightClosed = false;
      if (!ctxMenuOpen()) return;
      if (e.button !== 1 && (e.target as HTMLElement | null)?.closest("#filters")) return;
      if (e.button === 1) rightClosed = true;
      closeCtxMenu();
    },
    true,
  );
  // No browser right-click menu anywhere in a match: the release lands on our
  // radial menu (not the canvas), so blocking only on the canvas let it through.
  document.addEventListener(
    "contextmenu",
    (e) => {
      if (document.body.classList.contains("playing") || ctxMenuOpen()) e.preventDefault();
    },
    true,
  );
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    closeCtxMenu();
    closeAutoTransferPanel();
    window.__annexGame?.endRouteEdit();
    window.__annexGame?.closeDepotUi();
  });
}

function showMenu(): void {
  window.__annexStop?.();
  hideLoadScreen();
  document.body.classList.add("menu");
  document.body.classList.remove("playing");
  document.querySelector("#menu")?.classList.remove("hidden");
  document.querySelector("#overlay")?.classList.add("hidden");
  showMenuHome();
  themeToMenu();
}

function showMenuHome(): void {
  hideMenuPanels();
  document.querySelector("#menu-home")?.classList.remove("hidden");
}

function showModePick(): void {
  hideMenuPanels();
  document.querySelector("#menu-mode")?.classList.remove("hidden");
}

function showLevelPick(): void {
  hideMenuPanels();
  renderLevelTiles();
  document.querySelector("#menu-levels")?.classList.remove("hidden");
}

function showBotPick(): void {
  hideMenuPanels();
  document.querySelector("#menu-bots")?.classList.remove("hidden");
}

function showDiffPick(): void {
  hideMenuPanels();
  document.querySelector("#menu-diff")?.classList.remove("hidden");
}

function showEditorPick(): void {
  hideMenuPanels();
  document.querySelector("#menu-editor")?.classList.remove("hidden");
  syncEditorPanel();
}

async function startEditorSession(level: number, blank: boolean): Promise<void> {
  window.__annexStop?.();
  editor?.stop();
  editor = null;
  ensureHud();

  const boardEl = document.querySelector<HTMLCanvasElement>("#game");
  const drawEl = boardEl?.getContext("2d");
  if (!boardEl || !drawEl) {
    showMenu();
    return;
  }

  const layout = blank ? emptyLayout(level) : ((await loadLayout(level)) ?? deriveLayout(level));

  document.body.classList.add("playing", "editing");
  document.body.classList.remove("menu");
  document.querySelector("#menu")?.classList.add("hidden");
  document.querySelector("#overlay")?.classList.add("hidden");
  themeToMatch();
  stripPlayDev();

  const handle = startEditor({
    board: boardEl,
    draw: drawEl,
    layout,
    onToast: showToast,
    onExit: () => {
      editor = null;
      document.body.classList.remove("editing");
      showMenu();
      showEditorPick();
    },
  });
  editor = handle;
  window.__annexStop = () => {
    handle.stop();
    if (editor === handle) editor = null;
    document.body.classList.remove("editing");
  };
}

function startLevel(start: LevelStart): void {
  void launchGame(levelName(start.level), start.bots, start.difficulty, start.level);
}

function startMatch(bots: number, difficulty: Difficulty): void {
  void launchGame("Custom Game", bots, difficulty, 0);
}

const LOAD_MIN_MS = 450;
let loadSession = 0;

function ensureLoadScreen(): void {
  if (document.querySelector("#load-screen")) return;
  const screen = makeEl("div", "load-screen");
  screen.classList.add("hidden");
  const card = document.createElement("div");
  card.className = "load-card";
  card.append(
    makeEl("p", "load-kicker", "Swords · Horses · Kingdoms"),
    makeEl("h2", "load-title", "Loading"),
    (() => {
      const bar = makeEl("div", "load-bar");
      bar.appendChild(makeEl("span", "load-bar-fill"));
      return bar;
    })(),
    makeEl("p", "load-hint", "Loading…"),
  );
  screen.appendChild(card);
  document.body.appendChild(screen);
}

function showLoadScreen(title: string): void {
  ensureLoadScreen();
  const titleEl = document.querySelector("#load-title");
  if (titleEl) titleEl.textContent = title;
  document.querySelector("#load-screen")?.classList.remove("hidden");
  document.body.classList.add("loading");
  document.body.classList.remove("menu");
  document.querySelector("#menu")?.classList.add("hidden");
}

function hideLoadScreen(): void {
  document.querySelector("#load-screen")?.classList.add("hidden");
  document.body.classList.remove("loading");
}

function loadDelay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function launchGame(title: string, bots: number, difficulty: Difficulty, level: number): Promise<void> {
  window.__annexStop?.();
  const token = ++loadSession;
  showLoadScreen(title);
  try {
    await Promise.all([preloadGameArt(), loadDelay(LOAD_MIN_MS)]);
    if (token !== loadSession) return;
    startGame(bots, difficulty, level, () => {
      if (token === loadSession) hideLoadScreen();
    });
  } catch {
    if (token !== loadSession) return;
    hideLoadScreen();
    showToast("Could not load level.");
    showMenu();
  }
}

function startGame(
  bots = 1,
  difficulty: Difficulty = "medium",
  level = 1,
  onReady?: () => void,
): void {
  window.__annexStop?.();
  ensureHud();

  const boardEl = document.querySelector<HTMLCanvasElement>("#game");
  const drawEl = boardEl?.getContext("2d");
  const wallEl = document.querySelector<HTMLButtonElement>("#wall-btn");
  const pathEl = document.querySelector<HTMLButtonElement>("#path-btn");
  const fogEl = document.querySelector<HTMLButtonElement>("#fog-btn");
  const aiFogEl = document.querySelector<HTMLButtonElement>("#ai-fog-btn");
  const aiControlEl = document.querySelector<HTMLButtonElement>("#ai-control-btn");
  const strategyEl = document.querySelector<HTMLSpanElement>("#ai-strategy");
  const defenseEl = document.querySelector<HTMLButtonElement>("#defense-btn");
  const toastEl = document.querySelector("#toast");
  const overlayEl = document.querySelector("#overlay");
  const resultEl = document.querySelector("#result");
  const restartEl = document.querySelector<HTMLButtonElement>("#restart-btn");
  const versionEl = document.querySelector("#version");

  if (
    !boardEl ||
    !drawEl ||
    !wallEl ||
    !pathEl ||
    !fogEl ||
    !aiFogEl ||
    !aiControlEl ||
    !strategyEl ||
    !defenseEl ||
    !toastEl ||
    !overlayEl ||
    !resultEl ||
    !restartEl ||
    !versionEl
  ) {
    showMenu();
    document.body.insertAdjacentHTML("beforeend", "<p style='color:#fff;padding:16px'>Game failed to start.</p>");
    return;
  }

  document.body.classList.add("playing");
  document.body.classList.remove("menu");
  document.querySelector("#menu")?.classList.add("hidden");
  themeToMatch();
  stripPlayDev();

  const board = boardEl;
  const draw = drawEl;
  const wall = wallEl;
  const paths = pathEl;
  const fogBtn = fogEl;
  const aiFogBtn = aiFogEl;
  const aiControlBtn = aiControlEl;
  const strategyHud = strategyEl;
  // Bottom-right: what the AI is doing now + the two strategies before it.
  const recentHud = document.createElement("div");
  recentHud.id = "ai-recent";
  recentHud.setAttribute("aria-live", "polite");
  recentHud.title = "Enemy strategy: now (top) and the two before it";
  document.body.appendChild(recentHud);
  let recent: string[] = [];
  const paintRecent = (): void => {
    recentHud.replaceChildren(
      ...recent.map((text, i) => {
        const row = document.createElement("div");
        row.className = i === 0 ? "ai-recent-row now" : "ai-recent-row";
        row.textContent = text;
        return row;
      }),
    );
    recentHud.hidden = recent.length === 0;
  };
  const noteRecent = (label: string): void => {
    const text = label.split(" \u00b7 ")[0].trim();
    if (!text || recent[0] === text) return;
    recent = [text, ...recent.filter((x) => x !== text)].slice(0, 3);
    paintRecent();
  };
  paintRecent();
  const defense = defenseEl;
  let lastStrategy = "";
  const endScreen = overlayEl;
  const result = resultEl;
  const again = restartEl;
  const version = versionEl;

  const game = new Game(Date.now(), bots, difficulty, level);
  setAiFogShown(null);
  window.__annexGame = game;
  const ais = BOTS.slice(0, game.bots).map((id) => new Commander(id));
  const cam: Camera = fitCamera(1, 1);
  let shownWinner = false;
  let alive = true;
  let snapFullMap = true;

  function resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = window.visualViewport?.width ?? window.innerWidth;
    let h = window.visualViewport?.height ?? window.innerHeight;
    board.style.width = `${w}px`;
    board.style.height = `${h}px`;
    const rect = board.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      w = rect.width;
      h = rect.height;
    }
    board.width = Math.round(w * dpr);
    board.height = Math.round(h * dpr);
    draw.setTransform(dpr, 0, 0, dpr, 0, 0);
    const next = fitCamera(w, h);
    cam.width = next.width;
    cam.height = next.height;
    if (snapFullMap) {
      const home = game.territories.find((t) => t.owner === "player");
      if (home) frameCamera(cam, home.center);
      else {
        cam.scale = next.scale;
        cam.ox = next.ox;
        cam.oy = next.oy;
      }
      snapFullMap = false;
    }
    clampCamera(cam);
  }

  function syncHud(): void {
    if (game.winner && !shownWinner) {
      shownWinner = true;
      result.textContent = game.winner === "player" ? "You win" : "You lose";
      endScreen.classList.remove("hidden");
    }
    defense.disabled = !game.canBuyDefense();
    syncFilterHud(game);
    if (game.aiControl) {
      strategyHud.hidden = false;
      if (lastStrategy !== "__manual__") {
        lastStrategy = "__manual__";
        strategyHud.textContent = "Manual";
      }
    } else if (game.bots < 1) {
      strategyHud.textContent = "";
      strategyHud.hidden = true;
      lastStrategy = "";
    } else {
      strategyHud.hidden = false;
      const lead = ais[0];
      const label = lead?.strategyLabel ?? "";
      if (label !== lastStrategy) {
        lastStrategy = label;
        strategyHud.textContent = label;
        noteRecent(label);
      }
    }
  }

  const onRestart = (): void => {
    game.restart(Date.now(), game.bots);
    for (const ai of ais) ai.reset();
    lastStrategy = "";
    strategyHud.textContent = "";
    recent = [];
    paintRecent();
    shownWinner = false;
    endScreen.classList.add("hidden");
    hideError();
    game.wallMode = false;
    snapFullMap = true;
    resize();
    syncHud();
    syncWall();
    syncAiControl();
    setStrategyOpen(false);
    showToast("Game reset.");
  };

  const syncWall = (): void => {
    wall.classList.toggle("on", game.wallMode);
  };

  const onWall = (): void => {
    if (game.winner) return;
    if (game.wallMode) {
      game.wallMode = false;
      game.endStroke();
      syncWall();
      showToast("Wall canceled.");
      return;
    }
    const mine = game.hasWallPick();
    const bowmen = game.sendFilter === "gunner";
    if (!mine) {
      showToast(bowmen ? "Select bowmen first." : "Select soldiers first.");
      return;
    }
    if (game.wallPickCount() < 1) {
      showToast(bowmen ? "No bowmen to wall." : "No soldiers to wall.");
      return;
    }
    game.wallMode = true;
    syncWall();
    showToast(bowmen ? "Draw a bowman wall line." : "Draw a wall line.");
  };

  const onDefense = (): void => {
    if (game.winner) return;
    const made = game.buyDefense();
    if (made > 0) {
      showToast(made === 1 ? "Bowman ready." : `${made} bowmen ready.`);
    } else {
      showToast("Select a base with 6 soldiers.");
    }
    syncHud();
  };

  const onPaths = (): void => {
    game.showPathfinding = !game.showPathfinding;
    paths.classList.toggle("on", game.showPathfinding);
    showToast(game.showPathfinding ? "Pathfinding lines on." : "Pathfinding lines off.");
  };

  const devToggle = (id: string, on: boolean): void => {
    const btn = document.querySelector<HTMLButtonElement>(`#${id}`);
    btn?.classList.toggle("on", on);
    btn?.setAttribute("aria-pressed", on ? "true" : "false");
  };
  const onBowRange = (): void => {
    game.showBowRange = !game.showBowRange;
    devToggle("range-btn", game.showBowRange);
    showToast(game.showBowRange ? "Bowman range on." : "Bowman range off.");
  };
  const onAddMe = (): void => {
    const n = game.devAddTroops("player", 10);
    showToast(n > 0 ? `+${n} spearmen across your bases.` : "You have no bases.");
  };
  const onAddAi = (): void => {
    const n = game.devAddTroops("bots", 10);
    showToast(n > 0 ? `+${n} spearmen across AI bases.` : "AI has no bases.");
  };
  const onOuterRing = (): void => {
    game.showOuterRing = !game.showOuterRing;
    devToggle("ring2-btn", game.showOuterRing);
    showToast(game.showOuterRing ? "Outer ring on." : "Outer ring off.");
  };

  const syncFog = (): void => {
    const on = playerFogShown();
    fogBtn.classList.toggle("on", on);
    fogBtn.setAttribute("aria-pressed", on ? "true" : "false");
  };

  const onFog = (): void => {
    setPlayerFogShown(!playerFogShown());
    syncFog();
    showToast(playerFogShown() ? "Fog on." : "Fog off.");
  };

  let aiFogLabel = "";
  const syncAiFog = (): void => {
    const active = BOTS.slice(0, game.bots);
    let owner = aiFogShown();
    if (owner && !active.includes(owner)) {
      setAiFogShown(null);
      owner = null;
    }
    const on = owner != null;
    aiFogBtn.classList.toggle("on", on);
    aiFogBtn.setAttribute("aria-pressed", on ? "true" : "false");
    let text = "AI fog";
    let title = "Show an enemy's fog. Dark is unseen. Mid tint is explored and still shows what is happening. Light tint is covered by a base or unit now.";
    if (owner) {
      const share = game.fog.coverage(owner);
      const seen = Math.round(share.seen * 100);
      const sight = Math.round(share.sight * 100);
      const name = AI_FOG_NAME[owner];
      text = `${name} ${seen}% · ${sight}%`;
      title = `${name} has explored ${seen}% and can see what happens there. ${sight}% is under a base or unit right now.`;
    }
    if (text !== aiFogLabel) {
      aiFogLabel = text;
      aiFogBtn.textContent = text;
    }
    aiFogBtn.title = title;
  };

  const onAiFog = (): void => {
    const active = BOTS.slice(0, game.bots);
    if (active.length === 0) {
      showToast("No AI in this match.");
      return;
    }
    const cur = aiFogShown();
    const i = cur ? active.indexOf(cur) : -1;
    const next = active[i + 1] ?? null;
    setAiFogShown(next);
    syncAiFog();
    if (!next) showToast("AI fog off.");
    else {
      const share = game.fog.coverage(next);
      const name = AI_FOG_NAME[next];
      showToast(
        `${name} fog. Explored ${Math.round(share.seen * 100)}% (live). Covered now ${Math.round(share.sight * 100)}%.`,
      );
    }
  };

  const syncAiControl = (): void => {
    const on = game.aiControl;
    aiControlBtn.classList.toggle("on", on);
    aiControlBtn.setAttribute("aria-pressed", on ? "true" : "false");
  };

  const onAiControl = (): void => {
    if (game.bots < 1) {
      showToast("No AI in this match.");
      return;
    }
    const on = game.toggleAiControl();
    syncAiControl();
    showToast(on ? "AI control on — command enemy bases." : "AI control off — bots resumed.");
  };

  syncFog();
  syncAiFog();
  syncAiControl();

  window.__annexHudActions = {
    wall: onWall,
    paths: onPaths,
    bowRange: onBowRange,
    outerRing: onOuterRing,
    addMe: onAddMe,
    addAi: onAddAi,
    fog: onFog,
    aiFog: onAiFog,
    aiControl: onAiControl,
    defense: onDefense,
    restart: onRestart,
  };

  const unbind = bindInput(board, game, cam);
  window.addEventListener("resize", resize);
  window.visualViewport?.addEventListener("resize", resize);
  resize();

  version.textContent = `v${localVersion().version}`;
  if (window.__annexJustUpdated) {
    showToast(`Updated to v${window.__annexJustUpdated}`);
    window.__annexJustUpdated = undefined;
  }

  let last = performance.now();
  function loop(now: number): void {
    if (!alive) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    game.update(dt);
    const note = game.pullNotice();
    if (note) {
      if (note.startsWith("You can't")) showError(note);
      else showToast(note);
    }
    if (!game.aiControl) {
      for (const ai of ais) ai.tick(game, dt);
    }
    render(draw, game, cam);
    syncHud();
    syncWall();
    syncAiFog();
    syncAiControl();
    syncGoldHud(game, cam, board);
    requestAnimationFrame(loop);
  }

  window.__annexStop = () => {
    alive = false;
    if (window.__annexGame === game) window.__annexGame = undefined;
    window.__annexHudActions = undefined;
    unbind();
    window.removeEventListener("resize", resize);
    window.visualViewport?.removeEventListener("resize", resize);
  };

  render(draw, game, cam);
  onReady?.();
  requestAnimationFrame(loop);
}

/** Files changed on disk since this page loaded (dev server only). */
const pendingUpdates = new Set<string>();

/** Update button in the top bar: shows how many files changed; reloads on press. */
function showUpdateReady(file: string): void {
  pendingUpdates.add(file || `change ${pendingUpdates.size + 1}`);
  const top = document.querySelector("#hud .top");
  if (!top) return;
  let btn = document.querySelector<HTMLButtonElement>("#update-ready-btn");
  if (!btn) {
    btn = makeEl("button", "update-ready-btn") as HTMLButtonElement;
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!btn) return;
      btn.disabled = true;
      btn.textContent = "Updating\u2026";
      // A full reload pulls every changed file, not just the latest one.
      window.location.reload();
    });
    const actions = top.querySelector(".actions");
    if (actions) actions.prepend(btn);
    else top.appendChild(btn);
  }
  const n = pendingUpdates.size;
  btn.textContent = "Update";
  const badge = makeEl("span", "", String(n));
  badge.className = "update-count";
  btn.appendChild(badge);
  btn.title = `${n} file${n === 1 ? "" : "s"} changed: ${[...pendingUpdates].slice(-6).join(", ")}`;
}

function bindUpdateReady(): void {
  if (!import.meta.hot) return;
  import.meta.hot.on("annex:update-ready", (data) => showUpdateReady(data?.file ?? ""));
}

/* ---------- Phone controls: Select / deselect bar and hold menu ---------- */

function touchBar(): HTMLElement {
  let bar = document.querySelector<HTMLElement>("#touch-bar");
  if (bar) return bar;
  bar = makeEl("div", "touch-bar");
  const select = makeEl("button", "touch-select-btn", "Select") as HTMLButtonElement;
  select.setAttribute("aria-pressed", "false");
  select.title = "Arm one selection: your next tap or drag selects";
  const clear = makeEl("button", "touch-deselect-btn", "\u2715") as HTMLButtonElement;
  clear.setAttribute("aria-label", "Deselect");
  bar.append(select, clear);
  for (const b of [select, clear]) {
    b.addEventListener("touchstart", (e) => e.stopPropagation(), { passive: true });
    b.addEventListener("mousedown", (e) => e.stopPropagation());
  }
  select.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    setSelectArmed(!touchUi.selectArmed);
  });
  clear.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const game = window.__annexGame;
    if (!game) return;
    game.releaseSelection();
    game.closeDepotUi();
    game.endRouteEdit();
    setSelectArmed(false);
  });
  document.body.appendChild(bar);
  return bar;
}

function closeTouchMenu(): void {
  document.querySelector("#touch-menu")?.remove();
}

/** Hold-to-open menu on phones: wall or route options, else draw-a-wall and deselect. */
function openTouchMenu(d: { x: number; y: number; wallId: number | null; routeId: number | null }): void {
  closeTouchMenu();
  const game = window.__annexGame;
  if (!game) return;
  const menu = makeEl("div", "touch-menu");
  const add = (label: string, run: () => void): void => {
    const b = makeEl("button", "", label) as HTMLButtonElement;
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeTouchMenu();
      run();
    });
    menu.appendChild(b);
  };
  const wall = d.wallId != null ? game.walls.find((w) => w.id === d.wallId) : undefined;
  const route = !wall && d.routeId != null ? game.routes.find((r) => r.id === d.routeId && !r.closing) : undefined;
  if (wall) {
    add(wall.replenish ? "Replenish: On" : "Replenish: Off", () => {
      const on = !wall.replenish;
      game.setWallReplenish(wall.id, on);
      showToast(on ? "Wall will be replenished from the nearest base." : "Wall replenish off.");
    });
    add("Cancel wall", () => {
      game.disbandWall(wall.id);
      showToast("Wall canceled. Crew heading home.");
    });
  } else if (route) {
    add("Edit route", () => {
      if (game.beginRouteEdit(route.id)) showToast("Drag the points to reshape the route. Tap anywhere else when done.");
    });
    add("Cancel route", () => {
      if (game.cancelRoute(route.id)) showToast("Route canceled. Miners finish their trip and head home.");
    });
  } else {
    add("Draw wall", () => window.__annexHudActions?.wall?.());
    add("Deselect", () => {
      game.releaseSelection();
      game.closeDepotUi();
      setSelectArmed(false);
    });
  }
  menu.style.left = `${Math.max(8, Math.min(window.innerWidth - 170, d.x - 75))}px`;
  menu.style.top = `${Math.max(8, Math.min(window.innerHeight - 140, d.y - 110))}px`;
  for (const ev of ["touchstart", "mousedown"]) menu.addEventListener(ev, (e) => e.stopPropagation());
  document.body.appendChild(menu);
}

function bindTouchUi(): void {
  window.addEventListener("annex-select-armed", (e) => {
    const on = (e as CustomEvent<{ on: boolean }>).detail.on;
    const btn = document.querySelector<HTMLButtonElement>("#touch-select-btn");
    if (!btn) return;
    btn.classList.toggle("on", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
  });
  window.addEventListener("annex-touch-menu", (e) => {
    openTouchMenu((e as CustomEvent<{ x: number; y: number; wallId: number | null; routeId: number | null }>).detail);
  });
  // Any touch outside the menu closes it.
  document.addEventListener(
    "touchstart",
    (e) => {
      if (!(e.target as HTMLElement | null)?.closest("#touch-menu")) closeTouchMenu();
    },
    { capture: true, passive: true },
  );
}

function boot(): void {
  bindUpdateReady();
  bindTouchUi();
  touchBar();
  try {
    clearLegacyOtaCache();
    bindHudClicks();
    ensureHud();
    bindTheme();
    const ver = document.querySelector("#menu-ver");
    if (ver) ver.textContent = `v${localVersion().version}`;
    if (!document.body.classList.contains("playing")) showMenu();
  } catch {
    bindHudClicks();
    showMenu();
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot, { once: true });
} else {
  boot();
}
