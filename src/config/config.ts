import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { homedir, userInfo } from "node:os";
import { paths } from "./paths.ts";

export type TalkMode = "vad" | "toggle" | "ptt";
export type DesktopNotifications = "off" | "unfocused" | "always";
export type ThemeMode = "auto" | "dark" | "light";
export type ServerType = "auto" | "teamspeak" | "teaspeak";

/** Hold keys supported by the native macOS window listener and settings. */
export const HOLD_KEYS = ["f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12", "ctrl+space", "alt+space"] as const;
export type HoldKey = (typeof HOLD_KEYS)[number];
export type KeyAction = "press" | "release" | "repeat";

export interface Config {
  nickname: string;
  talkMode: TalkMode;
  pttKey: HoldKey;
  whisperKey: HoldKey;
  /** Linear RMS (0..1) at which voice activation / noise gate opens. */
  vadThreshold: number;
  vadHangoverMs: number;
  /** Automatic Gain Control (Auto Volume). */
  autoVolume: boolean;
  /** AGC target RMS level (0.05..0.5). */
  autoVolumeTarget: number;
  /** AGC maximum gain boost multiplier (1.0..10.0). */
  autoVolumeMaxGain: number;
  /** Manual microphone gain multiplier when autoVolume is off (0.1..4.0). */
  inputGain: number;
  /** Automatically adapt gate threshold above ambient noise floor. */
  autoGate: boolean;
  /** Multiplier above ambient noise floor when autoGate is on (1.3..6.0). */
  autoGateMargin: number;
  /** Apply noise gate even during PTT / Toggle talk modes. */
  noiseGate: boolean;
  /** Acoustic echo cancellation (cancels speaker audio picked up by mic). */
  echoCancellation: boolean;
  /** TeamSpeak-style echo reduction (lowers incoming playback while talking). */
  echoReduction: boolean;
  /** Playback reduction in dB while talking (default 10 dB). */
  echoReductionDb: number;
  /** Suppress steady background room/fan noise. */
  noiseSuppression: boolean;
  /** Default identity profile name in identities/<name>.ini. */
  defaultIdentity: string;
  /** Appearance theme (auto follows macOS dark/light mode). */
  theme: ThemeMode;
  inputDevice: string;
  outputDevice: string;
  showQueryClients: boolean;
  wheelLines: number;
  sounds: boolean;
  soundVolume: number;
  desktopNotifications: DesktopNotifications;
  blockWhispers: boolean;
  /** UIDs that get the opposite of blockWhispers. */
  whisperExceptions: string[];
  /** Per-user playback volume by UID, 0..2. */
  volumes: Record<string, number>;
  downloadDir: string;
  autoUpdate: boolean;
}

export interface Bookmark {
  name: string;
  address: string;
  nickname?: string;
  defaultChannel?: string;
  identity?: string;
  /** Only stored when the user opts in. */
  serverPassword?: string;
  channelPassword?: string;
  privilegeKey?: string;
  serverType?: ServerType;
  autoConnect?: boolean;
}

export interface IdentityInfo {
  name: string;
  exists: boolean;
  preview: string;
  size: number;
  modifiedAt: number;
}

export const DEFAULT_CONFIG: Config = {
  nickname: userInfo().username || "tuimspeak user",
  talkMode: "vad",
  pttKey: "f9",
  whisperKey: "f8",
  vadThreshold: 0.02,
  vadHangoverMs: 300,
  autoVolume: true,
  autoVolumeTarget: 0.16,
  autoVolumeMaxGain: 4.0,
  inputGain: 1.0,
  autoGate: false,
  autoGateMargin: 2.5,
  noiseGate: false,
  echoCancellation: true,
  echoReduction: false,
  echoReductionDb: 10,
  noiseSuppression: true,
  defaultIdentity: "default",
  theme: "auto",
  inputDevice: "default",
  outputDevice: "default",
  showQueryClients: false,
  wheelLines: 3,
  sounds: true,
  soundVolume: 0.5,
  desktopNotifications: "unfocused",
  blockWhispers: false,
  whisperExceptions: [],
  volumes: {},
  downloadDir: "~/Downloads",
  autoUpdate: true,
};

