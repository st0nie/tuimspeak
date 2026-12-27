import {
  HOLD_KEYS,
  type AppViewState,
  type Bookmark,
  type ChannelInfo,
  type ClientInfo,
  type FileEntry,
  type HoldKey,
  type ServerType,
  type SessionViewState,
  type TalkMode,
  type ThemeMode,
  type VoiceTelemetry,
} from "./types.ts";

export type SettingsTab = "capture" | "playback" | "notifications" | "general";

export type ModalSpec =
  | { kind: "connect"; expanded?: boolean }
  | { kind: "bookmarks"; selected?: number }
  | { kind: "identities"; selected?: string }
  | { kind: "settings"; tab?: SettingsTab }
  | { kind: "help" }
  | { kind: "away" }
  | { kind: "channelPassword"; sessionId: string; channelId: number; name: string; moveClientId?: number; moveClientIds?: number[] }
  | { kind: "serverPassword"; sessionId: string; address: string }
  | { kind: "volume"; sessionId: string; clientId: number }
  | { kind: "kick"; sessionId: string; clientId: number; from: "channel" | "server" }
  | { kind: "ban"; sessionId: string; clientId: number }
  | { kind: "bans"; sessionId: string }
  | { kind: "complaints"; sessionId: string }
  | { kind: "serverGroups"; sessionId: string; clientId: number }
  | { kind: "channelGroup"; sessionId: string; clientId: number }
  | { kind: "offlineMessages"; sessionId: string }
  | { kind: "sendOfflineMessage"; sessionId: string; uid: string; name: string }
  | { kind: "editServer"; sessionId: string }
  | { kind: "queryLogin"; sessionId: string }
  | { kind: "files"; sessionId: string; channelId: number }
  | { kind: "movePicker"; sessionId: string; clientId?: number; clientIds?: number[] }
  | { kind: "prompt"; title: string; label: string; initial?: string; placeholder?: string; mask?: boolean; submitLabel: string; onSubmit: (val: string) => void }
  | { kind: "confirm"; title: string; message: string; confirmLabel: string; danger?: boolean; onConfirm: () => void };

export interface DialogCallbacks {
  send: (cmd: string, args?: Record<string, unknown>) => void;
  openModal: (modal: ModalSpec) => void;
  closeModal: () => void;
  getMicAuth: () => string;
}

export function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function rmsToDb(rms: number): number {
  if (rms <= 0.001) return -60;
  return Math.max(-60, Math.min(0, 20 * Math.log10(rms)));
}

export function dbToRms(db: number): number {
  const clamped = Math.max(-60, Math.min(0, db));
  return Math.max(0.001, Math.min(1, Math.pow(10, clamped / 20)));
}

export function dbToMeterPct(db: number): number {
  return Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
}

export function rmsToMeterPct(rms: number): number {
  return dbToMeterPct(rmsToDb(rms));
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
}

export function formatDuration(secs: number): string {
  if (secs <= 0) return "Permanent";
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = Math.floor(secs % 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function joinRemote(dir: string, name: string): string {
  const base = dir.endsWith("/") ? dir : `${dir}/`;
  return `${base.startsWith("/") ? base : `/${base}`}${name.replace(/^\/+/, "")}`;
}

function parentDir(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const i = trimmed.lastIndexOf("/");
  return i <= 0 ? "/" : trimmed.slice(0, i);
}

function macSwitch(id: string, checked: boolean): string {
  return `<label class="mac-switch"><input type="checkbox" id="${id}" ${checked ? "checked" : ""} /><span class="mac-switch-track"></span></label>`;
}

/** Updates only the live Capture Test meter inside Settings without re-rendering form controls. */
export function updateSettingsVoiceMeter(
  container: HTMLElement,
  voice: VoiceTelemetry,
  options?: { skipThresholdSync?: boolean },
): void {
  const fill = container.querySelector<HTMLElement>("#cal-fill");
  if (!fill) return;
  const wrap = container.querySelector<HTMLElement>("#cal-meter-track");
  const thresh = container.querySelector<HTMLElement>("#cal-threshold");
  const dbEl = container.querySelector<HTMLElement>("#cal-db");
  const gateEl = container.querySelector<HTMLElement>("#cal-gate");

  const levelPct = rmsToMeterPct(voice.level);
  fill.dataset.level = String(voice.level);
  fill.style.width = `${levelPct.toFixed(1)}%`;

  // When actively dragging the threshold handle, compute gate preview from the local handle value
  // so visual feedback reacts on the exact frame without waiting for backend round-trip.
  let gateOpen = voice.gateOpen;
  if (options?.skipThresholdSync && wrap?.dataset.thresholdDb) {
    const localDb = Number(wrap.dataset.thresholdDb);
    if (Number.isFinite(localDb)) {
      gateOpen = rmsToDb(voice.level) >= localDb;
    }
  } else if (thresh) {
    thresh.style.left = `${rmsToMeterPct(voice.effectiveThreshold).toFixed(1)}%`;
  }

  fill.classList.toggle("active", gateOpen);
  if (dbEl) dbEl.textContent = `${rmsToDb(voice.level).toFixed(1)} dB`;
  if (gateEl) {
    gateEl.textContent = gateOpen ? "Voice Detected" : "Silent";
    gateEl.style.color = gateOpen ? "var(--green)" : "var(--text-muted)";
  }
}

export function renderModal(
  modalEl: HTMLElement,
  modal: ModalSpec,
  state: AppViewState,
  cb: DialogCallbacks,
): void {
  modalEl.className = "modal-window";
  const sess = "sessionId" in modal ? state.sessions[modal.sessionId] : undefined;

  switch (modal.kind) {
    case "connect":
      renderConnectModal(modalEl, modal, state, cb);
      return;
    case "bookmarks":
      modalEl.classList.add("wide");
      renderBookmarksModal(modalEl, modal, state, cb);
      return;
    case "identities":
      modalEl.classList.add("wide");
      renderIdentitiesModal(modalEl, modal, state, cb);
      return;
    case "settings":
      modalEl.classList.add("wide");
      renderSettingsModal(modalEl, modal.tab ?? "capture", state, cb);
      return;
    case "help":
      renderHelpModal(modalEl, cb);
      return;
    case "away":
      modalEl.classList.add("narrow");
      renderAwayModal(modalEl, state, cb);
      return;
    case "channelPassword":
      modalEl.classList.add("narrow");
      renderChannelPasswordModal(modalEl, modal, cb);
      return;
    case "serverPassword":
      modalEl.classList.add("narrow");
      renderServerPasswordModal(modalEl, modal, state, cb);
      return;
    case "volume":
      modalEl.classList.add("narrow");
      renderVolumeModal(modalEl, modal, state, sess, cb);
      return;
    case "kick":
      modalEl.classList.add("narrow");
      renderKickModal(modalEl, modal, sess, cb);
      return;
    case "ban":
      modalEl.classList.add("narrow");
      renderBanModal(modalEl, modal, sess, cb);
      return;
    case "bans":
      modalEl.classList.add("wide");
      renderBansModal(modalEl, sess, cb);
      return;
    case "complaints":
      modalEl.classList.add("wide");
      renderComplaintsModal(modalEl, sess, cb);
      return;
    case "serverGroups":
      modalEl.classList.add("narrow");
      renderServerGroupsModal(modalEl, modal, sess, cb);
      return;
    case "channelGroup":
      modalEl.classList.add("narrow");
      renderChannelGroupModal(modalEl, modal, sess, cb);
      return;
    case "offlineMessages":
      modalEl.classList.add("wide");
      renderOfflineMessagesModal(modalEl, sess, cb);
      return;
    case "sendOfflineMessage":
      renderSendOfflineMessageModal(modalEl, modal, cb);
      return;
    case "editServer":
      renderEditServerModal(modalEl, sess, cb);
      return;
    case "queryLogin":
      modalEl.classList.add("narrow");
      renderQueryLoginModal(modalEl, modal, cb);
      return;
    case "files":
      modalEl.classList.add("wide");
      renderFilesModal(modalEl, modal, sess, cb);
      return;
    case "movePicker":
      renderMovePickerModal(modalEl, modal, sess, cb);
      return;
    case "prompt":
      modalEl.classList.add("narrow");
      renderPromptModal(modalEl, modal, cb);
      return;
    case "confirm":
      modalEl.classList.add("narrow");
      renderConfirmModal(modalEl, modal, cb);
      return;
  }
}

function headerHtml(title: string): string {
  return `
    <div class="modal-header">
      <h2 class="modal-title">${esc(title)}</h2>
    </div>
  `;
}

function wireClose(el: HTMLElement, cb: DialogCallbacks): void {
  el.querySelectorAll("[data-close]").forEach((btn) => btn.addEventListener("click", () => cb.closeModal()));
}

// ---- Native TeamSpeak 3 Connect Dialog (with More >> / Less << and In New Tab) ----

function renderConnectModal(
  el: HTMLElement,
  modal: Extract<ModalSpec, { kind: "connect" }>,
  state: AppViewState,
  cb: DialogCallbacks,
): void {
  const expanded = Boolean(modal.expanded);
  const identities = state.identities.length > 0 ? state.identities : [{ name: "default", exists: false, preview: "", size: 0, modifiedAt: 0 }];
  const selectedId = state.config.defaultIdentity || "default";
  const hasSession = state.sessionIds.length > 0;
  const lastBookmark = state.bookmarks[0];

  el.innerHTML = `
    ${headerHtml("Connect")}
    <form class="modal-body" id="ts-connect-form">
      <div class="form-grid">
        <div class="form-row-2">
          <div class="form-row">
            <label class="form-label">Server Nickname or Address</label>
            <input class="input" name="address" required placeholder="voice.example.com[:9987]" value="${esc(lastBookmark?.address ?? "")}" />
          </div>
          <div class="form-row">
            <label class="form-label">Server Password</label>
            <input class="input" type="password" name="serverPassword" placeholder="Optional" value="${esc(lastBookmark?.serverPassword ?? "")}" />
          </div>
        </div>
        <div class="form-row">
          <label class="form-label">Nickname</label>
          <input class="input" name="nickname" required value="${esc(state.config.nickname)}" />
        </div>

        <div id="connect-more-fields" class="form-grid ${expanded ? "" : "hidden"}" style="padding-top:6px;border-top:1px solid var(--border)">
          <div class="form-row-2">
            <div class="form-row">
              <label class="form-label">
                <span>Identity</span>
                <a href="#" id="conn-manage-id" style="color:var(--accent);text-decoration:none;font-size:11px">Manage…</a>
              </label>
              <select class="select" name="identityName">
                ${identities.map((id) => `<option value="${esc(id.name)}" ${id.name === selectedId ? "selected" : ""}>${esc(id.name)}</option>`).join("")}
              </select>
            </div>
            <div class="form-row">
              <label class="form-label">Server Type</label>
              <select class="select" name="serverType">
                <option value="auto" selected>Auto-detect</option>
                <option value="teamspeak">TeamSpeak 3 / 6</option>
                <option value="teaspeak">TeaSpeak</option>
              </select>
            </div>
          </div>
          <div class="form-row-2">
            <div class="form-row">
              <label class="form-label">Default Channel</label>
              <input class="input" name="defaultChannel" placeholder="e.g. Lobby/Room" />
            </div>
            <div class="form-row">
              <label class="form-label">Channel Password</label>
              <input class="input" type="password" name="channelPassword" placeholder="Optional" />
            </div>
          </div>
          <div class="form-row">
            <label class="form-label">One-Time Privilege Key</label>
            <input class="input" name="privilegeKey" placeholder="Optional privilege key / token" />
          </div>
        </div>
      </div>
    </form>
    <div class="modal-footer">
      <button type="button" class="btn" id="btn-conn-more" style="margin-right:auto">${expanded ? "Less ▴" : "More ▾"}</button>
      <button type="button" class="btn" id="btn-conn-save-bm">Add to Bookmarks</button>
      <button type="button" class="btn" data-close>Cancel</button>
      ${hasSession ? `<button type="button" class="btn" id="btn-conn-newtab">In New Tab</button>` : ""}
      <button type="submit" form="ts-connect-form" class="btn primary">Connect</button>
    </div>
  `;

  wireClose(el, cb);

  const form = el.querySelector<HTMLFormElement>("#ts-connect-form")!;
  const moreBox = el.querySelector<HTMLElement>("#connect-more-fields")!;
  const moreBtn = el.querySelector<HTMLButtonElement>("#btn-conn-more")!;
  let isMore = expanded;
  moreBtn.addEventListener("click", () => {
    isMore = !isMore;
    moreBox.classList.toggle("hidden", !isMore);
    moreBtn.textContent = isMore ? "Less ▴" : "More ▾";
  });

  el.querySelector("#conn-manage-id")?.addEventListener("click", (e) => {
    e.preventDefault();
    cb.openModal({ kind: "identities" });
  });

  const collect = () => {
    const fd = new FormData(form);
    return {
      address: String(fd.get("address") ?? "").trim(),
      nickname: String(fd.get("nickname") ?? "").trim(),
      serverPassword: String(fd.get("serverPassword") ?? ""),
      channelPassword: String(fd.get("channelPassword") ?? ""),
      defaultChannel: String(fd.get("defaultChannel") ?? "").trim(),
      privilegeKey: String(fd.get("privilegeKey") ?? "").trim(),
      serverType: String(fd.get("serverType") ?? "auto") as ServerType,
      identityName: String(fd.get("identityName") ?? "default"),
    };
  };

  el.querySelector("#btn-conn-save-bm")?.addEventListener("click", () => {
    const data = collect();
    if (!data.address) return;
    cb.send("saveBookmark", {
      bookmark: {
        name: data.address,
        address: data.address,
        nickname: data.nickname || undefined,
        serverPassword: data.serverPassword || undefined,
        channelPassword: data.channelPassword || undefined,
        defaultChannel: data.defaultChannel || undefined,
        privilegeKey: data.privilegeKey || undefined,
        serverType: data.serverType !== "auto" ? data.serverType : undefined,
        identity: data.identityName !== "default" ? data.identityName : undefined,
      },
    });
    cb.openModal({ kind: "bookmarks", selected: state.bookmarks.length });
  });

  el.querySelector("#btn-conn-newtab")?.addEventListener("click", () => {
    const data = collect();
    if (!data.address) return;
    cb.send("connect", { ...data, replaceActive: false });
    cb.closeModal();
  });

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const data = collect();
    if (!data.address) return;
    cb.send("connect", { ...data, replaceActive: hasSession });
    cb.closeModal();
  });

  const addrInput = form.querySelector<HTMLInputElement>('input[name="address"]');
  addrInput?.focus();
  addrInput?.select();
}

