import net from "node:net";
import { pathToFileURL } from "node:url";
import { chromeEngineSourcePath, chromeSessionID } from "./engine.js";

/**
 * A direct line to Picky's chrome-devtools-mcp daemon: the one message `invoke_tool` of the engine's own `sendCommand`
 * (`daemon/client.js`), sent without the engine's CLI. The Vault needs it because a value put on a command line shows in
 * the same user's `ps`; here it travels on the daemon's socket only.
 *
 * The wire format is the engine's, pinned to its version (`PINNED_ENGINE_VERSION`; a test fails when the engine moves, so the format
 * is looked at again on purpose): one JSON message ended by a NUL byte each way, a connection per message, the answer
 * `{ success, result? (a JSON text), error? }`. The socket path and the check of it are taken from the engine (`daemon/utils.js`),
 * which this file imports by path the way `chromeEngineScript` finds the CLI. `client.js` is not imported: its `sendCommand` logs
 * every message when `NODE_DEBUG=mcp:log` is set, and a value must not reach a log from the Host. Nothing here logs.
 */

const DEFAULT_TIMEOUT_MS = 30_000;

/** The daemon is not running (no socket) or closed the connection without an answer. */
export class EngineUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EngineUnavailableError";
  }
}

/** The tool's answer, reduced to what a caller may look at: whether it failed, its text, and its structured part. */
export interface EngineToolReply {
  isError: boolean;
  text: string;
  structured: unknown;
}

export interface EngineInvokeOptions {
  /** Tests give the socket of a fake daemon. */
  socketPath?: string;
  timeoutMs?: number;
}

/** What this file takes from the engine's `daemon/utils.js`. */
interface EngineDaemonUtils {
  /** The engine's own path rule for a session's socket. */
  getSocketPath(sessionId: string): string;
  /** Throws unless the socket and its folder are this user's, are no links, and the folder lets nobody else in. */
  assertSecureSocketPath(socketPath: string): void;
}

async function engineDaemonUtils(): Promise<EngineDaemonUtils> {
  return (await import(pathToFileURL(chromeEngineSourcePath("daemon", "utils.js")).href)) as EngineDaemonUtils;
}

/**
 * The engine's own check before it connects (`sendCommand`, since 1.15.0). The daemon's folder sits in the shared `/tmp`, so
 * another user of this Mac could have put a socket there first, and a value is about to be written to it. A socket or a folder
 * that is missing is the daemon not running, as a refused connection would say.
 */
function refuseSocketOfSomeoneElse(utils: EngineDaemonUtils, socketPath: string): void {
  try {
    utils.assertSecureSocketPath(socketPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw new EngineUnavailableError(`Chrome's engine is not reachable (${code}).`);
    // The engine's sentence names the path, its owner, and its mode; never a message, since none was sent.
    throw new EngineUnavailableError(`Chrome's engine socket is not safe to use, so nothing was sent. ${error instanceof Error ? error.message : "It failed the engine's check."}`);
  }
}

function exchange(socketPath: string, message: unknown, timeoutMs: number): Promise<{ success?: boolean; result?: unknown; error?: unknown }> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: socketPath });
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (action: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      action();
    };
    const timer = setTimeout(() => finish(() => reject(new EngineUnavailableError("Chrome's engine did not answer in time."))), timeoutMs);
    timer.unref?.();
    socket.on("connect", () => socket.write(`${JSON.stringify(message)}\0`));
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      const all = Buffer.concat(chunks);
      const end = all.indexOf(0);
      if (end === -1) return;
      finish(() => {
        try {
          resolve(JSON.parse(all.toString("utf8", 0, end)) as { success?: boolean; result?: unknown; error?: unknown });
        } catch {
          reject(new EngineUnavailableError("Chrome's engine sent an answer that could not be read."));
        }
      });
    });
    // An error text from the socket names a path and a system error, never a message that was sent.
    socket.on("error", (error: NodeJS.ErrnoException) => finish(() => reject(new EngineUnavailableError(`Chrome's engine is not reachable (${error.code ?? "socket error"}).`))));
    socket.on("close", () => finish(() => reject(new EngineUnavailableError("Chrome's engine closed the connection without an answer."))));
  });
}

/** Asks the daemon to end itself, as the engine's own `stop` does. No daemon is `EngineUnavailableError`. */
export async function stopEngineDaemon(options: EngineInvokeOptions = {}): Promise<void> {
  const utils = await engineDaemonUtils();
  const socketPath = options.socketPath ?? utils.getSocketPath(chromeSessionID());
  refuseSocketOfSomeoneElse(utils, socketPath);
  await exchange(socketPath, { method: "stop" }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
}

/**
 * Calls one engine tool (`fill`, `click`, `list_pages`, ...) and returns its answer. A tool that failed is `isError: true` with the
 * engine's text, not a throw; no daemon is `EngineUnavailableError`. The caller must not put the engine's text in front of an agent
 * before it removed any value it sent: the text can echo what went wrong with an element, and the answer of a snapshot holds a page.
 */
export async function invokeEngineTool(tool: string, args: Record<string, unknown>, options: EngineInvokeOptions = {}): Promise<EngineToolReply> {
  const utils = await engineDaemonUtils();
  const socketPath = options.socketPath ?? utils.getSocketPath(chromeSessionID());
  refuseSocketOfSomeoneElse(utils, socketPath);
  const response = await exchange(socketPath, { method: "invoke_tool", tool, args }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  if (response.success !== true) return { isError: true, text: typeof response.error === "string" ? response.error : "The engine refused the command.", structured: undefined };
  let result: { content?: unknown; structuredContent?: unknown; isError?: unknown };
  try {
    result = JSON.parse(String(response.result)) as typeof result;
  } catch {
    return { isError: true, text: "The engine's answer could not be read.", structured: undefined };
  }
  const text = Array.isArray(result.content)
    ? result.content.flatMap((part: unknown) => (typeof part === "object" && part !== null && (part as { type?: unknown }).type === "text" ? [String((part as { text?: unknown }).text ?? "")] : [])).join("\n")
    : "";
  return { isError: result.isError === true, text, structured: result.structuredContent };
}
