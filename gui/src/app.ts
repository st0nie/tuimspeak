import {
  esc,
  formatBytes,
  formatDuration,
  renderModal,
  rmsToDb,
  rmsToMeterPct,
  updateSettingsVoiceMeter,
  type DialogCallbacks,
  type ModalSpec,
} from "./dialogs.ts";
import type {
  AppViewState,
  ChannelInfo,
  ClientInfo,
  Segment,
  SessionViewState,
  TabId,
  VoiceTelemetry,
} from "./types.ts";

interface ContextMenuItem {
  label?: string;
  sep?: boolean;
  disabled?: boolean;
  action?: () => void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// Crisp TeamSpeak 3 style inline SVG glyphs
const SVG_SERVER = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><rect x="2.5" y="2.5" width="11" height="4.2" rx="1.2" stroke="currentColor" stroke-width="1.3"/><rect x="2.5" y="9.3" width="11" height="4.2" rx="1.2" stroke="currentColor" stroke-width="1.3"/><circle cx="5" cy="4.6" r=".8" fill="currentColor"/><circle cx="5" cy="11.4" r=".8" fill="currentColor"/></svg>`;
const SVG_CHANNEL = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M2.8 4.2a1.6 1.6 0 0 1 1.6-1.6h7.2a1.6 1.6 0 0 1 1.6 1.6v5.2a1.6 1.6 0 0 1-1.6 1.6H6.2l-2.6 2.1v-2.1h-.2a.6.6 0 0 1-.6-.6V4.2Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/></svg>`;
const SVG_CHANNEL_LOCK = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><rect x="3.5" y="7" width="9" height="6.2" rx="1.4" stroke="#d9822b" stroke-width="1.3"/><path d="M5.6 7V5.4a2.4 2.4 0 0 1 4.8 0V7" stroke="#d9822b" stroke-width="1.3" stroke-linecap="round"/></svg>`;
const SVG_MIC_MUTED = `<svg width="12" height="12" viewBox="0 0 16 16" fill="none"><rect x="5.6" y="2.3" width="4.8" height="7" rx="2.4" stroke="currentColor" stroke-width="1.4"/><path d="M3.6 7.8a4.4 4.4 0 0 0 8.8 0M2.6 2.6l10.8 10.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`;
const SVG_SPK_MUTED = `<svg width="12" height="12" viewBox="0 0 16 16" fill="none"><path d="M3 6.2h2.3l3.2-2.7v9L5.3 9.8H3a.7.7 0 0 1-.7-.7V6.9a.7.7 0 0 1 .7-.7Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/><path d="M11 6l3 4M14 6l-3 4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`;
const SVG_AWAY = `<svg width="12" height="12" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="5.3" stroke="currentColor" stroke-width="1.4"/><path d="M8 5v3l2 1.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`;
const SVG_CC = `<svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor"><path d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6 4.2 13.6l.7-4.3-3.1-3 4.3-.6L8 1.8Z"/></svg>`;
const SVG_WHISPER = `<svg width="11" height="11" viewBox="0 0 16 16" fill="none"><path d="M2 8h2l1.6-4 2 8 2-6 1.4 2H14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

let state: AppViewState | null = null;
let currentModal: ModalSpec | null = null;
let micAuthStatus = window.tsNative?.micPermissionStatus() ?? "authorized";
let selectedSessionId: string | null = null;
let selectedClientIds = new Set<number>();
let lastSelectedClientId: number | null = null;
let clientDrag: {
  sessionId: string;
  clientIds: number[];
  label: string;
  startX: number;
  startY: number;
  active: boolean;
  targetChannelId: number | null;
  ghostEl: HTMLElement | null;
} | null = null;
let lastChatKey = "";
let lastModalRenderKey = "";
let lastModalViewId = "";
/** True while the user is actively dragging a range slider, meter bar, splitter, or client row. */
let activePointerDrag = false;
let pendingRenderAfterDrag = false;

function send(cmd: string, args: Record<string, unknown> = {}): void {
  window.tsNative?.send(cmd, JSON.stringify(args));
}

function activeSession(): SessionViewState | undefined {
  if (!state?.activeId) return undefined;
  return state.sessions[state.activeId];
}

const dialogCallbacks: DialogCallbacks = {
  send,
  openModal,
  closeModal,
  getMicAuth: () => micAuthStatus,
};

function openModal(modal: ModalSpec): void {
  closeContextMenu();
  const prevWasSettings = currentModal?.kind === "settings";
  currentModal = modal;
  if (modal.kind === "settings") {
    send("refreshDevices");
  } else if (prevWasSettings && state?.micTesting) {
    send("setMicTest", { enabled: false });
  }
  renderCurrentModal();
}

function modalViewId(modal: ModalSpec): string {
  if (modal.kind === "settings") return `settings:${modal.tab ?? "capture"}`;
  if (modal.kind === "bookmarks") return `bookmarks:${modal.selected ?? 0}`;
  if (modal.kind === "identities") return `identities:${modal.selected ?? ""}`;
  return modal.kind;
}

function modalStateKey(modal: ModalSpec, s: AppViewState): string | null {
  if (modal.kind === "settings") {
    // Continuous slider values update their own DOM in-place; omit them from the
    // structural key so adjusting sliders (by mouse or keyboard) never tears down
    // the Preferences DOM or steals focus.
    const {
      vadThreshold: _vt,
      vadHangoverMs: _vh,
      inputGain: _ig,
      echoReductionDb: _er,
      soundVolume: _sv,
      ...structuralConfig
    } = s.config;
    return JSON.stringify({
      tab: modal.tab ?? "capture",
      config: structuralConfig,
      micTesting: s.micTesting,
      audio: s.audio,
      identities: s.identities,
      micAuthStatus,
    });
  }
  if (modal.kind === "bookmarks") {
    return JSON.stringify({
      selected: modal.selected ?? 0,
      bookmarks: s.bookmarks,
      identities: s.identities,
      defaultNickname: s.config.nickname,
      hasSession: s.sessionIds.length > 0,
    });
  }
  if (modal.kind === "identities") {
    return JSON.stringify({
      selected: modal.selected ?? "",
      identities: s.identities,
      defaultIdentity: s.config.defaultIdentity,
    });
  }
  return null;
}

function closeModal(): void {
  if (currentModal?.kind === "settings" && state?.micTesting) {
    send("setMicTest", { enabled: false });
  }
  if (currentModal?.kind === "files") {
    send("closeFiles", { sessionId: currentModal.sessionId });
  }
  currentModal = null;
  lastModalRenderKey = "";
  lastModalViewId = "";
  $("modal-backdrop").classList.add("hidden");
  $("modal-window").innerHTML = "";
}

function renderCurrentModal(force = true): void {
  const backdrop = $("modal-backdrop");
  const win = $("modal-window");
  if (!currentModal || !state) {
    backdrop.classList.add("hidden");
    return;
  }
  const nextKey = modalStateKey(currentModal, state);
  if (!force && nextKey !== null && nextKey === lastModalRenderKey) {
    return;
  }
  const nextViewId = modalViewId(currentModal);
  const preserveScroll = nextViewId === lastModalViewId;
  const savedDetailScroll = preserveScroll ? (win.querySelector<HTMLElement>(".md-detail-col")?.scrollTop ?? 0) : 0;
  const savedListScroll = preserveScroll ? (win.querySelector<HTMLElement>(".md-list")?.scrollTop ?? 0) : 0;
  const savedBodyScroll = preserveScroll ? (win.querySelector<HTMLElement>(".modal-body")?.scrollTop ?? 0) : 0;
  const focusedId =
    preserveScroll && document.activeElement instanceof HTMLElement && win.contains(document.activeElement)
      ? document.activeElement.id
      : "";

  backdrop.classList.remove("hidden");
  renderModal(win, currentModal, state, dialogCallbacks);
  lastModalViewId = nextViewId;
  lastModalRenderKey = nextKey ?? "";

  if (preserveScroll) {
    const detail = win.querySelector<HTMLElement>(".md-detail-col");
    if (detail) detail.scrollTop = savedDetailScroll;
    const list = win.querySelector<HTMLElement>(".md-list");
    if (list) list.scrollTop = savedListScroll;
    const body = win.querySelector<HTMLElement>(".modal-body");
    if (body) body.scrollTop = savedBodyScroll;
    if (focusedId) {
      win.querySelector<HTMLElement>(`#${CSS.escape(focusedId)}`)?.focus();
    }
  }
}

// ---- Context Menus ----