// ---- Native TeamSpeak 3 Master-Detail Bookmarks Manager ----

function renderBookmarksModal(
  el: HTMLElement,
  modal: Extract<ModalSpec, { kind: "bookmarks" }>,
  state: AppViewState,
  cb: DialogCallbacks,
): void {
  const list = state.bookmarks;
  const idx = list.length === 0 ? -1 : Math.max(0, Math.min(modal.selected ?? 0, list.length - 1));
  const current: Bookmark | undefined = idx >= 0 ? list[idx] : undefined;
  const identities = state.identities.length > 0 ? state.identities : [{ name: "default", exists: false, preview: "", size: 0, modifiedAt: 0 }];
  const hasSession = state.sessionIds.length > 0;

  el.innerHTML = `
    ${headerHtml("Manage Bookmarks")}
    <div class="modal-body no-pad">
      <div class="md-split">
        <div class="md-list-col">
          <div class="md-list">
            ${
              list.length === 0
                ? `<div class="hint-text" style="padding:14px 8px;text-align:center">No bookmarks yet</div>`
                : list
                    .map(
                      (b, i) => `
                  <button class="md-item ${i === idx ? "active" : ""}" data-bm-sel="${i}">
                    <span class="md-title">${esc(b.name)}</span>
                    <span class="md-sub">${esc(b.address)}</span>
                  </button>`,
                    )
                    .join("")
            }
          </div>
          <div class="md-list-footer">
            <button class="btn small" id="bm-add" style="flex:1">+ Add</button>
            <button class="btn small" id="bm-remove" ${!current ? "disabled" : ""}>−</button>
          </div>
        </div>
        <div class="md-detail-col">
          ${
            !current
              ? `<div class="hint-text" style="margin:auto;text-align:center">Click <strong>+ Add</strong> to save a TeamSpeak server bookmark.</div>`
              : `
            <form class="form-grid" id="bm-edit-form">
              <div class="form-row-2">
                <div class="form-row">
                  <label class="form-label">Bookmark Name</label>
                  <input class="input" name="name" required value="${esc(current.name)}" />
                </div>
                <div class="form-row">
                  <label class="form-label">Server Address</label>
                  <input class="input" name="address" required value="${esc(current.address)}" />
                </div>
              </div>
              <div class="form-row-2">
                <div class="form-row">
                  <label class="form-label">Nickname</label>
                  <input class="input" name="nickname" placeholder="${esc(state.config.nickname)}" value="${esc(current.nickname ?? "")}" />
                </div>
                <div class="form-row">
                  <label class="form-label">Identity</label>
                  <select class="select" name="identity">
                    ${identities.map((id) => `<option value="${esc(id.name)}" ${(current.identity || "default") === id.name ? "selected" : ""}>${esc(id.name)}</option>`).join("")}
                  </select>
                </div>
              </div>
              <div class="form-row-2">
                <div class="form-row">
                  <label class="form-label">Server Password</label>
                  <input class="input" type="password" name="serverPassword" placeholder="Optional" value="${esc(current.serverPassword ?? "")}" />
                </div>
                <div class="form-row">
                  <label class="form-label">Default Channel</label>
                  <input class="input" name="defaultChannel" placeholder="Optional" value="${esc(current.defaultChannel ?? "")}" />
                </div>
              </div>
              <div class="form-row-2">
                <div class="form-row">
                  <label class="form-label">Channel Password</label>
                  <input class="input" type="password" name="channelPassword" placeholder="Optional" value="${esc(current.channelPassword ?? "")}" />
                </div>
                <div class="form-row">
                  <label class="form-label">One-Time Privilege Key</label>
                  <input class="input" name="privilegeKey" placeholder="Optional" value="${esc(current.privilegeKey ?? "")}" />
                </div>
              </div>
              <div class="settings-group" style="margin-top:4px">
                <div class="setting-row">
                  <div class="setting-info">
                    <div class="setting-name">Connect on Startup</div>
                    <div class="setting-desc">Automatically connect to this server when TuimSpeak launches</div>
                  </div>
                  ${macSwitch("bm-autoconnect", Boolean(current.autoConnect))}
                </div>
              </div>
              <div style="display:flex;gap:8px;margin-top:4px">
                <button type="submit" class="btn">Save Changes</button>
                <div style="flex:1"></div>
                ${hasSession ? `<button type="button" class="btn" id="bm-conn-newtab">Connect in New Tab</button>` : ""}
                <button type="button" class="btn primary" id="bm-conn-now">Connect</button>
              </div>
            </form>`
          }
        </div>
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn" id="bm-import-ts3" style="margin-right:auto">Import from TeamSpeak 3</button>
      <button class="btn primary" data-close>Done</button>
    </div>
  `;

  wireClose(el, cb);
  el.querySelector("#bm-import-ts3")?.addEventListener("click", () => cb.send("importLocalTs3"));

  el.querySelectorAll<HTMLElement>("[data-bm-sel]").forEach((btn) =>
    btn.addEventListener("click", () => cb.openModal({ kind: "bookmarks", selected: Number(btn.dataset.bmSel) })),
  );

  el.querySelector("#bm-add")?.addEventListener("click", () => {
    cb.send("saveBookmark", {
      bookmark: { name: "New Server", address: "voice.example.com", nickname: state.config.nickname },
    });
    cb.openModal({ kind: "bookmarks", selected: list.length });
  });

  el.querySelector("#bm-remove")?.addEventListener("click", () => {
    if (!current || idx < 0) return;
    cb.openModal({
      kind: "confirm",
      title: "Delete Bookmark",
      message: `Remove "${current.name}" (${current.address}) from bookmarks?`,
      confirmLabel: "Remove",
      danger: true,
      onConfirm: () => {
        cb.send("deleteBookmark", { index: idx });
        cb.openModal({ kind: "bookmarks", selected: Math.max(0, idx - 1) });
      },
    });
  });

  const form = el.querySelector<HTMLFormElement>("#bm-edit-form");
  if (form && idx >= 0) {
    const saveCurrent = (): Bookmark => {
      const fd = new FormData(form);
      const bm: Bookmark = {
        name: String(fd.get("name") ?? "").trim() || String(fd.get("address") ?? "").trim(),
        address: String(fd.get("address") ?? "").trim(),
        nickname: String(fd.get("nickname") ?? "").trim() || undefined,
        identity: String(fd.get("identity") ?? "default") === "default" ? undefined : String(fd.get("identity")),
        serverPassword: String(fd.get("serverPassword") ?? "") || undefined,
        defaultChannel: String(fd.get("defaultChannel") ?? "").trim() || undefined,
        channelPassword: String(fd.get("channelPassword") ?? "") || undefined,
        privilegeKey: String(fd.get("privilegeKey") ?? "").trim() || undefined,
        autoConnect: form.querySelector<HTMLInputElement>("#bm-autoconnect")?.checked || undefined,
      };
      cb.send("saveBookmark", { bookmark: bm, index: idx });
      return bm;
    };

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      saveCurrent();
    });
    el.querySelector("#bm-conn-now")?.addEventListener("click", () => {
      saveCurrent();
      cb.send("connectBookmark", { index: idx, replaceActive: hasSession });
      cb.closeModal();
    });
    el.querySelector("#bm-conn-newtab")?.addEventListener("click", () => {
      saveCurrent();
      cb.send("connectBookmark", { index: idx, replaceActive: false });
      cb.closeModal();
    });
  }
}

