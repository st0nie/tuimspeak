#!/usr/bin/env bun
/**
 * Builds the native macOS Ultralight host (TuimSpeak.app) with CMake.
 * Requires the Ultralight SDK in native/ultralight-sdk/ (or ULTRALIGHT_SDK_DIR).
 */
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const root = resolve(import.meta.dir, "..");
const sdkDir = process.env.ULTRALIGHT_SDK_DIR || join(root, "native", "ultralight-sdk");
const guiSrc = join(root, "native", "gui");
const guiBuild = join(guiSrc, "build");

if (!existsSync(join(sdkDir, "lib", "cmake", "Ultralight", "UltralightConfig.cmake"))) {
  console.error(`Ultralight SDK not found at ${sdkDir}. Set ULTRALIGHT_SDK_DIR or extract the SDK to native/ultralight-sdk/.`);
  process.exit(1);
}

function run(cmd: string, args: string[]) {
  const res = spawnSync(cmd, args, { stdio: "inherit", cwd: root });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

// 1. Build web frontend assets first so CMake POST_BUILD copies them into TuimSpeak.app/Contents/Resources/assets
run("bun", ["run", join(root, "scripts", "build-ui.ts")]);

// 2. Configure & build native macOS Ultralight app bundle
run("cmake", [
  "-S",
  guiSrc,
  "-B",
  guiBuild,
  `-DCMAKE_PREFIX_PATH=${sdkDir}`,
  "-DCMAKE_BUILD_TYPE=Release",
]);
run("cmake", ["--build", guiBuild, "-j8"]);

// Always sync latest frontend assets into the bundle (CMake POST_BUILD only fires when C++ relinks).
const bundleAssets = join(guiBuild, "TuimSpeak.app", "Contents", "Resources", "assets");
mkdirSync(bundleAssets, { recursive: true });
cpSync(join(root, "gui", "dist"), bundleAssets, { recursive: true });

console.log(`Built Ultralight app bundle -> ${join(guiBuild, "TuimSpeak.app")}`);
