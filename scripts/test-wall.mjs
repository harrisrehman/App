// Drives the real engine, not a mirror: the bug this guards against was a
// filter inside formWallFor, which a reimplementation would never reproduce.
import { rolldown } from "rolldown";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const bundler = await rolldown({ input: "src/game/engine.ts", platform: "node", logLevel: "silent" });
const { output } = await bundler.generate({ format: "esm" });
const { Game, baseStrikeRange, garrisonRest, spawnFronts, spawnSlotAim } = await import(
  `data:text/javascript;base64,${Buffer.from(output[0].code).toString("base64")}`
);

/** Straight line clear of the base, long enough to pass MIN_WALL_LEN. */
function wallPath(base, offset) {
  const y = base.center.y - base.radius - offset;
  return [
    { x: base.center.x - 100, y },
    { x: base.center.x, y },
    { x: base.center.x + 100, y },
  ];
}

function boot() {
  const g = new Game(20260825, 1, "medium", 1);
  const home = g.territories.find((t) => t.owner === "player");
  assert(home, "seeded map gives the player a base");
  g.devAddTroops("player", 12); // matches start with 0 units
  for (let i = 0; i < 240 && g.garrison(home.id).length < 12; i++) g.update(1 / 60);
  assert(g.garrison(home.id).length >= 6, "player base musters a crew to post");
  return { g, home };
}

// A posted crew, re-selected where it stands, moves to a freshly drawn wall.
{
  const { g, home } = boot();
  const first = wallPath(home, 70);
  assert(g.formWallFor("player", home.id, first, 4, "troop"), "first wall forms");
  const wallA = g.walls[g.walls.length - 1];
  const crew = g.soldiers.filter((s) => s.wallId === wallA.id);
  assert(crew.length >= 1, "first wall is manned");

  // What a tap or lasso actually records: picked crew plus their home base.
  g.pickUnits(crew);
  g.wallMode = true;
  g.sendFilter = "all";

  const second = wallPath(home, 150);
  assert(g.formWall(second), "a wall crew can be sent to a second wall");
  const wallB = g.walls[g.walls.length - 1];
  assert(wallB.id !== wallA.id, "the second wall is a new wall");
  for (const s of crew) {
    const now = g.soldiers.find((x) => x.id === s.id);
    assert(now.wallId === wallB.id, "every posted soldier moved to the new wall");
  }
  assert(
    !g.walls.some((w) => w.id === wallA.id),
    "the wall the crew abandoned is cleared off the map",
  );
}

// The crew that was picked is the crew that marches; idle garrison stays put.
{
  const { g, home } = boot();
  const first = wallPath(home, 70);
  assert(g.formWallFor("player", home.id, first, 3, "troop"), "first wall forms");
  const wallA = g.walls[g.walls.length - 1];
  const crew = g.soldiers.filter((s) => s.wallId === wallA.id);
  const idle = g.soldiers.filter((s) => s.homeId === home.id && s.wallId == null);
  assert(idle.length >= 1, "base still holds unposted troops");

  g.pickUnits(crew);
  g.wallMode = true;
  g.sendFilter = "all";
  assert(g.formWall(wallPath(home, 150)), "second wall forms from the posted crew");
  const wallB = g.walls[g.walls.length - 1];
  for (const s of idle) {
    const now = g.soldiers.find((x) => x.id === s.id);
    assert(now.wallId !== wallB.id, "unpicked garrison is not dragged onto the new wall");
  }
}

// Picked units still walking to a map point join the wall (they used to be
// left out with their order cleared, which sent them walking home).
{
  const { g, home } = boot();
  const goal = { x: home.center.x + 180, y: home.center.y + 40 };
  const marching = g.sendPool(home.id, "troop").slice(0, 4);
  assert(marching.length >= 2, "enough spears to split march and wall");
  g.pickUnits(marching);
  assert(g.sendToPoint(goal), "send part of the garrison to a map point");
  for (const s of marching) {
    const now = g.soldiers.find((x) => x.id === s.id);
    assert(now?.marchPt, "marchers keep a point order");
  }
  const wallers = g.sendPool(home.id, "troop").filter((s) => s.wallId == null);
  assert(wallers.length >= 2, "home still has troops to wall");
  g.pickUnits([...marching.map((s) => g.soldiers.find((x) => x.id === s.id)), ...wallers]);
  g.wallMode = true;
  g.sendFilter = "troop";
  assert(g.formWall(wallPath(home, 90)), "wall forms from the picked troops");
  const wall = g.walls[g.walls.length - 1];
  for (const s of marching) {
    const now = g.soldiers.find((x) => x.id === s.id);
    assert(!now.marchPt, "marchers drop the stale point order");
    assert(now.wallId === wall.id, "picked marchers join the wall");
    assert(now.toId == null, "marchers do not head home");
  }
}

