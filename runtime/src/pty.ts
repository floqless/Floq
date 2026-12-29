import { createRequire } from "node:module";
import { killTree } from "./windowsProcesses.js";

const require = createRequire(import.meta.url);

// node-pty is CommonJS with a native binding, so load it through require to
// avoid ESM named-export interop surprises.
const nodePty = require("node-pty") as typeof import("node-pty");

export type PtyProcess = import("node-pty").IPty;

export function spawnPty(
  file: string,
  args: string[],
  options: import("node-pty").IPtyForkOptions,
): PtyProcess {
  const pty = nodePty.spawn(file, args, options);
  if (process.platform === "win32") {
    // Windows has no signals, and node-pty throws when it is given one. Closing the console ends what is attached to it;
    // the second, forced step also ends what the program started outside of it.
    const close = pty.kill.bind(pty);
    let closed = false;
    pty.kill = (signal?: string) => {
      if (signal === "SIGKILL") {
        if (pty.pid) killTree(pty.pid); // no id yet: nothing runs
      }
      if (closed) return;
      closed = true;
      close();
    };
  }
  return pty;
}
