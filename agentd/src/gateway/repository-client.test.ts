/**
 * The gateway's repository client against a scripted Host: what a phone's Git question turns into on the wire, and the five ways
 * it ends (final part, command error, link drop, time limit, malformed answer).
 */
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { DaemonLink } from "./daemon-link.js";
import { queryRepository, RepositoryClientError, runRepositoryRemote } from "./repository-client.js";

interface Command {
  id: string;
  type: string;
  [key: string]: unknown;
}

interface FakeHost {
  url: string;
  received: Command[];
  /** Sockets of the link, for a test that drops the connection. */
  sockets: Set<WebSocket>;
  close: () => Promise<void>;
}

async function startHost(onCommand: (command: Command, socket: WebSocket) => void): Promise<FakeHost> {
  const received: Command[] = [];
  const sockets = new Set<WebSocket>();
  const wsServer = new WebSocketServer({ noServer: true });
  wsServer.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.send(JSON.stringify({ type: "hello" }));
    socket.on("message", (data) => {
      const command = JSON.parse(data.toString()) as Command;
      if (command.type === "registerAppCapabilities") {
        socket.send(JSON.stringify({ type: "sessionProjectionBootstrapComplete", epoch: "host-1", bootstrapId: command.id, sessionIds: [] }));
        socket.send(JSON.stringify({ type: "ack", commandId: command.id }));
        return;
      }
      received.push(command);
      onCommand(command, socket);
    });
  });
  const server: Server = createServer();
  server.on("upgrade", (request, socket, head) => {
    wsServer.handleUpgrade(request, socket, head, (ws) => wsServer.emit("connection", ws, request));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `ws://127.0.0.1:${port}`,
    received,
    sockets,
    close: () => new Promise<void>((done) => {
      for (const socket of wsServer.clients) socket.terminate();
      wsServer.close();
      server.close(() => done());
    }),
  };
}

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function connectedLink(host: FakeHost): Promise<DaemonLink> {
  const link = new DaemonLink(host.url, "token", {
    onSnapshot: () => {},
    onTransaction: () => {},
    onEvent: () => {},
    onConnectionChange: () => {},
  }, "test-host", ["sessionProjectionV2", "repository"]);
  cleanups.push(() => link.stop());
  link.start();
  const deadline = Date.now() + 10_000;
  while (!link.connected && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(link.connected).toBe(true);
  return link;
}

const result = (commandId: string, part: number, final: boolean, body: string, fingerprint?: string) =>
  JSON.stringify({ type: "repositoryResult", commandId, part, final, body, ...(fingerprint ? { fingerprint } : {}) });

const SUMMARY = { kind: "summary", repositoryName: "picky", branchName: "main", hasUncommittedChanges: false, insertions: 0, deletions: 0, aheadCount: 0, behindCount: 0 };

async function failure(promise: Promise<unknown>): Promise<RepositoryClientError> {
  const error = await promise.then(() => undefined, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(RepositoryClientError);
  return error as RepositoryClientError;
}

describe("queryRepository", () => {
  it("sends the question under its own id and joins the parts of the answer in order", async () => {
    const text = JSON.stringify(SUMMARY);
    const host = await startHost((command, socket) => {
      socket.send(result(command.id, 0, false, text.slice(0, 20)));
      socket.send(result(command.id, 1, true, text.slice(20), "fingerprint-1"));
    });
    cleanups.push(() => host.close());
    const link = await connectedLink(host);

    const answer = await queryRepository(link, "/work/picky", { kind: "summary" });

    expect(answer).toEqual({ document: SUMMARY, fingerprint: "fingerprint-1" });
    expect(host.received).toHaveLength(1);
    expect(host.received[0]).toMatchObject({ type: "queryRepository", cwd: "/work/picky", query: { kind: "summary" } });
  });

  it("answers two questions at once by their own ids", async () => {
    const held: Array<{ command: Command; socket: WebSocket }> = [];
    const host = await startHost((command, socket) => { held.push({ command, socket }); });
    cleanups.push(() => host.close());
    const link = await connectedLink(host);

    const first = queryRepository(link, "/work/one", { kind: "summary" });
    const second = queryRepository(link, "/work/two", { kind: "summary" });
    await waitUntil(() => held.length === 2);
    // The Host answers the second question first.
    held[1]?.socket.send(result(held[1].command.id, 0, true, JSON.stringify({ ...SUMMARY, repositoryName: "two" }), "f2"));
    held[0]?.socket.send(result(held[0].command.id, 0, true, JSON.stringify({ ...SUMMARY, repositoryName: "one" }), "f1"));

    expect((await first).document).toMatchObject({ repositoryName: "one" });
    expect((await second).document).toMatchObject({ repositoryName: "two" });
  });

  it("fails as macOffline when the Host says the repository service is not there, without keeping its text", async () => {
    const host = await startHost((command, socket) => {
      socket.send(JSON.stringify({ type: "error", commandId: command.id, code: "repositoryUnavailable", message: "worker died in /Users/secret/elsewhere" }));
    });
    cleanups.push(() => host.close());
    const link = await connectedLink(host);

    const error = await failure(queryRepository(link, "/work/picky", { kind: "summary" }));
    expect(error.code).toBe("macOffline");
    expect(error.message).not.toContain("/Users/secret");
  });

  it("fails as rejected when the Host refuses the command", async () => {
    const host = await startHost((command, socket) => {
      socket.send(JSON.stringify({ type: "error", commandId: command.id, code: "invalidCommand", message: "bad folder /Users/secret" }));
    });
    cleanups.push(() => host.close());
    const link = await connectedLink(host);

    const error = await failure(queryRepository(link, "/work/picky", { kind: "summary" }));
    expect(error.code).toBe("rejected");
    expect(error.message).not.toContain("/Users/secret");
  });

  it("fails every waiting question as macOffline when the link to the Host drops", async () => {
    const host = await startHost(() => {});
    cleanups.push(() => host.close());
    const link = await connectedLink(host);

    const first = failure(queryRepository(link, "/work/one", { kind: "summary" }));
    const second = failure(queryRepository(link, "/work/two", { kind: "summary" }));
    await waitUntil(() => host.received.length === 2);
    for (const socket of host.sockets) socket.terminate();

    expect((await first).code).toBe("macOffline");
    expect((await second).code).toBe("macOffline");
  });

  it("fails as macOffline at once when the link is not connected, sending nothing", async () => {
    const host = await startHost(() => {});
    cleanups.push(() => host.close());
    const link = new DaemonLink(host.url, "token", { onSnapshot: () => {}, onTransaction: () => {}, onEvent: () => {}, onConnectionChange: () => {} }, "idle");

    const error = await failure(queryRepository(link, "/work/picky", { kind: "summary" }));
    expect(error.code).toBe("macOffline");
    expect(host.received).toEqual([]);
  });

  it("times out, tells the Host to cancel, and drops the late answer and the late error", async () => {
    let asked: { command: Command; socket: WebSocket } | undefined;
    const host = await startHost((command, socket) => {
      if (command.type === "queryRepository") asked = { command, socket };
    });
    cleanups.push(() => host.close());
    const unhandled: unknown[] = [];
    const record = (reason: unknown): void => { unhandled.push(reason); };
    process.on("unhandledRejection", record);
    cleanups.push(() => void process.off("unhandledRejection", record));
    const link = await connectedLink(host);

    const error = await failure(queryRepository(link, "/work/picky", { kind: "summary" }, 50));
    expect(error.code).toBe("timeout");

    await waitUntil(() => host.received.some((command) => command.type === "cancelRepositoryQuery"));
    const cancel = host.received.find((command) => command.type === "cancelRepositoryQuery");
    expect(cancel?.commandId).toBe(asked?.command.id);

    // The Host's late part and a late refusal for the ended question reach nothing: no throw, no effect on a new question.
    asked?.socket.send(result(asked.command.id, 0, true, JSON.stringify(SUMMARY), "late"));
    asked?.socket.send(JSON.stringify({ type: "error", commandId: asked.command.id, code: "repositoryUnavailable", message: "late" }));
    host.received.length = 0;
    const next = queryRepository(link, "/work/picky", { kind: "summary" });
    await waitUntil(() => host.received.length === 1);
    asked?.socket.send(result(host.received[0]?.id ?? "", 0, true, JSON.stringify(SUMMARY), "fresh"));
    expect((await next).fingerprint).toBe("fresh");
    expect(unhandled).toEqual([]);
  });

  it("refuses an answer whose parts are out of order and cancels the question", async () => {
    const host = await startHost((command, socket) => {
      if (command.type === "queryRepository") socket.send(result(command.id, 1, true, "{}", "f"));
    });
    cleanups.push(() => host.close());
    const link = await connectedLink(host);

    const error = await failure(queryRepository(link, "/work/picky", { kind: "summary" }));
    expect(error.code).toBe("rejected");
    await waitUntil(() => host.received.some((command) => command.type === "cancelRepositoryQuery"));
  });
});

describe("runRepositoryRemote", () => {
  const remoteResult = (commandId: string, exitCode: number) => JSON.stringify({ type: "repositoryRemoteResult", commandId, exitCode, output: "To github.com:secret/repo.git" });

  it("sends the folder and action under its own id and resolves with the exit code, never git's output", async () => {
    const host = await startHost((command, socket) => { socket.send(remoteResult(command.id, 0)); });
    cleanups.push(() => host.close());
    const link = await connectedLink(host);

    const outcome = await runRepositoryRemote(link, "/work/picky", "push");

    expect(outcome).toEqual({ kind: "finished", exitCode: 0 });
    expect(host.received[0]).toMatchObject({ type: "runRepositoryRemote", cwd: "/work/picky", action: "push" });
  });

  it("reports a failing git as finished with its exit code", async () => {
    const host = await startHost((command, socket) => { socket.send(remoteResult(command.id, 1)); });
    cleanups.push(() => host.close());
    const link = await connectedLink(host);

    await expect(runRepositoryRemote(link, "/work/picky", "pull")).resolves.toEqual({ kind: "finished", exitCode: 1 });
  });

  it("is unknown, not a failure, when the wait runs out, and never tells the Host to cancel the push", async () => {
    const host = await startHost(() => {});
    cleanups.push(() => host.close());
    const link = await connectedLink(host);

    await expect(runRepositoryRemote(link, "/work/picky", "push", 50)).resolves.toEqual({ kind: "unknown" });
    // A query sent after it on the same link, left unanswered until its own time limit cancels it: every frame the
    // push could have sent has reached the Host by then.
    await expect(queryRepository(link, "/work/picky", { kind: "summary" }, 50)).rejects.toMatchObject({ code: "timeout" });
    await waitUntil(() => host.received.some((command) => command.type === "cancelRepositoryQuery"));
    expect(host.received.map((command) => command.type)).toEqual(["runRepositoryRemote", "queryRepository", "cancelRepositoryQuery"]);
  });

  it("is unknown when the Host's worker died under it or the link dropped, and a failure when the Host refused it", async () => {
    const died = await startHost((command, socket) => {
      socket.send(JSON.stringify({ type: "error", commandId: command.id, code: "repositoryUnavailable", message: "worker died" }));
    });
    cleanups.push(() => died.close());
    await expect(runRepositoryRemote(await connectedLink(died), "/work/picky", "push")).resolves.toEqual({ kind: "unknown" });

    const refused = await startHost((command, socket) => {
      socket.send(JSON.stringify({ type: "error", commandId: command.id, code: "invalidCommand", message: "bad folder" }));
    });
    cleanups.push(() => refused.close());
    await expect(runRepositoryRemote(await connectedLink(refused), "/work/picky", "push")).resolves.toEqual({ kind: "finished", exitCode: -1 });

    const dropped = await startHost(() => {});
    cleanups.push(() => dropped.close());
    const link = await connectedLink(dropped);
    const pending = runRepositoryRemote(link, "/work/picky", "push");
    await waitUntil(() => dropped.received.length === 1);
    for (const socket of dropped.sockets) socket.terminate();
    await expect(pending).resolves.toEqual({ kind: "unknown" });
  });

  it("fails as macOffline, sending nothing, when the link is not connected", async () => {
    const host = await startHost(() => {});
    cleanups.push(() => host.close());
    const link = new DaemonLink(host.url, "token", { onSnapshot: () => {}, onTransaction: () => {}, onEvent: () => {}, onConnectionChange: () => {} }, "idle");

    const error = await failure(runRepositoryRemote(link, "/work/picky", "push"));
    expect(error.code).toBe("macOffline");
    expect(host.received).toEqual([]);
  });
});

async function waitUntil(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
