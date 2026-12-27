#!/usr/bin/env bun
/**
 * Bundles the HTML/CSS/TS frontend from gui/ into gui/dist/.
 */
import { copyFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const outDir = join(root, "gui", "dist");
mkdirSync(outDir, { recursive: true });

const result = await Bun.build({
  entrypoints: [join(root, "gui", "src", "app.ts")],
  outdir: outDir,
  target: "browser",
  format: "iife",
  minify: false,
  naming: "app.js",
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

copyFileSync(join(root, "gui", "index.html"), join(outDir, "index.html"));
copyFileSync(join(root, "gui", "styles.css"), join(outDir, "styles.css"));
copyFileSync(join(root, "native", "gui", "resources", "AppIcon.svg"), join(outDir, "logo.svg"));
console.log(`Built GUI assets -> ${outDir}`);