function showContextMenu(x: number, y: number, title: string, items: ContextMenuItem[]): void {
  const menu = $("context-menu");
  menu.innerHTML = `
    <div class="context-title">${esc(title)}</div>
    ${items
      .map((item, i) =>
        item.sep
          ? `<div class="context-sep"></div>`
          : `<button class="context-item" data-idx="${i}" ${item.disabled ? "disabled" : ""}>${esc(item.label ?? "")}</button>`,
      )
      .join("")}
  `;
  menu.classList.remove("hidden");

  const rect = menu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 10);
  const top = Math.min(y, window.innerHeight - rect.height - 10);
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${Math.max(8, top)}px`;

  menu.querySelectorAll<HTMLElement>("[data-idx]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const item = items[Number(btn.dataset.idx)];
      closeContextMenu();
      if (item && !item.disabled) item.action?.();
    }),
  );
}

function closeContextMenu(): void {
  $("context-menu").classList.add("hidden");
}

function joinOrAskPassword(sess: SessionViewState, channel: ChannelInfo): void {
  if (channel.hasPassword) {
    openModal({ kind: "channelPassword", sessionId: sess.id, channelId: channel.id, name: channel.name });
  } else {
    send("joinChannel", { sessionId: sess.id, channelId: channel.id });
  }
}

function moveOrAskPassword(sess: SessionViewState, clientId: number, channel: ChannelInfo): void {
  moveManyOrAskPassword(sess, [clientId], channel);
}

function moveManyOrAskPassword(sess: SessionViewState, clientIds: number[], channel: ChannelInfo): void {
  const ownId = sess.snapshot?.ownClientId;
  const toMove = clientIds.filter((id) => {
    const c = sess.snapshot?.clients.find((x) => x.id === id);
    return c && c.channel !== channel.id;
  });
  if (toMove.length === 0) return;
  if (toMove.length === 1 && toMove[0] === ownId) {
    joinOrAskPassword(sess, channel);
    return;
  }
  if (channel.hasPassword) {
    openModal({ kind: "channelPassword", sessionId: sess.id, channelId: channel.id, name: channel.name, moveClientIds: toMove });
  } else {
    for (const id of toMove) {
      if (id === ownId) send("joinChannel", { sessionId: sess.id, channelId: channel.id });
      else send("moveClient", { sessionId: sess.id, clientId: id, channelId: channel.id });
    }
  }
}

function openMultiClientContextMenu(x: number, y: number, sess: SessionViewState, ids: number[]): void {
  const ownChannel = sess.snapshot?.clients.find((c) => c.id === sess.snapshot?.ownClientId)?.channel;
  const ownCh = sess.snapshot?.channels.find((c) => c.id === ownChannel);
  showContextMenu(x, y, `${ids.length} Clients Selected`, [
    {
      label: `Move ${ids.length} Clients to My Channel`,
      disabled: !ownCh,
      action: () => {
        if (ownCh) moveManyOrAskPassword(sess, ids, ownCh);
      },
    },
    {
      label: `Move ${ids.length} Clients to Channel…`,
      action: () => openModal({ kind: "movePicker", sessionId: sess.id, clientIds: ids }),
    },
    { sep: true },
    {
      label: `Add ${ids.length} Clients to Whisper List`,
      action: () => {
        for (const id of ids) {
          if (!sess.whisperTargets.clients.includes(id)) {
            send("toggleWhisperTarget", { sessionId: sess.id, kind: "client", id });
          }
        }
      },
    },
    { sep: true },
    {
      label: "Clear Selection",
      action: () => {
        selectedClientIds.clear();
        renderAll();
      },
    },
  ]);
}

function openBookmarksQuickMenu(x: number, y: number): void {
  if (!state) return;
  const hasSession = state.sessionIds.length > 0;
  const items: ContextMenuItem[] = state.bookmarks.map((b, i) => ({
    label: `${b.name} (${b.address})`,
    action: () => send("connectBookmark", { index: i, replaceActive: hasSession }),
  }));
  if (items.length === 0) items.push({ label: "No saved bookmarks", disabled: true });
  items.push({ sep: true }, { label: "Manage Bookmarks…", action: () => openModal({ kind: "bookmarks" }) });
  showContextMenu(x, y, "Bookmarks", items);
}

function openServerContextMenu(x: number, y: number, sess: SessionViewState): void {
  const connected = sess.status === "connected";
  showContextMenu(x, y, sess.server?.serverName || sess.label, [
    { label: "Server Chat", action: () => send("selectTab", { sessionId: sess.id, tab: "server" }) },
    { label: "Connection Info", action: () => send("select", { sessionId: sess.id, selection: { kind: "server" } }) },
    { label: "Add to Bookmarks", action: () => send("bookmarkSession", { sessionId: sess.id }) },
    { sep: true },
    {
      label: "Ban List…",
      disabled: !connected,
      action: () => {
        send("requestBans", { sessionId: sess.id });
        openModal({ kind: "bans", sessionId: sess.id });
      },
    },
    {
      label: "Complaints List…",
      disabled: !connected,
      action: () => {
        send("requestComplaints", { sessionId: sess.id });
        openModal({ kind: "complaints", sessionId: sess.id });
      },
    },
    {
      label: "Offline Messages…",
      disabled: !connected,
      action: () => {
        send("requestOfflineMessages", { sessionId: sess.id });
        openModal({ kind: "offlineMessages", sessionId: sess.id });
      },
    },
    { label: "Edit Virtual Server…", disabled: !connected, action: () => openModal({ kind: "editServer", sessionId: sess.id }) },
    { label: "ServerQuery Login…", disabled: !connected, action: () => openModal({ kind: "queryLogin", sessionId: sess.id }) },
    { sep: true },
    { label: "Reconnect", disabled: sess.status !== "disconnected", action: () => send("reconnect", { sessionId: sess.id }) },
    { label: "Disconnect", action: () => send("closeSession", { sessionId: sess.id }) },
  ]);
}

function openChannelContextMenu(x: number, y: number, sess: SessionViewState, channel: ChannelInfo, hasChildren: boolean, expanded: boolean): void {
  const ownCh = sess.snapshot?.clients.find((c) => c.id === sess.snapshot?.ownClientId)?.channel;
  const isWhisper = sess.whisperTargets.channels.includes(channel.id);
  const items: ContextMenuItem[] = [
    { label: "Switch to Channel", disabled: channel.id === ownCh, action: () => joinOrAskPassword(sess, channel) },
  ];
  if (hasChildren) {
    items.push({ label: expanded ? "Collapse Subchannels" : "Expand Subchannels", action: () => send("toggleCollapsed", { sessionId: sess.id, channelId: channel.id }) });
  }
  items.push(
    {
      label: "Open File Browser…",
      action: () => {
        send("listFiles", { sessionId: sess.id, channelId: channel.id, path: "/" });
        openModal({ kind: "files", sessionId: sess.id, channelId: channel.id });
      },
    },
    {
      label: isWhisper ? "Remove from Whisper List" : "Add to Whisper List",
      action: () => send("toggleWhisperTarget", { sessionId: sess.id, kind: "channel", id: channel.id }),
    },
    { sep: true },
    { label: "Copy Channel Name", action: () => window.tsNative?.copyText(channel.name) },
  );
  showContextMenu(x, y, channel.name, items);
}

function openClientContextMenu(x: number, y: number, sess: SessionViewState, client: ClientInfo): void {
  if (!state) return;
  const isOwn = client.id === sess.snapshot?.ownClientId;
  if (isOwn) {
    showContextMenu(x, y, `${client.name} (You)`, [
      {
        label: "Change Nickname…",
        action: () =>
          openModal({
            kind: "prompt",
            title: "Change Nickname",
            label: "Nickname",
            initial: client.name,
            submitLabel: "Change",
            onSubmit: (v) => v.trim() && send("setNickname", { sessionId: sess.id, name: v.trim() }),
          }),
      },
      sess.away
        ? { label: "Clear Away Status", action: () => send("setAway", { sessionId: sess.id, message: null }) }
        : { label: "Set Away Status…", action: () => openModal({ kind: "away" }) },
      { label: state.micMuted ? "Unmute Microphone" : "Mute Microphone", action: () => send("toggleMic") },
      { sep: true },
      { label: "Copy Nickname", action: () => window.tsNative?.copyText(client.name) },
    ]);
    return;
  }

  const ownChannel = sess.snapshot?.clients.find((c) => c.id === sess.snapshot?.ownClientId)?.channel;
  const vol = state.config.volumes[client.uid] ?? 1;
  const isWhisper = sess.whisperTargets.clients.includes(client.id);
  const exception = state.config.whisperExceptions.includes(client.uid);
  const blocking = state.config.blockWhispers;

  showContextMenu(x, y, client.name, [
    { label: "Open Text Chat", action: () => send("openPrivateChat", { sessionId: sess.id, clientId: client.id }) },
    {
      label: "Poke Client…",
      action: () =>
        openModal({
          kind: "prompt",
          title: `Poke ${client.name}`,
          label: "Poke Message",
          placeholder: "Optional message",
          submitLabel: "Poke",
          onSubmit: (v) => send("poke", { sessionId: sess.id, clientId: client.id, message: v }),
        }),
    },
    { sep: true },
    { label: `Change Volume… (${Math.round(vol * 100)}%)`, action: () => openModal({ kind: "volume", sessionId: sess.id, clientId: client.id }) },
    { label: vol === 0 ? "Unmute Client" : "Mute Client", action: () => send("setVolume", { uid: client.uid, volume: vol === 0 ? 1 : 0 }) },
    {
      label: isWhisper ? "Remove from Whisper List" : "Add to Whisper List",
      action: () => send("toggleWhisperTarget", { sessionId: sess.id, kind: "client", id: client.id }),
    },
    {
      label: blocking ? (exception ? "Block Whispers From" : "Allow Whispers From") : exception ? "Allow Whispers From" : "Block Whispers From",
      action: () => send("toggleWhisperException", { uid: client.uid }),
    },
    { sep: true },
    {
      label: "Move to My Channel",
      disabled: ownChannel === undefined || client.channel === ownChannel,
      action: () => {
        const ch = sess.snapshot?.channels.find((c) => c.id === ownChannel);
        if (ch) moveOrAskPassword(sess, client.id, ch);
      },
    },
    { label: "Move to Channel…", action: () => openModal({ kind: "movePicker", sessionId: sess.id, clientId: client.id }) },
    { label: "Kick Client from Channel…", action: () => openModal({ kind: "kick", sessionId: sess.id, clientId: client.id, from: "channel" }) },
    { label: "Kick Client from Server…", action: () => openModal({ kind: "kick", sessionId: sess.id, clientId: client.id, from: "server" }) },
    { label: "Ban Client…", action: () => openModal({ kind: "ban", sessionId: sess.id, clientId: client.id }) },
    { sep: true },
    {
      label: "Set Server Groups…",
      disabled: client.databaseId === 0,
      action: () => {
        send("requestServerGroups", { sessionId: sess.id });
        openModal({ kind: "serverGroups", sessionId: sess.id, clientId: client.id });
      },
    },
    {
      label: "Set Channel Group…",
      disabled: client.databaseId === 0,
      action: () => {
        send("requestChannelGroups", { sessionId: sess.id });
        openModal({ kind: "channelGroup", sessionId: sess.id, clientId: client.id });
      },
    },
    {
      label: "Send Offline Message…",
      disabled: !client.uid,
      action: () => openModal({ kind: "sendOfflineMessage", sessionId: sess.id, uid: client.uid, name: client.name }),
    },
    { sep: true },
    { label: "Copy Nickname", action: () => window.tsNative?.copyText(client.name) },
  ]);
}

function openTalkModeContextMenu(x: number, y: number): void {
  if (!state) return;
  const mode = state.config.talkMode;
  const pttKey = state.config.pttKey.toUpperCase();
  const items: ContextMenuItem[] = [
    {
      label: `${mode === "vad" ? "✓ " : "   "}Voice Activation`,
      action: () => send("setConfig", { patch: { talkMode: "vad" } }),
    },
    {
      label: `${mode === "ptt" ? "✓ " : "   "}Push-To-Talk (${pttKey})`,
      action: () => send("setConfig", { patch: { talkMode: "ptt" } }),
    },
    {
      label: `${mode === "toggle" ? "✓ " : "   "}Toggle to Talk (⌃T)`,
      action: () => send("setConfig", { patch: { talkMode: "toggle" } }),
    },
  ];
  if (mode === "toggle") {
    items.push(
      { sep: true },
      {
        label: state.toggled ? "Stop Transmitting (⌃T)" : "Start Transmitting (⌃T)",
        action: () => send("toggleTalk"),
      },
    );
  }
  items.push(
    { sep: true },
    {
      label: state.micMuted ? "Unmute Microphone (⌃X)" : "Mute Microphone (⌃X)",
      action: () => send("toggleMic"),
    },
    {
      label: "Capture Preferences…",
      action: () => openModal({ kind: "settings", tab: "capture" }),
    },
  );
  showContextMenu(x, y, "Microphone & Talk Mode", items);
}

function openWhisperContextMenu(x: number, y: number, sess: SessionViewState): void {
  const items: ContextMenuItem[] = [];
  for (const cid of sess.whisperTargets.channels) {
    const name = sess.snapshot?.channels.find((c) => c.id === cid)?.name ?? `#${cid}`;
    items.push({ label: `Remove channel: ${name}`, action: () => send("toggleWhisperTarget", { sessionId: sess.id, kind: "channel", id: cid }) });
  }
  for (const id of sess.whisperTargets.clients) {
    const name = sess.snapshot?.clients.find((c) => c.id === id)?.name ?? `#${id}`;
    items.push({ label: `Remove client: ${name}`, action: () => send("toggleWhisperTarget", { sessionId: sess.id, kind: "client", id }) });
  }
  if (items.length === 0) {
    items.push({ label: "Whisper list empty (right-click channels or clients to add)", disabled: true });
  } else {
    items.push(
      { sep: true },
      { label: sess.whisperLocked ? "Unlock Whisper" : "Lock Whisper On", action: () => send("setWhisperLocked", { sessionId: sess.id, locked: !sess.whisperLocked }) },
      { label: "Clear Whisper List", action: () => send("clearWhisperTargets", { sessionId: sess.id }) },
    );
  }
  showContextMenu(x, y, "Whisper List", items);
}