// ---- Native TeamSpeak 3 Master-Detail Identities Manager ----

function renderIdentitiesModal(
  el: HTMLElement,
  modal: Extract<ModalSpec, { kind: "identities" }>,
  state: AppViewState,
  cb: DialogCallbacks,
): void {
  const list = state.identities;
  const defaultName = state.config.defaultIdentity || "default";
  const selectedName = modal.selected && list.some((i) => i.name === modal.selected) ? modal.selected : defaultName;
  const current = list.find((i) => i.name === selectedName) ?? list[0];

  el.innerHTML = `
    ${headerHtml("Identities")}
    <div class="modal-body no-pad">
      <div class="md-split">
        <div class="md-list-col">
          <div class="md-list">
            ${list
              .map(
                (id) => `
              <button class="md-item ${current && id.name === current.name ? "active" : ""}" data-id-sel="${esc(id.name)}">
                <span class="md-title">${esc(id.name)}${id.name === defaultName ? " ★" : ""}</span>
                <span class="md-sub">${id.exists ? "Key stored" : "Generates on connect"}</span>
              </button>`,
              )
              .join("")}
          </div>
          <div class="md-list-footer">
            <button class="btn small" id="id-add" style="flex:1">+ Add</button>
            <button class="btn small" id="id-import">Import…</button>
          </div>
        </div>
        <div class="md-detail-col">
          ${
            !current
              ? `<div class="hint-text">No identity selected.</div>`
              : `
            <div class="settings-group">
              <div class="setting-row">
                <div class="setting-info">
                  <div class="setting-name">${esc(current.name)}</div>
                  <div class="setting-desc">${current.name === defaultName ? "Default identity used for new server connections" : "Secondary identity profile"}</div>
                </div>
                ${current.name !== defaultName ? `<button class="btn small primary" id="id-set-default">Set Default</button>` : `<span class="hint-text">Default</span>`}
              </div>
              <div class="setting-row">
                <div class="setting-info">
                  <div class="setting-name">Key Status</div>
                  <div class="setting-desc">${current.exists ? `Stored locally (${esc(current.preview)})` : "Will be generated automatically on first server login"}</div>
                </div>
              </div>
            </div>
            <div class="hint-text">
              Your identity acts as your TeamSpeak account key. Export a backup before switching Macs so you keep your server groups and permissions.
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              ${current.exists ? `<button class="btn" id="id-export">Export (.ini)…</button>` : ""}
              ${current.name !== "default" ? `<button class="btn" id="id-rename">Rename…</button>` : ""}
              ${current.exists ? `<button class="btn danger" id="id-delete">Delete Key</button>` : ""}
            </div>`
          }
        </div>
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn" id="id-import-ts3" style="margin-right:auto">Import from TeamSpeak 3</button>
      <button class="btn primary" data-close>Done</button>
    </div>
  `;

  wireClose(el, cb);
  el.querySelector("#id-import-ts3")?.addEventListener("click", () => cb.send("importLocalTs3"));

  el.querySelectorAll<HTMLElement>("[data-id-sel]").forEach((btn) =>
    btn.addEventListener("click", () => cb.openModal({ kind: "identities", selected: btn.dataset.idSel })),
  );

  el.querySelector("#id-add")?.addEventListener("click", () => {
    cb.openModal({
      kind: "prompt",
      title: "New Identity",
      label: "Identity Name",
      placeholder: "e.g. gaming, work",
      submitLabel: "Create",
      onSubmit: (name) => {
        if (name.trim()) cb.send("createIdentity", { name: name.trim() });
        cb.openModal({ kind: "identities", selected: name.trim() || undefined });
      },
    });
  });

  el.querySelector("#id-import")?.addEventListener("click", () => {
    const path = window.tsNative?.pickFile("Import TeamSpeak Identity (.ini)", false, "ini,txt") ?? "";
    if (path) cb.send("importIdentity", { path });
  });

  if (current) {
    el.querySelector("#id-set-default")?.addEventListener("click", () =>
      cb.send("setConfig", { patch: { defaultIdentity: current.name } }),
    );
    el.querySelector("#id-export")?.addEventListener("click", () => {
      const dest = window.tsNative?.saveFile(`Export Identity "${current.name}"`, `${current.name}.ini`) ?? "";
      if (dest) cb.send("exportIdentity", { name: current.name, path: dest });
    });
    el.querySelector("#id-rename")?.addEventListener("click", () => {
      cb.openModal({
        kind: "prompt",
        title: `Rename "${current.name}"`,
        label: "New Identity Name",
        initial: current.name,
        submitLabel: "Rename",
        onSubmit: (next) => {
          if (next.trim() && next.trim() !== current.name) {
            cb.send("renameIdentity", { oldName: current.name, newName: next.trim() });
          }
          cb.openModal({ kind: "identities", selected: next.trim() || current.name });
        },
      });
    });
    el.querySelector("#id-delete")?.addEventListener("click", () => {
      cb.openModal({
        kind: "confirm",
        title: `Delete Identity "${current.name}"`,
        message: `Delete the stored identity key for "${current.name}"? Export a backup first if you want to keep your server permissions.`,
        confirmLabel: "Delete Key",
        danger: true,
        onConfirm: () => {
          cb.send("deleteIdentity", { name: current.name });
          cb.openModal({ kind: "identities", selected: "default" });
        },
      });
    });
  }
}

// ---- Native macOS System-Settings Style Preferences (TS3 Capture / Playback / Notifications / General) ----

