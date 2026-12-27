import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Locates the native macOS helper binaries: explicit env var, then inside
 * TuimSpeak.app (Helper .app bundle or Contents/MacOS), then dev Cargo output.
 */
function locate(envVar: string, name: string, extraCandidates: string[] = []): string | undefined {
  const fromEnv = process.env[envVar];
  if (fromEnv) return fromEnv;
  const execDir = dirname(process.execPath);
  const candidates = [
    ...extraCandidates.map((rel) => resolve(execDir, rel)),
    join(execDir, name),
    resolve(dirname(fileURLToPath(import.meta.url)), "..", "native", "target", "release", name),
  ];
  return candidates.find((p) => existsSync(p));
}

export const connectorBinary = () => locate("TUIMSPEAK_CONNECTOR_BIN", "ts-connector");
export const audioBinary = () =>
  locate("TUIMSPEAK_AUDIO_BIN", "tuim-audio", ["../Helpers/TuimSpeak Audio.app/Contents/MacOS/tuim-audio"]);
