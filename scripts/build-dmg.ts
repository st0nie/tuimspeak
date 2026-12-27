#!/usr/bin/env bun
/**
 * Packages dist/TuimSpeak.app into a distributable macOS DMG installer
 * containing TuimSpeak.app and an Applications symlink.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { VERSION } from "../src/version.ts";

const root = resolve(import.meta.dir, "..");
const distDir = join(root, "dist");
const appSrc = join(distDir, "TuimSpeak.app");

if (!existsSync(appSrc)) {
  const build = spawnSync("bun", ["run", join(root, "scripts", "build.ts")], { stdio: "inherit", cwd: root });
  if (build.status !== 0) process.exit(build.status ?? 1);
}

const arch = process.arch === "arm64" ? "arm64" : "x64";
const dmgOut = join(distDir, `TuimSpeak-${VERSION}-${arch}.dmg`);
rmSync(dmgOut, { force: true });

const stage = mkdtempSync(join(tmpdir(), "tuimspeak-dmg-"));
try {
  const volRoot = join(stage, "TuimSpeak");
  mkdirSync(volRoot, { recursive: true });
  cpSync(appSrc, join(volRoot, "TuimSpeak.app"), { recursive: true });
  symlinkSync("/Applications", join(volRoot, "Applications"));

  console.log(`\n==> Creating DMG -> ${dmgOut}`);
  const res = spawnSync(
    "hdiutil",
    [
      "create",
      "-volname",
      "TuimSpeak",
      "-srcfolder",
      volRoot,
      "-ov",
      "-format",
      "UDZO",
      "-imagekey",
      "zlib-level=9",
      dmgOut,
    ],
    { stdio: "inherit" },
  );
  if (res.status !== 0) process.exit(res.status ?? 1);

  console.log(`\nDone! Shareable macOS DMG -> ${dmgOut}`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
