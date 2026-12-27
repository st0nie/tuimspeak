import { createInterface } from "node:readline";
import type { Controller, ConnectRequest } from "../app/controller.ts";
import { parseBBCode } from "../bbcode.ts";
import type { Bookmark, Config, HoldKey, KeyAction } from "../config/config.ts";
import { parseAddress } from "../connector/address.ts";
import type { FileEntry } from "../connector/protocol.ts";
import type { SoundName } from "../audio/sounds.ts";
import type { Session } from "../session/session.ts";
import type { Selection, SessionState, TabId } from "../state/session.ts";
import { buildTree } from "../state/tree.ts";
import { VERSION } from "../version.ts";
import { log } from "../log.ts";

export interface BridgeOptions {
  controller: Controller;
  demo: boolean;
  onQuit: () => Promise<void>;
  write?: (line: string) => void;
}

interface IncomingCommand {
  cmd: string;
  args?: Record<string, unknown>;
}

/**
 * NDJSON IPC bridge between the native macOS Ultralight host and Controller.
 * stdout carries newline-delimited JSON events; stdin carries JSON commands.
 */
export class GuiBridge {
  private readonly write: (line: string) => void;
  private readonly sessionUnsubs = new Map<string, () => void>();
  private stateDirty = false;
  private lastTheme: string = "";
  private closed = false;

  constructor(private readonly options: BridgeOptions) {
    this.write = options.write ?? ((line) => process.stdout.write(`${line}\n`));
  }

