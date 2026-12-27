# TuimSpeak

A native **macOS** TeamSpeak 3 / TeamSpeak 6 / TeaSpeak client powered by **Ultralight 2.0**, Apple CoreAudio **VoiceProcessingIO**, native macOS menu bar & status-bar tray integration, and classic TeamSpeak 3 3-pane UX.

It talks to servers through `ts-connector` from [WebSpeak3](https://github.com/WebSpeak3/webspeak3) (built on [tsclientlib](https://github.com/ReSpeak/tsclientlib)) and drives your microphone and speakers through `tuim-audio` (macOS CoreAudio).

## Features

- **Authentic macOS App Experience**:
  - Custom macOS squircle `.icns` app icon (`AppIcon.svg` → `AppIcon.icns`).
  - Full native macOS top-left menu bar (`TuimSpeak`, `Connections`, `Bookmarks`, `Self`, `Edit`, `Window`, `Help`).
  - Native top-right menu bar tray icon (`NSStatusItem`) with live mute checkmarks and quick show/hide.
  - Full Dock minimize (`⌘M` / yellow traffic light) and hide-to-background (`⌘W` / red traffic light) that keeps active voice channels connected, with instant restore when clicking the Dock or tray icon.
  - Native `NSOpenPanel` / `NSSavePanel`, `NSPasteboard`, Finder reveal, automatic Light/Dark theme sync, and `AVFoundation` microphone permission.
- **Apple CoreAudio Voice Processing**:
  - Full-duplex `kAudioUnitSubType_VoiceProcessingIO` providing Apple's hardware acoustic echo cancellation, background noise suppression, beamforming, and hardware AGC (`Automatic Volume Control`).
  - Simple, predictable manual VAD threshold gate with hysteresis, release hangover, optional Echo Reduction (ducking incoming playback while talking), optional Push-To-Talk noise gate, and local-only **Begin Test** mic calibration.
  - Per-user 0–200% volume sliders, local mute, whisper lists (hold or click-lock), and incoming whisper allow/block rules.
- **Full TeamSpeak 3 Workflow**:
  - Connect dialog (`host[:port]` or `ts3server://`), server/channel passwords, privilege keys, multi-server tabs, Master-Detail Bookmarks Manager, and Master-Detail Identities Manager (`.ini` import/export).
  - Classic TeamSpeak 3 3-pane workspace: channel tree, vertical inspector table, and full-width chat/server log with BBCode links.
  - Moderation & server tools: kick, ban, ban list, complaints, server/channel groups, offline messages, ServerQuery login, and channel file browser.

## Building from Source (macOS Apple Silicon)

Prerequisites: Xcode Command Line Tools, CMake ≥ 3.20, Rust (`rustup`), Bun, and the Ultralight 2.0 macOS SDK extracted to `native/ultralight-sdk/` (or set `ULTRALIGHT_SDK_DIR`).

```sh
git submodule update --init --recursive
bun install
bun run build:native      # builds ts-connector and tuim-audio (macOS CoreAudio + VPIO)
bun run build             # builds icon, frontend, Ultralight host, backend, and dist/TuimSpeak.app
```

## Running

```sh
# Launch packaged native macOS app
open dist/TuimSpeak.app

# Launch in demo mode (no server needed)
dist/TuimSpeak.app/Contents/MacOS/TuimSpeak --demo
```

## Testing

```sh
bun test
bun run typecheck
```

## License

MIT. `native/webspeak3` is WebSpeak3 (MIT); tsclientlib is MIT OR Apache-2.0.