function renderSettingsModal(
  el: HTMLElement,
  tab: SettingsTab,
  state: AppViewState,
  cb: DialogCallbacks,
): void {
  const c = state.config;
  const inputs = [{ id: "default", name: "System Default" }, ...(state.audio.inputs ?? [])];
  const outputs = [{ id: "default", name: "System Default" }, ...(state.audio.outputs ?? [])];
  const micAuth = cb.getMicAuth();

  const navItems: [SettingsTab, string][] = [
    ["capture", "Capture"],
    ["playback", "Playback"],
    ["notifications", "Notifications"],
    ["general", "General"],
  ];

  let bodyHtml = "";
  if (tab === "capture") {
    const threshDb = rmsToDb(c.vadThreshold);
    const threshPct = dbToMeterPct(threshDb);
    bodyHtml = `
      <div class="form-row-2">
        <div class="form-row">
          <label class="form-label">
            <span>Capture Device</span>
            <a href="#" id="link-refresh-dev" style="color:var(--accent);text-decoration:none;font-size:11px">Refresh</a>
          </label>
          <select class="select" id="set-input-dev">
            ${inputs.map((d) => `<option value="${esc(d.id)}" ${d.id === c.inputDevice ? "selected" : ""}>${esc(d.name)}</option>`).join("")}
          </select>
        </div>
        <div class="form-row">
          <label class="form-label">Transmission Mode</label>
          <div class="segmented" id="set-talk-mode">
            ${(["vad", "ptt", "toggle"] as TalkMode[])
              .map(
                (m) =>
                  `<button type="button" data-val="${m}" class="${c.talkMode === m ? "active" : ""}">${m === "vad" ? "Voice Activation" : m === "ptt" ? "Push-To-Talk" : "Toggle"}</button>`,
              )
              .join("")}
          </div>
        </div>
      </div>

      <div class="form-row-2">
        <div class="form-row">
          <label class="form-label">Push-To-Talk Key</label>
          <select class="select" id="set-ptt-key">
            ${HOLD_KEYS.map((k) => `<option value="${k}" ${c.pttKey === k ? "selected" : ""}>${k.toUpperCase()}</option>`).join("")}
          </select>
        </div>
        <div class="form-row">
          <label class="form-label">Whisper Key</label>
          <select class="select" id="set-whisper-key">
            ${HOLD_KEYS.map((k) => `<option value="${k}" ${c.whisperKey === k ? "selected" : ""}>${k.toUpperCase()}</option>`).join("")}
          </select>
        </div>
      </div>

      <div>
        <div class="settings-group-title">Voice Activation &amp; Level Test</div>
        <div class="settings-group" style="padding:12px;display:flex;flex-direction:column;gap:10px">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
            <div style="min-width:0">
              <div class="setting-name" id="cal-gate" style="font-weight:600">Silent</div>
              <div class="setting-desc">${state.micTesting ? "Testing locally — not transmitting to server · Drag meter or slider to set threshold" : "Click Begin Test to preview your microphone and align the activation threshold"}</div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
              <span class="slider-val" id="cal-db">-60.0 dB</span>
              ${micAuth !== "authorized" ? `<button class="btn small danger" id="btn-req-mic">Allow Mic</button>` : ""}
              <button class="btn small ${state.micTesting ? "primary" : ""}" id="btn-mic-test">${state.micTesting ? "Stop Test" : "Begin Test"}</button>
            </div>
          </div>

          <div class="vad-meter-stack">
            <div
              class="vad-meter-wrap"
              id="cal-meter-track"
              tabindex="0"
              role="slider"
              aria-label="Voice Activation Threshold"
              aria-valuemin="-60"
              aria-valuemax="0"
              aria-valuenow="${threshDb.toFixed(0)}"
              data-threshold-db="${threshDb.toFixed(1)}"
              title="Drag handle to set voice activation threshold"
            >
              <div class="meter-track large">
                <div class="meter-fill" id="cal-fill"></div>
              </div>
              <div class="meter-threshold" id="cal-threshold" style="left:${threshPct.toFixed(1)}%">
                <div class="vad-thumb"></div>
              </div>
            </div>
            <div class="meter-scale">
              <span>-60 dB</span>
              <span>-45 dB</span>
              <span>-30 dB</span>
              <span>-15 dB</span>
              <span>0 dB</span>
            </div>
          </div>

          <div class="vad-meta-row">
            <div class="vad-thresh-badge">
              <span>Activation Threshold</span>
              <strong id="val-vad-threshold">${threshDb.toFixed(0)} dB</strong>
            </div>
            <div class="vad-delay-row">
              <span class="hint-text" style="white-space:nowrap">Release Delay</span>
              <input type="range" class="mac-slider" id="set-vad-hangover" min="0" max="1500" step="25" value="${c.vadHangoverMs}" />
              <span class="slider-val" id="val-vad-hangover">${c.vadHangoverMs} ms</span>
            </div>
          </div>
        </div>
      </div>

      <div>
        <div class="settings-group-title">Audio Processing</div>
        <div class="settings-group">
          <div class="setting-row">
            <div class="setting-info">
              <div class="setting-name">Apple Voice Processing ${state.audio.aec === "apple-vpio" ? `<span class="hint-text" style="color:var(--green);font-weight:600">· Active</span>` : ""}</div>
              <div class="setting-desc">Hardware echo cancellation, background noise removal, and beamforming via macOS CoreAudio</div>
            </div>
            ${macSwitch("set-aec", c.echoCancellation)}
          </div>
          <div class="setting-row">
            <div class="setting-info">
              <div class="setting-name">Automatic Volume Control</div>
              <div class="setting-desc">Automatically balances quiet and loud speech${state.audio.aec === "apple-vpio" ? " (Apple hardware AGC)" : ""}</div>
            </div>
            ${macSwitch("set-auto-volume", c.autoVolume)}
          </div>
          ${
            !c.autoVolume
              ? `<div class="setting-row" style="padding-top:6px;padding-bottom:6px;background:var(--content-secondary)">
                  <div class="setting-info"><div class="setting-desc">Manual microphone gain</div></div>
                  <div class="slider-row" style="width:200px">
                    <input type="range" class="mac-slider" id="set-input-gain" min="0.2" max="4.0" step="0.05" value="${c.inputGain}" />
                    <span class="slider-val" id="val-input-gain">${c.inputGain.toFixed(2)}×</span>
                  </div>
                </div>`
              : ""
          }
          <div class="setting-row">
            <div class="setting-info">
              <div class="setting-name">Echo Reduction</div>
              <div class="setting-desc">Lowers incoming speaker volume while you are talking</div>
            </div>
            ${macSwitch("set-echo-red", c.echoReduction)}
          </div>
          ${
            c.echoReduction
              ? `<div class="setting-row" style="padding-top:6px;padding-bottom:6px;background:var(--content-secondary)">
                  <div class="setting-info"><div class="setting-desc">Reduce incoming playback by</div></div>
                  <div class="slider-row" style="width:200px">
                    <input type="range" class="mac-slider" id="set-echo-red-db" min="3" max="24" step="1" value="${c.echoReductionDb}" />
                    <span class="slider-val" id="val-echo-red-db">-${c.echoReductionDb} dB</span>
                  </div>
                </div>`
              : ""
          }
          <div class="setting-row">
            <div class="setting-info">
              <div class="setting-name">Noise Gate in Push-To-Talk</div>
              <div class="setting-desc">Also blocks ambient silence while holding your talk key</div>
            </div>
            ${macSwitch("set-noise-gate", c.noiseGate)}
          </div>
        </div>
      </div>
    `;
  } else if (tab === "playback") {
    bodyHtml = `
      <div class="form-row">
        <label class="form-label">
          <span>Playback Device</span>
          <a href="#" id="link-refresh-dev" style="color:var(--accent);text-decoration:none;font-size:11px">Refresh</a>
        </label>
        <select class="select" id="set-output-dev">
          ${outputs.map((d) => `<option value="${esc(d.id)}" ${d.id === c.outputDevice ? "selected" : ""}>${esc(d.name)}</option>`).join("")}
        </select>
      </div>
      <div class="settings-group">
        <div class="setting-row">
          <div class="setting-info">
            <div class="setting-name">Notification Sounds</div>
            <div class="setting-desc">Play subtle audio cues for pokes, joins, leaves, and messages</div>
          </div>
          <div style="display:flex;align-items:center;gap:8px">
            <button type="button" class="btn small" id="btn-test-sound">Test</button>
            ${macSwitch("set-sounds", c.sounds)}
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-info">
            <div class="setting-name">Sound Pack Volume</div>
          </div>
          <div class="slider-row" style="width:210px">
            <input type="range" class="mac-slider" id="set-sound-vol" min="0" max="1" step="0.05" value="${c.soundVolume}" />
            <span class="slider-val" id="val-sound-vol">${Math.round(c.soundVolume * 100)}%</span>
          </div>
        </div>
      </div>
    `;
  } else if (tab === "notifications") {
    bodyHtml = `
      <div class="settings-group">
        <div class="setting-row">
          <div class="setting-info">
            <div class="setting-name">macOS Desktop Notifications</div>
            <div class="setting-desc">Show system alerts for incoming pokes and private messages</div>
          </div>
          <div class="segmented" id="set-desktop-notif">
            ${(["off", "unfocused", "always"] as const)
              .map((m) => `<button type="button" data-val="${m}" class="${c.desktopNotifications === m ? "active" : ""}">${m === "off" ? "Off" : m === "unfocused" ? "Unfocused" : "Always"}</button>`)
              .join("")}
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-info">
            <div class="setting-name">Block Incoming Whispers</div>
            <div class="setting-desc">Ignore whispers unless explicitly allowed per user</div>
          </div>
          ${macSwitch("set-block-whispers", c.blockWhispers)}
        </div>
      </div>
    `;
  } else {
    bodyHtml = `
      <div class="settings-group">
        <div class="setting-row">
          <div class="setting-info">
            <div class="setting-name">Appearance</div>
            <div class="setting-desc">Syncs with native macOS window glass and color scheme</div>
          </div>
          <div class="segmented" id="set-theme">
            ${(["auto", "light", "dark"] as ThemeMode[])
              .map((m) => `<button type="button" data-val="${m}" class="${c.theme === m ? "active" : ""}">${m === "auto" ? "Auto" : m === "light" ? "Light" : "Dark"}</button>`)
              .join("")}
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-info"><div class="setting-name">Default Nickname</div></div>
          <input class="input" id="set-nickname" style="width:200px" value="${esc(c.nickname)}" />
        </div>
        <div class="setting-row">
          <div class="setting-info"><div class="setting-name">Default Identity</div></div>
          <select class="select" id="set-default-id" style="width:200px">
            ${state.identities.map((id) => `<option value="${esc(id.name)}" ${id.name === c.defaultIdentity ? "selected" : ""}>${esc(id.name)}</option>`).join("")}
          </select>
        </div>
        <div class="setting-row">
          <div class="setting-info">
            <div class="setting-name">Download Folder</div>
            <div class="setting-desc">${esc(c.downloadDir)}</div>
          </div>
          <div style="display:flex;gap:6px">
            <button type="button" class="btn small" id="btn-pick-dl">Choose…</button>
            <button type="button" class="btn small" id="btn-reveal-dl">Reveal</button>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-info">
            <div class="setting-name">Show ServerQuery Clients</div>
            <div class="setting-desc">Display automated ServerQuery connections in the channel tree</div>
          </div>
          ${macSwitch("set-show-query", c.showQueryClients)}
        </div>
        <div class="setting-row">
          <div class="setting-info">
            <div class="setting-name">Automatic Updates</div>
            <div class="setting-desc">Check for new releases in the background</div>
          </div>
          ${macSwitch("set-auto-update", c.autoUpdate)}
        </div>
      </div>
    `;
  }

  el.innerHTML = `
    ${headerHtml("Preferences")}
    <div class="modal-body no-pad">
      <div class="md-split settings-split">
        <div class="md-list-col">
          <div class="md-list">
            ${navItems
              .map(
                ([k, label]) => `
              <button class="md-item ${tab === k ? "active" : ""}" data-tab="${k}">
                <span class="md-title">${label}</span>
              </button>`,
              )
              .join("")}
          </div>
        </div>
        <div class="md-detail-col">${bodyHtml}</div>
      </div>
    </div>
    <div class="modal-footer">
      <span class="hint-text" style="margin-right:auto">Changes save automatically</span>
      <button class="btn primary" data-close>Done</button>
    </div>
  `;

  wireClose(el, cb);
  el.querySelectorAll<HTMLElement>("[data-tab]").forEach((b) =>
    b.addEventListener("click", () => cb.openModal({ kind: "settings", tab: b.dataset.tab as SettingsTab })),
  );

  el.querySelector("#link-refresh-dev")?.addEventListener("click", (e) => {
    e.preventDefault();
    cb.send("refreshDevices");
  });

  if (tab === "capture") {
    updateSettingsVoiceMeter(el, state.voice);

    const applyThresholdDb = (rawDb: number) => {
      const db = Math.max(-58, Math.min(-2, Math.round(rawDb * 2) / 2));
      const rms = Number(dbToRms(db).toFixed(5));
      const pct = dbToMeterPct(db);
      const wrap = el.querySelector<HTMLElement>("#cal-meter-track");
      const threshLine = el.querySelector<HTMLElement>("#cal-threshold");
      const lbl = el.querySelector("#val-vad-threshold");
      if (wrap) {
        wrap.dataset.thresholdDb = db.toFixed(1);
        wrap.setAttribute("aria-valuenow", db.toFixed(0));
      }
      if (threshLine) threshLine.style.left = `${pct.toFixed(1)}%`;
      if (lbl) lbl.textContent = `${db.toFixed(0)} dB`;
      const fillEl = el.querySelector<HTMLElement>("#cal-fill");
      const liveLevel = Number(fillEl?.dataset.level ?? state.voice.level);
      updateSettingsVoiceMeter(
        el,
        { ...state.voice, level: Number.isFinite(liveLevel) ? liveLevel : state.voice.level, effectiveThreshold: rms },
        { skipThresholdSync: true },
      );
      cb.send("setConfig", { patch: { vadThreshold: rms } });
    };

    el.querySelector("#btn-req-mic")?.addEventListener("click", () => window.tsNative?.requestMicPermission());
    el.querySelector("#btn-mic-test")?.addEventListener("click", () => cb.send("setMicTest", { enabled: !state.micTesting }));

    const calWrap = el.querySelector<HTMLElement>("#cal-meter-track");
    calWrap?.addEventListener("mousedown", (e) => {
      e.preventDefault();
      calWrap.focus();
      const applyFromX = (clientX: number) => {
        const rect = calWrap.getBoundingClientRect();
        if (rect.width <= 0) return;
        const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        applyThresholdDb(pct * 60 - 60);
      };
      applyFromX(e.clientX);
      const onMove = (ev: MouseEvent) => applyFromX(ev.clientX);
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
    calWrap?.addEventListener("keydown", (e) => {
      const cur = Number(calWrap.dataset.thresholdDb ?? rmsToDb(c.vadThreshold));
      if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
        e.preventDefault();
        applyThresholdDb(cur - 1);
      } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
        e.preventDefault();
        applyThresholdDb(cur + 1);
      }
    });

    el.querySelector<HTMLSelectElement>("#set-input-dev")?.addEventListener("change", (e) =>
      cb.send("setDevices", { input: (e.target as HTMLSelectElement).value, output: c.outputDevice }),
    );
    el.querySelectorAll<HTMLElement>("#set-talk-mode button").forEach((b) =>
      b.addEventListener("click", () => cb.send("setConfig", { patch: { talkMode: b.dataset.val } })),
    );
    el.querySelector<HTMLSelectElement>("#set-ptt-key")?.addEventListener("change", (e) =>
      cb.send("setConfig", { patch: { pttKey: (e.target as HTMLSelectElement).value as HoldKey } }),
    );
    el.querySelector<HTMLSelectElement>("#set-whisper-key")?.addEventListener("change", (e) =>
      cb.send("setConfig", { patch: { whisperKey: (e.target as HTMLSelectElement).value as HoldKey } }),
    );
    el.querySelector<HTMLInputElement>("#set-vad-hangover")?.addEventListener("input", (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      const lbl = el.querySelector("#val-vad-hangover");
      if (lbl) lbl.textContent = `${v} ms`;
      cb.send("setConfig", { patch: { vadHangoverMs: v } });
    });
    el.querySelector<HTMLInputElement>("#set-aec")?.addEventListener("change", (e) =>
      cb.send("setConfig", { patch: { echoCancellation: (e.target as HTMLInputElement).checked } }),
    );
    el.querySelector<HTMLInputElement>("#set-echo-red")?.addEventListener("change", (e) =>
      cb.send("setConfig", { patch: { echoReduction: (e.target as HTMLInputElement).checked } }),
    );
    el.querySelector<HTMLInputElement>("#set-echo-red-db")?.addEventListener("input", (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      const lbl = el.querySelector("#val-echo-red-db");
      if (lbl) lbl.textContent = `-${v} dB`;
      cb.send("setConfig", { patch: { echoReductionDb: v } });
    });
    el.querySelector<HTMLInputElement>("#set-auto-volume")?.addEventListener("change", (e) =>
      cb.send("setConfig", { patch: { autoVolume: (e.target as HTMLInputElement).checked } }),
    );
    el.querySelector<HTMLInputElement>("#set-input-gain")?.addEventListener("input", (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      const lbl = el.querySelector("#val-input-gain");
      if (lbl) lbl.textContent = `${v.toFixed(2)}×`;
      cb.send("setConfig", { patch: { inputGain: v } });
    });
    el.querySelector<HTMLInputElement>("#set-noise-gate")?.addEventListener("change", (e) =>
      cb.send("setConfig", { patch: { noiseGate: (e.target as HTMLInputElement).checked } }),
    );
  } else if (tab === "playback") {
    el.querySelector<HTMLSelectElement>("#set-output-dev")?.addEventListener("change", (e) =>
      cb.send("setDevices", { input: c.inputDevice, output: (e.target as HTMLSelectElement).value }),
    );
    el.querySelector<HTMLInputElement>("#set-sounds")?.addEventListener("change", (e) =>
      cb.send("setConfig", { patch: { sounds: (e.target as HTMLInputElement).checked } }),
    );
    el.querySelector("#btn-test-sound")?.addEventListener("click", () => cb.send("playSound", { name: "poke" }));
    el.querySelector<HTMLInputElement>("#set-sound-vol")?.addEventListener("input", (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      const lbl = el.querySelector("#val-sound-vol");
      if (lbl) lbl.textContent = `${Math.round(v * 100)}%`;
      cb.send("setConfig", { patch: { soundVolume: v } });
    });
  } else if (tab === "notifications") {
    el.querySelectorAll<HTMLElement>("#set-desktop-notif button").forEach((b) =>
      b.addEventListener("click", () => cb.send("setConfig", { patch: { desktopNotifications: b.dataset.val } })),
    );
    el.querySelector<HTMLInputElement>("#set-block-whispers")?.addEventListener("change", (e) =>
      cb.send("setBlockWhispers", { block: (e.target as HTMLInputElement).checked }),
    );
  } else {
    el.querySelectorAll<HTMLElement>("#set-theme button").forEach((b) =>
      b.addEventListener("click", () => {
        const theme = b.dataset.val as ThemeMode;
        window.tsNative?.setTheme(theme);
        cb.send("setConfig", { patch: { theme } });
      }),
    );
    el.querySelector<HTMLInputElement>("#set-nickname")?.addEventListener("change", (e) => {
      const v = (e.target as HTMLInputElement).value.trim();
      if (v) cb.send("setConfig", { patch: { nickname: v } });
    });
    el.querySelector<HTMLSelectElement>("#set-default-id")?.addEventListener("change", (e) =>
      cb.send("setConfig", { patch: { defaultIdentity: (e.target as HTMLSelectElement).value } }),
    );
    el.querySelector("#btn-pick-dl")?.addEventListener("click", () => {
      const dir = window.tsNative?.pickFile("Choose Download Folder", true, "") ?? "";
      if (dir) cb.send("setConfig", { patch: { downloadDir: dir } });
    });
    el.querySelector("#btn-reveal-dl")?.addEventListener("click", () => window.tsNative?.revealPath(c.downloadDir));
    el.querySelector<HTMLInputElement>("#set-show-query")?.addEventListener("change", (e) =>
      cb.send("setConfig", { patch: { showQueryClients: (e.target as HTMLInputElement).checked } }),
    );
    el.querySelector<HTMLInputElement>("#set-auto-update")?.addEventListener("change", (e) =>
      cb.send("setConfig", { patch: { autoUpdate: (e.target as HTMLInputElement).checked } }),
    );
  }
}

