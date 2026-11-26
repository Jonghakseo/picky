import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { PickyCliAbortedError, PickyCliConnectionError, sendCommand, sendCommandAndWaitForReply } from "./ws-client.js";

let server: WebSocketServer | undefined;
afterEach(async () => {
  const closing = server;
  server = undefined;
  if (!closing) return;
  for (const client of closing.clients) client.terminate();
  await new Promise<void>((resolve) => { closing.close(() => resolve()); });
});

async function listen(onCommand: (socket: WebSocket, command: { id: string; type: string }) => void) {
  server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => { server!.once("listening", resolve); });
  const closed: number[] = [];
  server.on("connection", (socket) => {
    socket.on("message", (data) => onCommand(socket, JSON.parse(String(data)) as { id: string; type: string }));
    socket.on("close", () => closed.push(1));
  });
  const port = (server.address() as { port: number }).port;
  return { connection: { url: `ws://127.0.0.1:${port}`, token: "t", port, appSupportDir: "/support" }, closed };
}

const anyReply = { matchEvent: (event: { type: string }) => (event.type === "ack" ? event : null), timeoutMs: 30_000 };

describe("sendCommand", () => {
  // A Task worker's Vault call waits for the user; closing the connection is how the daemon learns the worker gave up.
  it("stops waiting when its signal aborts, and closes the connection so the daemon knows", async () => {
    let received!: () => void;
    const got = new Promise<void>((resolve) => { received = resolve; });
    const { connection, closed } = await listen(() => received());
    const stop = new AbortController();

    const pending = sendCommand(connection, { type: "runTaskVaultTool" }, { ...anyReply, signal: stop.signal });
    await got;
    stop.abort();

    await expect(pending).rejects.toBeInstanceOf(PickyCliAbortedError);
    await expect.poll(() => closed.length).toBe(1);
  });

  it("sends nothing for a signal that had already aborted", async () => {
    const { connection } = await listen(() => { throw new Error("no command should arrive"); });
    const stop = new AbortController();
    stop.abort();
    await expect(sendCommand(connection, { type: "runTaskVaultTool" }, { ...anyReply, signal: stop.signal })).rejects.toBeInstanceOf(PickyCliAbortedError);
  });

  it("fails at once when the daemon goes away before it answers, instead of waiting out the time limit", async () => {
    const { connection } = await listen((socket) => socket.close());
    const failure = await sendCommand(connection, { type: "whoami" }, anyReply).then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(PickyCliConnectionError);
    expect((failure as PickyCliConnectionError).commandSent).toBe(true);
  });
});

describe("sendCommand without a deadline", () => {
  afterEach(() => { vi.useRealTimers(); });

  // `picky pickle-wait` without --timeout waits as long as the Pickle works.
  it("keeps waiting past the default ten seconds when timeoutMs is null", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let received!: (socket: WebSocket, id: string) => void;
    const got = new Promise<{ socket: WebSocket; id: string }>((resolve) => { received = (socket, id) => resolve({ socket, id }); });
    const { connection } = await listen((socket, command) => received(socket, command.id));

    let settled = false;
    const pending = sendCommand(connection, { type: "awaitPickleSessionTerminal" }, { ...anyReply, timeoutMs: null }).finally(() => { settled = true; });
    const { socket, id } = await got;
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(settled).toBe(false);

    socket.send(JSON.stringify({ type: "ack", commandId: id }));
    await expect(pending).resolves.toMatchObject({ type: "ack" });
  });
});

describe("sendCommandAndWaitForReply", () => {
  afterEach(() => { vi.useRealTimers(); });

  const waitOptions = {
    matchAck: (event: { type: string }) => (event.type === "ack" ? event : null),
    matchReply: (event: { type: string; text?: string }) => (event.type === "reply" ? event.text ?? "" : null),
  };

  // `picky pickle-create --wait` promises to stay until the Pickle finishes; a Pickle can work for hours.
  it("keeps waiting for the reply long after the ack, with no deadline of its own", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let acked!: (socket: WebSocket) => void;
    const ackSent = new Promise<WebSocket>((resolve) => { acked = resolve; });
    const { connection } = await listen((socket, command) => {
      socket.send(JSON.stringify({ type: "ack", commandId: command.id }), () => acked(socket));
    });

    let settled = false;
    const pending = sendCommandAndWaitForReply(connection, { type: "createPickleFromExternal" }, waitOptions).finally(() => { settled = true; });
    const socket = await ackSent;
    // Let the client read the ack before time moves, so the ack deadline is the one that gets cleared.
    await vi.waitFor(() => { expect(vi.getTimerCount()).toBe(0); });

    await vi.advanceTimersByTimeAsync(6 * 60 * 60_000);
    expect(settled).toBe(false);

    socket.send(JSON.stringify({ type: "reply", text: "done after six hours" }));
    await expect(pending).resolves.toMatchObject({ replyText: "done after six hours" });
  });

  it("stops waiting when Picky closes the connection before the reply", async () => {
    const { connection } = await listen((socket, command) => {
      socket.send(JSON.stringify({ type: "ack", commandId: command.id }), () => socket.close());
    });
    const failure = await sendCommandAndWaitForReply(connection, { type: "createPickleFromExternal" }, waitOptions)
      .then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(PickyCliConnectionError);
    expect((failure as Error).message).toContain("closed before the reply to createPickleFromExternal");
  });

  // `pickle-followup --wait` with a follow-up that started no turn: the ack already carries the final answer.
  it("resolves with the reply read from the ack and sends no follow-up command", async () => {
    const received: string[] = [];
    const { connection } = await listen((socket, command) => {
      received.push(command.type);
      socket.send(JSON.stringify({ type: "ack", commandId: command.id, text: "already done" }));
    });
    const result = await sendCommandAndWaitForReply(connection, { type: "controlPickle" }, {
      ...waitOptions,
      replyFromAck: (ack: { type: string; text?: string }) => ack.text ?? null,
      afterAck: () => ({ type: "awaitPickleSessionTerminal" }),
    });
    expect(result.replyText).toBe("already done");
    expect(received).toEqual(["controlPickle"]);
  });
});