  start(): void {
    const { controller } = this.options;
    // Native macOS Ultralight always reports real keyDown + keyUp events.
    controller.kittyDetected();

    let prevVoice = controller.store.getState().voice;
    let prevDialog = controller.store.getState().dialog;
    let prevBookmarks = controller.store.getState().bookmarks;
    this.lastTheme = controller.store.getState().config.theme;

    controller.store.subscribe((state, prev) => {
      this.syncSessionSubscriptions(state.sessionIds);

      if (state.config.theme !== this.lastTheme) {
        this.lastTheme = state.config.theme;
        this.emit({ type: "theme", theme: state.config.theme });
      }

      if (state.bookmarks !== prevBookmarks) {
        prevBookmarks = state.bookmarks;
        this.emit({
          type: "bookmarks",
          bookmarks: state.bookmarks.map((b, index) => ({ index, name: b.name, address: b.address })),
        });
      }

      if (state.dialog !== prevDialog) {
        prevDialog = state.dialog;
        if (state.dialog?.kind === "channelPassword" || state.dialog?.kind === "serverPassword") {
          this.emit({ type: "dialog", dialog: state.dialog });
        }
      }

      // Fast path: if only voice telemetry / level changed, emit lightweight voice event.
      const onlyVoice =
        state.voice !== prevVoice &&
        state.sessionIds === prev.sessionIds &&
        state.activeId === prev.activeId &&
        state.config === prev.config &&
        state.bookmarks === prev.bookmarks &&
        state.identities === prev.identities &&
        state.audio === prev.audio &&
        state.micMuted === prev.micMuted &&
        state.speakerMuted === prev.speakerMuted &&
        state.micTesting === prev.micTesting &&
        state.talking === prev.talking &&
        state.toggled === prev.toggled &&
        state.whisperHeld === prev.whisperHeld &&
        state.notice === prev.notice;

      if (state.voice !== prevVoice) {
        prevVoice = state.voice;
        this.emit({ type: "voice", voice: state.voice });
      }

      if (!onlyVoice) {
        this.scheduleState();
      }
    });

    this.syncSessionSubscriptions(controller.state.sessionIds);

    const rl = createInterface({ input: process.stdin });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed) as IncomingCommand;
        if (msg && typeof msg.cmd === "string") {
          void this.handle(msg.cmd, msg.args ?? {});
        }
      } catch (err) {
        log.error(`gui bridge parse error: ${(err as Error).message}`);
      }
    });
    rl.on("close", () => {
      if (!this.closed) void this.options.onQuit();
    });

    this.emit({ type: "ready", version: VERSION, demo: this.options.demo });
    this.emit({ type: "theme", theme: controller.state.config.theme });
    this.emit({
      type: "bookmarks",
      bookmarks: controller.state.bookmarks.map((b, index) => ({ index, name: b.name, address: b.address })),
    });
    this.pushState();
  }

  stop(): void {
    this.closed = true;
    for (const unsub of this.sessionUnsubs.values()) unsub();
    this.sessionUnsubs.clear();
  }

  private emit(payload: unknown): void {
    if (this.closed) return;
    try {
      this.write(JSON.stringify(payload));
    } catch (err) {
      log.error(`gui bridge write error: ${(err as Error).message}`);
    }
  }

  private syncSessionSubscriptions(sessionIds: string[]): void {
    const activeSet = new Set(sessionIds);
    for (const [id, unsub] of this.sessionUnsubs) {
      if (!activeSet.has(id)) {
        unsub();
        this.sessionUnsubs.delete(id);
      }
    }
    for (const id of sessionIds) {
      if (this.sessionUnsubs.has(id)) continue;
      const session = this.options.controller.session(id);
      if (!session) continue;
      const unsub = session.store.subscribe(() => this.scheduleState());
      this.sessionUnsubs.set(id, unsub);
    }
  }

  private scheduleState(): void {
    if (this.stateDirty || this.closed) return;
    this.stateDirty = true;
    queueMicrotask(() => {
      this.stateDirty = false;
      this.pushState();
    });
  }

  private serializeSession(session: Session): Record<string, unknown> {
    const s: SessionState = session.store.getState();
    const { showQueryClients } = this.options.controller.state.config;
    const tree = s.snapshot
      ? buildTree(s.snapshot, {
          collapsed: s.collapsed,
          showQueryClients,
          filter: s.filter ?? undefined,
        })
      : [];
    const tabs = s.tabs.map((tab) => ({
      ...tab,
      lines: tab.lines.map((l) => ({
        ...l,
        segments: parseBBCode(l.text),
      })),
    }));
    return {
      ...s,
      tabs,
      tree,
    };
  }

  pushState(): void {
    const { controller, demo } = this.options;
    const s = controller.state;
    const sessions: Record<string, unknown> = {};
    for (const id of s.sessionIds) {
      const sess = controller.session(id);
      if (sess) sessions[id] = this.serializeSession(sess);
    }
    this.emit({
      type: "state",
      state: {
        version: VERSION,
        demo,
        sessionIds: s.sessionIds,
        activeId: s.activeId,
        config: s.config,
        bookmarks: s.bookmarks,
        identities: s.identities,
        audio: s.audio,
        micMuted: s.micMuted,
        speakerMuted: s.speakerMuted,
        micTesting: s.micTesting,
        talking: s.talking,
        level: s.level,
        voice: s.voice,
        toggled: s.toggled,
        whisperHeld: s.whisperHeld,
        terminalFocused: s.terminalFocused,
        notice: s.notice,
        sessions,
      },
    });
  }

  private session(args: Record<string, unknown>): Session | undefined {
    const id = typeof args.sessionId === "string" ? args.sessionId : this.options.controller.state.activeId;
    return this.options.controller.session(id);
  }

  private async handle(cmd: string, args: Record<string, unknown>): Promise<void> {
    const { controller } = this.options;
    try {
      switch (cmd) {
        case "getState":
          this.pushState();
          return;

        case "connect": {
          const rawAddress = String(args.address ?? "").trim();
          if (!rawAddress) {
            controller.notify("Enter a server address", "error");
            return;
          }
          const parsed = parseAddress(rawAddress);
          const nickname = String(args.nickname ?? "").trim() || parsed.nickname || controller.state.config.nickname;
          const serverPassword = String(args.serverPassword ?? "") || parsed.serverPassword;
          const channelPassword = String(args.channelPassword ?? "") || parsed.channelPassword;
          const defaultChannel = String(args.defaultChannel ?? "").trim() || parsed.defaultChannel;
          const privilegeKey = String(args.privilegeKey ?? "").trim() || parsed.privilegeKey;
          const serverType = (args.serverType as ConnectRequest["serverType"]) || undefined;
          const identityName = String(args.identityName ?? "").trim() || controller.state.config.defaultIdentity;
          const label = String(args.label ?? "").trim() || undefined;

          if (args.saveBookmark) {
            const storePw = args.savePassword !== false;
            const bm: Bookmark = {
              name: String(args.bookmarkName ?? "").trim() || label || parsed.address,
              address: parsed.address,
              nickname: nickname === controller.state.config.nickname ? undefined : nickname,
              defaultChannel,
              identity: identityName === "default" ? undefined : identityName,
              serverPassword: storePw ? serverPassword : undefined,
              channelPassword: storePw && channelPassword ? channelPassword : undefined,
              privilegeKey: privilegeKey || undefined,
              serverType: serverType && serverType !== "auto" ? serverType : undefined,
              autoConnect: Boolean(args.autoConnect) || undefined,
            };
            const editIndex = typeof args.editBookmark === "number" ? args.editBookmark : undefined;
            controller.saveBookmark(bm, editIndex);
            if (args.saveOnly) return;
          }

          if (nickname !== controller.state.config.nickname && !parsed.nickname) {
            controller.setConfig({ nickname });
          }
          if (args.replaceActive && controller.state.activeId) {
            await controller.closeSession(controller.state.activeId);
          }
          controller.connect({
            ...parsed,
            label,
            nickname,
            serverPassword,
            channelPassword,
            defaultChannel,
            privilegeKey,
            serverType,
            identityName,
          });
          return;
        }

        case "connectBookmark": {
          const idx = Number(args.index);
          const b = controller.state.bookmarks[idx];
          if (b) {
            if (args.replaceActive && controller.state.activeId) {
              await controller.closeSession(controller.state.activeId);
            }
            controller.connectBookmark(b);
          }
          return;
        }

        case "saveBookmark": {
          const bookmark = args.bookmark as Bookmark;
          const idx = typeof args.index === "number" ? args.index : undefined;
          if (bookmark?.address) controller.saveBookmark(bookmark, idx);
          return;
        }

        case "deleteBookmark":
          controller.deleteBookmark(Number(args.index));
          return;

        case "bookmarkSession": {
          const sess = this.session(args);
          if (!sess) return;
          const req = controller.requestOf(sess.id);
          if (!req) return;
          const s = sess.store.getState();
          const existingIdx = controller.state.bookmarks.findIndex((b) => b.address === req.address);
          const existing = existingIdx >= 0 ? controller.state.bookmarks[existingIdx] : undefined;
          controller.saveBookmark(
            {
              name: s.server?.serverName || existing?.name || req.address,
              address: req.address,
              nickname: req.nickname,
              defaultChannel: req.defaultChannel ?? existing?.defaultChannel,
              identity: req.identityName ?? existing?.identity,
              serverPassword: req.serverPassword ?? existing?.serverPassword,
              channelPassword: req.channelPassword ?? existing?.channelPassword,
              privilegeKey: req.privilegeKey ?? existing?.privilegeKey,
              serverType: req.serverType ?? existing?.serverType,
              autoConnect: existing?.autoConnect,
            },
            existingIdx >= 0 ? existingIdx : undefined,
          );
          controller.notify(existingIdx >= 0 ? `Updated bookmark ${s.server?.serverName || req.address}` : `Bookmarked ${s.server?.serverName || req.address}`);
          return;
        }

        case "reconnect":
          if (typeof args.sessionId === "string") {
            controller.reconnect(
              args.sessionId,
              typeof args.serverPassword === "string" ? args.serverPassword : undefined,
              args.saveToBookmark !== false,
            );
          }
          return;

        case "closeSession":
          if (typeof args.sessionId === "string") await controller.closeSession(args.sessionId);
          return;

        case "setActive":
          if (typeof args.sessionId === "string") controller.setActive(args.sessionId);
          return;

        // ---- Identities ----
        case "refreshIdentities":
          controller.refreshIdentities();
          return;
        case "createIdentity":
          if (typeof args.name === "string" && args.name.trim()) controller.createIdentityProfile(args.name);
          return;
        case "importIdentity":
          if (typeof args.path === "string" && args.path.trim()) {
            controller.importIdentity(args.path, typeof args.name === "string" ? args.name : undefined);
          }
          return;
        case "exportIdentity":
          if (typeof args.name === "string" && typeof args.path === "string") {
            controller.exportIdentity(args.name, args.path);
          }
          return;
        case "renameIdentity":
          if (typeof args.oldName === "string" && typeof args.newName === "string") {
            controller.renameIdentityProfile(args.oldName, args.newName);
          }
          return;
        case "deleteIdentity":
          if (typeof args.name === "string") controller.deleteIdentityProfile(args.name);
          return;
        case "importLocalTs3":
          controller.importFromLocalTs3();
          return;

        // ---- Tree & Channels ----
        case "select":
          this.session(args)?.select((args.selection as Selection | null) ?? null);
          controller.poll();
          return;
        case "toggleCollapsed":
          this.session(args)?.toggleCollapsed(Number(args.channelId));
          return;
        case "setFilter":
          this.session(args)?.setFilter(args.filter === null ? null : String(args.filter));
          return;
        case "joinChannel":
          this.session(args)?.joinChannel(Number(args.channelId), typeof args.password === "string" ? args.password : undefined);
          return;
        case "cancelPassword":
          this.session(args)?.cancelPassword();
          return;

        // ---- Chat & Poke ----
        case "selectTab":
          this.session(args)?.selectTab(args.tab as TabId);
          return;
        case "closeTab":
          this.session(args)?.closeTab(args.tab as TabId);
          return;
        case "openPrivateChat":
          this.session(args)?.openPrivateChat(Number(args.clientId));
          return;
        case "sendText":
          this.session(args)?.sendText(args.tab as TabId, String(args.text ?? ""));
          return;
        case "poke":
          this.session(args)?.poke(Number(args.clientId), String(args.message ?? ""));
          return;
        case "dismissPoke":
          this.session(args)?.dismissPoke();
          return;

        // ---- Self Status ----
        case "setNickname": {
          const name = String(args.name ?? "").trim();
          if (!name) return;
          this.session(args)?.setNickname(name);
          controller.setConfig({ nickname: name });
          return;
        }
        case "setAway":
          this.session(args)?.setAway(args.message === null ? null : String(args.message ?? ""));
          return;

        // ---- Voice / Auto Volume / Level / Gate / Whisper / Devices ----
        case "toggleMic":
          controller.toggleMic();
          return;
        case "toggleSpeaker":
          controller.toggleSpeaker();
          return;
        case "toggleTalk":
          controller.toggleTalk();
          return;
        case "setHold":
          controller.setHold(String(args.source ?? "mouse"), Boolean(args.held));
          return;
        case "setWhisperHold":
          controller.setWhisperHold(String(args.source ?? "mouse"), Boolean(args.held));
          return;
        case "whisperButtonPress":
          controller.whisperButtonPress();
          return;
        case "whisperButtonRelease":
          controller.whisperButtonRelease();
          return;
        case "toggleWhisperTarget":
          this.session(args)?.toggleWhisperTarget(args.kind === "channel" ? "channel" : "client", Number(args.id));
          return;
        case "setWhisperLocked":
          this.session(args)?.setWhisperLocked(Boolean(args.locked));
          return;
        case "clearWhisperTargets":
          this.session(args)?.clearWhisperTargets();
          return;
        case "toggleWhisperException":
          if (typeof args.uid === "string") controller.toggleWhisperException(args.uid);
          return;
        case "setBlockWhispers":
          controller.setBlockWhispers(Boolean(args.block));
          return;
        case "setVolume":
          if (typeof args.uid === "string") controller.setVolume(args.uid, Number(args.volume));
          return;
        case "setMicTest":
          controller.setMicTest(Boolean(args.enabled));
          return;
        case "refreshDevices":
          controller.refreshDevices();
          return;
        case "setDevices":
          controller.setDevices(String(args.input ?? "default"), String(args.output ?? "default"));
          return;
        case "playSound":
          controller.playSound(String(args.name ?? "poke") as SoundName);
          return;
        case "holdKey":
          controller.holdKey(args.key as HoldKey, args.action as KeyAction);
          return;
        case "windowFocus":
          controller.terminalFocus(Boolean(args.focused));
          return;

        // ---- Moderation & Server Admin ----
        case "moveClient":
          this.session(args)?.moveClient(
            Number(args.clientId),
            Number(args.channelId),
            typeof args.password === "string" ? args.password : undefined,
          );
          return;
        case "kickFromChannel":
          this.session(args)?.kickFromChannel(Number(args.clientId), String(args.reason ?? ""));
          return;
        case "kickFromServer":
          this.session(args)?.kickFromServer(Number(args.clientId), String(args.reason ?? ""));
          return;
        case "ban":
          this.session(args)?.ban(Number(args.clientId), Number(args.seconds ?? 3600), String(args.reason ?? ""));
          return;
        case "requestBans":
          this.session(args)?.requestBans();
          return;
        case "deleteBan":
          this.session(args)?.deleteBan(Number(args.banId));
          return;
        case "deleteAllBans":
          this.session(args)?.deleteAllBans();
          return;
        case "requestComplaints":
          this.session(args)?.requestComplaints();
          return;
        case "deleteComplaint":
          this.session(args)?.deleteComplaint(Number(args.targetDbId), Number(args.fromDbId));
          return;
        case "requestServerGroups":
          this.session(args)?.requestServerGroups();
          return;
        case "setServerGroup":
          this.session(args)?.setServerGroup(Number(args.groupId), Number(args.clientDbId), Boolean(args.member));
          return;
        case "requestChannelGroups":
          this.session(args)?.requestChannelGroups();
          return;
        case "setChannelGroup":
          this.session(args)?.setChannelGroup(Number(args.groupId), Number(args.channelId), Number(args.clientDbId));
          return;
        case "requestOfflineMessages":
          this.session(args)?.requestOfflineMessages();
          return;
        case "readOfflineMessage":
          this.session(args)?.readOfflineMessage(Number(args.id));
          return;
        case "closeOfflineMessage":
          this.session(args)?.closeOfflineMessage();
          return;
        case "deleteOfflineMessage":
          this.session(args)?.deleteOfflineMessage(Number(args.id));
          return;
        case "sendOfflineMessage":
          this.session(args)?.sendOfflineMessage(String(args.uid ?? ""), String(args.subject ?? ""), String(args.text ?? ""));
          return;
        case "editServer":
          this.session(args)?.editServer((args.changes ?? {}) as { name?: string; welcomeMessage?: string; password?: string; maxClients?: number });
          return;
        case "serverQueryLogin":
          this.session(args)?.serverQueryLogin(String(args.user ?? ""), String(args.password ?? ""));
          return;

        // ---- Channel Files ----
        case "listFiles":
          this.session(args)?.listFiles(Number(args.channelId), String(args.path ?? "/"));
          return;
        case "closeFiles":
          this.session(args)?.closeFiles();
          return;
        case "downloadFile": {
          const sess = this.session(args);
          if (sess && args.entry) controller.download(sess.id, Number(args.channelId), args.entry as FileEntry);
          return;
        }
        case "uploadFile": {
          const sess = this.session(args);
          if (sess && typeof args.localPath === "string") {
            controller.upload(sess.id, Number(args.channelId), String(args.remoteDir ?? "/"), args.localPath);
          }
          return;
        }
        case "makeDirectory":
          this.session(args)?.makeDirectory(Number(args.channelId), String(args.path ?? "/"));
          return;
        case "renameFile":
          this.session(args)?.renameFile(Number(args.channelId), String(args.from ?? ""), String(args.to ?? ""));
          return;
        case "deleteFile":
          this.session(args)?.deleteFile(Number(args.channelId), String(args.path ?? ""));
          return;
        case "clearFinishedTransfers":
          this.session(args)?.clearFinishedTransfers();
          return;

        // ---- Config & Lifecycle ----
        case "setConfig":
          if (args.patch && typeof args.patch === "object") {
            controller.setConfig(args.patch as Partial<Config>);
          }
          return;
        case "dismissNotice":
          controller.store.setState({ notice: null });
          return;
        case "quit":
          await this.options.onQuit();
          return;
        default:
          log.debug(`gui bridge unknown cmd: ${cmd}`);
      }
    } catch (err) {
      log.error(`gui bridge error (${cmd}): ${(err as Error).stack ?? err}`);
      controller.notify(`Action failed: ${(err as Error).message}`, "error");
    }
  }
}
