#!/usr/bin/env bun
/**
 * Packages dist/TuimSpeak.app into a polished macOS drag-to-Applications DMG:
 *   - Custom background artwork with drag arrow ("TuimSpeak.app  ->  Applications")
 *   - Configured Finder Icon View, window bounds, 128px icons, and exact positions
 *   - Custom volume icon (.VolumeIcon.icns)
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { VERSION } from "../src/version.ts";

const root = resolve(import.meta.dir, "..");
const distDir = join(root, "dist");
const appSrc = join(distDir, "TuimSpeak.app");
const icnsSrc = join(root, "native", "gui", "resources", "AppIcon.icns");

if (!existsSync(appSrc)) {
  const build = spawnSync("bun", ["run", join(root, "scripts", "build.ts")], { stdio: "inherit", cwd: root });
  if (build.status !== 0) process.exit(build.status ?? 1);
}

const arch = process.arch === "arm64" ? "arm64" : "x64";
const dmgOut = join(distDir, `TuimSpeak-${VERSION}-${arch}.dmg`);
const volName = "TuimSpeak";

function run(cmd: string, args: string[], ignoreFail = false): string {
  const res = spawnSync(cmd, args, { encoding: "utf8" });
  if (res.status !== 0 && !ignoreFail) {
    console.error(`Command failed: ${cmd} ${args.join(" ")}`);
    if (res.stdout) console.error(res.stdout);
    if (res.stderr) console.error(res.stderr);
    process.exit(res.status ?? 1);
  }
  return (res.stdout ?? "").trim();
}

const bgSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400" fill="none">
  <defs>
    <linearGradient id="bg" x1="320" y1="0" x2="320" y2="400" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#f8fafd"/>
      <stop offset="100%" stop-color="#eaf0f8"/>
    </linearGradient>
    <radialGradient id="glow" cx="320" cy="185" r="260" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#3697ff" stop-opacity="0.10"/>
      <stop offset="100%" stop-color="#3697ff" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="arrowGrad" x1="256" y1="196" x2="384" y2="196" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#60a5fa"/>
      <stop offset="100%" stop-color="#1d6cf0"/>
    </linearGradient>
  </defs>
  <rect width="640" height="400" fill="url(#bg)"/>
  <rect width="640" height="400" fill="url(#glow)"/>

  <!-- Subtle Drop Zone Wells -->
  <rect x="86" y="108" width="168" height="176" rx="24" fill="#ffffff" fill-opacity="0.58" stroke="#cbd5e1" stroke-opacity="0.55" stroke-width="1"/>
  <rect x="386" y="108" width="168" height="176" rx="24" fill="#ffffff" fill-opacity="0.58" stroke="#cbd5e1" stroke-opacity="0.55" stroke-width="1"/>

  <!-- Drag Arrow -->
  <g>
    <path d="M276 196H360" stroke="url(#arrowGrad)" stroke-width="4.5" stroke-linecap="round"/>
    <path d="M342 178L362 196L342 214" stroke="url(#arrowGrad)" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>
  </g>

  <!-- Clean Apple-style Footer Hint -->
  <text x="320" y="344" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'SF Pro Display', sans-serif" font-size="14" font-weight="600" fill="#1e293b">Drag TuimSpeak into Applications to install</text>
  <text x="320" y="366" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'SF Pro Text', sans-serif" font-size="11.5" fill="#64748b">TuimSpeak ${VERSION} · Native macOS TeamSpeak Client</text>
</svg>`;

const stage = mkdtempSync(join(tmpdir(), "tuimspeak-dmg-"));
const rwDmg = join(stage, "TuimSpeak-rw.dmg");
let mountPoint = "";

try {
  // 1. Render crisp 640x400 DMG background PNG via WebKit
  const bgSvgPath = join(stage, "bg.svg");
  const bgPngPath = join(stage, "bg.png");
  const swiftFile = join(stage, "render_bg.swift");
  writeFileSync(bgSvgPath, bgSvg);
  writeFileSync(
    swiftFile,
    `
import Cocoa
import WebKit

let args = CommandLine.arguments
let svg = try String(contentsOfFile: args[1], encoding: .utf8)
let outPath = args[2]
let app = NSApplication.shared
app.setActivationPolicy(.accessory)

class R: NSObject, WKNavigationDelegate {
  let wv: WKWebView
  let out: String
  init(_ out: String) {
    self.out = out
    self.wv = WKWebView(frame: NSRect(x: 0, y: 0, width: 640, height: 400))
    super.init()
    wv.navigationDelegate = self
  }
  func start(_ svg: String) {
    let html = "<!DOCTYPE html><html><head><style>html,body{margin:0;padding:0;width:640px;height:400px;overflow:hidden;}svg{display:block;width:640px;height:400px;}</style></head><body>\\(svg)</body></html>"
    wv.loadHTMLString(html, baseURL: nil)
  }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
      let cfg = WKSnapshotConfiguration()
      cfg.rect = CGRect(x: 0, y: 0, width: 640, height: 400)
      cfg.snapshotWidth = 640
      webView.takeSnapshot(with: cfg) { img, _ in
        guard let img = img, let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
              let ctxRep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 640, pixelsHigh: 400, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)
        else { exit(1) }
        ctxRep.size = NSSize(width: 640, height: 400)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: ctxRep)
        NSGraphicsContext.current?.imageInterpolation = .high
        rep.draw(in: NSRect(x: 0, y: 0, width: 640, height: 400))
        NSGraphicsContext.restoreGraphicsState()
        guard let png = ctxRep.representation(using: .png, properties: [:]) else { exit(1) }
        try! png.write(to: URL(fileURLWithPath: self.out))
        exit(0)
      }
    }
  }
}
let r = R(outPath)
r.start(svg)
app.run()
`,
  );
  run("swift", [swiftFile, bgSvgPath, bgPngPath]);

  // 2. Stage DMG contents: TuimSpeak.app, Applications symlink, .background/bg.png, .VolumeIcon.icns
  const volRoot = join(stage, "src");
  mkdirSync(join(volRoot, ".background"), { recursive: true });
  cpSync(appSrc, join(volRoot, "TuimSpeak.app"), { recursive: true });
  symlinkSync("/Applications", join(volRoot, "Applications"));
  copyFileSync(bgPngPath, join(volRoot, ".background", "bg.png"));
  if (existsSync(icnsSrc)) {
    copyFileSync(icnsSrc, join(volRoot, ".VolumeIcon.icns"));
  }

  // Detach any previously mounted TuimSpeak volume with the same name
  run("hdiutil", ["detach", `/Volumes/${volName}`, "-force"], true);

  // 3. Create writable UDRW image so Finder can write .DS_Store layout metadata
  console.log(`\n==> Creating writable DMG staging image...`);
  run("hdiutil", ["create", "-volname", volName, "-srcfolder", volRoot, "-ov", "-format", "UDRW", "-fs", "HFS+", rwDmg]);

  // 4. Mount and configure Finder window layout via AppleScript
  const attachOut = run("hdiutil", ["attach", "-readwrite", "-noverify", "-noautoopen", rwDmg]);
  const mountMatch = attachOut.match(/\/Volumes\/[^\n\r]+/);
  mountPoint = mountMatch ? mountMatch[0].trim() : `/Volumes/${volName}`;
  const mountedName = mountPoint.replace(/^\/Volumes\//, "");

  // Mark custom volume icon attribute if SetFile is present
  if (existsSync(join(mountPoint, ".VolumeIcon.icns"))) {
    run("SetFile", ["-a", "C", mountPoint], true);
  }

  console.log(`==> Configuring Finder drag-to-Applications layout on "${mountedName}"...`);
  const appleScript = `
tell application "Finder"
  tell disk "${mountedName.replace(/"/g, '\\"')}"
    open
    set current view of container window to icon view
    set toolbar visible of container window to false
    set statusbar visible of container window to false
    set the bounds of container window to {200, 140, 840, 540}
    set viewOptions to the icon view options of container window
    set arrangement of viewOptions to not arranged
    set icon size of viewOptions to 116
    set text size of viewOptions to 13
    set background picture of viewOptions to file ".background:bg.png"
    set position of item "TuimSpeak.app" of container window to {170, 186}
    set position of item "Applications" of container window to {470, 186}
    close
    open
    update without registering applications
    delay 1.5
    close
  end tell
end tell
`;
  const osascript = spawnSync("osascript", ["-e", appleScript], { encoding: "utf8" });
  if (osascript.status !== 0) {
    console.warn("Warning: Finder AppleScript layout returned non-zero (continuing with DMG):", osascript.stderr);
  }

  // Ensure Finder flushes .DS_Store to disk before detaching
  run("sync", [], true);
  run("hdiutil", ["detach", mountPoint, "-force"]);
  mountPoint = "";

  // 5. Convert writable DMG into final compressed UDZO installer DMG
  rmSync(dmgOut, { force: true });
  console.log(`==> Compressing final DMG -> ${dmgOut}`);
  run("hdiutil", ["convert", rwDmg, "-format", "UDZO", "-imagekey", "zlib-level=9", "-o", dmgOut]);

  console.log(`\nDone! Drag-to-Applications macOS DMG -> ${dmgOut}`);
} finally {
  if (mountPoint) {
    run("hdiutil", ["detach", mountPoint, "-force"], true);
  }
  rmSync(stage, { recursive: true, force: true });
}
