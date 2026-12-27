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

let state: AppViewState | null = null;
let currentModal: ModalSpec | null = null;
let micAuthStatus = window.tsNative?.micPermissionStatus() ?? "authorized";
let draggingClientId: number | null = null;
let lastChatKey = "";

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

function closeModal(): void {
  if (currentModal?.kind === "settings" && state?.micTesting) {
    send("setMicTest", { enabled: false });
  }
  if (currentModal?.kind === "files") {
    send("closeFiles", { sessionId: currentModal.sessionId });
  }
  currentModal = null;
  $("modal-backdrop").classList.add("hidden");
  $("modal-window").innerHTML = "";
}

function renderCurrentModal(): void {
  const backdrop = $("modal-backdrop");
  const win = $("modal-window");
  if (!currentModal || !state) {
    backdrop.classList.add("hidden");
    return;
  }
  backdrop.classList.remove("hidden");
  renderModal(win, currentModal, state, dialogCallbacks);
}

// ---- Context Menu ----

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
  if (channel.hasPassword) {
    openModal({ kind: "channelPassword", sessionId: sess.id, channelId: channel.id, name: channel.name, moveClientId: clientId });
  } else {
    send("moveClient", { sessionId: sess.id, clientId, channelId: channel.id });
  }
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
      label: "Complaints…",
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
    { label: "Edit Server…", disabled: !connected, action: () => openModal({ kind: "editServer", sessionId: sess.id }) },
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
    { label: "Join Channel", disabled: channel.id === ownCh, action: () => joinOrAskPassword(sess, channel) },
  ];
  if (hasChildren) {
    items.push({ label: expanded ? "Collapse" : "Expand", action: () => send("toggleCollapsed", { sessionId: sess.id, channelId: channel.id }) });
  }
  items.push(
    {
      label: "Channel Files…",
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
        ? { label: "Clear Away", action: () => send("setAway", { sessionId: sess.id, message: null }) }
        : { label: "Set Away…", action: () => openModal({ kind: "away" }) },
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
    { label: "Private Chat", action: () => send("openPrivateChat", { sessionId: sess.id, clientId: client.id }) },
    {
      label: "Poke…",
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
    { label: `Volume… (${Math.round(vol * 100)}%)`, action: () => openModal({ kind: "volume", sessionId: sess.id, clientId: client.id }) },
    { label: vol === 0 ? "Unmute Locally" : "Mute Locally", action: () => send("setVolume", { uid: client.uid, volume: vol === 0 ? 1 : 0 }) },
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
    { label: "Kick from Channel…", action: () => openModal({ kind: "kick", sessionId: sess.id, clientId: client.id, from: "channel" }) },
    { label: "Kick from Server…", action: () => openModal({ kind: "kick", sessionId: sess.id, clientId: client.id, from: "server" }) },
    { label: "Ban…", action: () => openModal({ kind: "ban", sessionId: sess.id, clientId: client.id }) },
    { sep: true },
    {
      label: "Server Groups…",
      disabled: client.databaseId === 0,
      action: () => {
        send("requestServerGroups", { sessionId: sess.id });
        openModal({ kind: "serverGroups", sessionId: sess.id, clientId: client.id });
      },
    },
    {
      label: "Channel Group…",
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

function openWhisperContextMenu(x: number, y: number, sess: SessionViewState): void {
  const items: ContextMenuItem[] = [];
  for (const cid of sess.whisperTargets.channels) {
    const name = sess.snapshot?.channels.find((c) => c.id === cid)?.name ?? `#${cid}`;
    items.push({ label: `Remove channel: ${name}`, action: () => send("toggleWhisperTarget", { sessionId: sess.id, kind: "channel", id: cid }) });
  }
  for (const id of sess.whisperTargets.clients) {
    const name = sess.snapshot?.clients.find((c) => c.id === id)?.name ?? `#${id}`;
    items.push({ label: `Remove user: ${name}`, action: () => send("toggleWhisperTarget", { sessionId: sess.id, kind: "client", id }) });
  }
  if (items.length === 0) {
    items.push({ label: "Whisper list is empty (right-click channels or users to add)", disabled: true });
  } else {
    items.push(
      { sep: true },
      { label: sess.whisperLocked ? "Unlock Whisper" : "Lock Whisper On", action: () => send("setWhisperLocked", { sessionId: sess.id, locked: !sess.whisperLocked }) },
      { label: "Clear Whisper List", action: () => send("clearWhisperTargets", { sessionId: sess.id }) },
    );
  }
  showContextMenu(x, y, "Whisper List", items);
}

// ---- Fast 15Hz Voice Meter Updater (no full DOM re-render) ----

function updateVoiceMeters(voice: VoiceTelemetry): void {
  const gateBadge = $("dock-gate-badge");
  const agcBadge = $("dock-agc-badge");
  const dbEl = $("dock-db");
  const fill = $("dock-fill");
  const fillRaw = $("dock-fill-raw");
  const noiseFloor = $("dock-noise-floor");
  const threshold = $("dock-threshold");

  const open = voice.gateOpen || voice.talking;
  gateBadge.textContent = voice.talking ? "TX OPEN" : open ? "GATE OPEN" : "GATE CLOSED";
  gateBadge.classList.toggle("open", open);

  if (state?.config.autoVolume) {
    agcBadge.textContent = `AGC ${voice.gain.toFixed(1)}×`;
    agcBadge.classList.remove("hidden");
  } else {
    agcBadge.textContent = `GAIN ${voice.gain.toFixed(1)}×`;
    agcBadge.classList.remove("hidden");
  }

  dbEl.textContent = `${rmsToDb(voice.level).toFixed(0)} dB`;
  fill.style.width = `${rmsToMeterPct(voice.level).toFixed(1)}%`;
  fillRaw.style.width = `${rmsToMeterPct(voice.rawLevel).toFixed(1)}%`;
  noiseFloor.style.width = `${rmsToMeterPct(voice.noiseFloor).toFixed(1)}%`;
  threshold.style.left = `${rmsToMeterPct(voice.effectiveThreshold).toFixed(1)}%`;

  if (currentModal?.kind === "settings") {
    updateSettingsVoiceMeter($("modal-window"), voice);
  }
}

// ---- Main UI Rendering ----

function renderTitlebar(s: AppViewState): void {
  $("active-identity-label").textContent = s.config.defaultIdentity || "default";

  const tabsEl = $("server-tabs");
  tabsEl.innerHTML = s.sessionIds
    .map((id) => {
      const sess = s.sessions[id];
      if (!sess) return "";
      const active = id === s.activeId;
      const unread = sess.tabs.reduce((sum, t) => sum + t.unread, 0);
      return `
        <div class="server-tab ${active ? "active" : ""}" data-sid="${esc(id)}">
          <span class="status-dot ${sess.status}"></span>
          <span>${esc(sess.label)}</span>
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
      const sess = s.sessions[el.dataset.sid!];
      if (sess) openServerContextMenu(e.clientX, e.clientY, sess);
    });
  });

  tabsEl.querySelectorAll<HTMLElement>("[data-close-sid]").forEach((el) =>
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      send("closeSession", { sessionId: el.dataset.closeSid });
    }),
  );

  const active = activeSession();
  const statsEl = $("conn-stats");
  if (active?.serverInfo) {
    statsEl.textContent = `${Math.round(active.serverInfo.pingMs)} ms · ${active.serverInfo.packetLossPercent.toFixed(1)}% loss`;
  } else if (active) {
    statsEl.textContent = active.status;
  } else {
    statsEl.textContent = s.demo ? "Demo Mode" : "";
  }
}

function renderWelcome(s: AppViewState): void {
  const view = $("welcome-view");
  const identities = s.identities.length > 0 ? s.identities : [{ name: "default", exists: false, preview: "", size: 0, modifiedAt: 0 }];
  const selectedId = s.config.defaultIdentity || "default";

  // Don't clobber the quick-login form if the user is currently typing inside it!
  if (view.querySelector("#quick-login-form") && document.activeElement?.closest("#quick-login-form")) {
    return;
  }

  view.innerHTML = `
    <div class="welcome-card">
      <div class="welcome-hero">
        <div>
          <h1>TuimSpeak for macOS</h1>
          <p>Native Ultralight TeamSpeak 3 client with Auto Volume (AGC), live level metering, noise gate &amp; full identity management.</p>
        </div>
        <div style="display:flex;gap:8px">
          <button class="btn" id="w-identities">Identities (${identities.length})</button>
          <button class="btn" id="w-audio">Voice Calibration</button>
        </div>
      </div>

      <div class="welcome-grid">
        <form class="welcome-section" id="quick-login-form">
          <div class="section-title"><span>Quick Server Login</span><span>TS3 / TS6 / TeaSpeak</span></div>
          <div class="form-row">
            <label class="form-label">Server Address</label>
            <input class="input" name="address" placeholder="voice.example.com[:9987] or ts3server://..." required />
          </div>
          <div class="form-row-2">
            <div class="form-row">
              <label class="form-label">Nickname</label>
              <input class="input" name="nickname" value="${esc(s.config.nickname)}" required />
            </div>
            <div class="form-row">
              <label class="form-label">Identity Profile</label>
              <select class="select" name="identityName">
                ${identities.map((id) => `<option value="${esc(id.name)}" ${id.name === selectedId ? "selected" : ""}>${esc(id.name)}</option>`).join("")}
              </select>
            </div>
          </div>
          <div class="form-row-2">
            <div class="form-row">
              <label class="form-label">Server Password</label>
              <input class="input" type="password" name="serverPassword" placeholder="Optional" />
            </div>
            <div class="form-row">
              <label class="form-label">Privilege Key / Token</label>
              <input class="input" name="privilegeKey" placeholder="Optional" />
            </div>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;margin-top:4px">
            <label class="check-row"><input type="checkbox" name="saveBookmark" /> Save bookmark</label>
            <button type="submit" class="btn primary">Connect</button>
          </div>
        </form>

        <div class="welcome-section">
          <div class="section-title">
            <span>Bookmarks</span>
            <button class="btn small" id="w-all-connect">Manage…</button>
          </div>
          ${
            s.bookmarks.length === 0
              ? `<div class="hint-text" style="padding:18px 0">No saved bookmarks yet. Connect to a server with "Save bookmark" checked for one-click login.</div>`
              : `<div class="bookmark-list">
                  ${s.bookmarks
                    .map(
                      (b, i) => `
                    <div class="bookmark-row">
                      <div class="bookmark-meta">
                        <div class="bookmark-name">${esc(b.name)}</div>
                        <div class="bookmark-addr">${esc(b.address)}${b.nickname ? ` · ${esc(b.nickname)}` : ""}</div>
                      </div>
                      <button class="btn small primary" data-w-bm="${i}">Connect</button>
                    </div>`,
                    )
                    .join("")}
                </div>`
          }
        </div>
      </div>
    </div>
  `;

  view.querySelector("#w-identities")?.addEventListener("click", () => openModal({ kind: "identities" }));
  view.querySelector("#w-audio")?.addEventListener("click", () => openModal({ kind: "settings", tab: "voice" }));
  view.querySelector("#w-all-connect")?.addEventListener("click", () => openModal({ kind: "connect" }));
  view.querySelectorAll<HTMLElement>("[data-w-bm]").forEach((btn) =>
    btn.addEventListener("click", () => send("connectBookmark", { index: Number(btn.dataset.wBm) })),
  );
  view.querySelector<HTMLFormElement>("#quick-login-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget as HTMLFormElement);
    send("connect", {
      address: String(fd.get("address") ?? "").trim(),
      nickname: String(fd.get("nickname") ?? "").trim(),
      identityName: String(fd.get("identityName") ?? "default"),
      serverPassword: String(fd.get("serverPassword") ?? ""),
      privilegeKey: String(fd.get("privilegeKey") ?? "").trim(),
      saveBookmark: fd.get("saveBookmark") === "on",
    });
  });
}

function renderTree(s: AppViewState, sess: SessionViewState): void {
  const filterInput = $<HTMLInputElement>("tree-filter");
  const clearBtn = $("tree-filter-clear");
  if (document.activeElement !== filterInput) {
    filterInput.value = sess.filter ?? "";
  }
  clearBtn.classList.toggle("hidden", !sess.filter);

  const treeEl = $("channel-tree");
  if (!sess.snapshot) {
    treeEl.innerHTML = `<div style="padding:18px 12px;color:var(--text-secondary)">${esc(sess.statusText)}</div>`;
    return;
  }

  const talkSet = new Set(sess.talkers);
  const whisperSet = new Set(sess.whisperers);
  const ownId = sess.snapshot.ownClientId;
  const sel = sess.selection;

  treeEl.innerHTML = sess.tree
    .map((row) => {
      if (row.kind === "server") {
        const selected = sel?.kind === "server";
        return `
          <div class="tree-row server-row ${selected ? "selected" : ""}" data-row="server">
            <span class="status-dot ${sess.status}"></span>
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
        const isWhisper = sess.whisperTargets.channels.includes(ch.id);
        const pad = 8 + (row.depth - 1) * 14;
        return `
          <div class="tree-row channel-row ${selected ? "selected" : ""}" data-row="channel" data-cid="${ch.id}" style="padding-left:${pad}px">
            <span class="tree-chevron" data-toggle-cid="${ch.id}">${row.hasChildren ? (row.expanded ? "▾" : "▸") : ""}</span>
            <span class="tree-name">${esc(ch.name)}</span>
            ${ch.hasPassword ? `<span class="flag-pill">🔒</span>` : ""}
            ${isWhisper ? `<span class="flag-pill whisper">W</span>` : ""}
            ${row.clientCount > 0 ? `<span class="tree-count">${row.clientCount}${ch.maxClients ? `/${ch.maxClients}` : ""}</span>` : ""}
          </div>`;
      }

      const c = row.client;
      const isOwn = c.id === ownId;
      const selected = sel?.kind === "client" && sel.id === c.id;
      const talking = isOwn ? sess.selfTalking : talkSet.has(c.id);
      const whispering = whisperSet.has(c.id);
      const muted = c.inputMuted || c.outputMuted || !c.inputHardwareEnabled;
      const dotCls = whispering ? "whispering" : talking ? "talking" : c.away ? "away" : muted ? "muted" : "";
      const vol = s.config.volumes[c.uid];
      const isWhisperTarget = sess.whisperTargets.clients.includes(c.id);
      const pad = 16 + (row.depth - 1) * 14;
      return `
        <div class="tree-row client-row ${selected ? "selected" : ""}" data-row="client" data-clid="${c.id}" draggable="true" style="padding-left:${pad}px">
          <span class="client-dot ${dotCls}"></span>
          <span class="tree-name ${isOwn ? "client-self" : ""}">${esc(c.name)}</span>
          ${c.isChannelCommander ? `<span class="flag-pill cc">CC</span>` : ""}
          ${c.inputMuted ? `<span class="flag-pill muted">Mic</span>` : ""}
          ${c.outputMuted ? `<span class="flag-pill muted">Snd</span>` : ""}
          ${vol !== undefined && vol !== 1 ? `<span class="flag-pill">${vol === 0 ? "0%" : `${Math.round(vol * 100)}%`}</span>` : ""}
          ${isWhisperTarget ? `<span class="flag-pill whisper">W</span>` : ""}
          ${c.away ? `<span class="flag-pill away">Away</span>` : ""}
        </div>`;
    })
    .join("");

  // Wire row clicks, double-clicks, context menus, and drag-and-drop
  treeEl.querySelectorAll<HTMLElement>("[data-row]").forEach((rowEl) => {
    const kind = rowEl.dataset.row;
    if (kind === "server") {
      rowEl.addEventListener("click", () => send("select", { sessionId: sess.id, selection: { kind: "server" } }));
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
        send("select", { sessionId: sess.id, selection: { kind: "channel", id: cid } });
      });
      rowEl.addEventListener("dblclick", () => {
        if (rowData) joinOrAskPassword(sess, rowData.channel);
      });
      rowEl.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        if (rowData) openChannelContextMenu(e.clientX, e.clientY, sess, rowData.channel, rowData.hasChildren, rowData.expanded);
      });
      // Drag-and-drop drop target
      rowEl.addEventListener("dragover", (e) => {
        if (draggingClientId === null) return;
        e.preventDefault();
        rowEl.classList.add("drag-over");
      });
      rowEl.addEventListener("dragleave", () => rowEl.classList.remove("drag-over"));
      rowEl.addEventListener("drop", (e) => {
        e.preventDefault();
        rowEl.classList.remove("drag-over");
        if (draggingClientId !== null && rowData) {
          const id = draggingClientId;
          draggingClientId = null;
          moveOrAskPassword(sess, id, rowData.channel);
        }
      });
    } else if (kind === "client") {
      const clid = Number(rowEl.dataset.clid);
      const client = sess.snapshot?.clients.find((c) => c.id === clid);
      rowEl.addEventListener("click", () => send("select", { sessionId: sess.id, selection: { kind: "client", id: clid } }));
      rowEl.addEventListener("dblclick", () => {
        if (client && client.id !== ownId) send("openPrivateChat", { sessionId: sess.id, clientId: clid });
      });
      rowEl.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        if (client) openClientContextMenu(e.clientX, e.clientY, sess, client);
      });
      rowEl.addEventListener("dragstart", (e) => {
        draggingClientId = clid;
        e.dataTransfer?.setData("text/plain", String(clid));
      });
      rowEl.addEventListener("dragend", () => {
        draggingClientId = null;
      });
    }
  });
}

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
        <div class="info-top">
          <div>
            <div class="info-title">${esc(c.name)} ${c.country ? `<span class="flag-pill">${esc(c.country)}</span>` : ""} ${isOwn ? `<span class="flag-pill">You</span>` : ""}</div>
            <div class="info-subtitle">Channel: ${esc(ch)}${c.away ? ` · Away${c.awayMessage ? `: ${esc(c.awayMessage)}` : ""}` : ""}</div>
          </div>
          <div class="info-actions">
            ${
              isOwn
                ? `<button class="btn small" id="info-nick">Nickname</button>
                   <button class="btn small" id="info-away">${sess.away ? "Clear Away" : "Set Away"}</button>`
                : `<button class="btn small" id="info-pm">Chat</button>
                   <button class="btn small" id="info-poke">Poke</button>
                   <button class="btn small" id="info-vol">Vol ${Math.round(vol * 100)}%</button>
                   <button class="btn small" id="info-more">More…</button>`
            }
          </div>
        </div>
        <div class="info-metrics">
          ${ci?.pingMs != null ? `<span class="metric-item">Ping <strong>${Math.round(ci.pingMs)} ms</strong></span>` : ""}
          ${ci ? `<span class="metric-item">Loss <strong>${ci.packetLossPercent.toFixed(1)}%</strong></span>` : ""}
          ${ci?.connectedSecs != null ? `<span class="metric-item">Online <strong>${esc(formatDuration(ci.connectedSecs))}</strong></span>` : ""}
          ${ci?.ip ? `<span class="metric-item">IP <strong>${esc(ci.ip)}</strong></span>` : ""}
          ${c.uid ? `<span class="metric-item">UID <code>${esc(c.uid)}</code></span>` : ""}
        </div>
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
      infoEl.querySelector("#info-vol")?.addEventListener("click", () => openModal({ kind: "volume", sessionId: sess.id, clientId: c.id }));
      infoEl.querySelector("#info-more")?.addEventListener("click", (e) => {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        openClientContextMenu(r.left, r.bottom + 4, sess, c);
      });
      return;
    }
  }

  if (sel.kind === "channel" && sess.snapshot) {
    const ch = sess.snapshot.channels.find((x) => x.id === sel.id);
    if (ch) {
      const ownCh = sess.snapshot.clients.find((c) => c.id === sess.snapshot?.ownClientId)?.channel;
      infoEl.innerHTML = `
        <div class="info-top">
          <div>
            <div class="info-title">${esc(ch.name)} ${ch.hasPassword ? `<span class="flag-pill">🔒 Password</span>` : ""}</div>
            <div class="info-subtitle">${ch.topic ? esc(ch.topic) : `Codec: ${esc(ch.codec || "Opus")}`}</div>
          </div>
          <div class="info-actions">
            ${ch.id !== ownCh ? `<button class="btn small primary" id="info-join">Join Channel</button>` : ""}
            <button class="btn small" id="info-files">Files…</button>
            <button class="btn small" id="info-ch-whisper">${sess.whisperTargets.channels.includes(ch.id) ? "Unwhisper" : "Whisper"}</button>
          </div>
        </div>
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
    <div class="info-top">
      <div>
        <div class="info-title">
          <span class="status-dot ${sess.status}"></span>
          <span>${esc(sess.server?.serverName || sess.label)}</span>
        </div>
        <div class="info-subtitle">${esc(sess.address)}${sess.server?.serverVersion ? ` · ${esc(sess.server.serverVersion)}` : ""}</div>
      </div>
      <div class="info-actions">
        ${sess.status === "disconnected" ? `<button class="btn small primary" id="info-reconnect">Reconnect</button>` : ""}
        <button class="btn small" id="info-bookmark">Bookmark</button>
        <button class="btn small" id="info-srv-menu">Server Menu…</button>
      </div>
    </div>
    <div class="info-metrics">
      ${sess.snapshot ? `<span class="metric-item">Users <strong>${sess.snapshot.serverClientsOnline}/${sess.snapshot.serverMaxClients || "?"}</strong></span>` : ""}
      ${si ? `<span class="metric-item">Ping <strong>${Math.round(si.pingMs)} ms</strong></span>` : ""}
      ${si ? `<span class="metric-item">Loss <strong>${si.packetLossPercent.toFixed(1)}%</strong></span>` : ""}
      ${si ? `<span class="metric-item">Traffic <strong>↑ ${esc(formatBytes(si.bandwidthSentLastSecond))}/s · ↓ ${esc(formatBytes(si.bandwidthReceivedLastSecond))}/s</strong></span>` : ""}
    </div>
  `;
  infoEl.querySelector("#info-reconnect")?.addEventListener("click", () => send("reconnect", { sessionId: sess.id }));
  infoEl.querySelector("#info-bookmark")?.addEventListener("click", () => send("bookmarkSession", { sessionId: sess.id }));
  infoEl.querySelector("#info-srv-menu")?.addEventListener("click", (e) => {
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
        <span>Microphone access is ${esc(micAuthStatus)} in macOS Privacy &amp; Security. Voice transmission will send silence until enabled.</span>
        <button class="btn small" id="banner-mic-help">Audio Settings</button>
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
  stack.querySelector("#banner-mic-help")?.addEventListener("click", () => openModal({ kind: "settings", tab: "voice" }));
  stack.querySelector("#banner-dismiss-poke")?.addEventListener("click", () => send("dismissPoke", { sessionId: sess.id }));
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

function renderDock(s: AppViewState): void {
  const micBtn = $("btn-mic");
  micBtn.classList.toggle("muted", s.micMuted);
  micBtn.querySelector(".label")!.textContent = s.micMuted ? "Mic Muted" : "Mic On";

  const spkBtn = $("btn-speaker");
  spkBtn.classList.toggle("muted", s.speakerMuted);
  spkBtn.querySelector(".label")!.textContent = s.speakerMuted ? "Sound Muted" : "Sound On";

  const talkBtn = $("btn-talk");
  talkBtn.classList.toggle("active", s.talking || s.toggled);
  const mode = s.config.talkMode;
  talkBtn.querySelector(".label")!.textContent =
    mode === "vad"
      ? s.talking
        ? "Talking (VAD)"
        : "Hold to Talk"
      : mode === "toggle"
        ? s.toggled
          ? "TX On (Toggle)"
          : "Toggle Talk"
        : s.talking
          ? `Talking (${s.config.pttKey.toUpperCase()})`
          : `PTT (${s.config.pttKey.toUpperCase()})`;

  const sess = activeSession();
  const wCount = sess ? sess.whisperTargets.channels.length + sess.whisperTargets.clients.length : 0;
  const wBtn = $("btn-whisper");
  wBtn.classList.toggle("whisper-active", Boolean(s.whisperHeld || sess?.whisperLocked));
  wBtn.querySelector(".label")!.textContent = wCount > 0 ? `Whisper (${wCount})${sess?.whisperLocked ? " 🔒" : ""}` : "Whisper";

  const awayBtn = $("btn-away");
  awayBtn.classList.toggle("away-active", Boolean(sess?.away));
  awayBtn.querySelector(".label")!.textContent = sess?.away ? "Away ✓" : "Away";

  const agcBtn = $("btn-quick-agc");
  agcBtn.classList.toggle("on", s.config.autoVolume);

  const agBtn = $("btn-quick-autogate");
  agBtn.classList.toggle("on", s.config.autoGate);

  const devEl = $("dock-device");
  devEl.textContent = s.audio.state === "ready" ? s.audio.output || "CoreAudio" : s.audio.message || s.audio.state;

  updateVoiceMeters(s.voice);
}

function renderToast(s: AppViewState): void {
  const toast = $("toast");
  if (!s.notice) {
    toast.classList.add("hidden");
    return;
  }
  toast.className = `toast ${s.notice.kind === "error" ? "error" : ""}`;
  toast.innerHTML = `<span>${esc(s.notice.text)}</span><button class="clear-btn" id="toast-close">×</button>`;
  toast.querySelector("#toast-close")?.addEventListener("click", () => send("dismissNotice"));
}

function renderAll(): void {
  if (!state) return;
  document.documentElement.dataset.theme = state.config.theme;
  renderTitlebar(state);
  renderDock(state);
  renderToast(state);

  const sess = activeSession();
  const welcome = $("welcome-view");
  const split = $("split-view");
  if (!sess) {
    welcome.classList.remove("hidden");
    split.classList.add("hidden");
    renderWelcome(state);
  } else {
    welcome.classList.add("hidden");
    split.classList.remove("hidden");
    renderTree(state, sess);
    renderInfoPanel(state, sess);
    renderBanners(sess);
    renderChat(sess);
  }

  // Re-render modal if open (except when actively editing text fields inside prompt/connect/away/etc.)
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
    if (reactiveModals.has(currentModal.kind) || (currentModal.kind === "settings" && !document.activeElement?.matches("input[type='text'], input[type='number']"))) {
      renderCurrentModal();
    }
  }
}

// ---- Global Event Wiring ----

function init(): void {
  $("btn-connect").addEventListener("click", () => openModal({ kind: "connect" }));
  $("btn-identities").addEventListener("click", () => {
    send("refreshIdentities");
    openModal({ kind: "identities" });
  });
  $("btn-settings").addEventListener("click", () => openModal({ kind: "settings", tab: "voice" }));
  $("btn-help").addEventListener("click", () => openModal({ kind: "help" }));
  $("meter-cluster").addEventListener("click", () => openModal({ kind: "settings", tab: "voice" }));

  $("btn-mic").addEventListener("click", () => send("toggleMic"));
  $("btn-speaker").addEventListener("click", () => send("toggleSpeaker"));
  $("btn-away").addEventListener("click", () => {
    const sess = activeSession();
    if (!sess) return;
    if (sess.away) send("setAway", { sessionId: sess.id, message: null });
    else openModal({ kind: "away" });
  });

  // Hold to Talk / Toggle Talk button
  const talkBtn = $("btn-talk");
  talkBtn.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    if (state?.config.talkMode === "toggle") {
      send("toggleTalk");
    } else {
      send("setHold", { source: "mouse", held: true });
    }
  });
  window.addEventListener("mouseup", () => {
    if (state?.config.talkMode !== "toggle") {
      send("setHold", { source: "mouse", held: false });
    }
    if (whisperPressed) {
      whisperPressed = false;
      send("whisperButtonRelease");
    }
  });

  // Whisper button: hold = temporary whisper, short click = lock, right-click = list menu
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

  $("btn-quick-agc").addEventListener("click", () => {
    if (state) send("setConfig", { patch: { autoVolume: !state.config.autoVolume } });
  });
  $("btn-quick-autogate").addEventListener("click", () => {
    if (state) send("setConfig", { patch: { autoGate: !state.config.autoGate } });
  });

  // Tree filter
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

  // Chat submit
  $("chat-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const sess = activeSession();
    const input = $<HTMLInputElement>("chat-input");
    const text = input.value;
    if (!sess || !text.trim()) return;
    send("sendText", { sessionId: sess.id, tab: sess.activeTab, text });
    input.value = "";
  });

  // Close context menu / modal on backdrop click or Escape
  document.addEventListener("click", (e) => {
    if (!(e.target as HTMLElement).closest("#context-menu")) closeContextMenu();
  });
  $("modal-backdrop").addEventListener("mousedown", (e) => {
    if (e.target === $("modal-backdrop")) closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeContextMenu();
      if (currentModal) closeModal();
    } else if (e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "t") {
      send("toggleTalk");
    } else if (e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "x") {
      send("toggleMic");
    } else if (e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "d") {
      send("toggleSpeaker");
    }
  });

  // Subscribe to native C++ Ultralight bridge events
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
    if (action === "settings") openModal({ kind: "settings", tab: "voice" });
    else if (action === "connect") openModal({ kind: "connect" });
    else if (action === "help") openModal({ kind: "help" });
  });

  // Request initial state if already loaded
  send("getState");
}

init();
