import { rolldown } from "rolldown";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

const bundler = await rolldown({ input: "src/game/engine.ts", platform: "node", logLevel: "silent" });
const { output } = await bundler.generate({ format: "esm" });
const { Game, territoryTapHit, perimeterRadius } = await import(
  `data:text/javascript;base64,${Buffer.from(output[0].code).toString("base64")}`
);

function boot() {
  const g = new Game(20260825, 1, "medium", 1);
  const home = g.territories.find((t) => t.owner === "player");
  assert(home, "player base");
  g.devAddTroops("player", 14); // matches start with 0 units
  for (let i = 0; i < 360 && g.freeGarrison(home.id).length < 6; i++) g.update(1 / 60);
  assert(g.freeGarrison(home.id).length >= 6, "muster");
  assert(g.convertGunner(home.id, "player"), "train a bowman");
  return { g, home };
}

{
  const { g, home } = boot();
  const spears = g.soldiers.filter((s) => s.owner === "player" && s.kind === "troop" && s.wallId == null);
  const bows = g.soldiers.filter((s) => s.owner === "player" && s.kind === "gunner");
  assert(spears.length >= 4, "enough spears");
  assert(bows.length >= 1, "a bowman");

  g.pickUnits([...spears.slice(0, 4), bows[0]]);
  const counts = g.grabCounts();
  assert(counts.troop === 4, `grab 4 spears, got ${counts.troop}`);
  assert(counts.gunner === 1, `grab 1 bow, got ${counts.gunner}`);
  assert(g.sendFilter === "all", "circle starts unfiltered");
  assert(g.picked.size === 5, "mixed grab is fully picked");

  g.refineSelection("troop");
  assert(g.sendFilter === "troop", "chip narrows to spears");
  assert([...g.picked].every((id) => g.soldiers.find((s) => s.id === id)?.kind === "troop"), "only spears picked");
  assert(g.grabCounts().gunner === 1, "bow chip still counts the original grab");

  g.refineSelection("troop");
  assert(g.sendFilter === "all", "same chip restores the grab");
  assert(g.picked.size === 5, "restored mixed pick");

  g.refineSelection("gunner");
  assert(g.sendFilter === "gunner", "other chip switches from the original grab");
  assert(g.picked.size === 1, "only the bowman");

  g.releaseSelection();
  assert(g.sendFilter === "gunner", "clearing keeps the bow filter");
  assert(g.grabCounts().troop === 0 && g.grabCounts().gunner === 0, "chips die with the selection");
  assert(g.picked.size === 0, "nothing left picked");

  g.selectBase(home.id);
  const baseGrab = g.grabCounts();
  assert(baseGrab.troop + baseGrab.gunner > 0, "tapping a base fills the grab");
  assert(g.sendFilter === "gunner", "base tap keeps bows selected");
  assert([...g.picked].every((id) => g.soldiers.find((s) => s.id === id)?.kind === "gunner"), "base tap picks bows only");
}

{
  const { g } = boot();
  const a = g.territories.find((t) => t.owner === "player");
  const path = [
    { x: a.center.x - 80, y: a.center.y - 80 },
    { x: a.center.x + 80, y: a.center.y + 80 },
  ];
  g.sendFilter = "gunner";
  g.selectFromStroke(path);
  assert(g.sendFilter === "gunner", "a new box keeps the bow filter");
  assert([...g.picked].every((id) => g.soldiers.find((s) => s.id === id)?.kind === "gunner"), "box does not pick spears while bows stay on");
  assert(g.grabCounts().troop > 0, "spears stay in the grab so the chip can be changed");
}

{
  const { g, home } = boot();
  const first = g.territories.find((t) => t.id !== home.id);
  const second = g.territories.find((t) => t.id !== home.id && t.id !== first.id);
  assert(first && second, "map has two send targets");
  const pool = g.sendPool(home.id, "troop").slice(0, 3);
  assert(pool.length >= 2, "enough spears to march");
  g.pickUnits(pool);
  assert(g.sendSelected(first.id), "first send launches");
  const marching = pool.map((s) => g.soldiers.find((x) => x.id === s.id));
  assert(marching.every((s) => s.state === "march" && s.toId === first.id), "troops march to first base");
  g.pickUnits(marching);
  assert(g.picked.size === marching.length, "marching troops stay pickable");
  assert(g.sendSelected(second.id), "picked marchers reroute");
  for (const s of marching) {
    assert(s.toId === second.id, "rerouted troop aims at the new base");
    assert(s.state === "march", "reroute keeps them marching");
  }
}

{
  const { g, home } = boot();
  const dest = g.territories.find((t) => t.id !== home.id);
  assert(dest, "map has a send target");
  const spear = g.sendPool(home.id, "troop")[0];
  assert(spear, "a spear to send");
  g.send(home.id, dest.id, "troop");
  const marcher = g.soldiers.find((s) => s.id === spear.id);
  assert(marcher?.state === "march", "spear is en route");
  assert(g.pickAt(marcher.x, marcher.y), "tap picks a marching soldier");
  assert(g.picked.has(marcher.id), "marcher is in the pick");
}

