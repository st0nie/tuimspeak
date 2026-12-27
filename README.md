# TuimSpeak

A native macOS TeamSpeak 3 / TeamSpeak 6 / TeaSpeak client powered by **Ultralight 2.0**, with frosted-glass macOS window chrome, Auto Volume (AGC), live dBFS level metering, adaptive Noise Gate, and full TeamSpeak identity & server login management.

It talks to servers through `ts-connector` from [WebSpeak3](https://github.com/WebSpeak3/webspeak3) (built on [tsclientlib](https://github.com/ReSpeak/tsclientlib)) and drives your microphone and speakers through `tuim-audio` (CoreAudio).

## Features

- **Native macOS GUI (Ultralight 2.0)**: `WindowFlags::CustomChrome`, native `BackdropMaterial::Window` vibrancy, integrated traffic-light window controls, automatic Light/Dark theme sync, native `NSOpenPanel` / `NSSavePanel`, `NSPasteboard`, Finder reveal, and proactive `AVFoundation` microphone permission.
- **Voice Processing — Auto Volume, Level & Noise Gate**:
  - **Auto Volume (AGC)**: frame-derived smooth attack/release gain control with per-sample gain ramping (zero zipper noise), soft tanh limiter, frozen gain while gated, and configurable target level & max boost.
  - **Live Level Meter**: real-time raw input RMS, post-AGC output dBFS, ambient noise-floor band, live AGC gain badge, and interactive threshold bar in both the voice dock and Settings calibration panel.
  - **Noise Gate & VAD**: manual or adaptive rolling-percentile Auto Gate with 80 Hz high-pass detector, 4.4 dB hysteresis, configurable hangover, optional gate during PTT/Toggle, and local-only **Mic Test** calibration mode (never transmits while calibrating).
  - **Per-user Volume & Whisper**: 0–200% per-UID volume slider, local mute, whisper lists (hold or click-lock), and incoming whisper allow/block lists.
- **Full TeamSpeak Login & Identity Management**:
  - Connect via `host[:port]` or `ts3server://` link, nickname, server password, channel password, default channel, privilege key/token, and server type (`auto` / `teamspeak` / `teaspeak`).
  - Saved bookmarks with optional password storage and auto-connect on launch.
  - Multi-profile **Identity Manager** (`~/.config/tuimspeak/identities/*.ini`): create, switch default, rename, delete, and import/export `.ini` files via native macOS file dialogs.
  - ServerQuery admin login, multiple simultaneous server tabs.
- **Complete Client & Moderation Suite**:
  - Filterable channel tree with drag-and-drop client moving and right-click context menus.
  - Server, channel, and private chat tabs with BBCode rendering, clickable links, poke banners, and macOS notifications.
  - Kick, ban, ban list, complaints, server & channel groups, offline messages, server settings, and channel file browser (upload/download via native macOS panels).
  - `--demo` mode with a simulated server.

## Building from Source (macOS Apple Silicon)

Prerequisites: Xcode Command Line Tools, CMake ≥ 3.20, Rust (`rustup`), Bun, and the Ultralight 2.0 macOS SDK extracted to `native/ultralight-sdk/` (or set `ULTRALIGHT_SDK_DIR`).

```sh
git submodule update --init --recursive
bun install
bun run build:native      # builds ts-connector and tuim-audio
bun run build             # builds frontend, Ultralight host, standalone backend, and dist/TuimSpeak.app
```

## Running

```sh
# Launch packaged native macOS app
open dist/TuimSpeak.app

# Launch in demo mode (no server needed)
dist/TuimSpeak.app/Contents/MacOS/TuimSpeak --demo

# Development mode (rebuilds UI + incremental CMake build)
bun run dev:demo
```

## Testing

```sh
bun test
bun run typecheck
```

## License

MIT. `native/webspeak3` is WebSpeak3 (MIT); tsclientlib is MIT OR Apache-2.0.
