import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertSupportedNodeVersion } from "../node-version-guard.js";
import { readControlKey } from "../platform/control-key.js";
import { hideChildWindowsByDefault } from "../platform/hidden-child-windows.js";
import { openProcessControl, takeControlId } from "../platform/process-control.js";
import { hostProcessDetails, supportDirOf } from "../process-details.js";

assertSupportedNodeVersion();

// Before the Host takes its lock: another Host asks this endpoint whether the pid in `host.pid` is a Host (Windows only).
// It picks its own name and records it with the lock. One in the environment is that of a daemon this Host was started from.
takeControlId();
openProcessControl({
  role: "host",
  key: () => readControlKey(supportDirOf()),
  details: () => hostProcessDetails(join(dirname(fileURLToPath(import.meta.url)), "..")),
  onError: (error) => console.error(`picky-host control endpoint unavailable: ${error.message}`),
});

// Before the Host's modules load, some of which start programs without saying that their windows stay hidden (Windows only).
hideChildWindowsByDefault();

await import("./main.js");