{
  const { g, home } = boot();
  const troops = g.sendPool(home.id, "troop").slice(0, 3);
  assert(troops.length >= 2, "spears for point march");
  g.selectBase(home.id);
  const inward = home.center.x > 960 ? -1 : 1;
  const goal = { x: home.center.x + inward * 220, y: home.center.y + 40 };
  assert(g.sendToPoint(goal), "selection marches to a map point");
  const marching = troops.map((s) => g.soldiers.find((x) => x.id === s.id));
  assert(marching.every((s) => s?.state === "march" && s.marchPt != null), "troops aim at the point not a base");
  assert(marching.every((s) => s.toId == null), "point march has no base target");
  for (let i = 0; i < 420; i++) g.update(1 / 60);
  // Natural arrival: each unit gets its own jittered slot and stops a little
  // short of it, so a 3-unit group settles within ~2 body gaps of the tap.
  assert(marching.every((s) => dist(s, goal) < 32 && s.state !== "march"), "troops reach the tapped location");
  assert(marching.every((s) => s.state === "idle" && s.marchPt), "troops hold the tapped location");
  for (let i = 0; i < 180; i++) g.update(1 / 60);
  assert(marching.every((s) => dist(s, goal) < 32), "troops stay at the tapped location");
}

{
  const { g, home } = boot();
  const all = g.sendPool(home.id, "troop");
  assert(all.length >= 4, "garrison to partial-select");
  const s0 = all[0];
  const pad = 14;
  const path = [
    { x: s0.x - pad, y: s0.y - pad },
    { x: s0.x + pad, y: s0.y + pad },
  ];
  g.selectFromStroke(path);
  const inBox = all.filter((s) => s.x >= path[0].x && s.x <= path[1].x && s.y >= path[0].y && s.y <= path[1].y);
  assert(inBox.length < all.length, "fixture leaves troops outside the lasso");
  assert(g.picked.size >= 1 && g.picked.size <= inBox.length, "ring lasso takes only boxed troops");
  assert(g.picked.size < all.length, "perimeter lasso does not grab whole base");
  assert(g.pickAt(s0.x, s0.y), "single tap selects one soldier");
  assert(g.picked.size === 1, "tap does not grab every overlapping unit");
}

{
  const { g, home } = boot();
  const rim = {
    x: home.center.x + perimeterRadius(home) - 4,
    y: home.center.y,
  };
  assert(territoryTapHit(rim, home), "tap on garrison ring counts as the base");
  assert(
    territoryTapHit({ x: home.center.x, y: home.center.y }, home),
    "tap on fort art counts as the base",
  );
}

{
  const { g, home } = boot();
  const enemy = g.territories.find((t) => t.id !== home.id && t.owner !== "player");
  assert(enemy, "enemy to march on");
  g.selectBase(home.id);
  assert(g.picked.size > 0, "base tap picks garrison");
  assert(g.tapTarget(enemy.id), "one tap on enemy sends selected garrison");
  const marching = g.soldiers.filter(
    (s) => s.owner === "player" && s.state === "march" && s.toId === enemy.id,
  );
  assert(marching.length > 0, "troops march after single enemy tap");
}

{
  const { g, home } = boot();
  const spear = g.sendPool(home.id, "troop")[0];
  assert(spear, "spear to recall");
  g.pickUnits([spear]);
  const s = g.soldiers.find((x) => x.id === spear.id);
  s.x = home.center.x + 180;
  s.y = home.center.y;
  s.state = "idle";
  s.marchPt = { x: s.x, y: s.y };
  s.toId = null;
  assert(g.tapTarget(home.id), "one tap on home sends a unit that is standing off the base");
  assert(s.state === "march" && s.toId === home.id, "recall aims at the tapped base");
}

{
  const { g, home } = boot();
  const enemy = g.territories.find((t) => t.id !== home.id && t.owner !== "player");
  assert(enemy, "enemy to march on");
  const spear = g.sendPool(home.id, "troop")[0];
  assert(spear, "spear");
  g.pickUnits([spear]);
  assert(g.sendSelected(enemy.id), "march out");
  const marcher = g.soldiers.find((s) => s.id === spear.id);
  assert(marcher?.toId === enemy.id, "en route");
  assert(g.sendSelected(home.id), "tap home sends troops back");
  assert(marcher.toId === home.id, "recall aims at home base");
}

{
  const { g, home } = boot();
  const pool = g.sendPool(home.id, "all");
  assert(pool.length >= 4, "pool for highlight threshold");
  g.pickUnits(pool.slice(0, 1));
  assert(!g.baseHighlighted(home.id), "one troop does not highlight the fort");
  const half = Math.floor(pool.length / 2);
  g.pickUnits(pool.slice(0, half));
  assert(!g.baseHighlighted(home.id), "half or fewer does not highlight");
  g.pickUnits(pool.slice(0, half + 1));
  assert(g.baseHighlighted(home.id), "more than half highlights the fort");
  g.selectBase(home.id);
  assert(g.baseHighlighted(home.id), "whole-base select highlights");
}

{
  const { g, home } = boot();
  const extra = g.territories.find((t) => t.id !== home.id);
  assert(extra, "second territory for transfer");
  extra.owner = "player";
  const others = g.autoTransferDestOptions(home.id);
  assert(others.length >= 1, "another owned base for transfer");
  assert(!g.autoTransferActive(home.id), "starts off");
  if (others.length === 1) {
    assert(g.toggleAutoTransferSetup(home.id) === "done", "two bases skips picker");
    assert(g.autoTransferActive(home.id), "auto-transfer on");
    assert(g.toggleAutoTransferSetup(home.id) === "off", "toggle turns off");
  } else {
    assert(g.toggleAutoTransferSetup(home.id) === "pick", "many bases open picker");
    g.toggleAutoTransferPickDest(others[0]);
    assert(g.commitAutoTransferPick(), "commit destinations");
    assert(g.autoTransferActive(home.id), "active after commit");
  }
}

console.log("select tests passed");
