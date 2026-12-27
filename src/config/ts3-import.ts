import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import type { Bookmark } from "./config.ts";

export interface ParsedIdentity {
  /** Normalized identity string accepted by ts-connector (either JSON blob or `<counter>V<base64>`). */
  value: string;
  /** Optional profile name from TS3 `.ini` `id=` field. */
  name?: string;
  /** Optional nickname from TS3 `.ini` `nickname=` field. */
  nickname?: string;
}

export interface Ts3IdentityEntry {
  name: string;
  nickname: string;
  identity: string;
  isDefault: boolean;
}

export interface Ts3ImportResult {
  identities: Ts3IdentityEntry[];
  bookmarks: Bookmark[];
}

export const DEFAULT_TS3_SETTINGS_DB = join(homedir(), "Library", "Application Support", "TeamSpeak 3", "settings.db");

const TS3_KEY_RE = /^\d+V[A-Za-z0-9+/=]+$/;

/**
 * Parses an identity exported from official TeamSpeak 3 (`.ini`), a raw
 * `<counter>V<base64>` identity string, or a TuimSpeak/WebSpeak3 JSON identity blob.
 */
export function parseIdentityText(raw: string): ParsedIdentity {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Identity file is empty");

  // 1. TuimSpeak / ts-connector JSON identity blob
  if (trimmed.startsWith("{")) {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    if (obj && typeof obj === "object" && ("key" in obj || "counter" in obj)) {
      return { value: trimmed };
    }
    throw new Error("JSON file is not a valid TeamSpeak identity");
  }

  // 2. Raw TeamSpeak 3 identity string ("<counter>V<base64>")
  const unquoted = trimmed.replace(/^["']|["']$/g, "");
  if (TS3_KEY_RE.test(unquoted)) {
    return { value: unquoted };
  }

  // 3. Official TeamSpeak 3 exported `.ini` format:
  //    [Identity]
  //    id=default
  //    identity="41965V..."
  //    nickname=ston
  let idName: string | undefined;
  let nickname: string | undefined;
  let keyVal: string | undefined;
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith("[") || clean.startsWith("#") || clean.startsWith(";")) continue;
    const eq = clean.indexOf("=");
    if (eq <= 0) continue;
    const k = clean.slice(0, eq).trim().toLowerCase();
    const v = clean
      .slice(eq + 1)
      .trim()
      .replace(/^"(.*)"$/, "$1");
    if (k === "id" && v) idName = v;
    else if (k === "nickname" && v) nickname = v;
    else if (k === "identity" && v) keyVal = v;
  }

  if (keyVal && TS3_KEY_RE.test(keyVal)) {
    return { value: keyVal, name: idName, nickname };
  }

  throw new Error("Unrecognized TeamSpeak identity format (expected TS3 .ini or <counter>V<base64> key)");
}

// ---- Minimal read-only Protobuf wire decoder for TeamSpeak 3 settings.db ----

interface ProtoField {
  field: number;
  wire: number;
  varint?: bigint;
  bytes?: Uint8Array;
}

export function decodeProtobuf(buf: Uint8Array): ProtoField[] {
  const out: ProtoField[] = [];
  let i = 0;
  while (i < buf.length) {
    let tag = 0;
    let shift = 0;
    while (i < buf.length) {
      const b = buf[i++]!;
      tag |= (b & 0x7f) << shift;
      shift += 7;
      if ((b & 0x80) === 0) break;
    }
    const field = tag >>> 3;
    const wire = tag & 7;
    if (field === 0) break;
    if (wire === 0) {
      let val = 0n;
      let s = 0n;
      while (i < buf.length) {
        const b = buf[i++]!;
        val |= BigInt(b & 0x7f) << s;
        s += 7n;
        if ((b & 0x80) === 0) break;
      }
      out.push({ field, wire, varint: val });
    } else if (wire === 2) {
      let len = 0;
      let s = 0;
      while (i < buf.length) {
        const b = buf[i++]!;
        len |= (b & 0x7f) << s;
        s += 7;
        if ((b & 0x80) === 0) break;
      }
      if (i + len > buf.length) break;
      out.push({ field, wire, bytes: buf.subarray(i, i + len) });
      i += len;
    } else if (wire === 1) {
      i += 8;
    } else if (wire === 5) {
      i += 4;
    } else {
      break;
    }
  }
  return out;
}

