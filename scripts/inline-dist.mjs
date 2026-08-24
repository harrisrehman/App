import { readFileSync, writeFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));

let html = readFileSync("dist/index.html", "utf8");
html = html
  .replace(
    /<script type="module" crossorigin src="\.\/assets\/([^"]+)"><\/script>/,
    (_m, file) => `<script>${readFileSync(`dist/assets/${file}`, "utf8")}</script>`,
  )
  .replace(
    /<script type="module" src="\.\/assets\/([^"]+)"><\/script>/,
    (_m, file) => `<script>${readFileSync(`dist/assets/${file}`, "utf8")}</script>`,
  )
  .replace(
    /<script src="\.\/assets\/([^"]+)"><\/script>/,
    (_m, file) => `<script>${readFileSync(`dist/assets/${file}`, "utf8")}</script>`,
  )
  .replace(
    /<link rel="stylesheet" crossorigin href="\.\/assets\/([^"]+)">/,
    (_m, file) => `<style>${readFileSync(`dist/assets/${file}`, "utf8")}</style>`,
  )
  .replace(
    /<link rel="stylesheet" href="\.\/assets\/([^"]+)">/,
    (_m, file) => `<style>${readFileSync(`dist/assets/${file}`, "utf8")}</style>`,
  );

html = html.replaceAll("url(../fonts/", "url(./fonts/");
html = html.replaceAll("url('../fonts/", "url('./fonts/");
html = html.replaceAll('url("../fonts/', 'url("./fonts/');
html = html.replaceAll("url(../menu/", "url(./menu/");
html = html.replaceAll("url('../menu/", "url('./menu/");
html = html.replaceAll('url("../menu/', 'url("./menu/');
html = html.replace(/(<p id="menu-ver">)v[^<]+(<\/p>)/, `$1v${pkg.version}$2`);
html = html.replace(/(<span id="version">)v[^<]+(<\/span>)/, `$1v${pkg.version}$2`);

writeFileSync("dist/annex.html", html);
writeFileSync("dist/index.html", html);
console.log(`wrote dist/annex.html and dist/index.html (${html.length} bytes, v${pkg.version})`);
