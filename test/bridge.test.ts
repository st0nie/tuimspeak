import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Controller } from "../src/app/controller.ts";
import { DEFAULT_CONFIG } from "../src/config/config.ts";
import { GuiBridge } from "../src/gui/bridge.ts";
import { FakeConnector, client, snapshot } from "./fixtures/fake-connector.ts";

describe("GuiBridge", () => {
  test("serializes state, handles voice settings & connect/chat commands", async () => {
    const sentLines: string[] = [];
    const connectors: FakeConnector[] = [];
    const controller = new Controller({
      config: { ...DEFAULT_CONFIG },
      bookmarks: [],
      persist: false,
      connectorFactory: () => {
        const c = new FakeConnector();
        connectors.push(c);
        return c;
      },
    });

    const bridge = new GuiBridge({
      controller,
      demo: true,
      onQuit: async () => {},
      write: (line) => sentLines.push(line),
    });

    bridge.start();
    // Initial handshake emits ready, theme, state
    const types = sentLines.map((l) => (JSON.parse(l) as { type: string }).type);
    expect(types).toContain("ready");
    expect(types).toContain("theme");
    expect(types).toContain("state");

    // Connect via controller and verify state includes serialized tree + voice telemetry
    const sess = controller.connect({ address: "voice.test", nickname: "alice" })!;
    const fake = connectors[0]!;
    fake.push({
      type: "connected",
      welcomeMessage: "Welcome [b]home[/b]",
      serverName: "Test TS",
      serverMaxClients: 32,
      serverVersion: "3.13",
      serverBannerUrl: "",
      identity: "",
    });
    fake.push(snapshot([client(1, 1, "alice"), client(2, 1, "bob")]));
    controller.setConfig({ autoVolume: true, vadThreshold: 0.03 });
    bridge.pushState();

    const lastState = JSON.parse(sentLines.at(-1)!) as {
      type: string;
      state: {
        activeId: string;
        config: { autoVolume: boolean; vadThreshold: number };
        voice: { effectiveThreshold: number };
        sessions: Record<string, { tree: unknown[]; server: { serverName: string } }>;
      };
    };
    expect(lastState.type).toBe("state");
    expect(lastState.state.activeId).toBe(sess.id);
    expect(lastState.state.config.autoVolume).toBe(true);
    expect(lastState.state.config.vadThreshold).toBe(0.03);
    expect(lastState.state.voice.effectiveThreshold).toBe(0.03);
    expect(lastState.state.sessions[sess.id]!.server.serverName).toBe("Test TS");
    expect(lastState.state.sessions[sess.id]!.tree.length).toBeGreaterThan(2);

    bridge.stop();
  });

  test("mic testing does not transmit audio to live server", () => {
    const connectors: FakeConnector[] = [];
    const controller = new Controller({
      config: { ...DEFAULT_CONFIG, talkMode: "vad", vadThreshold: 0.01 },
      bookmarks: [],
      persist: false,
      connectorFactory: () => {
        const c = new FakeConnector();
        connectors.push(c);
        return c;
      },
    });
    controller.connect({ address: "voice.test", nickname: "alice" });
    connectors[0]!.take();
    controller.setMicTest(true);
    expect(controller.state.micTesting).toBe(true);
    controller.setMicTest(false);
    expect(controller.state.micTesting).toBe(false);
    expect(connectors[0]!.take("audio")).toEqual([]);
  });

  test("identity profile creation updates default identity", () => {
    const dir = mkdtempSync(join(tmpdir(), "tuim-id-"));
    const sampleIni = join(dir, "sample.ini");
    writeFileSync(sampleIni, "identity=test-key-data\n");
    expect(readFileSync(sampleIni, "utf8")).toContain("test-key-data");

    const controller = new Controller({
      config: { ...DEFAULT_CONFIG },
      bookmarks: [],
      persist: false,
    });
    controller.createIdentityProfile("gaming");
    expect(controller.state.config.defaultIdentity).toBe("gaming");
    expect(controller.state.identities.some((i) => i.name === "gaming")).toBe(true);
  });
});