const utf8 = new TextDecoder();

function protoString(fields: ProtoField[], num: number): string {
  const b = fields.find((f) => f.field === num && f.bytes)?.bytes;
  return b ? utf8.decode(b) : "";
}

function protoInt(fields: ProtoField[], num: number): number {
  const v = fields.find((f) => f.field === num && f.varint !== undefined)?.varint;
  return v !== undefined ? Number(v) : 0;
}

/**
 * Reads identities and bookmarks directly from the official macOS TeamSpeak 3
 * client's SQLite database (`~/Library/Application Support/TeamSpeak 3/settings.db`).
 */
export function readLocalTs3Database(dbPath: string = DEFAULT_TS3_SETTINGS_DB): Ts3ImportResult {
  if (!existsSync(dbPath)) {
    throw new Error(`TeamSpeak 3 database not found at ${dbPath}`);
  }

  const db = new Database(dbPath, { readonly: true });
  try {
    const identities: Ts3IdentityEntry[] = [];
    const bookmarks: Bookmark[] = [];

    const hasProtobuf = db
      .query("SELECT name FROM sqlite_master WHERE type='table' AND name='ProtobufItems'")
      .get();
    if (!hasProtobuf) {
      return { identities, bookmarks };
    }

    const rows = db.query("SELECT key, value FROM ProtobufItems WHERE key != 'Checksum'").all() as {
      key: string;
      value: Uint8Array | string | null;
    }[];

    for (const row of rows) {
      if (!row.value) continue;
      const bytes = row.value instanceof Uint8Array ? row.value : Buffer.from(row.value);
      const top = decodeProtobuf(bytes);

      // Field 17 = TeamSpeak 3 Identity submessage
      const idBytes = top.find((f) => f.field === 17 && f.bytes)?.bytes;
      if (idBytes) {
        const sub = decodeProtobuf(idBytes);
        const key = protoString(sub, 1).trim();
        if (TS3_KEY_RE.test(key)) {
          identities.push({
            identity: key,
            name: protoString(sub, 2).trim() || "Default",
            nickname: protoString(sub, 3).trim(),
            isDefault: protoInt(sub, 5) === 1,
          });
        }
      }

      // Field 16 = TeamSpeak 3 Bookmark submessage:
      //   f1=name, f2=host, f3=port, f4=nickname, f5=phoneticNickname, f6=identity,
      //   f7=serverPassword, f8=defaultChannel, f9=channelPassword, f10=defaultChannelId, f14=autoConnect
      const bmBytes = top.find((f) => f.field === 16 && f.bytes)?.bytes;
      if (bmBytes) {
        const sub = decodeProtobuf(bmBytes);
        const name = protoString(sub, 1).trim();
        const host = protoString(sub, 2).trim();
        const port = protoInt(sub, 3);
        if (!host) continue;
        const address = port > 0 && port !== 9987 ? `${host}:${port}` : host;
        const nickname = protoString(sub, 4).trim() || undefined;
        const serverPassword = protoString(sub, 7) || undefined;
        const defaultChannel = protoString(sub, 8).trim() || undefined;
        const channelPassword = protoString(sub, 9) || undefined;
        const autoConnect = protoInt(sub, 14) === 1 || undefined;
        bookmarks.push({
          name: name || address,
          address,
          nickname,
          serverPassword,
          defaultChannel,
          channelPassword,
          autoConnect,
        });
      }
    }

    return { identities, bookmarks };
  } finally {
    db.close();
  }
}
