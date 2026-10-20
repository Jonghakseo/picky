import { assertSupportedNodeVersion } from "../node-version-guard.js";

assertSupportedNodeVersion();

await import("./main.js");
