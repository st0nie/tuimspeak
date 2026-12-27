#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { Controller } from "./app/controller.ts";
import { AudioProcess } from "./audio/process.ts";
import { loadBookmarks, loadConfig } from "./config/config.ts";
import { paths } from "./config/paths.ts";
import { parseAddress } from "./connector/address.ts";
import { createDemoConnector } from "./demo/connector.ts";
import { GuiBridge } from "./gui/bridge.ts";
import { log } from "./log.ts";
import { audioBinary, connectorBinary } from "./native.ts";
import { startupUpdateCheck, updateCommand } from "./update.ts";
import { VERSION } from "./version.ts";

const USAGE = `Usage: tuimspeak-core [address | ts3server://link] [options]
       tuimspeak-core update            Install the latest release

Options:
  -a, --address <host[:port]>   Server to connect to on startup
  -n, --nickname <name>         Nickname
  -c, --channel <path>          Default channel to join
      --demo                    Simulated server, no network or audio needed
      --list-devices            Print audio devices with their ids and exit
      --debug                   Verbose log (${paths.logFile})
  -v, --version                 Print the version
  -h, --help                    Show this help
`;

function parse() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        address: { type: "string", short: "a" },
        nickname: { type: "string", short: "n" },
        channel: { type: "string", short: "c" },
        demo: { type: "boolean" },
        "list-devices": { type: "boolean" },
        debug: { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n\n${USAGE}`);
    process.exit(2);
  }
}

async function listDevices(): Promise<void> {
  const binary = audioBinary();
  if (!binary) {
    process.stderr.write("tuim-audio not found. Run `bun run build:native`.\n");
    process.exit(1);
  }
  const audio = new AudioProcess(binary);
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 3000);
    audio.on("event", (e) => {
      if (e.event === "devices") {
        process.stdout.write(`Host: ${e.host}\n\nInputs:\n`);
        for (const d of e.inputs) process.stdout.write(`  ${d.isDefault ? "*" : " "} ${d.name}\n      id: ${d.id}\n`);
        process.stdout.write("\nOutputs:\n");
        for (const d of e.outputs) process.stdout.write(`  ${d.isDefault ? "*" : " "} ${d.name}\n      id: ${d.id}\n`);
        clearTimeout(timer);
        resolve();
      } else if (e.event === "error") {
        process.stderr.write(`error: ${e.message}\n`);
      }
    });
    audio.start();
    audio.listDevices();
  });
  audio.stop();
}

async function main(): Promise<void> {
  const { values, positionals } = parse();
  if (values.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (values.version) {
    process.stdout.write(`tuimspeak ${VERSION}\n`);
    return;
  }
  if (positionals[0] === "update") {
    process.exit(await updateCommand((line) => process.stdout.write(`${line}\n`)));
  }
  log.setDebug(Boolean(values.debug));
  if (values["list-devices"]) return listDevices();

  const config = loadConfig();
  const bookmarks = loadBookmarks();
  const demo = Boolean(values.demo);
  const controller = new Controller({
    config,
    bookmarks,
    connectorBinary: connectorBinary(),
    audioBinary: demo ? undefined : audioBinary(),
    connectorFactory: demo ? createDemoConnector : undefined,
    persist: !demo,
  });
  if (demo) controller.store.setState({ audio: { state: "unavailable", message: "demo mode" } });

  let quitting = false;
  const quit = async () => {
    if (quitting) return;
    quitting = true;
    bridge.stop();
    await controller.shutdown();
    process.exit(0);
  };

  const bridge = new GuiBridge({ controller, demo, onQuit: quit });

  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(signal, () => void quit());
  }
  process.on("uncaughtException", (err) => {
    log.error(`uncaught: ${err.stack ?? err}`);
    process.stderr.write(`tuimspeak-core crashed: ${err.message}\n`);
    process.exit(1);
  });

  bridge.start();
  controller.startAudio();

  if (!demo) {
    startupUpdateCheck(config.autoUpdate)
      .then((outcome) => {
        if (outcome.kind === "installed") controller.notify(`Updated to ${outcome.version}; restart TuimSpeak to use it`);
        else if (outcome.kind === "available") controller.notify(`TuimSpeak ${outcome.version} is available`);
      })
      .catch((err: Error) => log.info(`update check failed: ${err.message}`));
  }

  const target = values.address ?? positionals[0] ?? (demo ? "demo.tuimspeak.invalid" : undefined);
  if (target) {
    const parsed = parseAddress(target);
    controller.connect({
      ...parsed,
      nickname: values.nickname ?? parsed.nickname ?? config.nickname,
      defaultChannel: values.channel ?? parsed.defaultChannel,
      serverPassword: parsed.serverPassword ?? process.env.TS_SERVER_PASSWORD,
      identityName: config.defaultIdentity,
    });
  } else if (!demo) {
    // Auto-connect bookmarks that have autoConnect enabled.
    for (const b of bookmarks) {
      if (b.autoConnect) controller.connectBookmark(b);
    }
  }
}

void main();
