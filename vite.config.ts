import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";

const LEVEL_DIR = resolve(process.cwd(), "levels");

function levelFile(id: number): string {
  return resolve(LEVEL_DIR, `level-${String(id).padStart(2, "0")}.json`);
}

export default defineConfig({
  base: "./",
  server: {
    host: true,
    port: 5173,
  },
  build: {
    outDir: "dist",
    sourcemap: true,
    cssCodeSplit: false,
    modulePreload: false,
    assetsInlineLimit: 4096,
    rollupOptions: {
      output: {
        format: "iife",
        inlineDynamicImports: true,
        entryFileNames: "assets/game.js",
      },
    },
  },
  plugins: [
    {
      // No instant reload on every save. Changed files are announced to the game,
      // which shows an Update button; pressing it reloads with every edit so far.
      name: "update-on-demand",
      apply: "serve",
      configureServer(server) {
        // Vite force-reloads the page on its own for some changes (index.html,
        // which every version bump rewrites, and anything else outside the module
        // graph), after plugin hooks run. Turn every such reload into the same
        // "update ready" notice so nothing ever resets a running game; the
        // Update button is the only thing that reloads.
        const hot = server.environments.client.hot;
        const send = hot.send.bind(hot) as (...args: unknown[]) => void;
        (hot as { send: (...args: unknown[]) => void }).send = (...args: unknown[]) => {
          const payload = args[0] as { type?: string; path?: string; triggeredBy?: string } | undefined;
          if (payload && typeof payload === "object" && payload.type === "full-reload") {
            const from = String(payload.triggeredBy ?? payload.path ?? "page").replace(/\\/g, "/");
            send({
              type: "custom",
              event: "annex:update-ready",
              data: { file: from.split("/").slice(-2).join("/") },
            });
            return;
          }
          send(...args);
        };
      },
      hotUpdate({ file, modules }) {
        if (this.environment.name !== "client") return;
        const path = file.replace(/\\/g, "/");
        const watched = path.includes("/src/") || path.includes("/public/");
        if (!watched && modules.length === 0) return;
        this.environment.hot.send({
          type: "custom",
          event: "annex:update-ready",
          data: { file: path.split("/").slice(-2).join("/") },
        });
        return [];
      },
    },
    {
      // Lets the in-game level editor read and write levels/level-NN.json during dev.
      name: "level-store",
      apply: "serve",
      configureServer(server) {
        server.middlewares.use("/__levels", (req, res) => {
          const id = Number((req.url ?? "").replace(/^\//, "").split("?")[0]);
          if (!Number.isInteger(id) || id < 1 || id > 999) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: "bad level id" }));
            return;
          }
          res.setHeader("content-type", "application/json");
          if (req.method === "GET") {
            const file = levelFile(id);
            if (!existsSync(file)) {
              res.statusCode = 404;
              res.end(JSON.stringify({ error: "not saved yet" }));
              return;
            }
            res.end(readFileSync(file, "utf8"));
            return;
          }
          if (req.method === "POST") {
            let body = "";
            req.on("data", (chunk) => {
              body += chunk;
            });
            req.on("end", () => {
              try {
                const parsed = JSON.parse(body) as unknown;
                mkdirSync(LEVEL_DIR, { recursive: true });
                writeFileSync(levelFile(id), `${JSON.stringify(parsed, null, 2)}\n`);
                res.end(JSON.stringify({ ok: true, file: `levels/level-${String(id).padStart(2, "0")}.json` }));
              } catch {
                res.statusCode = 400;
                res.end(JSON.stringify({ error: "bad json" }));
              }
            });
            return;
          }
          res.statusCode = 405;
          res.end(JSON.stringify({ error: "method not allowed" }));
        });
      },
    },
    {
      name: "classic-script",
      apply: "build",
      transformIndexHtml(html) {
        return html
          .replaceAll(`type="module" crossorigin `, "")
          .replaceAll(`type="module" `, "")
          .replaceAll(" crossorigin", "");
      },
    },
  ],
});
