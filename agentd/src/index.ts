import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { assertSupportedNodeVersion } from "./node-version-guard.js";
import { isBrokenPipeError } from "./platform/broken-pipe.js";
import { writeSync } from "node:fs";
import { readControlKey } from "./platform/control-key.js";
import { hideChildWindowsByDefault } from "./platform/hidden-child-windows.js";
import { controlMovedLine, openProcessControl, takeControlId } from "./platform/process-control.js";
import { daemonProcessDetails, supportDirOf } from "./process-details.js";
import { parseReadyFd, READY_FD_ENV } from "./ready-fd.js";

assertSupportedNodeVersion();

// Before the daemon's modules load: a Host that starts meanwhile must be able to tell what this process is (Windows only).
const readyFd = parseReadyFd(process.env[READY_FD_ENV]);
openProcessControl({
  role: "daemon",
  controlId: takeControlId(),
  key: () => readControlKey(supportDirOf()),
  onMoved: (controlId) => {
    // The Host reads this pipe until the ready line.
    if (readyFd !== undefined) writeSync(readyFd, `${controlMovedLine(controlId)}\n`);
  },
  details: () => daemonProcessDetails(dirname(fileURLToPath(import.meta.url))),
  onError: (error) => console.error(`picky-agentd control endpoint unavailable: ${error.message}`),
});

// Under the Host, stdout and stderr are the Host's own, which the app reads, so they outlive a Host
// restart. If the reader is gone anyway (the app quit and this daemon has not exited yet), writing
// raises EPIPE, which must not take a live Pickle down with it. This is a safety net, not a path.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (!isBrokenPipeError(error)) throw error;
  });
}

// Before the Pi SDK and its extensions load, which start programs without saying that their windows stay hidden (Windows only).
hideChildWindowsByDefault();

// npm lifecycle scripts inherit this PATH, so they use the daemon's bundled Node.
const { prependNodeBinToPath } = await import("./domain/npm-command.js");
const { pathOf, setPath } = await import("./platform/env.js");
setPath(process.env, prependNodeBinToPath(pathOf(process.env), process.execPath));

await import("./main.js");
