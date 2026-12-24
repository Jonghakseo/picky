import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AcceptedWork, HostRetirement, refusesWhileRetiring } from "./host-retirement.js";
import type { HostWork } from "./lifecycle-protocol.js";

const busy: HostWork = { runningPickles: 1, mainTurnRunning: false, runningTasks: 0 };
const idle: HostWork = { runningPickles: 0, mainTurnRunning: false, runningTasks: 0 };

describe("HostRetirement", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function make(reads: Array<HostWork | Error>) {
    const exit = vi.fn();
    const readWork = vi.fn(async () => {
      const next = reads.length > 1 ? reads.shift()! : reads[0]!;
      if (next instanceof Error) throw next;
      return next;
    });
    return { retirement: new HostRetirement({ readWork, exit, pollMs: 100 }), exit, readWork };
  }

  it("serves until asked, then waits while work runs and exits once after two reads with none left", async () => {
    const { retirement, exit } = make([busy, busy, idle, idle]);
    expect(retirement.retiring).toBe(false);

    retirement.retire("idle");
    expect(retirement.retiring).toBe(true);
    await vi.advanceTimersByTimeAsync(250);
    expect(exit).not.toHaveBeenCalled();
    expect(retirement.lastWork).toEqual(idle);

    await vi.advanceTimersByTimeAsync(100);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(retirement.state).toBe("exiting");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it("does not take a read that failed, or a single idle read between busy ones, for idle", async () => {
    const { retirement, exit } = make([idle, new Error("primary did not answer"), idle, busy, idle, busy]);
    retirement.retire("idle");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(exit).not.toHaveBeenCalled();
  });

  it("stops at once for now, also while waiting for idle, and ignores what comes after", async () => {
    const { retirement, exit } = make([busy]);
    retirement.retire("idle");
    await vi.advanceTimersByTimeAsync(150);
    retirement.retire("now");
    expect(exit).toHaveBeenCalledTimes(1);
    retirement.retire("idle");
    retirement.retire("now");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(exit).toHaveBeenCalledTimes(1);
  });
});

describe("refusesWhileRetiring", () => {
  it("refuses what starts a Pickle, a turn, the main agent's turn, or a Task", () => {
    for (const frame of [
      { type: "createEmptyPickleSession" },
      { type: "createPickleFromExternal" },
      { type: "createTask" },
      { type: "followUp", sessionId: "s" },
      { type: "controlPickle", pickleAction: "followUp", sessionId: "s" },
      { type: "routeTask" },
      { type: "submitMainFromExternal" },
      { type: "runScheduledJob" },
      { type: "controlMainTask", action: "resume" },
      { type: "resolveMainDelegation", choice: "task" },
    ]) expect(refusesWhileRetiring(frame), frame.type).toBe(true);
  });

  it("lets through what reads, answers, or stops running work", () => {
    for (const frame of [
      { type: "registerAppCapabilities" },
      { type: "abort", sessionId: "s" },
      { type: "controlPickle", pickleAction: "abort", sessionId: "s" },
      { type: "answerExtensionUi", sessionId: "s" },
      { type: "abortMainAgent" },
      { type: "controlMainTask", action: "stop" },
      { type: "resolveMainDelegation", choice: "cancel" },
      { type: "getPickle", sessionId: "s" },
      { type: "setSessionArchived", sessionId: "s", archived: true },
    ]) expect(refusesWhileRetiring(frame), frame.type).toBe(false);
  });
});

describe("HostRetirement stopped for another reason", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("does not read again or exit 75 after the Host began stopping while a read was in flight", async () => {
    let release!: (work: HostWork) => void;
    const exit = vi.fn();
    const readWork = vi.fn(() => new Promise<HostWork>((done) => { release = done; }));
    const retirement = new HostRetirement({ readWork, exit, pollMs: 100 });
    retirement.retire("idle");
    retirement.stop();
    release(idle);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(readWork).toHaveBeenCalledTimes(1);
    retirement.retire("now");
    expect(exit).not.toHaveBeenCalled();
  });
});

describe("AcceptedWork", () => {
  it("counts a creation until its ack and a Cron job's Task until its result, and forgets a closed connection's", () => {
    const work = new AcceptedWork();
    const app = {};
    const cron = {};
    work.noteCommand(app, { id: "c1", type: "createEmptyPickleSession" });
    work.noteCommand(app, { id: "f1", type: "followUp" });
    work.noteCommand(cron, { id: "r1", type: "runScheduledJob" });
    expect(work.counts()).toEqual({ pickles: 1, tasks: 1 });

    work.noteSent(cron, JSON.stringify({ type: "ack", commandId: "r1" }));
    work.noteSent(app, JSON.stringify({ type: "pickleSessionUpdated", commandId: "c1" }));
    expect(work.counts()).toEqual({ pickles: 1, tasks: 1 });

    work.noteSent(app, JSON.stringify({ type: "ack", commandId: "c1" }));
    expect(work.counts()).toEqual({ pickles: 0, tasks: 1 });
    work.noteSent(cron, JSON.stringify({ type: "scheduledJobResult", commandId: "r1", ok: true }));
    expect(work.counts()).toEqual({ pickles: 0, tasks: 0 });

    work.noteCommand(cron, { id: "r2", type: "runScheduledJob" });
    work.closed(cron);
    expect(work.counts()).toEqual({ pickles: 0, tasks: 0 });
  });
});

