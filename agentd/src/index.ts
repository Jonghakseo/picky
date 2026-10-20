import { assertSupportedNodeVersion } from "./node-version-guard.js";

assertSupportedNodeVersion();

// Under the Host, stdout and stderr are the Host's own, which the app reads, so they outlive a Host
// restart. If the reader is gone anyway (the app quit and this daemon has not exited yet), writing
// raises EPIPE, which must not take a live Pickle down with it. This is a safety net, not a path.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
  });
}

// npm lifecycle scripts inherit this PATH, so they use the daemon's bundled Node.
const { prependNodeBinToPath } = await import("./domain/npm-command.js");
process.env.PATH = prependNodeBinToPath(process.env.PATH, process.execPath);

await import("./main.js");