// ---- Fast 15Hz Voice Meter Updater (zero full DOM re-render) ----

function updateVoiceMeters(voice: VoiceTelemetry): void {
  const dbEl = $("dock-db");
  const fill = $("dock-fill");
  const threshold = $("dock-threshold");

  dbEl.textContent = `${rmsToDb(voice.level).toFixed(0)} dB`;
  fill.style.width = `${rmsToMeterPct(voice.level).toFixed(1)}%`;
  threshold.style.left = `${rmsToMeterPct(voice.effectiveThreshold).toFixed(1)}%`;

  if (currentModal?.kind === "settings") {
    updateSettingsVoiceMeter($("modal-window"), voice, { skipThresholdSync: activePointerDrag });
  }
}

// ---- Toolbar, Server Tabs & Minimal Footer ----

function renderToolbarAndTabs(s: AppViewState): void {
  $("active-identity-label").textContent = s.config.defaultIdentity || "default";

  const mode = s.config.talkMode;
  const modeLabel =
    mode === "ptt"
      ? `Push-To-Talk (${s.config.pttKey.toUpperCase()})`
      : mode === "toggle"
        ? `Toggle to Talk${s.toggled ? " (On)" : ""}`
        : "Voice Activation";

  const micBtn = $("btn-mic");
  micBtn.classList.toggle("muted", s.micMuted);
  micBtn.classList.toggle("talking", !s.micMuted && (s.talking || s.toggled));
  micBtn.querySelector(".ic-on")?.classList.toggle("hidden", s.micMuted);
  micBtn.querySelector(".ic-off")?.classList.toggle("hidden", !s.micMuted);
  micBtn.dataset.tip = s.micMuted
    ? `Microphone Muted · Click to unmute (⌃X) · Right-click for ${modeLabel}`
    : `Microphone (${modeLabel}) · Click to mute (⌃X) · Right-click to switch mode`;

  const spkBtn = $("btn-speaker");
  spkBtn.classList.toggle("muted", s.speakerMuted);
  spkBtn.querySelector(".ic-on")?.classList.toggle("hidden", s.speakerMuted);
  spkBtn.querySelector(".ic-off")?.classList.toggle("hidden", !s.speakerMuted);
  spkBtn.dataset.tip = s.speakerMuted ? "Speakers Muted · Click to unmute (⌃D)" : "Mute Speakers (⌃D)";

  const sess = activeSession();
  const awayBtn = $("btn-away");
  awayBtn.classList.toggle("away-active", Boolean(sess?.away));
  awayBtn.dataset.tip = sess?.away ? "Away Active · Click to clear Away status" : "Set Away Status";

  const wCount = sess ? sess.whisperTargets.channels.length + sess.whisperTargets.clients.length : 0;
  const wBtn = $("btn-whisper");
  wBtn.classList.toggle("whisper-active", Boolean(s.whisperHeld || sess?.whisperLocked));
  const wBadge = $("whisper-badge");
  wBadge.textContent = String(wCount);
  wBadge.classList.toggle("hidden", wCount === 0);
  wBtn.dataset.tip =
    wCount > 0
      ? `Whisper (${wCount} ${wCount === 1 ? "target" : "targets"}) · Hold to whisper, click to lock, right-click for list`
      : "Whisper · Right-click channels or users to add targets";

  // Server Tab Strip (only shown when ≥ 1 server is open)
  const tabbar = $("server-tabbar");
  const tabsEl = $("server-tabs");
  if (s.sessionIds.length === 0) {
    tabbar.classList.add("hidden");
  } else {
    tabbar.classList.remove("hidden");
    tabsEl.innerHTML = s.sessionIds
      .map((id) => {
        const ss = s.sessions[id];
        if (!ss) return "";
        const active = id === s.activeId;
        const unread = ss.tabs.reduce((sum, t) => sum + t.unread, 0);
        const statusNote =
          ss.status === "disconnected"
            ? `<span class="tab-state-tag error">Offline</span>`
            : ss.status === "connecting" || ss.status === "reconnecting"
              ? `<span class="tab-state-tag">…</span>`
              : "";
        return `
          <div class="server-tab ${active ? "active" : ""}" data-sid="${esc(id)}">
            <span class="tab-label">${esc(ss.label)}</span>
            ${statusNote}
            ${unread > 0 ? `<span class="unread-badge">${unread}</span>` : ""}
            <span class="tab-close" data-close-sid="${esc(id)}" title="Disconnect">×</span>
          </div>`;
      })
      .join("");

    tabsEl.querySelectorAll<HTMLElement>("[data-sid]").forEach((el) => {
      el.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest("[data-close-sid]")) return;
        send("setActive", { sessionId: el.dataset.sid });
      });
      el.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        const ss = s.sessions[el.dataset.sid!];
        if (ss) openServerContextMenu(e.clientX, e.clientY, ss);
      });
    });

    tabsEl.querySelectorAll<HTMLElement>("[data-close-sid]").forEach((el) =>
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        send("closeSession", { sessionId: el.dataset.closeSid });
      }),
    );
  }

  // Minimal macOS Status Footer
  const footerLeft = $("footer-status");
  if (!sess) {
    footerLeft.textContent = s.demo ? "Demo Mode" : "Not Connected";
  } else if (sess.serverInfo) {
    footerLeft.textContent = `${sess.server?.serverName || sess.label} · ${Math.round(sess.serverInfo.pingMs)} ms · ${sess.serverInfo.packetLossPercent.toFixed(1)}% loss`;
  } else {
    footerLeft.textContent = sess.statusText;
  }

  const devEl = $("dock-device");
  devEl.textContent = s.audio.state === "ready" ? s.audio.output || "CoreAudio" : s.audio.message || s.audio.state;

  updateVoiceMeters(s.voice);
}

