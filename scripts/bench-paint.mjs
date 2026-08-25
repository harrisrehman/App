// Frame-rate harness. Drives the running dev server in headless Chrome, walks
// the menu into a match, stuffs the roster to a few sizes, and reports the real
// frame interval plus a CPU profile so hot functions are named rather than
// guessed. Engine cost is measured separately, so the remainder is render+HUD.
//
//   npm run dev                       # note the port it prints
//   node scripts/bench-paint.mjs http://localhost:5173/
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const URL_ = process.argv[2] ?? "http://localhost:5173/";
const CHROME =
  process.env.CHROME_PATH ?? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
// Randomised so a leftover instance from a previous run cannot hold the port.
const PORT = 9400 + Math.floor(Math.random() * 500);
const BUDGET_MS = 16.7;
const ROSTERS = [100, 200, 400];

const profileDir = mkdtempSync(join(tmpdir(), "annex-bench-"));
const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--window-size=430,932",
    "--force-device-scale-factor=1",
    "--mute-audio",
    "about:blank",
  ],
  { stdio: "ignore" },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function findTarget() {
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch {}
    await sleep(300);
  }
  throw new Error("headless Chrome never came up");
}

const target = await findTarget();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.onopen = res;
  ws.onerror = rej;
});

let msgId = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (!msg.id || !pending.has(msg.id)) return;
  const { resolve, reject } = pending.get(msg.id);
  pending.delete(msg.id);
  if (msg.error) reject(new Error(JSON.stringify(msg.error)));
  else resolve(msg.result);
};
function send(method, params = {}) {
  const id = ++msgId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}
async function evaluate(expression) {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "eval threw");
  return r.result.value;
}

await send("Runtime.enable");
await send("Page.enable");
// Attach before navigating; navigating an attached target detaches the session.
await send("Page.navigate", { url: URL_ });
await sleep(1500);
await evaluate(`new Promise(r => {
  const t0 = Date.now();
  const t = () => (document.readyState === "complete" || Date.now() - t0 > 15000) ? r(1) : setTimeout(t, 100);
  t();
})`);

/** Vite HMR can reload the page mid-run, dropping the match back to the menu. */
async function ensureGame() {
  for (let attempt = 0; attempt < 5; attempt++) {
    if (await evaluate(`!!window.__annexGame`)) return;
    await evaluate(`(async () => {
      const wait = ms => new Promise(r => setTimeout(r, ms));
      for (const sel of ["#start-btn", "#menu-custom-btn", "[data-bots='4']", "[data-diff='hard']"]) {
        document.querySelector(sel)?.click();
        await wait(500);
      }
    })()`);
    await evaluate(`new Promise(r => {
      const t0 = Date.now();
      const t = () => window.__annexGame ? r(1) : (Date.now() - t0 > 8000 ? r(0) : setTimeout(t, 150));
      t();
    })`);
  }
  throw new Error(`game never booted; is the dev server up at ${URL_} ?`);
}
await ensureGame();
await sleep(2000);

const stock = (want) =>
  evaluate(`(() => {
    const g = window.__annexGame;
    const owned = g.territories.filter(t => t.owner !== "neutral");
    let guard = 0;
    while (g.soldiers.length < ${want} && guard++ < ${want} * 8) {
      for (const t of owned) { if (g.soldiers.length >= ${want}) break; g.spawnSoldier(t); }
    }
    return { roster: g.soldiers.length, bases: g.territories.length };
  })()`);

/** Frame interval sampled from inside rAF while the page's own loop runs. */
const frameStats = (ms = 2500) =>
  evaluate(`new Promise(res => {
    const gaps = [];
    let prev = performance.now();
    const t0 = prev;
    function tick(now) {
      gaps.push(now - prev);
      prev = now;
      if (now - t0 < ${ms}) return requestAnimationFrame(tick);
      const s = gaps.slice(2).sort((a, b) => a - b);
      res({
        p50: s[Math.floor(s.length * 0.5)],
        p95: s[Math.floor(s.length * 0.95)],
        worst: s[s.length - 1],
        fps: 1000 / (s.reduce((a, b) => a + b, 0) / s.length),
        roster: window.__annexGame.soldiers.length,
      });
    }
    requestAnimationFrame(tick);
  })`);

const updateCost = () =>
  evaluate(`(() => {
    const g = window.__annexGame;
    const t = [];
    for (let i = 0; i < 60; i++) { const a = performance.now(); g.update(1/60); t.push(performance.now() - a); }
    t.sort((a, b) => a - b);
    return t[Math.floor(t.length / 2)];
  })()`);

console.log(`\nheadless Chrome, 430x932, 60fps budget = ${BUDGET_MS} ms/frame\n`);
for (const want of ROSTERS) {
  await ensureGame();
  const s = await stock(want);
  await sleep(600);
  const f = await frameStats();
  const engine = await updateCost();
  console.log(
    `roster ${String(f.roster).padStart(4)} on ${s.bases} bases:  ${f.fps.toFixed(1)} fps   ` +
      `frame p50 ${f.p50.toFixed(1)} ms  p95 ${f.p95.toFixed(1)}  worst ${f.worst.toFixed(1)}\n` +
      `              engine ${engine.toFixed(2)} ms   render+hud ~${(f.p50 - engine).toFixed(1)} ms` +
      `   ${f.p50 > BUDGET_MS + 0.8 ? "<-- BELOW 60FPS" : "ok"}`,
  );
}

console.log(`\ncollecting CPU profile at ${ROSTERS[ROSTERS.length - 1]} soldiers...`);
await send("Profiler.enable");
await send("Profiler.setSamplingInterval", { interval: 100 });
await send("Profiler.start");
await sleep(4000);
const { profile } = await send("Profiler.stop");

const byId = new Map(profile.nodes.map((n) => [n.id, n]));
const selfSamples = new Map();
for (const id of profile.samples) {
  const node = byId.get(id);
  if (!node) continue;
  const cf = node.callFrame;
  const file = (cf.url || "").split("/").pop() ?? "";
  const key = `${cf.functionName || "(anonymous)"}  [${file}:${cf.lineNumber + 1}]`;
  selfSamples.set(key, (selfSamples.get(key) ?? 0) + 1);
}
const total = profile.samples.length;
const durMs = (profile.endTime - profile.startTime) / 1000;
console.log(`profile: ${total} samples over ${durMs.toFixed(0)} ms\n\nhottest by self time:`);
for (const [key, n] of [...selfSamples].sort((a, b) => b[1] - a[1]).slice(0, 18)) {
  const perFrame = (n / total) * durMs / (durMs / BUDGET_MS);
  console.log(`   ${((n / total) * 100).toFixed(1).padStart(5)}%  ${perFrame.toFixed(2).padStart(6)} ms/frame  ${key}`);
}

ws.close();
chrome.kill();
await sleep(400);
try {
  rmSync(profileDir, { recursive: true, force: true });
} catch {}
