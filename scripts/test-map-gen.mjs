import { createLevel1Map, createMap } from "../src/game/map.ts";
import { BASE_RADIUS, MAP_EDGE_PAD, RING_GAP, START_MIN_DIST, WORLD_H, WORLD_W, ringRadius } from "../src/game/config.ts";
import { isBot } from "../src/game/types.ts";

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const ring = ringRadius(BASE_RADIUS);
const minCenter = ring * 2 + RING_GAP - 2;
const edge = ring + MAP_EDGE_PAD;
/** Player home vs each AI home. Three bots on the 1920 map can sit a little under the preferred half-map gap. */
const factionMin = START_MIN_DIST * 0.45;

const level1Spots = new Set();
const ringGap = ring * 2 + RING_GAP;
const startInset = edge + ring * 0.75;
for (let seed = 0; seed < 40; seed++) {
  const t = createLevel1Map(seed * 7919 + 3);
  const player = t.find((x) => x.owner === "player");
  const ai = t.find((x) => x.owner === "ai1");
  const neutrals = t.filter((x) => x.owner === "neutral");
  assert(player && ai && neutrals.length === 2, "level 1 keeps two sides and two neutrals");
  level1Spots.add(`${Math.round(player.center.x / 90)},${Math.round(player.center.y / 90)}`);
  const apart = dist(player.center, ai.center);
  assert(apart >= 640, `level 1 opponents too close ${apart.toFixed(0)}`);
  for (const home of [player, ai]) {
    assert(
      home.center.x >= startInset - 8 && home.center.x <= WORLD_W - startInset + 8,
      "level 1 start sits on the side edge",
    );
    assert(home.center.y >= startInset - 8, "level 1 start sits on the top edge");
  }
  for (const n of neutrals) {
    for (const home of [player, ai]) {
      const d = dist(home.center, n.center);
      assert(d >= ringGap - 2, `level 1 neutral ring overlaps a start (${d.toFixed(0)})`);
    }
  }
  const lean = (n) => {
    const dp = dist(n.center, player.center);
    const da = dist(n.center, ai.center);
    return (dp - da) / (dp + da);
  };
  const l1 = lean(neutrals[0]);
  const l2 = lean(neutrals[1]);
  assert(Math.sign(l1) !== Math.sign(l2) || Math.min(Math.abs(l1), Math.abs(l2)) <= 0.3, "level 1 neutrals are not a double grab");
  assert(Math.abs(l1 + l2) <= 0.7, "level 1 neutrals are not too lopsided");
  for (let i = 0; i < t.length; i++) {
    for (let j = i + 1; j < t.length; j++) {
      const d = dist(t[i].center, t[j].center);
      const need = ringRadius(t[i].radius) + ringRadius(t[j].radius) + RING_GAP - 2;
      assert(d >= need, `level 1 rings overlap ${i}/${j} d=${d.toFixed(0)}`);
    }
  }
}
assert(level1Spots.size >= 8, "level 1 player spawn should scatter with the seed");

for (let seed = 0; seed < 48; seed++) {
  for (const bots of [1, 2, 3]) {
    const territories = createMap(900_000 + seed, bots, "medium", 0);
    assert(territories.length >= 8, `seed ${seed} bots ${bots}: too few bases`);

    for (let i = 0; i < territories.length; i++) {
      const c = territories[i].center;
      const rim = ringRadius(territories[i].radius);
      assert(c.x >= edge - 2 && c.x <= WORLD_W - edge + 2, `base ${i} x out of bounds`);
      assert(c.y >= edge - 2 && c.y <= WORLD_H - edge + 2, `base ${i} y out of bounds`);
      assert(c.x - rim >= MAP_EDGE_PAD - 2, `base ${i} perimeter clips west`);
      assert(c.y - rim >= MAP_EDGE_PAD - 2, `base ${i} perimeter clips north`);
      assert(c.x + rim <= WORLD_W - MAP_EDGE_PAD + 2, `base ${i} perimeter clips east`);
      assert(c.y + rim <= WORLD_H - MAP_EDGE_PAD + 2, `base ${i} perimeter clips south`);
    }

    for (let i = 0; i < territories.length; i++) {
      for (let j = i + 1; j < territories.length; j++) {
        const d = dist(territories[i].center, territories[j].center);
        const need = ringRadius(territories[i].radius) + ringRadius(territories[j].radius) + RING_GAP - 2;
        assert(d >= need, `seed ${seed} bots ${bots}: rings overlap ${i}/${j} d=${d} need=${need}`);
      }
    }

    const player = territories.find((t) => t.owner === "player");
    assert(player, "missing player");
    for (const t of territories) {
      if (!isBot(t.owner)) continue;
      const d = dist(player.center, t.center);
      assert(d >= factionMin, `seed ${seed} bots ${bots}: faction starts too close ${d} < ${factionMin}`);
    }

  }
}

console.log("map generation tests passed");