// ---- Clean macOS Empty State ----

function renderEmptyView(s: AppViewState): void {
  const emptyEl = $("empty-view");
  const bookmarks = s.bookmarks.slice(0, 6);

  emptyEl.innerHTML = `
    <div class="empty-box">
      <div class="empty-icon">
        <img src="logo.svg" alt="TuimSpeak" width="76" height="76" draggable="false" />
      </div>
      <h2>Not Connected</h2>
      <p>Connect to a TeamSpeak 3, TeamSpeak 6, or TeaSpeak server to join a channel.</p>
      <div class="empty-actions">
        <button class="btn primary" id="empty-connect">Connect to Server…</button>
        <button class="btn" id="empty-bookmarks">Bookmarks…</button>
        <button class="btn" id="empty-prefs">Audio Setup…</button>
      </div>
      ${
        bookmarks.length > 0
          ? `<div class="empty-bookmarks">
              <div class="empty-bm-header">Bookmarks</div>
              ${bookmarks
                .map(
                  (b, i) => `
                <div class="empty-bm-row" data-empty-bm="${i}">
                  <div style="min-width:0;flex:1">
                    <div style="font-weight:500;font-size:12.5px">${esc(b.name)}</div>
                    <div class="hint-text">${esc(b.address)}${b.nickname ? ` · ${esc(b.nickname)}` : ""}</div>
                  </div>
                  <button class="btn small">Connect</button>
                </div>`,
                )
                .join("")}
            </div>`
          : ""
      }
    </div>
  `;

  emptyEl.querySelector("#empty-connect")?.addEventListener("click", () => openModal({ kind: "connect" }));
  emptyEl.querySelector("#empty-bookmarks")?.addEventListener("click", () => openModal({ kind: "bookmarks" }));
  emptyEl.querySelector("#empty-prefs")?.addEventListener("click", () => openModal({ kind: "settings", tab: "capture" }));
  emptyEl.querySelectorAll<HTMLElement>("[data-empty-bm]").forEach((row) =>
    row.addEventListener("click", () => send("connectBookmark", { index: Number(row.dataset.emptyBm) })),
  );
}

// ---- Channel Tree (Native TeamSpeak 3 Iconography) ----

