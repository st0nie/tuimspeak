import { spawn } from "node:child_process";
import { log } from "./log.ts";

/**
 * macOS desktop notifications via osascript. Title and body are passed as
 * argv entries, never spliced into AppleScript source.
 */
export function desktopNotify(title: string, body: string): void {
  try {
    const child = spawn(
      "osascript",
      ["-e", "on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)\nend run", title, body],
      { stdio: "ignore", detached: true },
    );
    child.on("error", (err) => log.debug(`notification via osascript failed: ${err.message}`));
    child.unref();
  } catch (err) {
    log.debug(`notification via osascript failed: ${String(err)}`);
  }
}
