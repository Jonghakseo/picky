import { mkdtempSync, rmSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ControlledProcesses, controlDirPrefix, hang, KEY, windowsSeams } from "./__tests__/controlled-process.js";
import { CONTROL_ID_ENV, controlPipePath, forceKill, identifyProcess, newControlId, parseControlMovedLine, requestTermination, takeControlId, TERMINATED_BEFORE_HANDLER_EXIT_CODE, type ProcessControlSeams } from "./process-control.js";

describe("the Windows control endpoint", { timeout: 60_000 }, () => {
  let dir: string;
  let seams: ProcessControlSeams;
  let processes: ControlledProcesses;
  let controlId: string;
  const servers: Server[] = [];

  beforeEach(() => {
    dir = mkdtempSync(controlDirPrefix());
    seams = { ...windowsSeams(dir), timeoutMs: 5_000 };
    processes = new ControlledProcesses(dir);
    controlId = newControlId();
  });
  afterEach(async () => {
    processes.stop();
    for (const server of servers.splice(0)) server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const pipe = (id: string): string => (seams.pipePath ?? controlPipePath)(id);

  /** Another program that serves the recorded name. */
  async function squat(id: string, onSocket: (socket: Socket) => void): Promise<void> {
    const server = createServer((socket) => { socket.on("error", () => {}); onSocket(socket); });
    servers.push(server);
    await new Promise<void>((done) => server.listen(pipe(id), done));
  }

  it("says who runs behind the recorded name, without the key", async () => {
    const child = await processes.start({ role: "daemon", controlId, details: { mode: "child", sessionId: "s1", supportDir: "/support", buildId: "b1" } });
    const identity = await identifyProcess({ role: "daemon", pid: child.pid, controlId, key: KEY }, seams);
    expect(identity).toMatchObject({ role: "daemon", pid: child.pid, entryPath: child.entry, execPath: process.execPath, mode: "child", sessionId: "s1", supportDir: "/support", buildId: "b1" });
    expect(JSON.stringify(identity)).not.toContain(KEY);
    // The same name for another pid or role is not the recorded process.
    expect(await identifyProcess({ role: "daemon", pid: child.pid + 1, controlId, key: KEY }, seams)).toBe("unverified");
    expect(await identifyProcess({ role: "host", pid: child.pid, controlId, key: KEY }, seams)).toBe("unverified");
  });

  it("refuses to terminate for another folder's key, and runs the handler once for its own", async () => {
    const child = await processes.start({ role: "host", controlId, body: `control.installTerminationHandler(() => { console.log("handler"); setTimeout(() => process.exit(0), 500); }, seams);` });
    const target = { role: "host" as const, pid: child.pid, controlId };
    expect(await requestTermination({ ...target, key: "wrong" }, seams)).toBe("refused");
    expect(child.lines()).toEqual(["up"]);

    expect(await Promise.all([requestTermination({ ...target, key: KEY }, seams), requestTermination({ ...target, key: KEY }, seams)])).toEqual(["delivered", "delivered"]);
    expect(await child.exited).toBe(0);
    expect(child.lines()).toEqual(["up", "handler"]);
  });

  it("runs the handler too when the console window is closed", async () => {
    // Node reports that as SIGHUP; no test can close a window, so the process gets the event itself.
    const child = await processes.start({ role: "host", controlId, body: `control.installTerminationHandler(() => process.exit(7), seams); setTimeout(() => process.emit("SIGHUP"), 100);` });
    expect(await child.exited).toBe(7);
  });

  it("ends a process that has no handler yet, as SIGTERM's default action does", async () => {
    const child = await processes.start({ role: "daemon", controlId });
    expect(await requestTermination({ role: "daemon", pid: child.pid, controlId, key: KEY }, seams)).toBe("delivered");
    expect(await child.exited).toBe(TERMINATED_BEFORE_HANDLER_EXIT_CODE);
  });

  it("reports a dead process, and one nothing was recorded for, at once", async () => {
    const child = await processes.start({ role: "host", controlId });
    forceKill(child.pid);
    await child.exited;
    const startedAt = Date.now();
    expect(await identifyProcess({ role: "host", pid: child.pid, controlId, key: KEY }, seams)).toBe("no-endpoint");
    expect(await requestTermination({ role: "host", pid: child.pid, controlId, key: KEY }, seams)).toBe("no-endpoint");
    expect(await identifyProcess({ role: "host", pid: child.pid, key: KEY }, seams)).toBe("no-endpoint");
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });

  it("tells a process that is too busy to answer from one that is gone", async () => {
    const child = await processes.start({ role: "host", controlId, body: hang() });
    expect(await identifyProcess({ role: "host", pid: child.pid, controlId, key: KEY }, { ...seams, timeoutMs: 300 })).toBe("unanswered");
    expect(await requestTermination({ role: "host", pid: child.pid, controlId, key: KEY }, { ...seams, timeoutMs: 300 })).toBe("unanswered");
  });

  it("does not believe a program that took the name and answers", async () => {
    const identity = JSON.stringify({ role: "daemon", pid: 42, startedAt: "2026-01-01T00:00:00.000Z", entryPath: "x", execPath: "y" });
    for (const answer of ['{"ok":true}', JSON.stringify({ v: 1, identity, nonce: "n", proof: "guessed" }), "not json", "x".repeat(100_000)]) {
      const id = newControlId();
      await squat(id, (socket) => socket.on("data", () => socket.write(`${answer}\n`)));
      expect(await identifyProcess({ role: "daemon", pid: 42, controlId: id, key: KEY }, seams)).toBe("unverified");
      expect(await requestTermination({ role: "daemon", pid: 42, controlId: id, key: KEY }, seams)).toBe("refused");
    }
  });

  it("gives up on an answer that never ends", async () => {
    await squat(controlId, (socket) => {
      const flood = setInterval(() => socket.write("x".repeat(1_000)), 1);
      socket.on("close", () => clearInterval(flood));
    });
    expect(await identifyProcess({ role: "daemon", pid: 42, controlId, key: KEY }, seams)).toBe("unverified");
  });

  /** Sends lines as they are and collects the answers until the other side closes. */
  function talk(onAnswer: (answers: string[], send: (line: string) => void) => void, first: string): Promise<string[]> {
    return new Promise((resolve) => {
      const socket = connect(pipe(controlId));
      const answers: string[] = [];
      let buffer = "";
      socket.setEncoding("utf8");
      socket.on("connect", () => socket.write(`${first}\n`));
      socket.on("data", (chunk: string) => {
        buffer += chunk;
        for (let newline = buffer.indexOf("\n"); newline !== -1; newline = buffer.indexOf("\n")) {
          answers.push(buffer.slice(0, newline));
          buffer = buffer.slice(newline + 1);
          onAnswer(answers, (line) => socket.write(`${line}\n`));
        }
      });
      socket.on("error", () => {});
      socket.on("close", () => resolve(answers));
    });
  }

  it("does not stop for a stop request that was recorded and is sent again", async () => {
    // A relay between the asker and the process records what the asker says.
    const child = await processes.start({ role: "daemon", controlId, body: `control.installTerminationHandler(() => { console.log("handler"); }, seams);` });
    const relayId = newControlId();
    const recorded: string[] = [];
    await squat(relayId, (socket) => {
      const upstream = connect(pipe(controlId));
      upstream.on("error", () => {});
      socket.on("data", (chunk: Buffer) => { recorded.push(...chunk.toString().trim().split("\n")); upstream.write(chunk); });
      upstream.on("data", (chunk: Buffer) => socket.write(chunk));
    });
    expect(await requestTermination({ role: "daemon", pid: child.pid, controlId: relayId, key: KEY }, seams)).toBe("delivered");
    await expect.poll(child.lines).toEqual(["up", "handler"]);
    expect(recorded).toHaveLength(2);

    const answers = await talk((all, send) => { if (all.length === 1) send(recorded[1] as string); }, recorded[0] as string);
    expect(JSON.parse(answers[1] as string)).toEqual({ ok: false });
  });

  it("drops a request that is too long, and stays reachable", async () => {
    const child = await processes.start({ role: "daemon", controlId });
    expect(await talk(() => {}, "x".repeat(100_000))).toEqual([]);
    expect(await identifyProcess({ role: "daemon", pid: child.pid, controlId, key: KEY }, seams)).toMatchObject({ pid: child.pid });
  });

  it("takes another name when its own is taken, and says which", async () => {
    await squat(controlId, () => {});
    const child = await processes.start({ role: "daemon", controlId });
    const moved = parseControlMovedLine(child.lines()[0] as string);
    expect(moved).toMatch(/^[0-9a-f]{32}$/);
    expect(moved).not.toBe(controlId);
    expect(await identifyProcess({ role: "daemon", pid: child.pid, controlId: moved, key: KEY }, seams)).toMatchObject({ pid: child.pid });
  });

  it("takes the id its starter chose out of the environment, so no program it starts claims the name", () => {
    const env = { [CONTROL_ID_ENV]: controlId, OTHER: "1" };
    expect(takeControlId(env)).toBe(controlId);
    expect(env).toEqual({ OTHER: "1" });
    expect(takeControlId({ [CONTROL_ID_ENV]: "..\\evil" })).toBeUndefined();
  });

  it("is a pipe of the Picky daemon by its name", () => {
    expect(controlPipePath("0123456789abcdef0123456789abcdef")).toBe("\\\\.\\pipe\\picky-agentd-0123456789abcdef0123456789abcdef");
  });
});
