/**
 * The line to Picky's chrome-devtools-mcp daemon (`engine-client.ts`) against a fake daemon on a socket: the message the engine's own
 * `sendCommand` sends, and what comes back. A second block pins the engine's version and the two facts the client rests on, so an
 * engine upgrade makes this file fail until someone has read the new `daemon/client.js` and `daemon/daemon.js` again.
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { testSocketPath } from "../../__tests__/test-socket.js";
import { EngineUnavailableError, invokeEngineTool, stopEngineDaemon } from "./engine-client.js";
import { chromeEnginePackageRoot, PINNED_ENGINE_VERSION } from "./engine.js";

let dir: string;
let socketPath: string;
let server: net.Server | undefined;
let received: unknown[];
const sockets = new Set<net.Socket>();

function listen(onConnection: (socket: net.Socket) => void): Promise<void> {
  server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    onConnection(socket);
  });
  return new Promise((resolve) => { server!.listen(socketPath, resolve); });
}

async function stopServer(): Promise<void> {
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => { if (server) server.close(() => resolve()); else resolve(); });
  server = undefined;
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "ec-"));
  socketPath = testSocketPath(dir, "s");
  received = [];
});
afterEach(async () => {
  await stopServer();
  rmSync(dir, { recursive: true, force: true });
});

/** A daemon that answers every NUL-ended message with `reply(message)` ended by NUL, like the engine's PipeTransport. */
function daemon(reply: (message: unknown) => unknown, options: { split?: boolean } = {}): Promise<void> {
  return listen((socket) => {
      const chunks: Buffer[] = [];
      socket.on("data", (chunk) => {
        chunks.push(chunk);
        const all = Buffer.concat(chunks);
        const end = all.indexOf(0);
        if (end === -1) return;
        const message: unknown = JSON.parse(all.toString("utf8", 0, end));
        received.push(message);
        const payload = `${JSON.stringify(reply(message))}\0`;
        if (options.split) {
          socket.write(payload.slice(0, 10));
          setTimeout(() => { socket.write(payload.slice(10)); socket.end(); }, 5);
        } else {
          socket.write(payload);
          socket.end();
        }
      });
  });
}

const ok = (result: unknown) => ({ success: true, result: JSON.stringify(result) });

describe("invokeEngineTool", () => {
  it("sends one NUL-ended `invoke_tool` message with the tool and its arguments, and reads the text and the structured answer", async () => {
    await daemon(() => ok({ content: [{ type: "text", text: "## Pages" }, { type: "text", text: "1: x" }], structuredContent: { pages: [{ id: 1, url: "https://a.example/" }] } }));
    const reply = await invokeEngineTool("list_pages", {}, { socketPath });

    expect(received).toEqual([{ method: "invoke_tool", tool: "list_pages", args: {} }]);
    expect(reply).toEqual({ isError: false, text: "## Pages\n1: x", structured: { pages: [{ id: 1, url: "https://a.example/" }] } });
  });

  it("sends arguments untouched and reads an answer that arrives in pieces", async () => {
    await daemon(() => ok({ content: [{ type: "text", text: "done" }] }), { split: true });
    const reply = await invokeEngineTool("fill", { pageId: 3, uid: "1_6", value: "p\u00e4ss\0word" }, { socketPath });

    expect(received).toEqual([{ method: "invoke_tool", tool: "fill", args: { pageId: 3, uid: "1_6", value: "p\u00e4ss\0word" } }]);
    expect(reply.text).toBe("done");
  });

  it("returns a tool that failed as an answer with `isError`, and a refused command as one too", async () => {
    await daemon((message) => ((message as { tool: string }).tool === "click"
      ? ok({ content: [{ type: "text", text: "Failed to interact with the element." }], isError: true })
      : { success: false, error: "Unknown method" }));

    expect(await invokeEngineTool("click", {}, { socketPath })).toMatchObject({ isError: true, text: "Failed to interact with the element." });
    expect(await invokeEngineTool("nothing", {}, { socketPath })).toMatchObject({ isError: true, text: "Unknown method" });
  });

  it("says the engine is unavailable when no daemon listens, without naming anything it sent", async () => {
    const error = await invokeEngineTool("fill", { value: "SECRET" }, { socketPath }).then(() => undefined, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(EngineUnavailableError);
    expect((error as Error).message).not.toContain("SECRET");
  });

  // The daemon's folder is in the shared /tmp. The engine's own client checks it before connecting since 1.15.0, and so does this one.
  // A Windows pipe has no folder and no mode, and the engine checks nothing there: the user's name is part of the pipe's.
  it.runIf(process.platform !== "win32")("sends nothing to a socket whose folder other users can enter", async () => {
    await daemon(() => ok({ content: [{ type: "text", text: "done" }] }));
    chmodSync(dir, 0o755);

    const error = await invokeEngineTool("fill", { value: "SECRET" }, { socketPath }).then(() => undefined, (caught: unknown) => caught);

    expect(error).toBeInstanceOf(EngineUnavailableError);
    expect((error as Error).message).toContain("nothing was sent");
    expect((error as Error).message).not.toContain("SECRET");
    expect(received).toEqual([]);
  });

  it("says so when the daemon closes without an answer or answers with something unreadable, and when it is too slow", async () => {
    await listen((socket) => socket.end());
    await expect(invokeEngineTool("x", {}, { socketPath })).rejects.toBeInstanceOf(EngineUnavailableError);
    await stopServer();
    await listen((socket) => { socket.write("not json\0"); });
    await expect(invokeEngineTool("x", {}, { socketPath })).rejects.toBeInstanceOf(EngineUnavailableError);
    await stopServer();
    await listen(() => undefined);
    await expect(invokeEngineTool("x", {}, { socketPath, timeoutMs: 30 })).rejects.toBeInstanceOf(EngineUnavailableError);
  });
});

describe("stopEngineDaemon", () => {
  it("sends the engine's own `stop` message, and says so when no daemon runs", async () => {
    await expect(stopEngineDaemon({ socketPath })).rejects.toBeInstanceOf(EngineUnavailableError);
    await daemon(() => ({ success: true, message: "stopping" }));
    await stopEngineDaemon({ socketPath });
    expect(received).toEqual([{ method: "stop" }]);
  });
});

describe("the engine this client was written against", () => {
  const root = chromeEnginePackageRoot();

  it("is the pinned version: a new one means reading daemon/client.js (sendCommand), daemon/daemon.js (invoke_tool), and McpResponse.js (truncateTitle, which cli/chrome-cli.ts reads back) again", () => {
    const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version: string };
    expect(version).toBe(PINNED_ENGINE_VERSION);
  });
});