// ---- Standard TS3 Action Modals ----

function renderHelpModal(el: HTMLElement, cb: DialogCallbacks): void {
  const rows: [string, string][] = [
    ["⌘S / ⌘N", "Connect to a TeamSpeak server"],
    ["⌘B", "Manage Bookmarks"],
    ["⌘I", "Manage Identities"],
    ["⌘, / F2", "Open Preferences (Capture, Apple Voice Processing, Playback)"],
    ["⌘M / ⌘W", "Minimize to Dock / Hide Window to Menu Bar (keeps voice active)"],
    ["⌘H / ⌘Q", "Hide App / Quit TuimSpeak"],
    ["Double-click channel", "Join channel"],
    ["Double-click user", "Open private chat"],
    ["Right-click row", "Context menu (volume, whisper, poke, moderation, files)"],
    ["Drag user(s) → channel", "Move single or multi-selected users (⌘+Click / ⇧+Click) into channel"],
    ["Ctrl+X / Ctrl+D", "Mute Microphone / Mute Speakers"],
    ["PTT / Whisper key", "Hold to talk / whisper (F9 / F8 default)"],
  ];
  el.innerHTML = `
    ${headerHtml("Keyboard Shortcuts & Help")}
    <div class="modal-body">
      <table class="data-table">
        <tbody>
          ${rows.map(([k, v]) => `<tr><td style="font-weight:600;color:var(--accent);width:170px">${esc(k)}</td><td>${esc(v)}</td></tr>`).join("")}
        </tbody>
      </table>
    </div>
    <div class="modal-footer"><button class="btn primary" data-close>Close</button></div>
  `;
  wireClose(el, cb);
}

function renderAwayModal(el: HTMLElement, state: AppViewState, cb: DialogCallbacks): void {
  const presets = ["Away from keyboard", "Busy", "Eating", "Back soon"];
  const active = state.activeId ? state.sessions[state.activeId] : undefined;
  el.innerHTML = `
    ${headerHtml("Set Away Status")}
    <form class="modal-body" id="away-form">
      <div style="display:flex;flex-wrap:wrap;gap:6px">
        ${presets.map((p) => `<button type="button" class="btn small" data-preset="${esc(p)}">${esc(p)}</button>`).join("")}
      </div>
      <div class="form-row">
        <label class="form-label">Away Message</label>
        <input class="input" name="msg" placeholder="Optional message" value="${esc(active?.awayMessage ?? "")}" />
      </div>
    </form>
    <div class="modal-footer">
      ${active?.away ? `<button type="button" class="btn" id="btn-clear-away">Clear Away</button>` : ""}
      <button type="button" class="btn" data-close>Cancel</button>
      <button type="submit" form="away-form" class="btn primary">Set Away</button>
    </div>
  `;
  wireClose(el, cb);
  el.querySelectorAll<HTMLElement>("[data-preset]").forEach((b) =>
    b.addEventListener("click", () => {
      cb.send("setAway", { message: b.dataset.preset });
      cb.closeModal();
    }),
  );
  el.querySelector("#btn-clear-away")?.addEventListener("click", () => {
    cb.send("setAway", { message: null });
    cb.closeModal();
  });
  el.querySelector<HTMLFormElement>("#away-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const msg = String(new FormData(e.currentTarget as HTMLFormElement).get("msg") ?? "");
    cb.send("setAway", { message: msg });
    cb.closeModal();
  });
}

function renderServerPasswordModal(
  el: HTMLElement,
  modal: Extract<ModalSpec, { kind: "serverPassword" }>,
  state: AppViewState,
  cb: DialogCallbacks,
): void {
  const hasBookmark = state.bookmarks.some((b) => b.address === modal.address);
  el.innerHTML = `
    ${headerHtml("Server Password Required")}
    <form class="modal-body" id="srv-pw-form">
      <div class="hint-text">Enter the server password for <strong>${esc(modal.address)}</strong>.</div>
      <div class="form-row">
        <label class="form-label">Server Password</label>
        <input class="input" type="password" name="pw" required autofocus />
      </div>
      ${hasBookmark ? `<label class="check-row"><input type="checkbox" name="save" checked /> Save password to bookmark</label>` : ""}
    </form>
    <div class="modal-footer">
      <button type="button" class="btn" data-close>Cancel</button>
      <button type="submit" form="srv-pw-form" class="btn primary">Connect</button>
    </div>
  `;
  wireClose(el, cb);
  el.querySelector<HTMLFormElement>("#srv-pw-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget as HTMLFormElement);
    const pw = String(fd.get("pw") ?? "");
    const save = hasBookmark ? fd.get("save") === "on" : false;
    cb.send("reconnect", { sessionId: modal.sessionId, serverPassword: pw, saveToBookmark: save });
    cb.closeModal();
  });
  el.querySelector<HTMLInputElement>('input[name="pw"]')?.focus();
}