describe("lingering daemons", () => {
  it("keeps only drops whose process still runs one of our daemon entries", async () => {
    const { lingeringEntries, runsOurDaemonEntry } = await import("./lingering-daemons.js");
    const places = { daemonEntry: "/work/picky/agentd/src/index.ts", supportDir: "/Users/u/Library/Application Support/Picky" };
    expect(runsOurDaemonEntry("node --import tsx /work/picky/agentd/src/index.ts", places)).toBe(true);
    expect(runsOurDaemonEntry("/Users/u/Library/Application Support/Picky/Runtime/0.20+a/agentd-runtime/bin/node /Users/u/Library/Application Support/Picky/Runtime/0.20+a/agentd/dist/index.js", places)).toBe(true);
    expect(runsOurDaemonEntry("/Applications/Picky.app/Contents/Resources/agentd-runtime/bin/node /Applications/Picky.app/Contents/Resources/agentd/dist/index.js", places)).toBe(true);
    // Another program that took a recorded pid: an MCP server or a project's dev server of the same shape.
    expect(runsOurDaemonEntry("node /Users/u/project/dist/index.js", places)).toBe(false);
    expect(runsOurDaemonEntry("node /Users/u/Library/Application Support/Picky/Runtime/x/other/dist/index.js", places)).toBe(false);

    const primary = { role: "primary" as const, pid: 10, ready: true };
    const child = { role: "child" as const, pid: 11, sessionId: "s", cwd: "/", generation: 1 };
    const gone = { role: "child" as const, pid: 12, sessionId: "t", cwd: "/", generation: 1 };
    const recycled = { role: "child" as const, pid: 13, sessionId: "u", cwd: "/", generation: 1 };
    const alive = new Set([10, 11, 13]);
    const entries = lingeringEntries([
      { action: "drop", entry: primary, reason: "other-build" },
      { action: "drop", entry: child, reason: "unverified" },
      { action: "drop", entry: gone, reason: "other-build" },
      { action: "drop", entry: recycled, reason: "other-app" },
      { action: "adopt", entry: { ...child, pid: 14, port: 1 } },
    ], { isPidAlive: (pid) => alive.has(pid), isOurDaemon: ({ pid }) => pid !== 13 });
    expect(entries.map((entry) => entry.pid)).toEqual([10, 11]);
  });

  it("waits for a daemon to end by itself, stops one that outlives the wait, and hands every waited one over when the Host stops", async () => {
    const { LingeringDaemons } = await import("./lingering-daemons.js");
    const alive = new Set([20, 21, 22, 23]);
    const terminated: number[] = [];
    const lingering = new LingeringDaemons({
      isPidAlive: (pid) => alive.has(pid),
      isOurDaemon: ({ pid }) => pid !== 23,
      terminate: async (entry) => { terminated.push(entry.pid); alive.delete(entry.pid); },
      sleep: () => new Promise((done) => setTimeout(done, 1)),
    }, 1);
    const entry = (pid: number) => ({ role: "child" as const, pid, sessionId: `s${pid}`, cwd: "/", generation: 1 });
    setTimeout(() => alive.delete(20), 5);
    await Promise.all([lingering.settle(entry(20), 5_000), lingering.settle(entry(21), 0)]);
    expect(terminated).toEqual([21]);

    // The Host stops while one is still waited for: it is stopped at once, not left running. A pid that is no daemon of ours by now
    // (reused while it was waited for) is never signalled.
    const waited = lingering.settle(entry(22), 60_000);
    const reused = lingering.settle(entry(23), 60_000);
    lingering.stopNow();
    expect(terminated).toEqual([21, 22]);
    await Promise.all([waited, reused]);
    expect(terminated).toEqual([21, 22]);
  });

  it("hands every waited daemon over before a stopping Host goes on, also where the process has to be asked", async () => {
    const { findLingeringEntries, LingeringDaemons } = await import("./lingering-daemons.js");
    const terminated: number[] = [];
    const isOurDaemon = async ({ pid }: { pid: number }): Promise<boolean> => { await new Promise((done) => setTimeout(done, 20)); return pid !== 31; };
    const lingering = new LingeringDaemons({
      isPidAlive: () => true,
      isOurDaemon,
      // Never resolves: the supervisor is still stopping it.
      terminate: (entry) => { terminated.push(entry.pid); return new Promise(() => {}); },
      sleep: () => new Promise((done) => setTimeout(done, 1)),
    }, 1);
    const entry = (pid: number) => ({ role: "child" as const, pid, sessionId: `s${pid}`, cwd: "/", generation: 1 });
    for (const pid of [30, 31, 32]) void lingering.settle(entry(pid), 60_000);
    // Its wait is over: it is already being checked when the Host stops.
    void lingering.settle(entry(33), 0);
    lingering.stopNow();
    await lingering.handedOver();
    expect(terminated.sort()).toEqual([30, 32, 33]);

    const drops = [30, 31].map((pid) => ({ action: "drop" as const, entry: entry(pid), reason: "other-build" as const }));
    expect((await findLingeringEntries(drops, { isPidAlive: () => true, isOurDaemon })).map((found) => found.pid)).toEqual([30]);
  });
});