function renderTree(s: AppViewState, sess: SessionViewState | undefined): void {
  const filterInput = $<HTMLInputElement>("tree-filter");
  const clearBtn = $("tree-filter-clear");
  const treeEl = $("channel-tree");

  if (!sess) {
    filterInput.value = "";
    filterInput.disabled = true;
    clearBtn.classList.add("hidden");
    treeEl.innerHTML = `<div class="hint-text" style="padding:14px 8px;text-align:center">No active server</div>`;
    return;
  }

  filterInput.disabled = false;
  if (document.activeElement !== filterInput) {
    filterInput.value = sess.filter ?? "";
  }
  clearBtn.classList.toggle("hidden", !sess.filter);

  if (!sess.snapshot) {
    treeEl.innerHTML = `<div class="hint-text" style="padding:14px 8px">${esc(sess.statusText)}</div>`;
    return;
  }

  const talkSet = new Set(sess.talkers);
  const whisperSet = new Set(sess.whisperers);
  const ownId = sess.snapshot.ownClientId;
  const ownChannelId = sess.snapshot.clients.find((c) => c.id === ownId)?.channel;
  const sel = sess.selection;

  if (selectedSessionId !== sess.id) {
    selectedSessionId = sess.id;
    selectedClientIds.clear();
    lastSelectedClientId = null;
  } else {
    const present = new Set(sess.snapshot.clients.map((c) => c.id));
    for (const id of selectedClientIds) {
      if (!present.has(id)) selectedClientIds.delete(id);
    }
  }

  treeEl.innerHTML = sess.tree
    .map((row) => {
      if (row.kind === "server") {
        const selected = sel?.kind === "server";
        return `
          <div class="tree-row server-row ${selected ? "selected" : ""}" data-row="server">
            <span class="tree-icon" style="color:var(--accent)">${SVG_SERVER}</span>
            <span class="tree-name">${esc(sess.server?.serverName || sess.label)}</span>
            <span class="tree-count">${sess.snapshot!.serverClientsOnline}/${sess.snapshot!.serverMaxClients || "?"}</span>
          </div>`;
      }
      if (row.kind === "channel") {
        if (row.spacer) {
          const text = row.spacer.text;
          if (row.spacer.align === "repeat" || !text.trim()) {
            return `<div class="tree-row spacer-row"><div class="spacer-line"></div></div>`;
          }
          const cls = row.spacer.align === "center" ? "spacer-center" : row.spacer.align === "right" ? "spacer-right" : "";
          return `<div class="tree-row spacer-row ${cls}"><span>${esc(text)}</span></div>`;
        }
        const ch = row.channel;
        const selected = sel?.kind === "channel" && sel.id === ch.id;
        const isOwnChannel = ch.id === ownChannelId;
        const isWhisper = sess.whisperTargets.channels.includes(ch.id);
        const pad = 6 + (row.depth - 1) * 14;
        return `
          <div class="tree-row channel-row ${selected ? "selected" : ""} ${isOwnChannel ? "own-channel" : ""}" data-row="channel" data-cid="${ch.id}" style="padding-left:${pad}px">
            <span class="tree-chevron" data-toggle-cid="${ch.id}">${row.hasChildren ? (row.expanded ? "▾" : "▸") : ""}</span>
            <span class="tree-icon" style="color:${isOwnChannel ? "var(--accent)" : "var(--text-muted)"}">${ch.hasPassword ? SVG_CHANNEL_LOCK : SVG_CHANNEL}</span>
            <span class="tree-name">${esc(ch.name)}</span>
            ${isWhisper ? `<span class="mini-ic purple" title="Whisper target">${SVG_WHISPER}</span>` : ""}
            ${row.clientCount > 0 ? `<span class="tree-count">${row.clientCount}${ch.maxClients ? `/${ch.maxClients}` : ""}</span>` : ""}
          </div>`;
      }

      const c = row.client;
      const isOwn = c.id === ownId;
      const selected = selectedClientIds.has(c.id) || (selectedClientIds.size === 0 && sel?.kind === "client" && sel.id === c.id);
      const talking = isOwn ? sess.selfTalking : talkSet.has(c.id);
      const whispering = whisperSet.has(c.id);
      const muted = c.inputMuted || c.outputMuted || !c.inputHardwareEnabled;
      const orbClasses = [
        "ts-orb",
        whispering ? "whispering" : talking ? "talking" : c.away ? "away" : muted ? "muted" : "",
        c.isChannelCommander ? "cc" : "",
      ].filter(Boolean).join(" ");
      const vol = s.config.volumes[c.uid];
      const isWhisperTarget = sess.whisperTargets.clients.includes(c.id);
      const pad = 16 + (row.depth - 1) * 14;

      const badges: string[] = [];
      if (c.isChannelCommander) badges.push(`<span class="mini-ic amber" title="Channel Commander">${SVG_CC}</span>`);
      if (c.away) badges.push(`<span class="mini-ic amber" title="Away${c.awayMessage ? `: ${esc(c.awayMessage)}` : ""}">${SVG_AWAY}</span>`);
      if (c.inputMuted || !c.inputHardwareEnabled) badges.push(`<span class="mini-ic red" title="Microphone muted">${SVG_MIC_MUTED}</span>`);
      if (c.outputMuted) badges.push(`<span class="mini-ic red" title="Speakers muted">${SVG_SPK_MUTED}</span>`);
      if (isWhisperTarget) badges.push(`<span class="mini-ic purple" title="Whisper target">${SVG_WHISPER}</span>`);
      if (vol !== undefined && vol !== 1) badges.push(`<span class="mini-vol">${Math.round(vol * 100)}%</span>`);

      return `
        <div class="tree-row client-row ${selected ? "selected" : ""} ${clientDrag?.active && clientDrag.clientIds.includes(c.id) ? "drag-source" : ""}" data-row="client" data-clid="${c.id}" data-cid="${c.channel}" style="padding-left:${pad}px">
          <span class="${orbClasses}"></span>
          <span class="tree-name ${isOwn ? "client-self" : ""}">${esc(c.name)}</span>
          ${badges.length > 0 ? `<span class="mini-badges">${badges.join("")}</span>` : ""}
        </div>`;
    })
    .join("");

  const visibleClientIds = sess.tree
    .filter((r): r is Extract<typeof r, { kind: "client" }> => r.kind === "client")
    .map((r) => r.client.id);

  treeEl.querySelectorAll<HTMLElement>("[data-row]").forEach((rowEl) => {
    const kind = rowEl.dataset.row;
    if (kind === "server") {
      rowEl.addEventListener("click", () => {
        selectedClientIds.clear();
        send("select", { sessionId: sess.id, selection: { kind: "server" } });
      });
      rowEl.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        openServerContextMenu(e.clientX, e.clientY, sess);
      });
    } else if (kind === "channel") {
      const cid = Number(rowEl.dataset.cid);
      const rowData = sess.tree.find((r) => r.kind === "channel" && r.channel.id === cid) as Extract<SessionViewState["tree"][number], { kind: "channel" }> | undefined;
      rowEl.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest("[data-toggle-cid]")) {
          if (rowData?.hasChildren) send("toggleCollapsed", { sessionId: sess.id, channelId: cid });
          return;
        }
        selectedClientIds.clear();
        send("select", { sessionId: sess.id, selection: { kind: "channel", id: cid } });
      });
      rowEl.addEventListener("dblclick", () => {
        if (rowData) joinOrAskPassword(sess, rowData.channel);
      });
      rowEl.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        if (rowData) openChannelContextMenu(e.clientX, e.clientY, sess, rowData.channel, rowData.hasChildren, rowData.expanded);
      });
    } else if (kind === "client") {
      const clid = Number(rowEl.dataset.clid);
      const client = sess.snapshot?.clients.find((c) => c.id === clid);
      rowEl.addEventListener("click", (e) => {
        if (e.shiftKey && lastSelectedClientId !== null) {
          const a = visibleClientIds.indexOf(lastSelectedClientId);
          const b = visibleClientIds.indexOf(clid);
          if (a >= 0 && b >= 0) {
            const [lo, hi] = a < b ? [a, b] : [b, a];
            if (!(e.metaKey || e.ctrlKey)) selectedClientIds.clear();
            for (let i = lo; i <= hi; i++) selectedClientIds.add(visibleClientIds[i]!);
          } else {
            selectedClientIds.add(clid);
          }
          renderTree(s, sess);
          return;
        }
        if (e.metaKey || e.ctrlKey) {
          if (selectedClientIds.size === 0 && sel?.kind === "client") {
            selectedClientIds.add(sel.id);
          }
          if (selectedClientIds.has(clid)) selectedClientIds.delete(clid);
          else selectedClientIds.add(clid);
          lastSelectedClientId = clid;
          renderTree(s, sess);
          return;
        }
        selectedClientIds = new Set([clid]);
        lastSelectedClientId = clid;
        send("select", { sessionId: sess.id, selection: { kind: "client", id: clid } });
      });
      rowEl.addEventListener("dblclick", () => {
        if (client && client.id !== ownId) send("openPrivateChat", { sessionId: sess.id, clientId: clid });
      });
      rowEl.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        if (!client) return;
        if (selectedClientIds.size > 1 && selectedClientIds.has(clid)) {
          openMultiClientContextMenu(e.clientX, e.clientY, sess, [...selectedClientIds]);
        } else {
          openClientContextMenu(e.clientX, e.clientY, sess, client);
        }
      });
      rowEl.addEventListener("mousedown", (e) => {
        if (e.button !== 0 || !client || e.metaKey || e.ctrlKey || e.shiftKey) return;
        const ids = selectedClientIds.size > 1 && selectedClientIds.has(clid) ? [...selectedClientIds] : [clid];
        const label = ids.length > 1 ? `${ids.length} clients` : client.name;
        clientDrag = {
          sessionId: sess.id,
          clientIds: ids,
          label,
          startX: e.clientX,
          startY: e.clientY,
          active: false,
          targetChannelId: null,
          ghostEl: null,
        };
      });
    }
  });
}

// ---- Inspector Panel (Classic TeamSpeak 3 Right Info Pane) ----

