#!/usr/bin/env bun
/**
 * Full release packager for macOS:
 *   1. Builds GUI assets + Ultralight TuimSpeak.app
 *   2. Compiles src/main.ts into standalone tuimspeak-core binary
 *   3. Bundles ts-connector into Contents/MacOS/ and tuim-audio inside an LSUIElement
 *      Helper .app bundle (Contents/Helpers/TuimSpeak Audio.app) with AppIcon so
 *      macOS Control Center displays the real TuimSpeak icon for microphone usage.
 */
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const root = resolve(import.meta.dir, "..");
const distDir = join(root, "dist");
const appDest = join(distDir, "TuimSpeak.app");
const contentsDest = join(appDest, "Contents");
const macosDest = join(contentsDest, "MacOS");
const resourcesDest = join(contentsDest, "Resources");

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

// Bundle ts-connector next to executable
copyFileSync(join(nativeRelease, "ts-connector"), join(macosDest, "ts-connector"));
chmodSync(join(macosDest, "ts-connector"), 0o755);

// Package tuim-audio inside a proper LSUIElement Helper .app bundle with AppIcon.icns & Assets.car
// so macOS Control Center Microphone Mode resolves the real TuimSpeak icon instead of a generic blueprint.
const helperApp = join(contentsDest, "Helpers", "TuimSpeak Audio.app");
const helperMacos = join(helperApp, "Contents", "MacOS");
const helperRes = join(helperApp, "Contents", "Resources");
mkdirSync(helperMacos, { recursive: true });
mkdirSync(helperRes, { recursive: true });
copyFileSync(join(nativeRelease, "tuim-audio"), join(helperMacos, "tuim-audio"));
chmodSync(join(helperMacos, "tuim-audio"), 0o755);
for (const iconFile of ["AppIcon.icns", "Assets.car"]) {
  const src = join(resourcesDest, iconFile);
  if (existsSync(src)) copyFileSync(src, join(helperRes, iconFile));
}
writeFileSync(
  join(helperApp, "Contents", "Info.plist"),
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleExecutable</key>
  <string>tuim-audio</string>
  <key>CFBundleIdentifier</key>
  <string>com.tuimspeak.macos.audio</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>TuimSpeak</string>
  <key>CFBundleDisplayName</key>
  <string>TuimSpeak</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon.icns</string>
  <key>CFBundleIconName</key>
  <string>AppIcon</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.2.0</string>
  <key>CFBundleVersion</key>
  <string>4</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSMicrophoneUsageDescription</key>
  <string>TuimSpeak needs microphone access for TeamSpeak voice chat and Apple Voice Processing.</string>
</dict>
</plist>
`,
);

// Ad-hoc sign inside-out cleanly: Frameworks -> Helper .app -> MacOS binaries -> outer TuimSpeak.app
const frameworksDir = join(contentsDest, "Frameworks");
if (existsSync(frameworksDir)) {
  spawnSync("sh", ["-c", `find "${frameworksDir}" -name '*.dylib' -exec codesign --force --sign - {} +`], {
    stdio: "inherit",
  });
}
spawnSync("codesign", ["--force", "--sign", "-", helperApp], { stdio: "inherit" });
for (const bin of ["tuimspeak-core", "ts-connector"]) {
  spawnSync("codesign", ["--force", "--sign", "-", join(macosDest, bin)], { stdio: "inherit" });
}
spawnSync("codesign", ["--force", "--sign", "-", appDest], { stdio: "inherit" });

// Refresh LaunchServices registration for both main app and audio helper bundle
const lsregister = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
spawnSync(lsregister, ["-f", helperApp], { stdio: "ignore" });
spawnSync(lsregister, ["-f", appDest], { stdio: "ignore" });

console.log(`\nDone! Launch with:\n  open "${appDest}"\n  # or demo mode:\n  "${join(macosDest, "TuimSpeak")}" --demo`);