function renderChannelPasswordModal(
  el: HTMLElement,
  modal: Extract<ModalSpec, { kind: "channelPassword" }>,
  cb: DialogCallbacks,
): void {
  const moveIds = modal.moveClientIds ?? (modal.moveClientId !== undefined ? [modal.moveClientId] : []);
  const isMove = moveIds.length > 0;
  el.innerHTML = `
    ${headerHtml(`${isMove ? `Move${moveIds.length > 1 ? ` ${moveIds.length} Clients` : ""} into` : "Join"} ${modal.name || "Channel"}`)}
    <form class="modal-body" id="pw-form">
      <div class="form-row">
        <label class="form-label">Channel Password</label>
        <input class="input" type="password" name="pw" autofocus />
      </div>
    </form>
    <div class="modal-footer">
      <button type="button" class="btn" id="pw-cancel">Cancel</button>
      <button type="submit" form="pw-form" class="btn primary">${isMove ? "Move" : "Join"}</button>
    </div>
  `;
  const cancel = () => {
    cb.send("cancelPassword", { sessionId: modal.sessionId });
    cb.closeModal();
  };
  el.querySelector("[data-close]")?.addEventListener("click", cancel);
  el.querySelector("#pw-cancel")?.addEventListener("click", cancel);
  el.querySelector<HTMLFormElement>("#pw-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const pw = String(new FormData(e.currentTarget as HTMLFormElement).get("pw") ?? "");
    if (isMove) {
      for (const cid of moveIds) {
        cb.send("moveClient", { sessionId: modal.sessionId, clientId: cid, channelId: modal.channelId, password: pw });
      }
    } else {
      cb.send("joinChannel", { sessionId: modal.sessionId, channelId: modal.channelId, password: pw });
    }
    cb.closeModal();
  });
  el.querySelector<HTMLInputElement>('input[name="pw"]')?.focus();
}

function renderVolumeModal(
  el: HTMLElement,
  modal: Extract<ModalSpec, { kind: "volume" }>,
  state: AppViewState,
  sess: SessionViewState | undefined,
  cb: DialogCallbacks,
): void {
  const client: ClientInfo | undefined = sess?.snapshot?.clients.find((c) => c.id === modal.clientId);
  if (!client) {
    el.innerHTML = `${headerHtml("Client Volume")}<div class="modal-body"><div class="hint-text">Client disconnected.</div></div><div class="modal-footer"><button class="btn primary" data-close>Close</button></div>`;
    wireClose(el, cb);
    return;
  }
  const vol = state.config.volumes[client.uid] ?? 1;
  el.innerHTML = `
    ${headerHtml(`Change Volume — ${client.name}`)}
    <div class="modal-body">
      <div class="form-row">
        <label class="form-label">Playback Volume (saved per user)</label>
        <div class="slider-row">
          <input type="range" class="mac-slider" id="user-vol-slider" min="0" max="2" step="0.05" value="${vol}" />
          <span class="slider-val" id="user-vol-val">${vol === 0 ? "Muted" : `${Math.round(vol * 100)}%`}</span>
        </div>
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn" id="btn-vol-mute">${vol === 0 ? "Unmute" : "Mute Client"}</button>
      <button class="btn" id="btn-vol-reset">Reset 100%</button>
      <button class="btn primary" data-close>Done</button>
    </div>
  `;
  wireClose(el, cb);
  el.querySelector<HTMLInputElement>("#user-vol-slider")?.addEventListener("input", (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    const lbl = el.querySelector("#user-vol-val");
    if (lbl) lbl.textContent = v === 0 ? "Muted" : `${Math.round(v * 100)}%`;
    cb.send("setVolume", { uid: client.uid, volume: v });
  });
  el.querySelector("#btn-vol-mute")?.addEventListener("click", () => cb.send("setVolume", { uid: client.uid, volume: vol === 0 ? 1 : 0 }));
  el.querySelector("#btn-vol-reset")?.addEventListener("click", () => cb.send("setVolume", { uid: client.uid, volume: 1 }));
}

function renderKickModal(
  el: HTMLElement,
  modal: Extract<ModalSpec, { kind: "kick" }>,
  sess: SessionViewState | undefined,
  cb: DialogCallbacks,
): void {
  const client = sess?.snapshot?.clients.find((c) => c.id === modal.clientId);
  if (!client) return cb.closeModal();
  el.innerHTML = `
    ${headerHtml(`Kick ${client.name} from ${modal.from}`)}
    <form class="modal-body" id="kick-form">
      <div class="form-row">
        <label class="form-label">Reason (optional)</label>
        <input class="input" name="reason" placeholder="Reason..." />
      </div>
    </form>
    <div class="modal-footer">
      <button type="button" class="btn" data-close>Cancel</button>
      <button type="submit" form="kick-form" class="btn danger">Kick</button>
    </div>
  `;
  wireClose(el, cb);
  el.querySelector<HTMLFormElement>("#kick-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const reason = String(new FormData(e.currentTarget as HTMLFormElement).get("reason") ?? "");
    cb.send(modal.from === "channel" ? "kickFromChannel" : "kickFromServer", { sessionId: modal.sessionId, clientId: client.id, reason });
    cb.closeModal();
  });
}

function renderBanModal(
  el: HTMLElement,
  modal: Extract<ModalSpec, { kind: "ban" }>,
  sess: SessionViewState | undefined,
  cb: DialogCallbacks,
): void {
  const client = sess?.snapshot?.clients.find((c) => c.id === modal.clientId);
  if (!client) return cb.closeModal();
  el.innerHTML = `
    ${headerHtml(`Ban ${client.name}`)}
    <form class="modal-body" id="ban-form">
      <div class="form-row">
        <label class="form-label">Duration</label>
        <select class="select" name="seconds">
          <option value="600">10 minutes</option>
          <option value="3600" selected>1 hour</option>
          <option value="86400">1 day</option>
          <option value="604800">1 week</option>
          <option value="0">Permanent</option>
        </select>
      </div>
      <div class="form-row">
        <label class="form-label">Reason (optional)</label>
        <input class="input" name="reason" placeholder="Reason..." />
      </div>
    </form>
    <div class="modal-footer">
      <button type="button" class="btn" data-close>Cancel</button>
      <button type="submit" form="ban-form" class="btn danger">Ban Client</button>
    </div>
  `;
  wireClose(el, cb);
  el.querySelector<HTMLFormElement>("#ban-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget as HTMLFormElement);
    cb.send("ban", { sessionId: modal.sessionId, clientId: client.id, seconds: Number(fd.get("seconds")), reason: String(fd.get("reason") ?? "") });
    cb.closeModal();
  });
}

function renderBansModal(el: HTMLElement, sess: SessionViewState | undefined, cb: DialogCallbacks): void {
  if (!sess) return cb.closeModal();
  const list = sess.bans;
  el.innerHTML = `
    ${headerHtml("Ban List")}
    <div class="modal-body">
      ${
        list === null
          ? `<div class="hint-text">Loading ban list…</div>`
          : list.length === 0
            ? `<div class="hint-text">No active bans on this server.</div>`
            : `
          <table class="data-table">
            <thead><tr><th>Target</th><th>Reason</th><th>Duration</th><th>By</th><th></th></tr></thead>
            <tbody>
              ${list
                .map(
                  (b) => `<tr>
                    <td>${esc(b.name || b.lastNickname || b.uid || b.ip)}</td>
                    <td>${esc(b.reason || "—")}</td>
                    <td>${esc(formatDuration(b.durationSecs))}</td>
                    <td>${esc(b.invokerName)}</td>
                    <td><button class="btn small danger" data-del-ban="${b.banId}">Delete</button></td>
                  </tr>`,
                )
                .join("")}
            </tbody>
          </table>`
      }
    </div>
    <div class="modal-footer">
      <button class="btn" id="btn-ban-refresh">Refresh</button>
      ${list && list.length > 0 ? `<button class="btn danger" id="btn-ban-del-all">Delete All</button>` : ""}
      <button class="btn primary" data-close>Close</button>
    </div>
  `;
  wireClose(el, cb);
  el.querySelector("#btn-ban-refresh")?.addEventListener("click", () => cb.send("requestBans", { sessionId: sess.id }));
  el.querySelector("#btn-ban-del-all")?.addEventListener("click", () => {
    cb.openModal({
      kind: "confirm",
      title: "Delete All Bans",
      message: `Remove all ${list?.length ?? 0} bans on this server?`,
      confirmLabel: "Delete All",
      danger: true,
      onConfirm: () => {
        cb.send("deleteAllBans", { sessionId: sess.id });
        cb.openModal({ kind: "bans", sessionId: sess.id });
      },
    });
  });
  el.querySelectorAll<HTMLElement>("[data-del-ban]").forEach((b) =>
    b.addEventListener("click", () => cb.send("deleteBan", { sessionId: sess.id, banId: Number(b.dataset.delBan) })),
  );
}

function renderComplaintsModal(el: HTMLElement, sess: SessionViewState | undefined, cb: DialogCallbacks): void {
  if (!sess) return cb.closeModal();
  const list = sess.complaints;
  el.innerHTML = `
    ${headerHtml("Complaints List")}
    <div class="modal-body">
      ${
        list === null
          ? `<div class="hint-text">Loading complaints…</div>`
          : list.length === 0
            ? `<div class="hint-text">No complaints.</div>`
            : `
          <table class="data-table">
            <thead><tr><th>Target</th><th>From</th><th>Message</th><th></th></tr></thead>
            <tbody>
              ${list
                .map(
                  (c) => `<tr>
                    <td>${esc(c.targetName)}</td>
                    <td>${esc(c.fromName)}</td>
                    <td>${esc(c.message)}</td>
                    <td><button class="btn small danger" data-tdb="${c.targetClientDbId}" data-fdb="${c.fromClientDbId}">Delete</button></td>
                  </tr>`,
                )
                .join("")}
            </tbody>
          </table>`
      }
    </div>
    <div class="modal-footer">
      <button class="btn" id="btn-comp-refresh">Refresh</button>
      <button class="btn primary" data-close>Close</button>
    </div>
  `;
  wireClose(el, cb);
  el.querySelector("#btn-comp-refresh")?.addEventListener("click", () => cb.send("requestComplaints", { sessionId: sess.id }));
  el.querySelectorAll<HTMLElement>("[data-tdb]").forEach((b) =>
    b.addEventListener("click", () =>
      cb.send("deleteComplaint", { sessionId: sess.id, targetDbId: Number(b.dataset.tdb), fromDbId: Number(b.dataset.fdb) }),
    ),
  );
}

function renderServerGroupsModal(
  el: HTMLElement,
  modal: Extract<ModalSpec, { kind: "serverGroups" }>,
  sess: SessionViewState | undefined,
  cb: DialogCallbacks,
): void {
  const client = sess?.snapshot?.clients.find((c) => c.id === modal.clientId);
  if (!sess || !client) return cb.closeModal();
  const groups = sess.serverGroups;
  el.innerHTML = `
    ${headerHtml(`Server Groups — ${client.name}`)}
    <div class="modal-body">
      ${
        groups === null
          ? `<div class="hint-text">Loading server groups…</div>`
          : `<div class="list-card">
              ${groups
                .map(
                  (g) => `
                <label class="list-item clickable">
                  <span>${esc(g.name)}</span>
                  <input type="checkbox" data-sgid="${g.id}" ${client.serverGroups.includes(g.id) ? "checked" : ""} />
                </label>`,
                )
                .join("")}
            </div>`
      }
    </div>
    <div class="modal-footer"><button class="btn primary" data-close>Close</button></div>
  `;
  wireClose(el, cb);
  el.querySelectorAll<HTMLInputElement>("[data-sgid]").forEach((inp) =>
    inp.addEventListener("change", () =>
      cb.send("setServerGroup", { sessionId: sess.id, groupId: Number(inp.dataset.sgid), clientDbId: client.databaseId, member: inp.checked }),
    ),
  );
}