// Bots draft from the free garrison, so a posted soldier must stay put for them.
{
  const { g, home } = boot();
  assert(g.formWallFor("player", home.id, wallPath(home, 70), 3, "troop"), "first wall forms");
  const wallA = g.walls[g.walls.length - 1];
  const crew = g.soldiers.filter((s) => s.wallId === wallA.id).map((s) => s.id);
  assert(g.formWallFor("player", home.id, wallPath(home, 150), 3, "troop"), "second wall forms");
  const wallB = g.walls[g.walls.length - 1];
  for (const id of crew) {
    const now = g.soldiers.find((x) => x.id === id);
    assert(now.wallId === wallA.id, "a count-only draft leaves posted soldiers alone");
  }
  assert(wallB.id !== wallA.id, "both walls stand");
}

// A tap on a posted soldier must pick the crew, not the nearby home base.
{
  const { g, home } = boot();
  assert(g.formWallFor("player", home.id, wallPath(home, 70), 4, "troop"), "wall forms for tap pick");
  const wallA = g.walls[g.walls.length - 1];
  const crew = g.soldiers.filter((s) => s.wallId === wallA.id);
  const posted = crew[0];
  g.sendFilter = "all";
  g.clearSelection();
  assert(g.pickWallCrew(posted.x, posted.y), "tap on a wall soldier picks that crew");
  assert(g.picked.has(posted.id), "the tapped soldier is in the pick");
  for (const s of crew) {
    assert(g.picked.has(s.id), "tap on one posted soldier picks the whole wall");
  }
  g.wallMode = true;
  assert(g.formWall(wallPath(home, 150)), "tapped wall crew can form a new wall");
  const wallB = g.walls[g.walls.length - 1];
  assert(g.soldiers.find((s) => s.id === posted.id).wallId === wallB.id, "tapped soldier moved");
}

// Posted spearmen, once picked, march to another base instead of staying posted.
{
  const { g, home } = boot();
  assert(g.formWallFor("player", home.id, wallPath(home, 70), 4, "troop"), "wall forms for a send");
  const wallA = g.walls[g.walls.length - 1];
  const crew = g.soldiers.filter((s) => s.wallId === wallA.id);
  assert(crew.length >= 1, "wall is manned");
  const dest = g.territories.find((t) => t.id !== home.id);
  assert(dest, "map has a destination base");
  g.pickUnits(crew);
  assert(g.sendSelected(dest.id), "picked wall crew sends to another base");
  for (const s of crew) {
    const now = g.soldiers.find((x) => x.id === s.id);
    assert(now.state === "march", "posted spearman leaves the wall");
    assert(now.wallId == null, "wall post is cleared");
    assert(now.toId === dest.id, "march aims at the dest");
  }
}

// Tapping a dest with a wall pick must send, not reselect the home.
{
  const { g, home } = boot();
  assert(g.formWallFor("player", home.id, wallPath(home, 70), 4, "troop"), "wall forms for tap send");
  const wallA = g.walls[g.walls.length - 1];
  const crew = g.soldiers.filter((s) => s.wallId === wallA.id);
  const dest = g.territories.find((t) => t.owner !== "player") ?? g.territories.find((t) => t.id !== home.id);
  assert(dest, "map has a tap dest");
  g.pickUnits(crew);
  assert(g.tapTarget(dest.id), "tap dest sends the wall crew");
  for (const s of crew) {
    const now = g.soldiers.find((x) => x.id === s.id);
    assert(now.state === "march" && now.toId === dest.id, "tap dest marches wall troops off the line");
  }
}

