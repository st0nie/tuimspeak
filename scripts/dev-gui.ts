#!/usr/bin/env bun
/**
 * Dev launcher: rebuilds UI assets & incremental Ultralight host, then runs TuimSpeak.app
 * with forwarded arguments (e.g. `bun run dev --demo`).
 */
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const root = resolve(import.meta.dir, "..");
const buildRes = spawnSync("bun", ["run", join(root, "scripts", "build-gui.ts")], { stdio: "inherit", cwd: root });
if (buildRes.status !== 0) process.exit(buildRes.status ?? 1);

const exe = join(root, "native", "gui", "build", "TuimSpeak.app", "Contents", "MacOS", "TuimSpeak");
const runRes = spawnSync(exe, Bun.argv.slice(2), {
  stdio: "inherit",
  cwd: root,
  env: { ...process.env, TUIMSPEAK_PROJECT_DIR: root },
});
process.exit(runRes.status ?? 0);
