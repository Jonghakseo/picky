import { createHash } from "node:crypto";
import { join } from "node:path";
import { usesNamedPipes } from "../platform/local-socket.js";

/** Where a test's local server listens: a socket file in `folder`, and on Windows a named pipe whose name is unique to the folder. */
export function testSocketPath(folder: string, name: string): string {
  const file = join(folder, `${name}.sock`);
  return usesNamedPipes() ? `\\\\.\\pipe\\picky-test-${createHash("sha256").update(file).digest("hex").slice(0, 16)}` : file;
}