// Garrison faces enemy bases: about 70% on that side, 30% on the other sides.
{
  const one = spawnFronts([0]);
  assert(one.length === 1 && Math.abs(one[0].half - Math.PI / 2) < 0.02, "one enemy uses the facing half");
  assert(spawnFronts([0, 0.25]).length === 1, "enemies on the same side share a front");
  const opp = spawnFronts([0, Math.PI]);
  assert(opp.length === 2, "opposite enemies are two fronts");
  let left = 0;
  let right = 0;
  let other = 0;
  for (let i = 0; i < 40; i++) {
    const pick = spawnSlotAim(opp, i);
    if (!pick) other += 1;
    else if (Math.cos(pick.angle) > 0.5) right += 1;
    else if (Math.cos(pick.angle) < -0.5) left += 1;
  }
  assert(other === 12, `30% of spawns stay off the fronts (${other})`);
  assert(left >= 10 && right >= 10, `facing spawns cover both enemies (${left}/${right})`);

  const g = new Game(20260825, 1, "medium", 1);
  const home = g.territories.find((t) => t.owner === "player");
  assert(home, "seeded map gives the player a base");
  const foe =
    g.territories.find((t) => t.owner !== "player" && t.owner !== "neutral") ??
    g.territories.find((t) => t.id !== home.id);
  assert(foe, "map has a threat to face");
  g.devAddTroops("player", 8); // matches start with 0 units
  const fx = foe.center.x - home.center.x;
  const fy = foe.center.y - home.center.y;
  const troops = g.soldiers.filter(
    (s) => s.homeId === home.id && s.kind === "troop" && s.wallId == null,
  );
  assert(troops.length >= 4, "home has a spawn ring");
  const xs = troops.map((s) => s.restX);
  const ys = troops.map((s) => s.restY);
  assert(Math.max(...xs) - Math.min(...xs) > 15, "seed troops scatter on x");
  assert(Math.max(...ys) - Math.min(...ys) > 15, "seed troops scatter on y");
  let toward = 0;
  for (const s of troops) {
    const dx = s.restX - home.center.x;
    const dy = s.restY - home.center.y;
    if (dx * fx + dy * fy > 0) toward += 1;
  }
  // Spawn sides follow only enemy bases this side has discovered (no fog
  // leak). At game start the foe is still unknown, so the ring is even.
  const known = g.fog.seesBase(home.owner, foe);
  const lo = known ? 0.6 : 0.2;
  const hi = known ? 0.85 : 0.8;
  assert(
    toward >= Math.round(troops.length * lo) && toward <= Math.round(troops.length * hi),
    `seed troops ${known ? "mostly face the known enemy" : "spread evenly (enemy not discovered)"} (${toward}/${troops.length})`,
  );

  const before = g.soldiers.length;
  for (let i = 0; i < 30; i++) {
    home.spawnAcc = 999;
    g.update(1 / 60);
  }
  const spawned = g.soldiers
    .slice(before)
    .filter((s) => s.homeId === home.id && s.kind === "troop" && s.wallId == null);
  assert(spawned.length >= 20, "timer spawn adds troops");
  let spawnToward = 0;
  for (const s of spawned) {
    const dx = s.restX - home.center.x;
    const dy = s.restY - home.center.y;
    if (dx * fx + dy * fy > 0) spawnToward += 1;
  }
  const known2 = g.fog.seesBase("player", foe);
  const lo2 = known2 ? 0.55 : 0.2;
  assert(
    spawnToward >= Math.floor(spawned.length * lo2) &&
      spawnToward <= Math.ceil(spawned.length * 0.85),
    `timer spawns ${known2 ? "mostly face the known enemy" : "spread (enemy not discovered)"} (${spawnToward}/${spawned.length})`,
  );

  const taken = [];
  for (let i = 0; i < 8; i++) taken.push(garrisonRest(home, taken, foe.center));
  for (let i = 0; i < taken.length; i++) {
    for (let j = i + 1; j < taken.length; j++) {
      assert(dist(taken[i], taken[j]) >= 11, "threat-facing rest slots overlap");
    }
    const dx = taken[i].x - home.center.x;
    const dy = taken[i].y - home.center.y;
    assert(dx * fx + dy * fy > 0, "garrisonRest stays on the threat side");
  }
}

// A replenishing wall with every defender gone is canceled: no line, replenish off.
{
  const { g, home } = boot();
  assert(g.formWallFor("player", home.id, wallPath(home, 70), 3, "troop"), "wall forms");
  const wall = g.walls[g.walls.length - 1];
  assert(g.setWallReplenish(wall.id, true), "turn replenishing on");
  const crew = g.soldiers.filter((s) => s.wallId === wall.id);
  assert(crew.length >= 2, "wall is manned");
  for (const s of crew) {
    if (wall.replenish) wall.owed = (wall.owed ?? 0) + 1;
  }
  const dead = new Set(crew.map((s) => s.id));
  g.soldiers = g.soldiers.filter((s) => !dead.has(s.id));
  g["pruneWalls"]();
  assert(!g.walls.some((w) => w.id === wall.id), "depleted wall is removed");
  assert(wall.replenish !== true, "replenish is turned off");
  assert((wall.owed ?? 0) === 0, "owed refills are cleared");
}