function renderChannelGroupModal(
  el: HTMLElement,
  modal: Extract<ModalSpec, { kind: "channelGroup" }>,
  sess: SessionViewState | undefined,
  cb: DialogCallbacks,
): void {
  const client = sess?.snapshot?.clients.find((c) => c.id === modal.clientId);
  if (!sess || !client) return cb.closeModal();
  const groups = sess.channelGroups;
  el.innerHTML = `
    ${headerHtml(`Channel Group — ${client.name}`)}
    <div class="modal-body">
      ${
        groups === null
          ? `<div class="hint-text">Loading channel groups…</div>`
          : `<div class="list-card">
              ${groups
                .map(
                  (g) => `
                <label class="list-item clickable">
                  <span>${esc(g.name)}</span>
                  <input type="radio" name="cg" data-cgid="${g.id}" ${client.channelGroup === g.id ? "checked" : ""} />
                </label>`,
                )
                .join("")}
            </div>`
      }
    </div>
    <div class="modal-footer"><button class="btn primary" data-close>Close</button></div>
  `;
  wireClose(el, cb);
  el.querySelectorAll<HTMLInputElement>("[data-cgid]").forEach((inp) =>
    inp.addEventListener("change", () =>
      cb.send("setChannelGroup", { sessionId: sess.id, groupId: Number(inp.dataset.cgid), channelId: client.channel, clientDbId: client.databaseId }),
    ),
  );
}

function renderOfflineMessagesModal(el: HTMLElement, sess: SessionViewState | undefined, cb: DialogCallbacks): void {
  if (!sess) return cb.closeModal();
  const open = sess.offlineMessage;
  if (open) {
    el.innerHTML = `
      ${headerHtml(open.subject || "(no subject)")}
      <div class="modal-body">
        <div class="hint-text">From <code>${esc(open.clientUid)}</code> · ${esc(open.timestamp)}</div>
        <div style="white-space:pre-wrap;padding:12px;background:var(--card-bg);border-radius:8px;border:1px solid var(--border);-webkit-user-select:text">${esc(open.message)}</div>
      </div>
      <div class="modal-footer">
        <button class="btn danger" id="om-del">Delete</button>
        <button class="btn primary" id="om-back">Back</button>
      </div>
    `;
    wireClose(el, cb);
    el.querySelector("#om-back")?.addEventListener("click", () => cb.send("closeOfflineMessage", { sessionId: sess.id }));
    el.querySelector("#om-del")?.addEventListener("click", () => cb.send("deleteOfflineMessage", { sessionId: sess.id, id: open.messageId }));
    return;
  }

  const list = sess.offlineMessages;
  el.innerHTML = `
    ${headerHtml("Offline Messages")}
    <div class="modal-body">
      ${
        list === null
          ? `<div class="hint-text">Loading messages…</div>`
          : list.length === 0
            ? `<div class="hint-text">No offline messages.</div>`
            : `<div class="list-card">
                ${list
                  .map(
                    (m) => `
                  <div class="list-item clickable" data-om-open="${m.messageId}">
                    <div style="min-width:0;flex:1">
                      <div style="font-weight:${m.isRead ? 400 : 600}">${m.isRead ? "" : "● "}${esc(m.subject || "(no subject)")}</div>
                      <div class="hint-text">${esc(m.timestamp)} · ${esc(m.clientUid)}</div>
                    </div>
                    <button class="btn small danger" data-om-del="${m.messageId}">Delete</button>
                  </div>`,
                  )
                  .join("")}
              </div>`
      }
    </div>
    <div class="modal-footer">
      <button class="btn" id="om-refresh">Refresh</button>
      <button class="btn primary" data-close>Close</button>
    </div>
  `;
  wireClose(el, cb);
  el.querySelector("#om-refresh")?.addEventListener("click", () => cb.send("requestOfflineMessages", { sessionId: sess.id }));
  el.querySelectorAll<HTMLElement>("[data-om-open]").forEach((row) =>
    row.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest("[data-om-del]")) return;
      cb.send("readOfflineMessage", { sessionId: sess.id, id: Number(row.dataset.omOpen) });
    }),
  );
  el.querySelectorAll<HTMLElement>("[data-om-del]").forEach((btn) =>
    btn.addEventListener("click", () => cb.send("deleteOfflineMessage", { sessionId: sess.id, id: Number(btn.dataset.omDel) })),
  );
}

function renderSendOfflineMessageModal(
  el: HTMLElement,
  modal: Extract<ModalSpec, { kind: "sendOfflineMessage" }>,
  cb: DialogCallbacks,
): void {
  el.innerHTML = `
    ${headerHtml(`Offline Message to ${modal.name}`)}
    <form class="modal-body" id="som-form">
      <div class="form-row"><label class="form-label">Subject</label><input class="input" name="subject" required /></div>
      <div class="form-row"><label class="form-label">Message</label><textarea class="textarea" name="text" required></textarea></div>
    </form>
    <div class="modal-footer">
      <button type="button" class="btn" data-close>Cancel</button>
      <button type="submit" form="som-form" class="btn primary">Send</button>
    </div>
  `;
  wireClose(el, cb);
  el.querySelector<HTMLFormElement>("#som-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget as HTMLFormElement);
    cb.send("sendOfflineMessage", { sessionId: modal.sessionId, uid: modal.uid, subject: String(fd.get("subject") ?? ""), text: String(fd.get("text") ?? "") });
    cb.closeModal();
  });
}

function renderEditServerModal(el: HTMLElement, sess: SessionViewState | undefined, cb: DialogCallbacks): void {
  if (!sess?.server) return cb.closeModal();
  const s = sess.server;
  el.innerHTML = `
    ${headerHtml("Edit Virtual Server")}
    <form class="modal-body" id="es-form">
      <div class="form-row"><label class="form-label">Server Name</label><input class="input" name="name" value="${esc(s.serverName)}" /></div>
      <div class="form-row"><label class="form-label">Welcome Message</label><textarea class="textarea" name="welcome">${esc(s.welcomeMessage)}</textarea></div>
      <div class="form-row-2">
        <div class="form-row"><label class="form-label">New Password</label><input class="input" type="password" name="password" placeholder="Leave blank to keep" /></div>
        <div class="form-row"><label class="form-label">Max Clients</label><input class="input" type="number" name="max" value="${s.serverMaxClients || ""}" /></div>
      </div>
    </form>
    <div class="modal-footer">
      <button type="button" class="btn" data-close>Cancel</button>
      <button type="submit" form="es-form" class="btn primary">Apply</button>
    </div>
  `;
  wireClose(el, cb);
  el.querySelector<HTMLFormElement>("#es-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget as HTMLFormElement);
    const changes: Record<string, unknown> = {};
    const name = String(fd.get("name") ?? "");
    const welcome = String(fd.get("welcome") ?? "");
    const password = String(fd.get("password") ?? "");
    const max = Number(fd.get("max"));
    if (name !== s.serverName) changes.name = name;
    if (welcome !== s.welcomeMessage) changes.welcomeMessage = welcome;
    if (password) changes.password = password;
    if (Number.isInteger(max) && max > 0 && max !== s.serverMaxClients) changes.maxClients = max;
    if (Object.keys(changes).length > 0) cb.send("editServer", { sessionId: sess.id, changes });
    cb.closeModal();
  });
}

function renderQueryLoginModal(
  el: HTMLElement,
  modal: Extract<ModalSpec, { kind: "queryLogin" }>,
  cb: DialogCallbacks,
): void {
  el.innerHTML = `
    ${headerHtml("ServerQuery Login")}
    <form class="modal-body" id="ql-form">
      <div class="form-row"><label class="form-label">Username</label><input class="input" name="user" required autocomplete="off" /></div>
      <div class="form-row"><label class="form-label">Password</label><input class="input" type="password" name="password" required /></div>
    </form>
    <div class="modal-footer">
      <button type="button" class="btn" data-close>Cancel</button>
      <button type="submit" form="ql-form" class="btn primary">Log In</button>
    </div>
  `;
  wireClose(el, cb);
  el.querySelector<HTMLFormElement>("#ql-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget as HTMLFormElement);
    cb.send("serverQueryLogin", { sessionId: modal.sessionId, user: String(fd.get("user") ?? ""), password: String(fd.get("password") ?? "") });
    cb.closeModal();
  });
}