function renderInfoPanel(s: AppViewState, sess: SessionViewState): void {
  const infoEl = $("info-panel");
  const sel = sess.selection ?? { kind: "server" };

  if (sel.kind === "client" && sess.snapshot) {
    const c = sess.snapshot.clients.find((x) => x.id === sel.id);
    if (c) {
      const isOwn = c.id === sess.snapshot.ownClientId;
      const ch = sess.snapshot.channels.find((x) => x.id === c.channel)?.name ?? "";
      const ci = sess.clientInfo[c.id];
      const vol = s.config.volumes[c.uid] ?? 1;

      infoEl.innerHTML = `
        <div class="info-header">
          <div>
            <div class="info-title">${esc(c.name)}${isOwn ? ` <span class="hint-text">· You</span>` : ""}</div>
            <div class="info-subtitle">In channel ${esc(ch)}</div>
          </div>
          <div class="info-actions">
            ${
              isOwn
                ? `<button class="btn small" id="info-nick">Change Nickname</button>
                   <button class="btn small" id="info-away">${sess.away ? "Clear Away" : "Set Away"}</button>`
                : `<button class="btn small" id="info-pm">Chat</button>
                   <button class="btn small" id="info-poke">Poke</button>
                   <button class="btn small" id="info-more">Actions…</button>`
            }
          </div>
        </div>
        ${
          !isOwn
            ? `<div class="inline-vol-bar">
                <span style="color:var(--text-secondary);font-weight:500">Client Volume</span>
                <input type="range" class="mac-slider" id="inline-user-vol" min="0" max="2" step="0.05" value="${vol}" />
                <span class="slider-val" id="inline-user-vol-val" style="min-width:44px">${vol === 0 ? "Muted" : `${Math.round(vol * 100)}%`}</span>
                <button class="btn small" id="inline-user-mute">${vol === 0 ? "Unmute" : "Mute"}</button>
              </div>`
            : ""
        }
        <table class="ts-prop-table">
          <tbody>
            <tr><th>Nickname</th><td>${esc(c.name)}</td></tr>
            <tr><th>Channel</th><td>${esc(ch)}</td></tr>
            ${c.country ? `<tr><th>Country</th><td>${esc(c.country)}</td></tr>` : ""}
            ${c.away ? `<tr><th>Away</th><td>${esc(c.awayMessage || "Yes")}</td></tr>` : ""}
            ${ci?.pingMs != null ? `<tr><th>Ping</th><td>${Math.round(ci.pingMs)} ms</td></tr>` : ""}
            ${ci ? `<tr><th>Packet Loss</th><td>${ci.packetLossPercent.toFixed(1)}%</td></tr>` : ""}
            ${ci?.connectedSecs != null ? `<tr><th>Online Time</th><td>${esc(formatDuration(ci.connectedSecs))}</td></tr>` : ""}
            ${ci?.ip ? `<tr><th>IP Address</th><td>${esc(ci.ip)}</td></tr>` : ""}
            ${c.uid ? `<tr><th>Unique ID</th><td style="font-family:ui-monospace,Menlo,monospace;font-size:11.5px">${esc(c.uid)}</td></tr>` : ""}
          </tbody>
        </table>
      `;

      infoEl.querySelector("#info-nick")?.addEventListener("click", () =>
        openModal({
          kind: "prompt",
          title: "Change Nickname",
          label: "Nickname",
          initial: c.name,
          submitLabel: "Change",
          onSubmit: (v) => v.trim() && send("setNickname", { sessionId: sess.id, name: v.trim() }),
        }),
      );
      infoEl.querySelector("#info-away")?.addEventListener("click", () =>
        sess.away ? send("setAway", { sessionId: sess.id, message: null }) : openModal({ kind: "away" }),
      );
      infoEl.querySelector("#info-pm")?.addEventListener("click", () => send("openPrivateChat", { sessionId: sess.id, clientId: c.id }));
      infoEl.querySelector("#info-poke")?.addEventListener("click", () =>
        openModal({
          kind: "prompt",
          title: `Poke ${c.name}`,
          label: "Message",
          submitLabel: "Poke",
          onSubmit: (v) => send("poke", { sessionId: sess.id, clientId: c.id, message: v }),
        }),
      );
      infoEl.querySelector("#info-more")?.addEventListener("click", (e) => {
        e.stopPropagation();
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        openClientContextMenu(r.left, r.bottom + 4, sess, c);
      });
      infoEl.querySelector<HTMLInputElement>("#inline-user-vol")?.addEventListener("input", (e) => {
        const v = Number((e.target as HTMLInputElement).value);
        const lbl = infoEl.querySelector("#inline-user-vol-val");
        if (lbl) lbl.textContent = v === 0 ? "Muted" : `${Math.round(v * 100)}%`;
        send("setVolume", { uid: c.uid, volume: v });
      });
      infoEl.querySelector("#inline-user-mute")?.addEventListener("click", () =>
        send("setVolume", { uid: c.uid, volume: vol === 0 ? 1 : 0 }),
      );
      return;
    }
  }

  if (sel.kind === "channel" && sess.snapshot) {
    const ch = sess.snapshot.channels.find((x) => x.id === sel.id);
    if (ch) {
      const ownCh = sess.snapshot.clients.find((c) => c.id === sess.snapshot?.ownClientId)?.channel;
      const inCh = sess.snapshot.clients.filter((c) => c.channel === ch.id && (!c.isQuery || s.config.showQueryClients)).length;
      infoEl.innerHTML = `
        <div class="info-header">
          <div>
            <div class="info-title">${esc(ch.name)}</div>
            <div class="info-subtitle">Channel</div>
          </div>
          <div class="info-actions">
            ${ch.id !== ownCh ? `<button class="btn small primary" id="info-join">Switch to Channel</button>` : ""}
            <button class="btn small" id="info-files">File Browser…</button>
            <button class="btn small" id="info-ch-whisper">${sess.whisperTargets.channels.includes(ch.id) ? "Unwhisper" : "Whisper"}</button>
          </div>
        </div>
        <table class="ts-prop-table">
          <tbody>
            <tr><th>Channel Name</th><td>${esc(ch.name)}</td></tr>
            <tr><th>Topic</th><td>${ch.topic ? esc(ch.topic) : `<span class="hint-text">None</span>`}</td></tr>
            <tr><th>Audio Codec</th><td>${esc(ch.codec || "Opus Voice")}</td></tr>
            <tr><th>Password</th><td>${ch.hasPassword ? "Protected" : "None"}</td></tr>
            <tr><th>Current Clients</th><td>${inCh}${ch.maxClients ? ` / ${ch.maxClients}` : " (Unlimited)"}</td></tr>
          </tbody>
        </table>
      `;
      infoEl.querySelector("#info-join")?.addEventListener("click", () => joinOrAskPassword(sess, ch));
      infoEl.querySelector("#info-files")?.addEventListener("click", () => {
        send("listFiles", { sessionId: sess.id, channelId: ch.id, path: "/" });
        openModal({ kind: "files", sessionId: sess.id, channelId: ch.id });
      });
      infoEl.querySelector("#info-ch-whisper")?.addEventListener("click", () =>
        send("toggleWhisperTarget", { sessionId: sess.id, kind: "channel", id: ch.id }),
      );
      return;
    }
  }

  const si = sess.serverInfo;
  infoEl.innerHTML = `
    <div class="info-header">
      <div>
        <div class="info-title">
          <span>${esc(sess.server?.serverName || sess.label)}</span>
        </div>
        <div class="info-subtitle">${esc(sess.address)}</div>
      </div>
      <div class="info-actions">
        ${sess.status === "disconnected" ? `<button class="btn small primary" id="info-reconnect">Reconnect</button>` : ""}
        <button class="btn small" id="info-bookmark">Bookmark</button>
        <button class="btn small" id="info-srv-menu">Server…</button>
      </div>
    </div>
    <table class="ts-prop-table">
      <tbody>
        <tr><th>Server Name</th><td>${esc(sess.server?.serverName || sess.label)}</td></tr>
        <tr><th>Address</th><td>${esc(sess.address)}</td></tr>
        ${sess.server?.serverVersion ? `<tr><th>Version</th><td>${esc(sess.server.serverVersion)}</td></tr>` : ""}
        ${sess.snapshot ? `<tr><th>Online Clients</th><td>${sess.snapshot.serverClientsOnline} / ${sess.snapshot.serverMaxClients || "?"}</td></tr>` : ""}
        ${sess.snapshot ? `<tr><th>Channels</th><td>${sess.snapshot.serverChannelsOnline}</td></tr>` : ""}
        ${si ? `<tr><th>Ping / Loss</th><td>${Math.round(si.pingMs)} ms · ${si.packetLossPercent.toFixed(1)}% loss</td></tr>` : ""}
        ${si ? `<tr><th>Bandwidth</th><td>↑ ${esc(formatBytes(si.bandwidthSentLastSecond))}/s · ↓ ${esc(formatBytes(si.bandwidthReceivedLastSecond))}/s</td></tr>` : ""}
      </tbody>
    </table>
    ${sess.server?.welcomeMessage ? `<div class="welcome-note">${renderInlineBBCode(sess.server.welcomeMessage)}</div>` : ""}
  `;
  infoEl.querySelectorAll<HTMLElement>("[data-url]").forEach((link) =>
    link.addEventListener("click", (e) => {
      e.preventDefault();
      window.tsNative?.openUrl(link.dataset.url!);
    }),
  );
  infoEl.querySelector("#info-reconnect")?.addEventListener("click", () => send("reconnect", { sessionId: sess.id }));
  infoEl.querySelector("#info-bookmark")?.addEventListener("click", () => send("bookmarkSession", { sessionId: sess.id }));
  infoEl.querySelector("#info-srv-menu")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openServerContextMenu(r.left, r.bottom + 4, sess);
  });
}

function renderBanners(sess: SessionViewState): void {
  const stack = $("banner-stack");
  const parts: string[] = [];
  if (micAuthStatus === "denied" || micAuthStatus === "restricted") {
    parts.push(`
      <div class="mic-banner">
        <span>Microphone access is ${esc(micAuthStatus)} in macOS Privacy &amp; Security.</span>
        <button class="btn small" id="banner-mic-help">Capture Preferences</button>
      </div>`);
  }
  if (sess.poke) {
    parts.push(`
      <div class="poke-banner">
        <span><strong>${esc(sess.poke.from)}</strong> poked you${sess.poke.message ? `: ${esc(sess.poke.message)}` : ""}</span>
        <button class="btn small" id="banner-dismiss-poke">Dismiss</button>
      </div>`);
  }
  stack.innerHTML = parts.join("");
  stack.querySelector("#banner-mic-help")?.addEventListener("click", () => openModal({ kind: "settings", tab: "capture" }));
  stack.querySelector("#banner-dismiss-poke")?.addEventListener("click", () => send("dismissPoke", { sessionId: sess.id }));
}

function renderInlineBBCode(raw: string): string {
  return esc(raw)
    .replace(/\[url=([^\]]+)\]([\s\S]*?)\[\/url\]/gi, (_, u: string, t: string) => {
      const href = /^https?:\/\//i.test(u) ? u : `https://${u}`;
      return `<a class="chat-link" data-url="${href}">${t}</a>`;
    })
    .replace(/\[url\]([\s\S]*?)\[\/url\]/gi, (_, u: string) => {
      const href = /^https?:\/\//i.test(u) ? u : `https://${u}`;
      return `<a class="chat-link" data-url="${href}">${u}</a>`;
    })
    .replace(/\[b\]([\s\S]*?)\[\/b\]/gi, "<strong>$1</strong>")
    .replace(/\[i\]([\s\S]*?)\[\/i\]/gi, "<em>$1</em>")
    .replace(/\[u\]([\s\S]*?)\[\/u\]/gi, "<u>$1</u>");
}