/** Expands a leading `~` (used for downloadDir). */
export function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(homedir(), path.slice(2));
  return path;
}

const clamp = (v: unknown, lo: number, hi: number, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback;

/** Repairs a hand-edited config: unknown enum values and out-of-range numbers fall back to defaults. */
export function normalizeConfig(raw: Partial<Config>): Config {
  const c = { ...DEFAULT_CONFIG, ...raw };
  const oneOf = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback);
  return {
    ...c,
    nickname: typeof c.nickname === "string" && c.nickname.trim() ? c.nickname : DEFAULT_CONFIG.nickname,
    talkMode: oneOf(c.talkMode, ["vad", "toggle", "ptt"], "vad"),
    pttKey: oneOf(c.pttKey, HOLD_KEYS, DEFAULT_CONFIG.pttKey),
    whisperKey: oneOf(c.whisperKey, HOLD_KEYS, DEFAULT_CONFIG.whisperKey),
    vadThreshold: clamp(c.vadThreshold, 0.001, 1, DEFAULT_CONFIG.vadThreshold),
    vadHangoverMs: clamp(c.vadHangoverMs, 0, 5000, DEFAULT_CONFIG.vadHangoverMs),
    autoVolume: typeof c.autoVolume === "boolean" ? c.autoVolume : DEFAULT_CONFIG.autoVolume,
    autoVolumeTarget: clamp(c.autoVolumeTarget, 0.04, 0.5, DEFAULT_CONFIG.autoVolumeTarget),
    autoVolumeMaxGain: clamp(c.autoVolumeMaxGain, 1.0, 10.0, DEFAULT_CONFIG.autoVolumeMaxGain),
    inputGain: clamp(c.inputGain, 0.1, 4.0, DEFAULT_CONFIG.inputGain),
    autoGate: typeof c.autoGate === "boolean" ? c.autoGate : DEFAULT_CONFIG.autoGate,
    autoGateMargin: clamp(c.autoGateMargin, 1.2, 6.0, DEFAULT_CONFIG.autoGateMargin),
    noiseGate: typeof c.noiseGate === "boolean" ? c.noiseGate : DEFAULT_CONFIG.noiseGate,
    echoCancellation: typeof c.echoCancellation === "boolean" ? c.echoCancellation : DEFAULT_CONFIG.echoCancellation,
    echoReduction: typeof c.echoReduction === "boolean" ? c.echoReduction : DEFAULT_CONFIG.echoReduction,
    echoReductionDb: Math.round(clamp(c.echoReductionDb, 3, 24, DEFAULT_CONFIG.echoReductionDb)),
    noiseSuppression: typeof c.noiseSuppression === "boolean" ? c.noiseSuppression : DEFAULT_CONFIG.noiseSuppression,
    defaultIdentity: typeof c.defaultIdentity === "string" && c.defaultIdentity.trim() ? sanitizeIdentityName(c.defaultIdentity) : "default",
    theme: oneOf(c.theme, ["auto", "dark", "light"], "auto"),
    wheelLines: Math.round(clamp(c.wheelLines, 1, 50, DEFAULT_CONFIG.wheelLines)),
    soundVolume: clamp(c.soundVolume, 0, 1, DEFAULT_CONFIG.soundVolume),
    desktopNotifications: oneOf(c.desktopNotifications, ["off", "unfocused", "always"], "unfocused"),
    whisperExceptions: Array.isArray(c.whisperExceptions) ? c.whisperExceptions.filter((u) => typeof u === "string") : [],
    volumes:
      c.volumes && typeof c.volumes === "object"
        ? Object.fromEntries(Object.entries(c.volumes).filter(([, v]) => typeof v === "number" && Number.isFinite(v)).map(([k, v]) => [k, clamp(v, 0, 2, 1)]))
        : {},
    downloadDir: typeof c.downloadDir === "string" && c.downloadDir ? c.downloadDir : DEFAULT_CONFIG.downloadDir,
    autoUpdate: c.autoUpdate !== false,
  };
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

function writePrivate(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, content, { mode: 0o600 });
  chmodSync(file, 0o600);
}

