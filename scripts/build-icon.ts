#!/usr/bin/env bun
/**
 * Renders native/gui/resources/AppIcon.svg into a full macOS AppIcon.icns
 * using WebKit (WKWebView) for pixel-accurate SVG rendering + sips + iconutil.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const root = resolve(import.meta.dir, "..");
const svgPath = join(root, "native", "gui", "resources", "AppIcon.svg");
const icnsOut = join(root, "native", "gui", "resources", "AppIcon.icns");

if (!existsSync(svgPath)) {
  console.error(`Missing SVG icon at ${svgPath}`);
  process.exit(1);
}

const work = mkdtempSync(join(tmpdir(), "tuim-icon-"));
const previewOut = join(work, "AppIcon-1024.png");
try {
  const swiftFile = join(work, "render_svg.swift");
  writeFileSync(
    swiftFile,
    `
import Cocoa
import WebKit

let args = CommandLine.arguments
guard args.count >= 3 else { exit(2) }
let svgPath = args[1]
let pngPath = args[2]
let svgContent = try String(contentsOfFile: svgPath, encoding: .utf8)

let app = NSApplication.shared
app.setActivationPolicy(.accessory)

class Renderer: NSObject, WKNavigationDelegate {
  let webView: WKWebView
  let outPath: String
  init(outPath: String) {
    self.outPath = outPath
    let cfg = WKWebViewConfiguration()
    self.webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 1024, height: 1024), configuration: cfg)
    super.init()
    webView.navigationDelegate = self
    webView.setValue(false, forKey: "drawsBackground")
  }
  func start(svg: String) {
    let html = """
    <!DOCTYPE html>
    <html><head><style>
      html, body { margin: 0; padding: 0; width: 1024px; height: 1024px; background: transparent; overflow: hidden; }
      svg { width: 1024px; height: 1024px; display: block; }
    </style></head><body>\\(svg)</body></html>
    """
    webView.loadHTMLString(html, baseURL: nil)
  }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
      let config = WKSnapshotConfiguration()
      config.rect = CGRect(x: 0, y: 0, width: 1024, height: 1024)
      config.snapshotWidth = 1024
      webView.takeSnapshot(with: config) { image, err in
        guard let image = image,
              let tiff = image.tiffRepresentation,
              let rep = NSBitmapImageRep(data: tiff) else {
          fputs("snapshot failed: \\(String(describing: err))\\n", stderr)
          exit(1)
        }
        // Force exact 1024x1024 pixel bitmap regardless of display backing scale
        guard let ctxRep = NSBitmapImageRep(
          bitmapDataPlanes: nil,
          pixelsWide: 1024,
          pixelsHigh: 1024,
          bitsPerSample: 8,
          samplesPerPixel: 4,
          hasAlpha: true,
          isPlanar: false,
          colorSpaceName: .deviceRGB,
          bytesPerRow: 0,
          bitsPerPixel: 0
        ) else { exit(1) }
        ctxRep.size = NSSize(width: 1024, height: 1024)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: ctxRep)
        NSGraphicsContext.current?.imageInterpolation = .high
        rep.draw(in: NSRect(x: 0, y: 0, width: 1024, height: 1024))
        NSGraphicsContext.restoreGraphicsState()
        guard let png = ctxRep.representation(using: .png, properties: [:]) else { exit(1) }
        do {
          try png.write(to: URL(fileURLWithPath: self.outPath))
          exit(0)
        } catch {
          fputs("write failed: \\(error)\\n", stderr)
          exit(1)
        }
      }
    }
  }
}

let renderer = Renderer(outPath: pngPath)
renderer.start(svg: svgContent)
app.run()
`,
  );

  const render = spawnSync("swift", [swiftFile, svgPath, previewOut], { stdio: "inherit" });
  if (render.status !== 0) process.exit(render.status ?? 1);

  const iconset = join(work, "AppIcon.iconset");
  mkdirSync(iconset, { recursive: true });
  const sizes: [string, number][] = [
    ["icon_16x16.png", 16],
    ["icon_16x16@2x.png", 32],
    ["icon_32x32.png", 32],
    ["icon_32x32@2x.png", 64],
    ["icon_128x128.png", 128],
    ["icon_128x128@2x.png", 256],
    ["icon_256x256.png", 256],
    ["icon_256x256@2x.png", 512],
    ["icon_512x512.png", 512],
    ["icon_512x512@2x.png", 1024],
  ];

  for (const [name, px] of sizes) {
    const out = join(iconset, name);
    const res = spawnSync("sips", ["-z", String(px), String(px), previewOut, "--out", out], { stdio: "pipe" });
    if (res.status !== 0) {
      console.error(res.stderr?.toString() || `sips failed for ${name}`);
      process.exit(1);
    }
  }

  const icns = spawnSync("iconutil", ["-c", "icns", iconset, "-o", icnsOut], { stdio: "inherit" });
  if (icns.status !== 0) process.exit(icns.status ?? 1);
  console.log(`Generated macOS icon -> ${icnsOut}`);

  // Also compile modern macOS Assets.car via Xcode actool so macOS Control Center & Tahoe Liquid Glass resolve AppIcon cleanly.
  const actoolCheck = spawnSync("xcrun", ["--find", "actool"], { stdio: "pipe" });
  if (actoolCheck.status === 0) {
    const xcassets = join(work, "Assets.xcassets");
    const appiconset = join(xcassets, "AppIcon.appiconset");
    mkdirSync(appiconset, { recursive: true });
    const entries = [
      { size: "16x16", scale: "1x", file: "icon_16x16.png" },
      { size: "16x16", scale: "2x", file: "icon_16x16@2x.png" },
      { size: "32x32", scale: "1x", file: "icon_32x32.png" },
      { size: "32x32", scale: "2x", file: "icon_32x32@2x.png" },
      { size: "128x128", scale: "1x", file: "icon_128x128.png" },
      { size: "128x128", scale: "2x", file: "icon_128x128@2x.png" },
      { size: "256x256", scale: "1x", file: "icon_256x256.png" },
      { size: "256x256", scale: "2x", file: "icon_256x256@2x.png" },
      { size: "512x512", scale: "1x", file: "icon_512x512.png" },
      { size: "512x512", scale: "2x", file: "icon_512x512@2x.png" },
    ];
    for (const e of entries) {
      const cp = spawnSync("cp", [join(iconset, e.file), join(appiconset, e.file)]);
      if (cp.status !== 0) process.exit(cp.status ?? 1);
    }
    writeFileSync(
      join(xcassets, "Contents.json"),
      JSON.stringify({ info: { author: "xcode", version: 1 } }, null, 2),
    );
    writeFileSync(
      join(appiconset, "Contents.json"),
      JSON.stringify(
        {
          images: entries.map((e) => ({
            filename: e.file,
            idiom: "mac",
            scale: e.scale,
            size: e.size,
          })),
          info: { author: "xcode", version: 1 },
        },
        null,
        2,
      ),
    );
    const resDir = join(root, "native", "gui", "resources");
    const partialPlist = join(work, "partial.plist");
    const actool = spawnSync(
      "xcrun",
      [
        "actool",
        "--compile",
        resDir,
        "--platform",
        "macosx",
        "--minimum-deployment-target",
        "13.0",
        "--app-icon",
        "AppIcon",
        "--output-partial-info-plist",
        partialPlist,
        xcassets,
      ],
      { stdio: "inherit" },
    );
    if (actool.status !== 0) {
      console.warn("Warning: actool failed; continuing with AppIcon.icns only");
    } else {
      console.log(`Generated macOS asset catalog -> ${join(resDir, "Assets.car")}`);
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