function renderSegments(segments: Segment[] | undefined, fallback: string): string {
  if (!segments || segments.length === 0) return esc(fallback);
  return segments
    .map((seg) => {
      const styles: string[] = [];
      if (seg.bold) styles.push("font-weight:700");
      if (seg.italic) styles.push("font-style:italic");
      if (seg.underline) styles.push("text-decoration:underline");
      if (seg.strikethrough) styles.push("text-decoration:line-through");
      if (seg.color && /^[#a-z0-9(),.\s]+$/i.test(seg.color)) styles.push(`color:${seg.color}`);
      const styleAttr = styles.length ? ` style="${styles.join(";")}"` : "";
      if (seg.url) {
        return `<a class="chat-link" data-url="${esc(seg.url)}"${styleAttr}>${esc(seg.text)}</a>`;
      }
      return `<span${styleAttr}>${esc(seg.text)}</span>`;
    })
    .join("");
}

function formatClock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function renderChat(sess: SessionViewState): void {
  const tabsEl = $("chat-tabs");
  tabsEl.innerHTML = sess.tabs
    .map((t) => {
      const active = t.id === sess.activeTab;
      const closable = t.id.startsWith("pm:");
      return `
        <button class="chat-tab ${active ? "active" : ""}" data-chat-tab="${esc(t.id)}">
          <span>${esc(t.title)}</span>
          ${t.unread > 0 ? `<span class="unread-badge">${t.unread}</span>` : ""}
          ${closable ? `<span class="tab-close" data-close-chat="${esc(t.id)}">×</span>` : ""}
        </button>`;
    })
    .join("");

  tabsEl.querySelectorAll<HTMLElement>("[data-chat-tab]").forEach((btn) =>
    btn.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest("[data-close-chat]")) return;
      send("selectTab", { sessionId: sess.id, tab: btn.dataset.chatTab as TabId });
    }),
  );
  tabsEl.querySelectorAll<HTMLElement>("[data-close-chat]").forEach((btn) =>
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      send("closeTab", { sessionId: sess.id, tab: btn.dataset.closeChat as TabId });
    }),
  );

  const tab = sess.tabs.find((t) => t.id === sess.activeTab) ?? sess.tabs[0];
  const msgEl = $("chat-messages");
  const inputEl = $<HTMLInputElement>("chat-input");
  inputEl.placeholder = tab ? `Message ${tab.title}…` : "Message…";

  if (!tab) {
    msgEl.innerHTML = "";
    return;
  }

  const key = `${sess.id}:${tab.id}:${tab.lines.length}:${tab.lines.at(-1)?.id ?? 0}`;
  if (key === lastChatKey) return;
  const wasAtBottom = msgEl.scrollHeight - msgEl.scrollTop - msgEl.clientHeight < 36;
  lastChatKey = key;

  msgEl.innerHTML = tab.lines
    .map((l) => {
      const from = l.from ? `<span class="chat-from ${l.self ? "self" : ""}">${esc(l.from)}:</span>` : "";
      return `<div class="chat-line ${l.kind}"><span class="chat-time">${formatClock(l.time)}</span>${from}${renderSegments(l.segments, l.text)}</div>`;
    })
    .join("");

  msgEl.querySelectorAll<HTMLElement>("[data-url]").forEach((link) =>
    link.addEventListener("click", (e) => {
      e.preventDefault();
      window.tsNative?.openUrl(link.dataset.url!);
    }),
  );

  if (wasAtBottom) {
    msgEl.scrollTop = msgEl.scrollHeight;
  }
}

function renderToast(s: AppViewState): void {
  const toast = $("toast");
  if (!s.notice) {
    toast.classList.add("hidden");
    return;
  }
  toast.className = `toast ${s.notice.kind === "error" ? "error" : ""}`;
  toast.innerHTML = `<span>${esc(s.notice.text)}</span><button class="search-clear" id="toast-close">×</button>`;
  toast.querySelector("#toast-close")?.addEventListener("click", () => send("dismissNotice"));
}

function renderAll(): void {
  if (!state) return;
  if (activePointerDrag || clientDrag?.active) {
    // Never replace DOM innerHTML mid-drag (it destroys <input type="range"> or active drag targets).
    pendingRenderAfterDrag = true;
    updateVoiceMeters(state.voice);
    return;
  }
  pendingRenderAfterDrag = false;
  document.documentElement.dataset.theme = state.config.theme;
  renderToolbarAndTabs(state);
  renderToast(state);

  const sess = activeSession();
  const emptyEl = $("empty-view");
  const workspaceEl = $("ts-workspace");
  if (!sess) {
    emptyEl.classList.remove("hidden");
    workspaceEl.classList.add("hidden");
    renderEmptyView(state);
  } else {
    emptyEl.classList.add("hidden");
    workspaceEl.classList.remove("hidden");
    renderTree(state, sess);
    renderInfoPanel(state, sess);
    renderBanners(sess);
    renderChat(sess);
  }

  if (currentModal) {
    const reactiveModals = new Set([
      "identities",
      "bans",
      "complaints",
      "serverGroups",
      "channelGroup",
      "offlineMessages",
      "files",
      "volume",
    ]);
    const typingInInput = Boolean(document.activeElement?.matches("input[type='text'], input[type='password'], input[type='number'], textarea"));
    if (
      reactiveModals.has(currentModal.kind) ||
      ((currentModal.kind === "settings" || currentModal.kind === "bookmarks") && !typingInInput)
    ) {
      renderCurrentModal(false);
    }
  }
}

// ---- Resizable macOS Splitters ----

