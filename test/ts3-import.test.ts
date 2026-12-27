import { describe, expect, test } from "bun:test";
import { decodeProtobuf, parseIdentityText } from "../src/config/ts3-import.ts";

describe("TS3 identity & protobuf import", () => {
  const sampleKey = "41965VMG0DAgeAAgEgAiEAtestBase64KeyData+/==";

  test("parses official TeamSpeak 3 exported .ini identity", () => {
    const ini = `[Identity]\nid=ston_main\nidentity="${sampleKey}"\nnickname=ston\nphonetic_nickname=\n`;
    const parsed = parseIdentityText(ini);
    expect(parsed.value).toBe(sampleKey);
    expect(parsed.name).toBe("ston_main");
    expect(parsed.nickname).toBe("ston");
  });

  test("parses raw <counter>V<base64> identity string", () => {
    expect(parseIdentityText(`  "${sampleKey}"  `).value).toBe(sampleKey);
  });

  test("parses TuimSpeak JSON identity blob", () => {
    const json = JSON.stringify({ key: "abc", counter: 123 });
    expect(parseIdentityText(json).value).toBe(json);
  });

  test("rejects garbage identity files", () => {
    expect(() => parseIdentityText("not an identity")).toThrow();
    expect(() => parseIdentityText("")).toThrow();
  });

  test("decodes protobuf varint and length-delimited fields", () => {
    // field 1 (string "hi"): 0x0a 0x02 'h' 'i', field 3 (varint 9987 = 0x83 0x4e): 0x18 0x83 0x4e
    const bytes = new Uint8Array([0x0a, 0x02, 0x68, 0x69, 0x18, 0x83, 0x4e]);
    const fields = decodeProtobuf(bytes);
    expect(fields.length).toBe(2);
    expect(fields[0]!.field).toBe(1);
    expect(new TextDecoder().decode(fields[0]!.bytes)).toBe("hi");
    expect(fields[1]!.field).toBe(3);
    expect(fields[1]!.varint).toBe(9987n);
  });
});