export function loadConfig(): Config {
  return normalizeConfig(readJson<Partial<Config>>(paths.configFile) ?? {});
}

export function saveConfig(config: Config): void {
  writePrivate(paths.configFile, `${JSON.stringify(config, null, 2)}\n`);
}

export function loadBookmarks(): Bookmark[] {
  const list = readJson<Bookmark[]>(paths.bookmarksFile);
  return Array.isArray(list) ? list.filter((b) => b && typeof b.address === "string") : [];
}

export function saveBookmarks(bookmarks: Bookmark[]): void {
  // May contain opted-in server passwords, hence private like identities.
  writePrivate(paths.bookmarksFile, `${JSON.stringify(bookmarks, null, 2)}\n`);
}

export function sanitizeIdentityName(name: string): string {
  const clean = name.trim().replace(/[^\w.-]/g, "_");
  return clean || "default";
}

const identityFile = (name: string) => join(paths.identitiesDir, `${sanitizeIdentityName(name)}.ini`);

/** The connector's identity string; keeps the client UID stable across sessions. */
export function loadIdentity(name = "default"): string | undefined {
  try {
    const text = readFileSync(identityFile(name), "utf8").trim();
    return text || undefined;
  } catch {
    return undefined;
  }
}

export function saveIdentity(identity: string, name = "default"): void {
  writePrivate(identityFile(name), `${identity.trim()}\n`);
}

export function listIdentities(): IdentityInfo[] {
  const map = new Map<string, IdentityInfo>();
  if (existsSync(paths.identitiesDir)) {
    for (const entry of readdirSync(paths.identitiesDir)) {
      if (!entry.endsWith(".ini")) continue;
      const name = entry.slice(0, -4);
      const full = join(paths.identitiesDir, entry);
      try {
        const st = statSync(full);
        const raw = readFileSync(full, "utf8").trim();
        const preview = raw.length > 24 ? `${raw.slice(0, 14)}…${raw.slice(-6)}` : raw;
        map.set(name, { name, exists: raw.length > 0, preview, size: st.size, modifiedAt: st.mtimeMs });
      } catch {
        // skip unreadable
      }
    }
  }
  if (!map.has("default")) {
    map.set("default", { name: "default", exists: false, preview: "Will be generated on first connect", size: 0, modifiedAt: 0 });
  }
  return [...map.values()].sort((a, b) => (a.name === "default" ? -1 : b.name === "default" ? 1 : a.name.localeCompare(b.name)));
}

export function deleteIdentity(name: string): boolean {
  const file = identityFile(name);
  if (!existsSync(file)) return false;
  unlinkSync(file);
  return true;
}

export function renameIdentity(oldName: string, newName: string): string {
  const from = identityFile(oldName);
  const cleanNew = sanitizeIdentityName(newName);
  const to = identityFile(cleanNew);
  if (from === to) return cleanNew;
  if (existsSync(from)) {
    mkdirSync(paths.identitiesDir, { recursive: true, mode: 0o700 });
    renameSync(from, to);
  }
  return cleanNew;
}

export function importIdentityFile(sourcePath: string, name?: string): IdentityInfo {
  const resolved = expandHome(sourcePath.trim());
  const raw = readFileSync(resolved, "utf8").trim();
  if (!raw) throw new Error("Identity file is empty");
  const base = name?.trim() || basename(resolved).replace(/\.ini$/i, "");
  const clean = sanitizeIdentityName(base);
  saveIdentity(raw, clean);
  return listIdentities().find((i) => i.name === clean) ?? { name: clean, exists: true, preview: raw.slice(0, 14), size: raw.length, modifiedAt: Date.now() };
}

export function exportIdentityFile(name: string, destPath: string): void {
  const raw = loadIdentity(name);
  if (!raw) throw new Error(`Identity "${name}" has no stored key yet (connect to a server once to generate it)`);
  writePrivate(expandHome(destPath.trim()), `${raw}\n`);
}