function initSplitters(): void {
  const vSplit = $("v-splitter");
  const treePane = $("tree-pane");
  const topSplit = $("ts-top-split");
  const savedTreePct = Number(localStorage.getItem("tuim:treeWidthPct"));
  if (Number.isFinite(savedTreePct) && savedTreePct >= 18 && savedTreePct <= 78) {
    treePane.style.width = `${savedTreePct}%`;
  }
  vSplit.addEventListener("mousedown", (e) => {
    e.preventDefault();
    vSplit.classList.add("dragging");
    const onMove = (ev: MouseEvent) => {
      const rect = topSplit.getBoundingClientRect();
      const totalW = rect.width;
      if (totalW <= 0) return;
      const w = Math.max(220, Math.min(totalW - 240, ev.clientX - rect.left));
      const pct = Math.max(18, Math.min(78, (w / totalW) * 100));
      treePane.style.width = `${pct.toFixed(2)}%`;
      localStorage.setItem("tuim:treeWidthPct", pct.toFixed(2));
    };
    const onUp = () => {
      vSplit.classList.remove("dragging");
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });

  const hSplit = $("h-splitter");
  const chatPane = $("chat-pane");
  const workspace = $("ts-workspace");
  const savedChatPct = Number(localStorage.getItem("tuim:chatHeightPct"));
  if (Number.isFinite(savedChatPct) && savedChatPct >= 15 && savedChatPct <= 65) {
    chatPane.style.height = `${savedChatPct}%`;
  }
  hSplit.addEventListener("mousedown", (e) => {
    e.preventDefault();
    hSplit.classList.add("dragging");
    const startY = e.clientY;
    const startH = chatPane.getBoundingClientRect().height;
    const onMove = (ev: MouseEvent) => {
      const totalH = workspace.getBoundingClientRect().height;
      if (totalH <= 0) return;
      const maxH = totalH * 0.65;
      const h = Math.max(120, Math.min(maxH, startH - (ev.clientY - startY)));
      const pct = Math.max(15, Math.min(65, (h / totalH) * 100));
      chatPane.style.height = `${pct.toFixed(2)}%`;
      localStorage.setItem("tuim:chatHeightPct", pct.toFixed(2));
    };
    const onUp = () => {
      hSplit.classList.remove("dragging");
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });
}

// ---- Global Event Wiring ----

function init(): void {
  initSplitters();

  $("btn-connect").addEventListener("click", () => openModal({ kind: "connect" }));
  $("btn-tab-add").addEventListener("click", () => openModal({ kind: "connect" }));

  const bmBtn = $("btn-bookmarks");
  bmBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const r = bmBtn.getBoundingClientRect();
    openBookmarksQuickMenu(r.left, r.bottom + 4);
  });
  bmBtn.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    openModal({ kind: "bookmarks" });
  });

  $("btn-identities").addEventListener("click", () => {
    send("refreshIdentities");
    openModal({ kind: "identities" });
  });
  $("btn-settings").addEventListener("click", () => openModal({ kind: "settings", tab: "capture" }));
  $("btn-help").addEventListener("click", () => openModal({ kind: "help" }));
  $("meter-cluster").addEventListener("click", () => openModal({ kind: "settings", tab: "capture" }));
  $("dock-device").addEventListener("click", () => openModal({ kind: "settings", tab: "playback" }));

  const micBtn = $("btn-mic");
  micBtn.addEventListener("click", () => send("toggleMic"));
  micBtn.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    openTalkModeContextMenu(e.clientX, e.clientY);
  });
  $("btn-speaker").addEventListener("click", () => send("toggleSpeaker"));
  $("btn-away").addEventListener("click", () => {
    const sess = activeSession();
    if (!sess) return;
    if (sess.away) send("setAway", { sessionId: sess.id, message: null });
    else openModal({ kind: "away" });
  });

  // Native macOS-style hover tooltips for [data-tip] elements
  let tipTimer: ReturnType<typeof setTimeout> | null = null;
  let tipTarget: HTMLElement | null = null;
  const tipEl = $("mac-tooltip");
  const hideTip = () => {
    if (tipTimer) {
      clearTimeout(tipTimer);
      tipTimer = null;
    }
    tipTarget = null;
    tipEl.classList.remove("visible");
    tipEl.classList.add("hidden");
  };
  document.addEventListener("mouseover", (e) => {
    const el = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-tip]");
    if (el === tipTarget) return;
    hideTip();
    if (!el || !el.dataset.tip) return;
    tipTarget = el;
    tipTimer = setTimeout(() => {
      if (!tipTarget || !tipTarget.dataset.tip) return;
      tipEl.textContent = tipTarget.dataset.tip;
      tipEl.classList.remove("hidden");
      const r = tipTarget.getBoundingClientRect();
      const tr = tipEl.getBoundingClientRect();
      const left = Math.max(8, Math.min(window.innerWidth - tr.width - 8, r.left + r.width / 2 - tr.width / 2));
      const below = r.bottom + 7 + tr.height <= window.innerHeight - 6;
      const top = below ? r.bottom + 7 : Math.max(8, r.top - tr.height - 7);
      tipEl.style.left = `${left}px`;
      tipEl.style.top = `${top}px`;
      tipEl.classList.add("visible");
    }, 340);
  });
  document.addEventListener("mousedown", hideTip, true);
  window.addEventListener("blur", hideTip);

  let whisperPressed = false;
  const whisperBtn = $("btn-whisper");
  whisperBtn.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    whisperPressed = true;
    send("whisperButtonPress");
  });
  whisperBtn.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const sess = activeSession();
    if (sess) openWhisperContextMenu(e.clientX, e.clientY, sess);
  });

  function clearClientDrag(): void {
    if (!clientDrag) return;
    clientDrag.ghostEl?.remove();
    document.querySelectorAll(".tree-row.drag-over, .tree-row.drag-source").forEach((el) => {
      el.classList.remove("drag-over", "drag-source");
    });
    clientDrag = null;
  }

  window.addEventListener("mousemove", (e) => {
    if (!clientDrag) return;
    const dx = e.clientX - clientDrag.startX;
    const dy = e.clientY - clientDrag.startY;
    if (!clientDrag.active) {
      if (Math.hypot(dx, dy) < 6) return;
      clientDrag.active = true;
      const ghost = document.createElement("div");
      ghost.className = "drag-ghost";
      document.body.appendChild(ghost);
      clientDrag.ghostEl = ghost;
      for (const id of clientDrag.clientIds) {
        document.querySelector(`.tree-row.client-row[data-clid="${id}"]`)?.classList.add("drag-source");
      }
    }

    const ghost = clientDrag.ghostEl!;
    ghost.style.left = `${e.clientX + 14}px`;
    ghost.style.top = `${e.clientY + 12}px`;

    // Auto-scroll channel tree near top/bottom edge
    const treeEl = $("channel-tree");
    const treeRect = treeEl.getBoundingClientRect();
    if (e.clientX >= treeRect.left && e.clientX <= treeRect.right) {
      if (e.clientY < treeRect.top + 28) treeEl.scrollTop -= 12;
      else if (e.clientY > treeRect.bottom - 28) treeEl.scrollTop += 12;
    }

    // Highlight hovered channel (or parent channel of a hovered client)
    document.querySelectorAll(".tree-row.drag-over").forEach((el) => el.classList.remove("drag-over"));
    const under = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
    const row = under?.closest<HTMLElement>(".tree-row[data-cid]");
    const cid = row ? Number(row.dataset.cid) : null;
    const sess = state?.sessions[clientDrag.sessionId];
    const targetCh = cid !== null ? sess?.snapshot?.channels.find((ch) => ch.id === cid) : undefined;
    const hasMovable =
      targetCh &&
      clientDrag.clientIds.some((id) => sess?.snapshot?.clients.find((c) => c.id === id)?.channel !== targetCh.id);

    const badge = clientDrag.clientIds.length > 1 ? `<span class="drag-count">${clientDrag.clientIds.length}</span>` : "";
    if (targetCh && hasMovable) {
      clientDrag.targetChannelId = targetCh.id;
      document.querySelector(`.tree-row.channel-row[data-cid="${targetCh.id}"]`)?.classList.add("drag-over");
      ghost.innerHTML = `${badge}<span>${esc(clientDrag.label)}</span><span class="drag-arrow">→</span><span>${esc(targetCh.name)}</span>`;
    } else {
      clientDrag.targetChannelId = null;
      ghost.innerHTML = `${badge}<span>${esc(clientDrag.label)}</span>`;
    }
  });

  window.addEventListener(
    "mousedown",
    (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("input[type='range'], #cal-meter-track, .v-splitter, .h-splitter")) {
        activePointerDrag = true;
      }
    },
    true,
  );

  window.addEventListener("mouseup", () => {
    if (whisperPressed) {
      whisperPressed = false;
      send("whisperButtonRelease");
    }
    const hadClientDrag = Boolean(clientDrag?.active);
    if (clientDrag) {
      const drag = clientDrag;
      clearClientDrag();
      if (drag.active && drag.targetChannelId !== null) {
        const sess = state?.sessions[drag.sessionId];
        const ch = sess?.snapshot?.channels.find((c) => c.id === drag.targetChannelId);
        if (sess && ch) {
          moveManyOrAskPassword(sess, drag.clientIds, ch);
        }
      }
    }
    if (activePointerDrag || hadClientDrag) {
      activePointerDrag = false;
      if (pendingRenderAfterDrag) {
        renderAll();
      }
    }
  });

  window.addEventListener("blur", () => {
    clearClientDrag();
    if (activePointerDrag) {
      activePointerDrag = false;
      if (pendingRenderAfterDrag) renderAll();
    }
  });

  const filterInput = $<HTMLInputElement>("tree-filter");
  filterInput.addEventListener("input", () => {
    const sess = activeSession();
    if (sess) send("setFilter", { sessionId: sess.id, filter: filterInput.value || null });
  });
  $("tree-filter-clear").addEventListener("click", () => {
    const sess = activeSession();
    if (sess) send("setFilter", { sessionId: sess.id, filter: null });
    filterInput.value = "";
  });

  $("chat-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const sess = activeSession();
    const input = $<HTMLInputElement>("chat-input");
    const text = input.value;
    if (!sess || !text.trim()) return;
    send("sendText", { sessionId: sess.id, tab: sess.activeTab, text });
    input.value = "";
  });

  document.addEventListener(
    "mousedown",
    (e) => {
      const menu = $("context-menu");
      if (menu.classList.contains("hidden")) return;
      if (!(e.target as HTMLElement | null)?.closest("#context-menu")) {
        closeContextMenu();
      }
    },
    true,
  );
  document.addEventListener("contextmenu", (e) => {
    if (e.defaultPrevented) return;
    const target = e.target as HTMLElement | null;
    if (!target?.closest("#context-menu") && !target?.matches("input, textarea")) {
      e.preventDefault();
      closeContextMenu();
    }
  });
  window.addEventListener("blur", () => closeContextMenu());
  $("modal-backdrop").addEventListener("mousedown", (e) => {
    if (e.target === $("modal-backdrop")) closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeContextMenu();
      if (currentModal) closeModal();
      else if (selectedClientIds.size > 1) {
        selectedClientIds.clear();
        renderAll();
      }
    } else if (e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "t") {
      send("toggleTalk");
    } else if (e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "x") {
      send("toggleMic");
    } else if (e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "d") {
      send("toggleSpeaker");
    }
  });

  window.tsNative?.on("backend", (raw: string) => {
    try {
      const msg = JSON.parse(raw) as { type: string; state?: AppViewState; voice?: VoiceTelemetry; dialog?: ModalSpec };
      if (msg.type === "state" && msg.state) {
        state = msg.state;
        renderAll();
      } else if (msg.type === "voice" && msg.voice) {
        if (state) state.voice = msg.voice;
        updateVoiceMeters(msg.voice);
      } else if (msg.type === "dialog" && msg.dialog) {
        openModal(msg.dialog);
      }
    } catch {
      // ignore malformed line
    }
  });

  window.tsNative?.on("micPermission", (status: string) => {
    micAuthStatus = status;
    renderAll();
  });

  window.tsNative?.on("shortcut", (action: string) => {
    if (action.startsWith("mousedown:")) {
      const [xs, ys] = action.slice("mousedown:".length).split(",");
      const x = Number(xs);
      const y = Number(ys);
      const menu = $("context-menu");
      if (!menu.classList.contains("hidden")) {
        const r = menu.getBoundingClientRect();
        if (x < r.left || x > r.right || y < r.top || y > r.bottom) {
          closeContextMenu();
        }
      }
      return;
    }
    if (action === "settings") openModal({ kind: "settings", tab: "capture" });
    else if (action === "connect") openModal({ kind: "connect" });
    else if (action === "bookmarks") openModal({ kind: "bookmarks" });
    else if (action === "identities") {
      send("refreshIdentities");
      openModal({ kind: "identities" });
    } else if (action === "help") openModal({ kind: "help" });
  });

  send("getState");
}

init();
