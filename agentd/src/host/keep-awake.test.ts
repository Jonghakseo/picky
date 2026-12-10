/**
 * A background Host holds `caffeinate` only while it has work or remote access is on, and lets go when neither holds
 * (docs/host-background-mode.md). The process starter is a fake: no real assertion is taken.
 */
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { createSleepPreventer } from "../platform/sleep-prevention.js";
import { KeepAwake, type KeepAwakeWork } from "./keep-awake.js";

const idle: KeepAwakeWork = { runningPickles: 0, mainTurnRunning: false, runningTasks: 0 };

function fakeProcesses() {
  const started: Array<{ command: string; args: string[]; killed: boolean; exited: boolean; exit: () => void }> = [];
  const spawnProcess = (command: string, args: string[]) => {
    const events = new EventEmitter();
    const record = { command, args, killed: false, exited: false, exit: () => { record.exited = true; events.emit("exit", 0); } };
    started.push(record);
    return {
      pid: 4000 + started.length,
      once: (event: string, listener: (...args: unknown[]) => void) => { events.once(event, listener); return undefined as never; },
      kill: () => { record.killed = true; events.emit("exit", null); return true; },
    };
  };
  return { started, spawnProcess };
}

function setup(initial: { work?: KeepAwakeWork; remote?: boolean } = {}) {
  const processes = fakeProcesses();
  const state = { work: initial.work ?? idle, remote: initial.remote ?? false, failRead: false, failRemote: false };
  const preventer = createSleepPreventer({ watchPid: 777, platform: "darwin", spawnProcess: processes.spawnProcess as never })!;
  const keepAwake = new KeepAwake({
    preventer,
    readWork: async () => { if (state.failRead) throw new Error("primary did not answer"); return state.work; },
    remoteEnabled: () => { if (state.failRemote) throw new Error("remote settings unreadable"); return state.remote; },
  });
  const live = () => processes.started.filter((process) => !process.killed && !process.exited);
  return { keepAwake, state, processes, live, preventer };
}

describe("keeping the Mac awake under a background Host", () => {
  it("holds caffeinate for the Host's pid while a Pickle runs, and releases it when the work ends", async () => {
    const { keepAwake, state, processes, live } = setup();

    await keepAwake.check();
    expect(processes.started).toEqual([]);

    state.work = { ...idle, runningPickles: 1 };
    await keepAwake.check();
    await keepAwake.check();
    expect(processes.started).toHaveLength(1);
    expect(processes.started[0]).toMatchObject({ command: "/usr/bin/caffeinate", args: ["-i", "-w", "777"] });

    state.work = idle;
    await keepAwake.check();
    expect(live()).toEqual([]);
  });

  it.each([
    ["the main agent's turn", { work: { ...idle, mainTurnRunning: true } }],
    ["a Task", { work: { ...idle, runningTasks: 2 } }],
    ["remote access being on", { remote: true }],
  ])("holds it for %s", async (_label, initial) => {
    const { keepAwake, live } = setup(initial);
    await keepAwake.check();
    expect(live()).toHaveLength(1);
  });

  it("starts a new one when the held caffeinate ended by itself, and releases on stop", async () => {
    const { keepAwake, state, processes, live } = setup({ work: { ...idle, runningPickles: 1 } });
    await keepAwake.check();
    processes.started[0]!.exit();

    await keepAwake.check();
    expect(processes.started).toHaveLength(2);

    keepAwake.stop();
    expect(live()).toEqual([]);
    state.work = { ...idle, runningPickles: 3 };
    await keepAwake.check();
    expect(processes.started).toHaveLength(2);
  });

  it("keeps what it decided last when the work cannot be read", async () => {
    const { keepAwake, state, live } = setup({ work: { ...idle, runningPickles: 1 } });
    await keepAwake.check();
    state.failRead = true;

    await keepAwake.check();
    expect(live()).toHaveLength(1);

    state.failRead = false;
    state.work = idle;
    await keepAwake.check();
    expect(live()).toEqual([]);
  });

  it("goes on checking after a round that failed anywhere", async () => {
    const { keepAwake, state, live } = setup({ work: { ...idle, runningPickles: 1 } });
    state.failRemote = true;
    await keepAwake.check();
    expect(live()).toEqual([]);

    state.failRemote = false;
    await keepAwake.check();
    expect(live()).toHaveLength(1);
  });

  it("has no adapter where caffeinate does not exist", () => {
    expect(createSleepPreventer({ watchPid: 1, platform: "linux" })).toBeUndefined();
  });
});
