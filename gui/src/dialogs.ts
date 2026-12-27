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

export type ModalSpec =
  | { kind: "connect"; editBookmark?: number }
  | { kind: "identities" }
  | { kind: "settings"; tab?: "voice" | "notifications" | "general" }
  | { kind: "help" }
  | { kind: "away" }
  | { kind: "channelPassword"; sessionId: string; channelId: number; name: string; moveClientId?: number }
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
  | { kind: "movePicker"; sessionId: string; clientId: number }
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

export function rmsToMeterPct(rms: number): number {
  const db = rmsToDb(rms);
  return Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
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

/** Updates only the live Voice Calibration meter elements inside Settings without re-rendering the modal. */
export function updateSettingsVoiceMeter(container: HTMLElement, voice: VoiceTelemetry): void {
  const fill = container.querySelector<HTMLElement>("#cal-fill");
  if (!fill) return;
  const fillRaw = container.querySelector<HTMLElement>("#cal-fill-raw");
  const noiseFloor = container.querySelector<HTMLElement>("#cal-noise-floor");
  const thresh = container.querySelector<HTMLElement>("#cal-threshold");
  const inDb = container.querySelector<HTMLElement>("#cal-in-db");
  const outDb = container.querySelector<HTMLElement>("#cal-out-db");
  const agcVal = container.querySelector<HTMLElement>("#cal-agc-val");
  const gateVal = container.querySelector<HTMLElement>("#cal-gate-val");

  fill.style.width = `${rmsToMeterPct(voice.level).toFixed(1)}%`;
  if (fillRaw) fillRaw.style.width = `${rmsToMeterPct(voice.rawLevel).toFixed(1)}%`;
  if (noiseFloor) noiseFloor.style.width = `${rmsToMeterPct(voice.noiseFloor).toFixed(1)}%`;
  if (thresh) thresh.style.left = `${rmsToMeterPct(voice.effectiveThreshold).toFixed(1)}%`;
  if (inDb) inDb.textContent = `${rmsToDb(voice.rawLevel).toFixed(1)} dB`;
  if (outDb) outDb.textContent = `${rmsToDb(voice.level).toFixed(1)} dB`;
  if (agcVal) {
    const gainDb = voice.gain > 0 ? 20 * Math.log10(voice.gain) : -60;
    agcVal.textContent = `${voice.gain.toFixed(2)}× (${gainDb >= 0 ? "+" : ""}${gainDb.toFixed(1)} dB)`;
  }
  if (gateVal) {
    gateVal.textContent = voice.gateOpen ? "OPEN" : "CLOSED";
    gateVal.style.color = voice.gateOpen ? "var(--green)" : "var(--text-muted)";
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
    case "identities":
      renderIdentitiesModal(modalEl, state, cb);
      return;
    case "settings":
      modalEl.classList.add("wide");
      renderSettingsModal(modalEl, modal.tab ?? "voice", state, cb);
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
      renderFilesModal(modalEl, modal, state, sess, cb);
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
      <button class="icon-btn" data-close title="Close (Esc)">×</button>
    </div>
  `;
}

function wireClose(el: HTMLElement, cb: DialogCallbacks): void {
  el.querySelectorAll("[data-close]").forEach((btn) => btn.addEventListener("click", () => cb.closeModal()));
}

function renderConnectModal(
  el: HTMLElement,
  modal: Extract<ModalSpec, { kind: "connect" }>,
  state: AppViewState,
  cb: DialogCallbacks,
): void {
  const editing: Bookmark | undefined = modal.editBookmark !== undefined ? state.bookmarks[modal.editBookmark] : undefined;
  const identities = state.identities.length > 0 ? state.identities : [{ name: "default", exists: false, preview: "", size: 0, modifiedAt: 0 }];
  const selectedId = editing?.identity || state.config.defaultIdentity || "default";

  const bookmarkHtml =
    !editing && state.bookmarks.length > 0
      ? `
      <div class="form-row">
        <div class="form-label"><span>Saved Bookmarks</span><span>${state.bookmarks.length}</span></div>
        <div class="list-card">
          ${state.bookmarks
            .map(
              (b, i) => `
            <div class="list-item">
              <div class="bookmark-meta">
                <div class="bookmark-name">${esc(b.name)}${b.autoConnect ? ' <span class="flag-pill">Auto</span>' : ""}</div>
                <div class="bookmark-addr">${esc(b.address)}${b.nickname ? ` · ${esc(b.nickname)}` : ""}${b.identity ? ` · id: ${esc(b.identity)}` : ""}</div>
              </div>
              <div style="display:flex;gap:6px">
                <button type="button" class="btn small primary" data-bm-connect="${i}">Connect</button>
                <button type="button" class="btn small" data-bm-edit="${i}">Edit</button>
                <button type="button" class="btn small danger" data-bm-del="${i}">Delete</button>
              </div>
            </div>`,
            )
            .join("")}
        </div>
      </div>`
      : "";

  el.innerHTML = `
    ${headerHtml(editing ? `Edit Bookmark — ${editing.name}` : "Connect to Server")}
    <form class="modal-body" id="connect-form">
      ${bookmarkHtml}
      <div class="form-grid">
        <div class="form-row">
          <label class="form-label">Server Address or ts3server:// Link</label>
          <input class="input" name="address" required placeholder="voice.example.com[:9987] or ts3server://..." value="${esc(editing?.address ?? "")}" />
        </div>
        <div class="form-row-2">
          <div class="form-row">
            <label class="form-label">Nickname</label>
            <input class="input" name="nickname" placeholder="Nickname" value="${esc(editing?.nickname ?? state.config.nickname)}" />
          </div>
          <div class="form-row">
            <label class="form-label">
              <span>Identity Profile</span>
              <a href="#" id="link-manage-id" style="color:var(--accent);text-decoration:none;font-size:11px">Manage…</a>
            </label>
            <select class="select" name="identityName">
              ${identities.map((id) => `<option value="${esc(id.name)}" ${id.name === selectedId ? "selected" : ""}>${esc(id.name)}${id.exists ? "" : " (new)"}</option>`).join("")}
            </select>
          </div>
        </div>
        <div class="form-row-2">
          <div class="form-row">
            <label class="form-label">Server Password (optional)</label>
            <input class="input" type="password" name="serverPassword" placeholder="Leave blank if none" value="${esc(editing?.serverPassword ?? "")}" />
          </div>
          <div class="form-row">
            <label class="form-label">Channel Password (optional)</label>
            <input class="input" type="password" name="channelPassword" placeholder="Default channel password" />
          </div>
        </div>
        <div class="form-row-2">
          <div class="form-row">
            <label class="form-label">Default Channel (optional)</label>
            <input class="input" name="defaultChannel" placeholder="e.g. Lobby/Squad A" value="${esc(editing?.defaultChannel ?? "")}" />
          </div>
          <div class="form-row">
            <label class="form-label">Privilege Key / Token (optional)</label>
            <input class="input" name="privilegeKey" placeholder="Admin/member privilege token" value="${esc(editing?.privilegeKey ?? "")}" />
          </div>
        </div>
        <div class="form-row-2">
          <div class="form-row">
            <label class="form-label">Server Type</label>
            <select class="select" name="serverType">
              ${(["auto", "teamspeak", "teaspeak"] as ServerType[])
                .map((t) => `<option value="${t}" ${(editing?.serverType ?? "auto") === t ? "selected" : ""}>${t === "auto" ? "Auto-detect" : t === "teamspeak" ? "TeamSpeak 3 / 6" : "TeaSpeak"}</option>`)
                .join("")}
            </select>
          </div>
          <div class="form-row">
            <label class="form-label">Bookmark Label</label>
            <input class="input" name="bookmarkName" placeholder="Optional bookmark title" value="${esc(editing?.name ?? "")}" />
          </div>
        </div>
        <div style="display:flex;gap:16px;flex-wrap:wrap">
          <label class="check-row"><input type="checkbox" name="saveBookmark" ${editing ? "checked" : ""} /> Save as bookmark</label>
          <label class="check-row"><input type="checkbox" name="savePassword" ${editing?.serverPassword ? "checked" : ""} /> Store password in bookmark</label>
          <label class="check-row"><input type="checkbox" name="autoConnect" ${editing?.autoConnect ? "checked" : ""} /> Auto-connect on launch</label>
        </div>
      </div>
    </form>
    <div class="modal-footer">
      <button type="button" class="btn" data-close>Cancel</button>
      <button type="submit" form="connect-form" class="btn primary">${editing ? "Save Bookmark" : "Connect"}</button>
    </div>
  `;

  wireClose(el, cb);

  el.querySelector("#link-manage-id")?.addEventListener("click", (e) => {
    e.preventDefault();
    cb.openModal({ kind: "identities" });
  });

  el.querySelectorAll<HTMLElement>("[data-bm-connect]").forEach((btn) =>
    btn.addEventListener("click", () => {
      cb.closeModal();
      cb.send("connectBookmark", { index: Number(btn.dataset.bmConnect) });
    }),
  );
  el.querySelectorAll<HTMLElement>("[data-bm-edit]").forEach((btn) =>
    btn.addEventListener("click", () => cb.openModal({ kind: "connect", editBookmark: Number(btn.dataset.bmEdit) })),
  );
  el.querySelectorAll<HTMLElement>("[data-bm-del]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.bmDel);
      const b = state.bookmarks[idx];
      if (!b) return;
      cb.openModal({
        kind: "confirm",
        title: "Delete Bookmark",
        message: `Delete the bookmark "${b.name}" (${b.address})?`,
        confirmLabel: "Delete",
        danger: true,
        onConfirm: () => {
          cb.send("deleteBookmark", { index: idx });
          cb.openModal({ kind: "connect" });
        },
      });
    }),
  );

  const form = el.querySelector<HTMLFormElement>("#connect-form")!;
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const address = String(fd.get("address") ?? "").trim();
    if (!address) return;
    cb.send("connect", {
      address,
      nickname: String(fd.get("nickname") ?? "").trim(),
      identityName: String(fd.get("identityName") ?? "default"),
      serverPassword: String(fd.get("serverPassword") ?? ""),
      channelPassword: String(fd.get("channelPassword") ?? ""),
      defaultChannel: String(fd.get("defaultChannel") ?? "").trim(),
      privilegeKey: String(fd.get("privilegeKey") ?? "").trim(),
      serverType: String(fd.get("serverType") ?? "auto"),
      bookmarkName: String(fd.get("bookmarkName") ?? "").trim(),
      saveBookmark: editing ? true : fd.get("saveBookmark") === "on",
      savePassword: fd.get("savePassword") === "on",
      autoConnect: fd.get("autoConnect") === "on",
      editBookmark: modal.editBookmark,
      saveOnly: editing !== undefined,
    });
    cb.closeModal();
  });

  el.querySelector<HTMLInputElement>('input[name="address"]')?.focus();
}

function renderIdentitiesModal(el: HTMLElement, state: AppViewState, cb: DialogCallbacks): void {
  const defaultId = state.config.defaultIdentity || "default";
  el.innerHTML = `
    ${headerHtml("Identities & Login Profiles")}
    <div class="modal-body">
      <div class="hint-text">
        TeamSpeak identifies your account by a cryptographic identity key stored locally in <code>~/.config/tuimspeak/identities/</code>.
        Each profile keeps your server permissions, groups, and unique UID consistent across sessions.
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn small primary" id="id-new">+ New Profile</button>
        <button class="btn small" id="id-import">Import .ini…</button>
        <button class="btn small" id="id-refresh">Refresh</button>
      </div>
      <div class="list-card">
        ${state.identities
          .map(
            (id) => `
          <div class="list-item">
            <div class="bookmark-meta">
              <div class="bookmark-name">
                ${esc(id.name)}
                ${id.name === defaultId ? ' <span class="flag-pill" style="color:var(--accent);border-color:var(--accent-soft);background:var(--accent-soft)">Default</span>' : ""}
                ${id.exists ? ' <span class="flag-pill" style="color:var(--green)">Key Stored</span>' : ' <span class="flag-pill">Pending First Connect</span>'}
              </div>
              <div class="bookmark-addr">${esc(id.preview || "Generated automatically on first server login")}</div>
            </div>
            <div style="display:flex;gap:6px">
              ${id.name !== defaultId ? `<button class="btn small" data-id-default="${esc(id.name)}">Use</button>` : ""}
              ${id.exists ? `<button class="btn small" data-id-export="${esc(id.name)}">Export</button>` : ""}
              ${id.name !== "default" ? `<button class="btn small" data-id-rename="${esc(id.name)}">Rename</button>` : ""}
              ${id.exists ? `<button class="btn small danger" data-id-del="${esc(id.name)}">Delete</button>` : ""}
            </div>
          </div>`,
          )
          .join("")}
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn primary" data-close>Done</button>
    </div>
  `;

  wireClose(el, cb);

  el.querySelector("#id-refresh")?.addEventListener("click", () => cb.send("refreshIdentities"));
  el.querySelector("#id-new")?.addEventListener("click", () => {
    cb.openModal({
      kind: "prompt",
      title: "New Identity Profile",
      label: "Profile Name",
      placeholder: "e.g. gaming, work, alt",
      submitLabel: "Create & Use",
      onSubmit: (name) => {
        if (name.trim()) cb.send("createIdentity", { name: name.trim() });
        cb.openModal({ kind: "identities" });
      },
    });
  });

  el.querySelector("#id-import")?.addEventListener("click", () => {
    const picked = window.tsNative?.pickFile("Import TeamSpeak Identity (.ini)", false, "ini,txt") ?? "";
    if (!picked) return;
    cb.send("importIdentity", { path: picked });
  });

  el.querySelectorAll<HTMLElement>("[data-id-default]").forEach((btn) =>
    btn.addEventListener("click", () => cb.send("setConfig", { patch: { defaultIdentity: btn.dataset.idDefault } })),
  );

  el.querySelectorAll<HTMLElement>("[data-id-export]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const name = btn.dataset.idExport!;
      const dest = window.tsNative?.saveFile(`Export Identity "${name}"`, `${name}.ini`) ?? "";
      if (dest) cb.send("exportIdentity", { name, path: dest });
    }),
  );

  el.querySelectorAll<HTMLElement>("[data-id-rename]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const oldName = btn.dataset.idRename!;
      cb.openModal({
        kind: "prompt",
        title: `Rename Identity "${oldName}"`,
        label: "New Profile Name",
        initial: oldName,
        submitLabel: "Rename",
        onSubmit: (newName) => {
          if (newName.trim() && newName.trim() !== oldName) cb.send("renameIdentity", { oldName, newName: newName.trim() });
          cb.openModal({ kind: "identities" });
        },
      });
    }),
  );

  el.querySelectorAll<HTMLElement>("[data-id-del]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const name = btn.dataset.idDel!;
      cb.openModal({
        kind: "confirm",
        title: `Delete Identity "${name}"`,
        message: `Permanently delete the stored identity key for "${name}"? Servers will treat a new key as a brand new user.`,
        confirmLabel: "Delete Key",
        danger: true,
        onConfirm: () => {
          cb.send("deleteIdentity", { name });
          cb.openModal({ kind: "identities" });
        },
      });
    }),
  );
}

function renderSettingsModal(
  el: HTMLElement,
  tab: "voice" | "notifications" | "general",
  state: AppViewState,
  cb: DialogCallbacks,
): void {
  const c = state.config;
  const inputs = [{ id: "default", name: "System Default" }, ...(state.audio.inputs ?? [])];
  const outputs = [{ id: "default", name: "System Default" }, ...(state.audio.outputs ?? [])];
  const micAuth = cb.getMicAuth();

  const tabContent =
    tab === "voice"
      ? `
      <div class="calibration-box">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px">
          <div>
            <div style="font-weight:700;font-size:13px">Live Voice Calibration — Auto Volume, Level &amp; Gate</div>
            <div class="hint-text" id="cal-hint">
              ${state.micTesting ? "Local mic test active (not transmitting to server) · Click bar to place gate threshold" : state.audio.state === "ready" ? `CoreAudio (${esc(state.audio.host ?? "macOS")}) · Mic permission: ${esc(micAuth)}` : esc(state.audio.message || state.audio.state)}
            </div>
          </div>
          <div style="display:flex;gap:6px">
            ${micAuth !== "authorized" ? `<button class="btn small danger" id="btn-req-mic">Grant Mic Access</button>` : ""}
            <button class="btn small ${state.micTesting ? "primary" : ""}" id="btn-mic-test">
              ${state.micTesting ? "Stop Test" : "Test Mic"}
            </button>
          </div>
        </div>

        <div class="meter-track large" id="cal-meter-track" style="cursor:ew-resize" title="Click to set Noise Gate threshold">
          <div class="meter-noise-floor" id="cal-noise-floor"></div>
          <div class="meter-fill-raw" id="cal-fill-raw"></div>
          <div class="meter-fill" id="cal-fill"></div>
          <div class="meter-threshold" id="cal-threshold"></div>
        </div>

        <div class="calibration-stats">
          <div class="cal-stat"><div class="k">Raw Input</div><div class="v" id="cal-in-db">-60.0 dB</div></div>
          <div class="cal-stat"><div class="k">Processed Out</div><div class="v" id="cal-out-db">-60.0 dB</div></div>
          <div class="cal-stat"><div class="k">Auto Volume</div><div class="v" id="cal-agc-val">1.00×</div></div>
          <div class="cal-stat"><div class="k">Noise Gate</div><div class="v" id="cal-gate-val">CLOSED</div></div>
        </div>
      </div>

      <div class="form-row-2">
        <div class="form-row">
          <label class="form-label">Microphone Input</label>
          <select class="select" id="set-input-dev">
            ${inputs.map((d) => `<option value="${esc(d.id)}" ${d.id === c.inputDevice ? "selected" : ""}>${esc(d.name)}</option>`).join("")}
          </select>
        </div>
        <div class="form-row">
          <label class="form-label">
            <span>Speakers Output</span>
            <a href="#" id="link-refresh-dev" style="color:var(--accent);text-decoration:none;font-size:11px">Refresh</a>
          </label>
          <select class="select" id="set-output-dev">
            ${outputs.map((d) => `<option value="${esc(d.id)}" ${d.id === c.outputDevice ? "selected" : ""}>${esc(d.name)}</option>`).join("")}
          </select>
        </div>
      </div>

      <div class="form-row-2">
        <div class="form-row">
          <label class="form-label">Talk Mode</label>
          <div class="segmented" id="set-talk-mode">
            ${(["vad", "toggle", "ptt"] as TalkMode[])
              .map(
                (m) =>
                  `<button type="button" data-val="${m}" class="${c.talkMode === m ? "active" : ""}">${m === "vad" ? "Voice Activation" : m === "toggle" ? "Toggle" : "Push to Talk"}</button>`,
              )
              .join("")}
          </div>
        </div>
        <div class="form-row-2">
          <div class="form-row">
            <label class="form-label">PTT Hold Key</label>
            <select class="select" id="set-ptt-key">
              ${HOLD_KEYS.map((k) => `<option value="${k}" ${c.pttKey === k ? "selected" : ""}>${k.toUpperCase()}</option>`).join("")}
            </select>
          </div>
          <div class="form-row">
            <label class="form-label">Whisper Hold Key</label>
            <select class="select" id="set-whisper-key">
              ${HOLD_KEYS.map((k) => `<option value="${k}" ${c.whisperKey === k ? "selected" : ""}>${k.toUpperCase()}</option>`).join("")}
            </select>
          </div>
        </div>
      </div>

      <div class="welcome-section">
        <div class="section-title">
          <span>Auto Volume (Automatic Gain Control)</span>
          <label class="check-row"><input type="checkbox" id="set-auto-volume" ${c.autoVolume ? "checked" : ""} /> Enabled</label>
        </div>
        ${
          c.autoVolume
            ? `
          <div class="form-row-2">
            <div class="form-row">
              <label class="form-label"><span>Target Output Level</span></label>
              <div class="slider-row">
                <input type="range" id="set-agc-target" min="0.05" max="0.45" step="0.01" value="${c.autoVolumeTarget}" />
                <span class="slider-val" id="val-agc-target">${rmsToDb(c.autoVolumeTarget).toFixed(0)} dBFS</span>
              </div>
            </div>
            <div class="form-row">
              <label class="form-label"><span>Max Auto Gain Boost</span></label>
              <div class="slider-row">
                <input type="range" id="set-agc-max" min="1.0" max="8.0" step="0.25" value="${c.autoVolumeMaxGain}" />
                <span class="slider-val" id="val-agc-max">${c.autoVolumeMaxGain.toFixed(1)}×</span>
              </div>
            </div>
          </div>`
            : `
          <div class="form-row">
            <label class="form-label"><span>Manual Input Gain</span></label>
            <div class="slider-row">
              <input type="range" id="set-input-gain" min="0.2" max="4.0" step="0.05" value="${c.inputGain}" />
              <span class="slider-val" id="val-input-gain">${c.inputGain.toFixed(2)}×</span>
            </div>
          </div>`
        }
      </div>

      <div class="welcome-section">
        <div class="section-title">
          <span>Noise Gate &amp; Voice Activation Level</span>
          <label class="check-row"><input type="checkbox" id="set-auto-gate" ${c.autoGate ? "checked" : ""} /> Auto Gate (Adaptive Noise Floor)</label>
        </div>
        <div class="form-row-2">
          <div class="form-row">
            <label class="form-label"><span>${c.autoGate ? "Minimum Gate Floor" : "Gate Threshold"}</span></label>
            <div class="slider-row">
              <input type="range" id="set-vad-threshold" min="0.002" max="0.25" step="0.002" value="${Math.min(0.25, c.vadThreshold)}" />
              <span class="slider-val" id="val-vad-threshold">${rmsToDb(c.vadThreshold).toFixed(0)} dB</span>
            </div>
          </div>
          <div class="form-row">
            <label class="form-label"><span>Gate Hold / Hangover</span></label>
            <div class="slider-row">
              <input type="range" id="set-vad-hangover" min="0" max="1500" step="25" value="${c.vadHangoverMs}" />
              <span class="slider-val" id="val-vad-hangover">${c.vadHangoverMs} ms</span>
            </div>
          </div>
        </div>
        ${
          c.autoGate
            ? `
          <div class="form-row">
            <label class="form-label"><span>Auto Gate Sensitivity Margin (above room noise)</span></label>
            <div class="slider-row">
              <input type="range" id="set-autogate-margin" min="1.3" max="6.0" step="0.1" value="${c.autoGateMargin}" />
              <span class="slider-val" id="val-autogate-margin">${c.autoGateMargin.toFixed(1)}×</span>
            </div>
          </div>`
            : ""
        }
        <label class="check-row"><input type="checkbox" id="set-noise-gate" ${c.noiseGate ? "checked" : ""} /> Also apply Noise Gate while using Push-to-Talk or Toggle mode</label>
      </div>
    `
      : tab === "notifications"
        ? `
      <div class="form-grid">
        <div class="form-row">
          <label class="check-row"><input type="checkbox" id="set-sounds" ${c.sounds ? "checked" : ""} /> Play notification sound effects</label>
          <div style="margin-top:4px"><button type="button" class="btn small" id="btn-test-sound">Test Sound</button></div>
        </div>
        <div class="form-row">
          <label class="form-label"><span>Notification Sound Volume</span></label>
          <div class="slider-row">
            <input type="range" id="set-sound-vol" min="0" max="1" step="0.05" value="${c.soundVolume}" />
            <span class="slider-val" id="val-sound-vol">${Math.round(c.soundVolume * 100)}%</span>
          </div>
        </div>
        <div class="form-row">
          <label class="form-label">macOS Desktop Notifications (Pokes &amp; Private Messages)</label>
          <div class="segmented" id="set-desktop-notif">
            ${(["off", "unfocused", "always"] as const)
              .map((m) => `<button type="button" data-val="${m}" class="${c.desktopNotifications === m ? "active" : ""}">${m === "off" ? "Off" : m === "unfocused" ? "When Unfocused" : "Always"}</button>`)
              .join("")}
          </div>
        </div>
        <div class="form-row">
          <label class="check-row"><input type="checkbox" id="set-block-whispers" ${c.blockWhispers ? "checked" : ""} /> Block incoming whispers by default (except explicitly allowed users)</label>
        </div>
      </div>
    `
        : `
      <div class="form-grid">
        <div class="form-row">
          <label class="form-label">Appearance Theme</label>
          <div class="segmented" id="set-theme">
            ${(["auto", "dark", "light"] as ThemeMode[])
              .map((m) => `<button type="button" data-val="${m}" class="${c.theme === m ? "active" : ""}">${m === "auto" ? "Follow macOS" : m === "dark" ? "Dark" : "Light"}</button>`)
              .join("")}
          </div>
        </div>
        <div class="form-row-2">
          <div class="form-row">
            <label class="form-label">Default Nickname</label>
            <input class="input" id="set-nickname" value="${esc(c.nickname)}" />
          </div>
          <div class="form-row">
            <label class="form-label">Default Identity Profile</label>
            <select class="select" id="set-default-id">
              ${state.identities.map((id) => `<option value="${esc(id.name)}" ${id.name === c.defaultIdentity ? "selected" : ""}>${esc(id.name)}</option>`).join("")}
            </select>
          </div>
        </div>
        <div class="form-row">
          <label class="form-label">Download Folder</label>
          <div class="input-with-btn">
            <input class="input" id="set-download-dir" value="${esc(c.downloadDir)}" />
            <button type="button" class="btn small" id="btn-pick-dl">Choose…</button>
            <button type="button" class="btn small" id="btn-reveal-dl">Reveal</button>
          </div>
        </div>
        <label class="check-row"><input type="checkbox" id="set-show-query" ${c.showQueryClients ? "checked" : ""} /> Show ServerQuery clients in channel tree</label>
        <label class="check-row"><input type="checkbox" id="set-auto-update" ${c.autoUpdate ? "checked" : ""} /> Check for updates automatically</label>
      </div>
    `;

  el.innerHTML = `
    ${headerHtml("Settings")}
    <div class="settings-tabs">
      <button class="settings-tab ${tab === "voice" ? "active" : ""}" data-tab="voice">Voice, Auto Volume &amp; Gate</button>
      <button class="settings-tab ${tab === "notifications" ? "active" : ""}" data-tab="notifications">Notifications</button>
      <button class="settings-tab ${tab === "general" ? "active" : ""}" data-tab="general">General &amp; Appearance</button>
    </div>
    <div class="modal-body">${tabContent}</div>
    <div class="modal-footer">
      <span class="hint-text" style="margin-right:auto">All changes save automatically</span>
      <button class="btn primary" data-close>Done</button>
    </div>
  `;

  wireClose(el, cb);
  el.querySelectorAll<HTMLElement>(".settings-tab").forEach((b) =>
    b.addEventListener("click", () => cb.openModal({ kind: "settings", tab: b.dataset.tab as "voice" | "notifications" | "general" })),
  );

  if (tab === "voice") {
    updateSettingsVoiceMeter(el, state.voice);

    el.querySelector("#btn-req-mic")?.addEventListener("click", () => window.tsNative?.requestMicPermission());
    el.querySelector("#btn-mic-test")?.addEventListener("click", () => cb.send("setMicTest", { enabled: !state.micTesting }));
    el.querySelector<HTMLElement>("#cal-meter-track")?.addEventListener("mousedown", (e) => {
      const track = e.currentTarget as HTMLElement;
      const applyFromX = (clientX: number) => {
        const rect = track.getBoundingClientRect();
        const pct = Math.max(0.05, Math.min(0.95, (clientX - rect.left) / rect.width));
        const db = pct * 60 - 60;
        const rms = Math.max(0.002, Math.min(0.25, Math.pow(10, db / 20)));
        const slider = el.querySelector<HTMLInputElement>("#set-vad-threshold");
        const lbl = el.querySelector("#val-vad-threshold");
        if (slider) slider.value = String(rms);
        if (lbl) lbl.textContent = `${db.toFixed(0)} dB`;
        cb.send("setConfig", { patch: { vadThreshold: Number(rms.toFixed(4)) } });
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
    el.querySelector("#link-refresh-dev")?.addEventListener("click", (e) => {
      e.preventDefault();
      cb.send("refreshDevices");
    });

    const inSel = el.querySelector<HTMLSelectElement>("#set-input-dev");
    const outSel = el.querySelector<HTMLSelectElement>("#set-output-dev");
    inSel?.addEventListener("change", () => cb.send("setDevices", { input: inSel.value, output: outSel?.value ?? c.outputDevice }));
    outSel?.addEventListener("change", () => cb.send("setDevices", { input: inSel?.value ?? c.inputDevice, output: outSel.value }));

    el.querySelectorAll<HTMLElement>("#set-talk-mode button").forEach((b) =>
      b.addEventListener("click", () => cb.send("setConfig", { patch: { talkMode: b.dataset.val } })),
    );
    el.querySelector<HTMLSelectElement>("#set-ptt-key")?.addEventListener("change", (e) =>
      cb.send("setConfig", { patch: { pttKey: (e.target as HTMLSelectElement).value as HoldKey } }),
    );
    el.querySelector<HTMLSelectElement>("#set-whisper-key")?.addEventListener("change", (e) =>
      cb.send("setConfig", { patch: { whisperKey: (e.target as HTMLSelectElement).value as HoldKey } }),
    );
    el.querySelector<HTMLInputElement>("#set-auto-volume")?.addEventListener("change", (e) =>
      cb.send("setConfig", { patch: { autoVolume: (e.target as HTMLInputElement).checked } }),
    );
    el.querySelector<HTMLInputElement>("#set-agc-target")?.addEventListener("input", (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      const lbl = el.querySelector("#val-agc-target");
      if (lbl) lbl.textContent = `${rmsToDb(v).toFixed(0)} dBFS`;
      cb.send("setConfig", { patch: { autoVolumeTarget: v } });
    });
    el.querySelector<HTMLInputElement>("#set-agc-max")?.addEventListener("input", (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      const lbl = el.querySelector("#val-agc-max");
      if (lbl) lbl.textContent = `${v.toFixed(1)}×`;
      cb.send("setConfig", { patch: { autoVolumeMaxGain: v } });
    });
    el.querySelector<HTMLInputElement>("#set-input-gain")?.addEventListener("input", (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      const lbl = el.querySelector("#val-input-gain");
      if (lbl) lbl.textContent = `${v.toFixed(2)}×`;
      cb.send("setConfig", { patch: { inputGain: v } });
    });
    el.querySelector<HTMLInputElement>("#set-auto-gate")?.addEventListener("change", (e) =>
      cb.send("setConfig", { patch: { autoGate: (e.target as HTMLInputElement).checked } }),
    );
    el.querySelector<HTMLInputElement>("#set-vad-threshold")?.addEventListener("input", (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      const lbl = el.querySelector("#val-vad-threshold");
      if (lbl) lbl.textContent = `${rmsToDb(v).toFixed(0)} dB`;
      cb.send("setConfig", { patch: { vadThreshold: v } });
    });
    el.querySelector<HTMLInputElement>("#set-vad-hangover")?.addEventListener("input", (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      const lbl = el.querySelector("#val-vad-hangover");
      if (lbl) lbl.textContent = `${v} ms`;
      cb.send("setConfig", { patch: { vadHangoverMs: v } });
    });
    el.querySelector<HTMLInputElement>("#set-autogate-margin")?.addEventListener("input", (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      const lbl = el.querySelector("#val-autogate-margin");
      if (lbl) lbl.textContent = `${v.toFixed(1)}×`;
      cb.send("setConfig", { patch: { autoGateMargin: v } });
    });
    el.querySelector<HTMLInputElement>("#set-noise-gate")?.addEventListener("change", (e) =>
      cb.send("setConfig", { patch: { noiseGate: (e.target as HTMLInputElement).checked } }),
    );
  } else if (tab === "notifications") {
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
    el.querySelector<HTMLInputElement>("#set-download-dir")?.addEventListener("change", (e) => {
      const v = (e.target as HTMLInputElement).value.trim();
      if (v) cb.send("setConfig", { patch: { downloadDir: v } });
    });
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

function renderHelpModal(el: HTMLElement, cb: DialogCallbacks): void {
  const rows: [string, string][] = [
    ["⌘N", "Connect to a TeamSpeak server / Bookmarks"],
    ["⌘, / F2", "Open Voice Calibration & Settings"],
    ["F1", "Show this Help dialog"],
    ["⌘Q", "Quit TuimSpeak"],
    ["Double-click channel", "Join channel"],
    ["Double-click user", "Open private chat"],
    ["Right-click row", "Context menu (volume, whisper, poke, kick, ban, groups, files)"],
    ["Drag user → channel", "Move user into channel (or join channel if dragging yourself)"],
    ["Hold PTT / Whisper key", "Native macOS press-and-release hold (F8 / F9 default)"],
    ["Click meter in dock", "Open live Auto Volume / Level / Noise Gate calibration"],
  ];
  el.innerHTML = `
    ${headerHtml("TuimSpeak Help & Shortcuts")}
    <div class="modal-body">
      <table class="data-table">
        <tbody>
          ${rows.map(([k, v]) => `<tr><td style="font-weight:700;color:var(--accent);width:210px">${esc(k)}</td><td>${esc(v)}</td></tr>`).join("")}
        </tbody>
      </table>
    </div>
    <div class="modal-footer">
      <button class="btn primary" data-close>Close</button>
    </div>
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
        <label class="form-label">Custom Away Message</label>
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

function renderChannelPasswordModal(
  el: HTMLElement,
  modal: Extract<ModalSpec, { kind: "channelPassword" }>,
  cb: DialogCallbacks,
): void {
  el.innerHTML = `
    ${headerHtml(`${modal.moveClientId !== undefined ? "Move into" : "Join"} ${modal.name || "Channel"}`)}
    <form class="modal-body" id="pw-form">
      <div class="form-row">
        <label class="form-label">Channel Password</label>
        <input class="input" type="password" name="pw" autofocus />
      </div>
    </form>
    <div class="modal-footer">
      <button type="button" class="btn" id="pw-cancel">Cancel</button>
      <button type="submit" form="pw-form" class="btn primary">${modal.moveClientId !== undefined ? "Move" : "Join"}</button>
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
    if (modal.moveClientId !== undefined) {
      cb.send("moveClient", { sessionId: modal.sessionId, clientId: modal.moveClientId, channelId: modal.channelId, password: pw });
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
    el.innerHTML = `${headerHtml("User Volume")}<div class="modal-body"><div class="hint-text">That user is no longer connected.</div></div><div class="modal-footer"><button class="btn primary" data-close>Close</button></div>`;
    wireClose(el, cb);
    return;
  }
  const vol = state.config.volumes[client.uid] ?? 1;
  el.innerHTML = `
    ${headerHtml(`Volume — ${client.name}`)}
    <div class="modal-body">
      <div class="form-row">
        <label class="form-label"><span>Playback Volume (stored by UID)</span></label>
        <div class="slider-row">
          <input type="range" id="user-vol-slider" min="0" max="2" step="0.1" value="${vol}" />
          <span class="slider-val" id="user-vol-val">${vol === 0 ? "Muted" : `${Math.round(vol * 100)}%`}</span>
        </div>
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn" id="btn-vol-mute">${vol === 0 ? "Unmute" : "Mute Locally"}</button>
      <button class="btn" id="btn-vol-reset">100%</button>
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
    ${headerHtml("Complaints")}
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
        <div style="white-space:pre-wrap;padding:12px;background:var(--surface-subtle);border-radius:8px;border:1px solid var(--border);-webkit-user-select:text">${esc(open.message)}</div>
      </div>
      <div class="modal-footer">
        <button class="btn danger" id="om-del">Delete</button>
        <button class="btn primary" id="om-back">Back to Inbox</button>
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
                    <div class="bookmark-meta">
                      <div class="bookmark-name">${m.isRead ? "" : "● "}${esc(m.subject || "(no subject)")}</div>
                      <div class="bookmark-addr">${esc(m.timestamp)} · ${esc(m.clientUid)}</div>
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
    ${headerHtml(`Send Offline Message to ${modal.name}`)}
    <form class="modal-body" id="som-form">
      <div class="form-row">
        <label class="form-label">Subject</label>
        <input class="input" name="subject" required />
      </div>
      <div class="form-row">
        <label class="form-label">Message</label>
        <textarea class="textarea" name="text" required></textarea>
      </div>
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
        <div class="form-row"><label class="form-label">New Password (blank keeps current)</label><input class="input" type="password" name="password" /></div>
        <div class="form-row"><label class="form-label">Max Clients</label><input class="input" type="number" name="max" value="${s.serverMaxClients || ""}" /></div>
      </div>
    </form>
    <div class="modal-footer">
      <button type="button" class="btn" data-close>Cancel</button>
      <button type="submit" form="es-form" class="btn primary">Save Changes</button>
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
    ${headerHtml("ServerQuery Admin Login")}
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
  _state: AppViewState,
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
    ${headerHtml(`Channel Files — ${chName}`)}
    <div class="modal-body">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
        <div style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:var(--accent)">${esc(path)}</div>
        <div style="display:flex;gap:6px">
          ${path !== "/" ? `<button class="btn small" id="f-up">↑ Up</button>` : ""}
          <button class="btn small primary" id="f-upload">Upload File…</button>
          <button class="btn small" id="f-mkdir">New Folder</button>
          <button class="btn small" id="f-refresh">Refresh</button>
        </div>
      </div>

      ${
        !loaded
          ? `<div class="hint-text">Loading directory…</div>`
          : entries.length === 0
            ? `<div class="hint-text">Empty directory.</div>`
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
                      ${e.isFile ? "📄" : "📁"} ${esc(e.name)}
                    </span>
                  </td>
                  <td style="font-variant-numeric:tabular-nums">${e.isFile ? esc(formatBytes(e.size)) : "—"}</td>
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
          ? `<div class="welcome-section">
              <div class="section-title"><span>Transfers</span><button class="btn small" id="f-clear-tx">Clear Done</button></div>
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
  const client = sess?.snapshot?.clients.find((c) => c.id === modal.clientId);
  if (!sess || !client) return cb.closeModal();
  const channels: { channel: ChannelInfo; depth: number }[] = sess.tree
    .filter((r): r is Extract<typeof r, { kind: "channel" }> => r.kind === "channel" && !r.spacer)
    .map((r) => ({ channel: r.channel, depth: r.depth }));

  el.innerHTML = `
    ${headerHtml(`Move ${client.name} to Channel`)}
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
        <span>${esc(channel.name)}${channel.hasPassword ? " 🔒" : ""}</span>
        ${channel.id === client.channel ? `<span class="hint-text">Current</span>` : `<button class="btn small">Move</button>`}
      </div>`,
      )
      .join("");
    listEl.querySelectorAll<HTMLElement>("[data-cid]").forEach((row) =>
      row.addEventListener("click", () => {
        const cid = Number(row.dataset.cid);
        const ch = channels.find((x) => x.channel.id === cid)?.channel;
        if (!ch) return;
        if (ch.hasPassword) {
          cb.openModal({ kind: "channelPassword", sessionId: sess.id, channelId: ch.id, name: ch.name, moveClientId: client.id });
        } else {
          cb.send("moveClient", { sessionId: sess.id, clientId: client.id, channelId: ch.id });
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
