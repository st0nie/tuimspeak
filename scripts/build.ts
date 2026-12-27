#!/usr/bin/env bun
/**
 * Full release packager for macOS:
 *   1. Builds GUI assets + Ultralight TuimSpeak.app
 *   2. Compiles src/main.ts into standalone tuimspeak-core binary
 *   3. Copies tuimspeak-core, ts-connector, tuim-audio into dist/TuimSpeak.app/Contents/MacOS/
 */
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const root = resolve(import.meta.dir, "..");
const distDir = join(root, "dist");
const appDest = join(distDir, "TuimSpeak.app");
const macosDest = join(appDest, "Contents", "MacOS");

function run(cmd: string, args: string[]) {
  const res = spawnSync(cmd, args, { stdio: "inherit", cwd: root });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

// Ensure native Rust helpers exist
const nativeRelease = join(root, "native", "target", "release");
if (!existsSync(join(nativeRelease, "ts-connector")) || !existsSync(join(nativeRelease, "tuim-audio"))) {
  run("bun", ["run", join(root, "scripts", "build-native.ts")]);
}

// Build UI + Ultralight host bundle
run("bun", ["run", join(root, "scripts", "build-gui.ts")]);

// Copy bundle to dist/TuimSpeak.app
mkdirSync(distDir, { recursive: true });
rmSync(appDest, { recursive: true, force: true });
cpSync(join(root, "native", "gui", "build", "TuimSpeak.app"), appDest, { recursive: true });

// Compile standalone Bun backend binary into TuimSpeak.app/Contents/MacOS/tuimspeak-core
const hostTarget = `bun-darwin-${process.arch === "arm64" ? "arm64" : "x64"}` as Bun.Build.CompileTarget;
const coreOut = join(macosDest, "tuimspeak-core");
console.log(`\n==> Compiling standalone backend -> ${coreOut}`);
const buildRes = await Bun.build({
  entrypoints: [join(root, "src", "main.ts")],
  compile: { target: hostTarget, outfile: coreOut },
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
});
if (!buildRes.success) {
  for (const log of buildRes.logs) console.error(log);
  process.exit(1);
}

// Bundle Rust helpers next to executable
for (const bin of ["ts-connector", "tuim-audio"]) {
  const src = join(nativeRelease, bin);
  const dst = join(macosDest, bin);
  copyFileSync(src, dst);
  chmodSync(dst, 0o755);
}

// Ad-hoc sign inside-out so helper binaries (especially tuim-audio) share com.tuimspeak.macos
// instead of getting random auto-generated signing IDs (so macOS Control Center resolves our app icon).
const frameworksDir = join(appDest, "Contents", "Frameworks");
if (existsSync(frameworksDir)) {
  spawnSync("sh", ["-c", `find "${frameworksDir}" -name '*.dylib' -exec codesign --force --sign - {} +`], {
    stdio: "inherit",
  });
}
for (const bin of ["tuimspeak-core", "ts-connector", "tuim-audio"]) {
  spawnSync(
    "codesign",
    ["--force", "--sign", "-", "--identifier", "com.tuimspeak.macos", join(macosDest, bin)],
    { stdio: "inherit" },
  );
}
spawnSync("codesign", ["--force", "--sign", "-", appDest], { stdio: "inherit" });

// Refresh LaunchServices & IconServices registration so Control Center / Dock pick up AppIcon.icns immediately
spawnSync(
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
  ["-f", appDest],
  { stdio: "ignore" },
);

console.log(`\nDone! Launch with:\n  open "${appDest}"\n  # or demo mode:\n  "${join(macosDest, "TuimSpeak")}" --demo`);