function renderFilesModal(
  el: HTMLElement,
  modal: Extract<ModalSpec, { kind: "files" }>,
  sess: SessionViewState | undefined,
  cb: DialogCallbacks,
): void {
  if (!sess) return cb.closeModal();
  const chName = sess.snapshot?.channels.find((c) => c.id === modal.channelId)?.name ?? "Channel";
  const loaded = sess.files?.cid === modal.channelId;
  const path = loaded ? sess.files!.path : "/";
  const entries: FileEntry[] = loaded
    ? [...sess.files!.entries].sort((a, b) => Number(a.isFile) - Number(b.isFile) || a.name.localeCompare(b.name))
    : [];
  const transfers = sess.transfers.filter((t) => t.cid === modal.channelId).slice(-4);

  el.innerHTML = `
    ${headerHtml(`File Browser — ${chName}`)}
    <div class="modal-body">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
        <div style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:var(--accent)">${esc(path)}</div>
        <div style="display:flex;gap:6px">
          ${path !== "/" ? `<button class="btn small" id="f-up">↑ Up</button>` : ""}
          <button class="btn small primary" id="f-upload">Upload…</button>
          <button class="btn small" id="f-mkdir">New Folder</button>
          <button class="btn small" id="f-refresh">Refresh</button>
        </div>
      </div>

      ${
        sess.filesError
          ? `<div style="padding:12px;border-radius:7px;background:var(--red-soft);color:var(--red);font-size:12.5px">${esc(sess.filesError)}</div>`
          : !loaded
            ? `<div class="hint-text">Loading directory…</div>`
            : entries.length === 0
              ? `<div class="hint-text">This folder is empty.</div>`
              : `
          <table class="data-table">
            <thead><tr><th>Name</th><th>Size</th><th>Modified</th><th>Actions</th></tr></thead>
            <tbody>
              ${entries
                .map(
                  (e, i) => `
                <tr>
                  <td>
                    <span class="${e.isFile ? "" : "chat-link"}" data-open-idx="${i}" style="font-weight:${e.isFile ? 400 : 600}">
                      ${esc(e.name)}
                    </span>
                  </td>
                  <td style="font-variant-numeric:tabular-nums">${e.isFile ? esc(formatBytes(e.size)) : "Folder"}</td>
                  <td style="color:var(--text-muted)">${esc(e.timestamp)}</td>
                  <td>
                    <div style="display:flex;gap:4px">
                      ${e.isFile ? `<button class="btn small" data-dl-idx="${i}">Download</button>` : `<button class="btn small" data-open-idx="${i}">Open</button>`}
                      <button class="btn small" data-ren-idx="${i}">Rename</button>
                      <button class="btn small danger" data-del-idx="${i}">Delete</button>
                    </div>
                  </td>
                </tr>`,
                )
                .join("")}
            </tbody>
          </table>`
      }

      ${
        transfers.length > 0
          ? `<div class="settings-group" style="padding:10px 12px;display:flex;flex-direction:column;gap:6px">
              <div style="display:flex;justify-content:space-between;align-items:center">
                <span class="settings-group-title" style="margin:0">Transfers</span>
                <button class="btn small" id="f-clear-tx">Clear Done</button>
              </div>
              ${transfers
                .map((t) => {
                  const pct = t.size > 0 ? Math.min(100, Math.round((t.done / t.size) * 100)) : t.state === "done" ? 100 : 0;
                  return `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12px">
                    <span>${t.kind === "download" ? "↓" : "↑"} ${esc(t.path)} (${esc(formatBytes(t.size))})</span>
                    <span style="display:flex;align-items:center;gap:6px">
                      <strong style="color:${t.state === "error" ? "var(--red)" : t.state === "done" ? "var(--green)" : "var(--accent)"}">${t.state === "error" ? esc(t.message || "Error") : t.state === "done" ? "Done" : `${pct}%`}</strong>
                      ${t.kind === "download" && t.state === "done" ? `<button class="btn small" data-reveal="${esc(t.localPath)}">Finder</button>` : ""}
                    </span>
                  </div>`;
                })
                .join("")}
            </div>`
          : ""
      }
    </div>
    <div class="modal-footer"><button class="btn primary" data-close>Close</button></div>
  `;

  wireClose(el, cb);
  const refreshSoon = () => setTimeout(() => cb.send("listFiles", { sessionId: sess.id, channelId: modal.channelId, path }), 400);

  el.querySelector("#f-up")?.addEventListener("click", () => cb.send("listFiles", { sessionId: sess.id, channelId: modal.channelId, path: parentDir(path) }));
  el.querySelector("#f-refresh")?.addEventListener("click", () => cb.send("listFiles", { sessionId: sess.id, channelId: modal.channelId, path }));
  el.querySelector("#f-clear-tx")?.addEventListener("click", () => cb.send("clearFinishedTransfers", { sessionId: sess.id }));
  el.querySelector("#f-upload")?.addEventListener("click", () => {
    const localPath = window.tsNative?.pickFile(`Upload to ${path}`, false, "") ?? "";
    if (localPath) cb.send("uploadFile", { sessionId: sess.id, channelId: modal.channelId, remoteDir: path, localPath });
  });
  el.querySelector("#f-mkdir")?.addEventListener("click", () => {
    cb.openModal({
      kind: "prompt",
      title: `New Folder in ${path}`,
      label: "Folder Name",
      submitLabel: "Create",
      onSubmit: (name) => {
        if (name.trim()) {
          cb.send("makeDirectory", { sessionId: sess.id, channelId: modal.channelId, path: joinRemote(path, name.trim()) });
          refreshSoon();
        }
        cb.openModal({ kind: "files", sessionId: sess.id, channelId: modal.channelId });
      },
    });
  });

  el.querySelectorAll<HTMLElement>("[data-open-idx]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const e = entries[Number(btn.dataset.openIdx)];
      if (e && !e.isFile) cb.send("listFiles", { sessionId: sess.id, channelId: modal.channelId, path: joinRemote(path, e.name) });
    }),
  );
  el.querySelectorAll<HTMLElement>("[data-dl-idx]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const e = entries[Number(btn.dataset.dlIdx)];
      if (e) cb.send("downloadFile", { sessionId: sess.id, channelId: modal.channelId, entry: { ...e, path } });
    }),
  );
  el.querySelectorAll<HTMLElement>("[data-ren-idx]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const e = entries[Number(btn.dataset.renIdx)];
      if (!e) return;
      cb.openModal({
        kind: "prompt",
        title: `Rename ${e.name}`,
        label: "New Name",
        initial: e.name,
        submitLabel: "Rename",
        onSubmit: (name) => {
          if (name.trim() && name.trim() !== e.name) {
            cb.send("renameFile", { sessionId: sess.id, channelId: modal.channelId, from: joinRemote(path, e.name), to: joinRemote(path, name.trim()) });
            refreshSoon();
          }
          cb.openModal({ kind: "files", sessionId: sess.id, channelId: modal.channelId });
        },
      });
    }),
  );
  el.querySelectorAll<HTMLElement>("[data-del-idx]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const e = entries[Number(btn.dataset.delIdx)];
      if (!e) return;
      cb.openModal({
        kind: "confirm",
        title: "Delete",
        message: `Delete ${e.isFile ? "file" : "folder"} ${joinRemote(path, e.name)}?`,
        confirmLabel: "Delete",
        danger: true,
        onConfirm: () => {
          cb.send("deleteFile", { sessionId: sess.id, channelId: modal.channelId, path: joinRemote(path, e.name) });
          refreshSoon();
          cb.openModal({ kind: "files", sessionId: sess.id, channelId: modal.channelId });
        },
      });
    }),
  );
  el.querySelectorAll<HTMLElement>("[data-reveal]").forEach((btn) =>
    btn.addEventListener("click", () => window.tsNative?.revealPath(btn.dataset.reveal!)),
  );
}

function renderMovePickerModal(
  el: HTMLElement,
  modal: Extract<ModalSpec, { kind: "movePicker" }>,
  sess: SessionViewState | undefined,
  cb: DialogCallbacks,
): void {
  const targetIds = modal.clientIds ?? (modal.clientId !== undefined ? [modal.clientId] : []);
  const clients = targetIds
    .map((id) => sess?.snapshot?.clients.find((c) => c.id === id))
    .filter((c): c is ClientInfo => Boolean(c));
  if (!sess || clients.length === 0) return cb.closeModal();
  const titleLabel = clients.length === 1 ? clients[0]!.name : `${clients.length} Clients`;
  const channels: { channel: ChannelInfo; depth: number }[] = sess.tree
    .filter((r): r is Extract<typeof r, { kind: "channel" }> => r.kind === "channel" && !r.spacer)
    .map((r) => ({ channel: r.channel, depth: r.depth }));

  el.innerHTML = `
    ${headerHtml(`Move ${titleLabel} to Channel`)}
    <div class="modal-body">
      <input class="input" id="mp-filter" placeholder="Filter channels..." />
      <div class="list-card" id="mp-list"></div>
    </div>
    <div class="modal-footer"><button class="btn" data-close>Cancel</button></div>
  `;
  wireClose(el, cb);

  const listEl = el.querySelector<HTMLElement>("#mp-list")!;
  const filterEl = el.querySelector<HTMLInputElement>("#mp-filter")!;
  const draw = () => {
    const q = filterEl.value.trim().toLowerCase();
    const filtered = q ? channels.filter((c) => c.channel.name.toLowerCase().includes(q)) : channels;
    listEl.innerHTML = filtered
      .map(
        ({ channel, depth }) => `
      <div class="list-item clickable" data-cid="${channel.id}" style="padding-left:${12 + (depth - 1) * 16}px">
        <span>${esc(channel.name)}</span>
        ${clients.length === 1 && channel.id === clients[0]!.channel ? `<span class="hint-text">Current</span>` : `<button class="btn small">Move</button>`}
      </div>`,
      )
      .join("");
    listEl.querySelectorAll<HTMLElement>("[data-cid]").forEach((row) =>
      row.addEventListener("click", () => {
        const cid = Number(row.dataset.cid);
        const ch = channels.find((x) => x.channel.id === cid)?.channel;
        if (!ch) return;
        const toMove = clients.filter((c) => c.channel !== ch.id).map((c) => c.id);
        if (toMove.length === 0) return cb.closeModal();
        if (ch.hasPassword) {
          cb.openModal({ kind: "channelPassword", sessionId: sess.id, channelId: ch.id, name: ch.name, moveClientIds: toMove });
        } else {
          for (const id of toMove) {
            cb.send("moveClient", { sessionId: sess.id, clientId: id, channelId: ch.id });
          }
          cb.closeModal();
        }
      }),
    );
  };
  filterEl.addEventListener("input", draw);
  draw();
  filterEl.focus();
}

function renderPromptModal(el: HTMLElement, modal: Extract<ModalSpec, { kind: "prompt" }>, cb: DialogCallbacks): void {
  el.innerHTML = `
    ${headerHtml(modal.title)}
    <form class="modal-body" id="prompt-form">
      <div class="form-row">
        <label class="form-label">${esc(modal.label)}</label>
        <input class="input" type="${modal.mask ? "password" : "text"}" name="val" placeholder="${esc(modal.placeholder ?? "")}" value="${esc(modal.initial ?? "")}" />
      </div>
    </form>
    <div class="modal-footer">
      <button type="button" class="btn" data-close>Cancel</button>
      <button type="submit" form="prompt-form" class="btn primary">${esc(modal.submitLabel)}</button>
    </div>
  `;
  wireClose(el, cb);
  el.querySelector<HTMLFormElement>("#prompt-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const val = String(new FormData(e.currentTarget as HTMLFormElement).get("val") ?? "");
    cb.closeModal();
    modal.onSubmit(val);
  });
  const inp = el.querySelector<HTMLInputElement>('input[name="val"]');
  inp?.focus();
  inp?.select();
}

function renderConfirmModal(el: HTMLElement, modal: Extract<ModalSpec, { kind: "confirm" }>, cb: DialogCallbacks): void {
  el.innerHTML = `
    ${headerHtml(modal.title)}
    <div class="modal-body"><p style="margin:0;color:var(--text-secondary)">${esc(modal.message)}</p></div>
    <div class="modal-footer">
      <button type="button" class="btn" data-close>Cancel</button>
      <button type="button" class="btn ${modal.danger ? "danger" : "primary"}" id="confirm-ok">${esc(modal.confirmLabel)}</button>
    </div>
  `;
  wireClose(el, cb);
  el.querySelector("#confirm-ok")?.addEventListener("click", () => {
    cb.closeModal();
    modal.onConfirm();
  });
}
