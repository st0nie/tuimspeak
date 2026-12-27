import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Where TuimSpeak keeps configuration, identities, logs, and versions on macOS.
 */
const home = homedir();

const configHome = process.env.XDG_CONFIG_HOME || join(home, ".config");
const stateHome = process.env.XDG_STATE_HOME || join(home, ".local", "state");
const dataHome = process.env.XDG_DATA_HOME || join(home, ".local", "share");

const configDir = join(configHome, "tuimspeak");
const stateDir = join(stateHome, "tuimspeak");
const installRoot = join(dataHome, "tuimspeak");

export const paths = {
  configDir,
  configFile: join(configDir, "config.json"),
  bookmarksFile: join(configDir, "bookmarks.json"),
  identitiesDir: join(configDir, "identities"),
  stateDir,
  logFile: join(stateDir, "tuimspeak.log"),
  /** Last update check. */
  updateFile: join(stateDir, "update.json"),
  /** Version directories written by install.sh and the updater. */
  versionsDir: join(installRoot, "versions"),
  /** The symlink on PATH that runs the current version. */
  launcher: join(home, ".local", "bin", "tuimspeak"),
};
