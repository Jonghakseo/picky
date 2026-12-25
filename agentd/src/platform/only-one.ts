/**
 * Lets one process of this computer hold a name, until it gives it up or ends. On Windows the name is a named pipe: the system refuses a
 * second one and removes it with its process, so nothing is left behind to be taken for a live owner, as a pid in a file would be once
 * Windows gives the pid out again. Other systems have no such name; there every caller gets it, and what needs one owner uses a lock file.
 */
import { createServer } from "node:net";
import { usesNamedPipes } from "./local-socket.js";

/** The function that gives the name up, or undefined while another process holds it. `name` may not contain a backslash. */
export async function claimName(name: string, platform: NodeJS.Platform = process.platform): Promise<(() => void) | undefined> {
  if (!usesNamedPipes(platform)) return () => undefined;
  const server = createServer((socket) => socket.destroy());
  return await new Promise((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      // A pipe of another user of this PC answers EACCES.
      if (error.code === "EADDRINUSE" || error.code === "EACCES") resolve(undefined);
      else reject(error);
    });
    server.listen(`\\\\.\\pipe\\${name}`, () => {
      server.unref();
      resolve(() => server.close());
    });
  });
}