// Bowmen from garrison and an old wall can crew one new wall together.
{
  const { g, home } = boot();
  for (let i = 0; i < 360 && g.freeGarrison(home.id).length < 12; i++) g.update(1 / 60);
  assert(g.convertGunner(home.id, "player"), "train first bowman");
  for (let i = 0; i < 360 && g.freeGarrison(home.id).length < 6; i++) g.update(1 / 60);
  assert(g.convertGunner(home.id, "player"), "train second bowman");
  const bows = g.soldiers.filter((s) => s.owner === "player" && s.kind === "gunner");
  assert(bows.length >= 2, "two bowmen ready");
  const posted = bows[0];
  const idle = bows.find((s) => s.id !== posted.id);
  assert(idle, "one bowman stays at the base");

  g.pickUnits([posted]);
  assert(g.formWallFor("player", home.id, wallPath(home, 70), 1, "gunner"), "first bowman wall");
  const wallA = g.walls[g.walls.length - 1];
  assert(g.soldiers.find((s) => s.id === posted.id).wallId === wallA.id, "posted");

  g.releaseSelection();
  g.sendFilter = "gunner";
  assert(g.pickAt(idle.x, idle.y), "tap base bowman");
  assert(g.picked.has(idle.id), "base bowman picked");
  assert(g.pickAt(posted.x, posted.y), "tap wall bowman");
  assert(g.picked.has(posted.id), "wall bowman added");
  assert(g.picked.size === 2, "both bowmen picked");

  g.wallMode = true;
  assert(g.formWall(wallPath(home, 150)), "mixed pick forms a new bowman wall");
  const wallB = g.walls[g.walls.length - 1];
  assert(wallB.id !== wallA.id, "new wall");
  assert(g.soldiers.find((s) => s.id === idle.id).wallId === wallB.id, "base bow moved");
  assert(g.soldiers.find((s) => s.id === posted.id).wallId === wallB.id, "wall bow moved");
}

// A line in the garrison ring or near an enemy fort is valid (not the whole perimeter disk).
{
  const { g, home } = boot();
  const enemy =
    g.territories.find((t) => t.owner !== "player" && t.owner !== "neutral") ??
    g.territories.find((t) => t.id !== home.id);
  assert(enemy, "map has another base");
  const farY = home.center.y + 220;
  const ringPath = [
    { x: home.center.x - 70, y: farY },
    { x: home.center.x + 70, y: farY },
  ];
  assert(
    g.formWallFor("player", home.id, ringPath, 3, "troop"),
    "wall can post outside the home fort but inside the old perimeter ring",
  );
  const nearEnemy = [
    { x: enemy.center.x - 80, y: enemy.center.y + enemy.radius + 28 },
    { x: enemy.center.x + 80, y: enemy.center.y + enemy.radius + 28 },
  ];
  assert(g.formWallFor("player", home.id, nearEnemy, 3, "troop"), "wall can post near an enemy base");
}

// Marching home re-rolls a garrison slot instead of hugging the old rest point.
{
  const { g, home } = boot();
  const s = g.sendPool(home.id, "troop")[0];
  assert(s, "troop to reinforce");
  const reach = baseStrikeRange(home);
  s.state = "march";
  s.toId = home.id;
  s.x = home.center.x + reach - 10;
  s.y = home.center.y;
  g.update(1 / 60);
  assert(s.state === "eject", "friendly arrival starts spawn-style eject");
  assert(s.homeId === home.id, "still homed at that base");
}

// Edge defenders on a long wall engage a center breach, not only nearby bodies.
{
  const { g, home } = boot();
  const aiHome = g.territories.find((t) => t.owner === "ai1");
  assert(aiHome, "seeded map has an AI base");
  const y = home.center.y - home.radius - 90;
  const longPath = [
    { x: home.center.x - 200, y },
    { x: home.center.x, y },
    { x: home.center.x + 200, y },
  ];
  assert(g.formWallFor("player", home.id, longPath, 10, "troop"), "long wall forms");
  const wall = g.walls[g.walls.length - 1];
  for (let i = 0; i < 600; i++) g.update(1 / 60);
  const crew = g.soldiers.filter((s) => s.wallId === wall.id && s.kind === "troop");
  assert(crew.length >= 6, "long wall has a front rank");
  const edgeL = crew.reduce((a, b) => (a.restX < b.restX ? a : b));
  const edgeR = crew.reduce((a, b) => (a.restX > b.restX ? a : b));
  assert(dist(edgeL, edgeR) > 120, "edge soldiers are far from each other");
  const mid = { x: home.center.x, y: y + 6 };
  const nextId = Math.max(...g.soldiers.map((s) => s.id)) + 1;
  g.soldiers.push({
    id: nextId,
    owner: "ai1",
    homeId: aiHome.id,
    wallId: null,
    x: mid.x,
    y: mid.y,
    state: "march",
    toId: home.id,
    slot: 0,
    ejectT: 0,
    strikeT: 0,
    fromX: mid.x,
    fromY: mid.y,
    toX: mid.x,
    toY: mid.y,
    restX: mid.x,
    restY: mid.y,
    hp: 1,
    poly: [{ x: 0, y: 0 }],
    kind: "troop",
    shootAcc: 0,
    aimId: null,
    faceX: 1,
    faceY: 0,
    avoidId: null,
    avoidSide: 0,
    lockId: null,
  });
  g.fog.stamp("player", mid.x, mid.y, 240);
  g.update(1 / 30);
  assert(edgeL.state === "defend", "left edge wall defender reacts to a center breach");
  assert(edgeR.state === "defend", "right edge wall defender reacts to a center breach");
}

console.log("wall tests passed");

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
