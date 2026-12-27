#!/usr/bin/env bun
/**
 * Builds the native macOS Ultralight host (TuimSpeak.app) with CMake.
 * Requires the Ultralight SDK in native/ultralight-sdk/ (or ULTRALIGHT_SDK_DIR).
 */
import { copyFileSync, cpSync, existsSync, mkdirSync } from "node:fs";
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

// 1. Ensure macOS AppIcon.icns & Assets.car exist and build web frontend assets
const icnsSrc = join(guiSrc, "resources", "AppIcon.icns");
const carSrc = join(guiSrc, "resources", "Assets.car");
if (!existsSync(icnsSrc) || !existsSync(carSrc)) {
  run("bun", ["run", join(root, "scripts", "build-icon.ts")]);
}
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

// Always sync latest frontend assets & AppIcon.icns into the bundle (CMake POST_BUILD only fires when C++ relinks).
const bundleResources = join(guiBuild, "TuimSpeak.app", "Contents", "Resources");
const bundleAssets = join(bundleResources, "assets");
mkdirSync(bundleAssets, { recursive: true });
cpSync(join(root, "gui", "dist"), bundleAssets, { recursive: true });
if (existsSync(icnsSrc)) {
  copyFileSync(icnsSrc, join(bundleResources, "AppIcon.icns"));
}
if (existsSync(carSrc)) {
  copyFileSync(carSrc, join(bundleResources, "Assets.car"));
}

console.log(`Built Ultralight app bundle -> ${join(guiBuild, "TuimSpeak.app")}`);
