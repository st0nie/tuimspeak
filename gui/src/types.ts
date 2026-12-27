export type TalkMode = "vad" | "toggle" | "ptt";
export type DesktopNotifications = "off" | "unfocused" | "always";
export type ThemeMode = "auto" | "dark" | "light";
export type ServerType = "auto" | "teamspeak" | "teaspeak";

export const HOLD_KEYS = [
  "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12",
  "ctrl+space", "alt+space",
] as const;
export type HoldKey = (typeof HOLD_KEYS)[number];

export interface Config {
  nickname: string;
  talkMode: TalkMode;
  pttKey: HoldKey;
  whisperKey: HoldKey;
  vadThreshold: number;
  vadHangoverMs: number;
  autoVolume: boolean;
  autoVolumeTarget: number;
  autoVolumeMaxGain: number;
  inputGain: number;
  autoGate: boolean;
  autoGateMargin: number;
  noiseGate: boolean;
  echoCancellation: boolean;
  echoReduction: boolean;
  echoReductionDb: number;
  noiseSuppression: boolean;
  defaultIdentity: string;
  theme: ThemeMode;
  inputDevice: string;
  outputDevice: string;
  showQueryClients: boolean;
  wheelLines: number;
  sounds: boolean;
  soundVolume: number;
  desktopNotifications: DesktopNotifications;
  blockWhispers: boolean;
  whisperExceptions: string[];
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

export interface AudioDevice {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface AudioStatus {
  state: "unavailable" | "starting" | "ready" | "error";
  message: string;
  output?: string;
  input?: string;
  host?: string;
  aec?: string;
  inputs?: AudioDevice[];
  outputs?: AudioDevice[];
}

export interface VoiceTelemetry {
  rawLevel: number;
  level: number;
  peak: number;
  gain: number;
  noiseFloor: number;
  effectiveThreshold: number;
  gateOpen: boolean;
  talking: boolean;
}

export interface ChannelInfo {
  id: number;
  parent: number;
  order: number;
  name: string;
  topic: string;
  codec: string;
  maxClients: number | null;
  hasPassword: boolean;
}

export interface ClientInfo {
  id: number;
  channel: number;
  name: string;
  inputMuted: boolean;
  outputMuted: boolean;
  inputHardwareEnabled: boolean;
  away: boolean;
  awayMessage: string;
  isChannelCommander: boolean;
  country: string;
  uid: string;
  databaseId: number;
  channelGroup: number;
  serverGroups: number[];
  hasTalkPower: boolean;
  isQuery: boolean;
  isStreaming: boolean;
  avatarHash: string;
}

export interface Spacer {
  align: "left" | "center" | "right" | "repeat";
  text: string;
}

export type TreeRow =
  | { kind: "server"; depth: 0; key: string }
  | { kind: "channel"; depth: number; key: string; channel: ChannelInfo; hasChildren: boolean; expanded: boolean; clientCount: number; spacer: Spacer | null }
  | { kind: "client"; depth: number; key: string; client: ClientInfo };

export interface Segment {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  color?: string;
  url?: string;
}

export interface ChatLine {
  id: number;
  time: number;
  kind: "message" | "system" | "poke" | "error";
  from?: string;
  text: string;
  self?: boolean;
  segments?: Segment[];
}

export type TabId = "server" | "channel" | `pm:${number}`;

export interface ChatTab {
  id: TabId;
  title: string;
  lines: ChatLine[];
  unread: number;
  partnerId?: number;
}

export type Selection = { kind: "server" } | { kind: "channel"; id: number } | { kind: "client"; id: number };

export interface ClientConnectionInfo {
  clientId: number;
  pingMs: number | null;
  connectedSecs: number | null;
  ip: string | null;
  packetsSent: number;
  bytesSent: number;
  packetsReceived: number;
  bytesReceived: number;
  packetLossPercent: number;
}

export interface ServerConnectionInfo {
  pingMs: number;
  connectedSecs: number;
  packetLossPercent: number;
  bytesSentTotal: number;
  bytesReceivedTotal: number;
  bandwidthSentLastSecond: number;
  bandwidthReceivedLastSecond: number;
}

export interface BanEntry {
  banId: number;
  ip: string;
  name: string;
  uid: string;
  lastNickname: string;
  created: string;
  durationSecs: number;
  invokerName: string;
  reason: string;
  enforcements: number;
}

export interface ComplaintEntry {
  targetClientDbId: number;
  targetName: string;
  fromClientDbId: number;
  fromName: string;
  message: string;
  timestamp: string;
}

export interface GroupEntry {
  id: number;
  name: string;
}

export interface OfflineMessageEntry {
  messageId: number;
  clientUid: string;
  subject: string;
  timestamp: string;
  isRead: boolean;
}

export interface FileEntry {
  path: string;
  name: string;
  size: number;
  isFile: boolean;
  timestamp: string;
}

export interface Transfer {
  id: number;
  kind: "download" | "upload";
  cid: number;
  path: string;
  localPath: string;
  size: number;
  done: number;
  state: "active" | "done" | "error";
  message?: string;
}

export interface SessionViewState {
  id: string;
  label: string;
  address: string;
  status: "connecting" | "connected" | "reconnecting" | "disconnected";
  statusText: string;
  server: {
    welcomeMessage: string;
    serverName: string;
    serverMaxClients: number;
    serverVersion: string;
    serverBannerUrl: string;
  } | null;
  snapshot: {
    channels: ChannelInfo[];
    clients: ClientInfo[];
    ownClientId: number;
    serverMaxClients: number;
    serverClientsOnline: number;
    serverChannelsOnline: number;
  } | null;
  tree: TreeRow[];
  talkers: number[];
  selfTalking: boolean;
  away: boolean;
  awayMessage: string;
  tabs: ChatTab[];
  activeTab: TabId;
  collapsed: Record<number, true>;
  selection: Selection | null;
  passwordChannel: number | null;
  poke: { from: string; message: string; time: number } | null;
  whisperers: number[];
  whisperTargets: { channels: number[]; clients: number[] };
  whisperLocked: boolean;
  filter: string | null;
  clientInfo: Record<number, ClientConnectionInfo>;
  serverInfo: ServerConnectionInfo | null;
  bans: BanEntry[] | null;
  complaints: ComplaintEntry[] | null;
  serverGroups: GroupEntry[] | null;
  channelGroups: GroupEntry[] | null;
  offlineMessages: OfflineMessageEntry[] | null;
  offlineMessage: { messageId: number; clientUid: string; subject: string; message: string; timestamp: string } | null;
  files: { cid: number; path: string; entries: FileEntry[] } | null;
  filesError: string | null;
  transfers: Transfer[];
}

export interface AppViewState {
  version: string;
  demo: boolean;
  sessionIds: string[];
  activeId: string | null;
  config: Config;
  bookmarks: Bookmark[];
  identities: IdentityInfo[];
  audio: AudioStatus;
  micMuted: boolean;
  speakerMuted: boolean;
  micTesting: boolean;
  talking: boolean;
  level: number;
  voice: VoiceTelemetry;
  toggled: boolean;
  whisperHeld: boolean;
  terminalFocused: boolean;
  notice: { text: string; kind: "info" | "error" } | null;
  sessions: Record<string, SessionViewState>;
}

export interface TsNativeAPI {
  readonly platform: string;
  readonly version: string;
  send(cmd: string, argsJson: string): boolean;
  pickFile(title: string, directoriesOnly: boolean, extensionsCsv: string): string;
  saveFile(title: string, defaultName: string): string;
  copyText(text: string): void;
  openUrl(url: string): boolean;
  revealPath(path: string): boolean;
  micPermissionStatus(): string;
  requestMicPermission(): void;
  setTheme(theme: string): void;
  showAlert(title: string, message: string): void;
  quit(): void;
  on(event: "backend" | "micPermission" | "shortcut", cb: (payload: string) => void): void;
}

declare global {
  interface Window {
    tsNative?: TsNativeAPI;
  }
}
