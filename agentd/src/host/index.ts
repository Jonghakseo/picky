import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertSupportedNodeVersion } from "../node-version-guard.js";
import { openProcessControl } from "../platform/process-control.js";
import { hostProcessDetails } from "../process-details.js";

assertSupportedNodeVersion();

// Before the Host takes its lock: another Host asks this endpoint whether the pid in `host.pid` is a Host (Windows only).
openProcessControl({
  role: "host",
  token: () => process.env.PICKY_AGENTD_TOKEN,
  details: () => hostProcessDetails(join(dirname(fileURLToPath(import.meta.url)), "..")),
  onError: (error) => console.error(`picky-host control endpoint unavailable: ${error.message}`),
});

await import("./main.js");
