/**
 * The idle clock of a Pickle child, with a fake clock and the real eligibility rule: when it asks the Host to release the child, what
 * resets it, and what keeps the child up.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PickyAgentSession } from "../protocol.js";
import { idleReleaseBlocker, piSessionFileExists, workingFolderExists, type IdleReleaseFacts } from "./child-idle-eligibility.js";
import { CHILD_IDLE_RELEASE_MS, CHILD_VIEW_IDLE_RELEASE_MS, ChildIdleRelease, parseIdleReleaseMs } from "./child-idle-release.js";

const SESSION = "pickle-1";

function idleSession(patch: Partial<PickyAgentSession> = {}): PickyAgentSession {
  return { id: SESSION, status: "completed", logs: [], tools: [], revision: 1, ...patch } as unknown as PickyAgentSession;
}

function world(overrides: Partial<{ interactedMs: number; viewOnlyMs: number }> = {}) {
  const facts = {
    session: idleSession() as PickyAgentSession | undefined,
    asyncBlocker: undefined as string | undefined,
    inputInFlight: false,
    terminalTail: false,
    reload: false,
    piSessionFile: true,
    workingFolder: true,
  };
  const requests: Array<{ quietMs: number; viewedOnly: boolean }> = [];
  let decision: () => Promise<boolean> = () => new Promise(() => {});
  let commits = 0;
  // `idle` is read by the completion-forward fact, which is the monitor's own.
  const idle: ChildIdleRelease = new ChildIdleRelease({
    sessionId: SESSION,
    interactedMs: overrides.interactedMs ?? CHILD_IDLE_RELEASE_MS,
    viewOnlyMs: overrides.viewOnlyMs ?? CHILD_VIEW_IDLE_RELEASE_MS,
    blocker: () => idleReleaseBlocker({
      session: () => facts.session,
      asyncBlocker: () => facts.asyncBlocker,
      inputInFlight: () => facts.inputInFlight,
      terminalTailEnabled: () => facts.terminalTail,
      completionForwardInFlight: () => idle.completionForwardInFlight(),
      reloadInFlight: () => facts.reload,
      piSessionFileExists: () => facts.piSessionFile,
      workingFolderExists: () => facts.workingFolder,
    } satisfies IdleReleaseFacts),
    requestRelease: (request) => { requests.push({ quietMs: request.quietMs, viewedOnly: request.viewedOnly }); return decision(); },
    commitRelease: async () => { commits += 1; },
  });
  return { idle, facts, requests, commits: () => commits, decide: (value: () => Promise<boolean>) => { decision = value; } };
}

const minutes = (count: number) => count * 60_000;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("when the idle clock asks the Host", () => {
  it("asks after 3 minutes for a child only a view woke, saying it was only viewed", async () => {
    const { idle, requests } = world();
    idle.start();
    await vi.advanceTimersByTimeAsync(CHILD_VIEW_IDLE_RELEASE_MS - 1);
    expect(requests).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toEqual([{ quietMs: CHILD_VIEW_IDLE_RELEASE_MS, viewedOnly: true }]);
    idle.stop();
  });

  it("waits 10 minutes once a turn ran in the child, and likewise for a child started to create the Pickle", async () => {
    const turn = world();
    turn.idle.start();
    turn.idle.noteRuntimeEvent({ type: "status", status: "running" });
    await vi.advanceTimersByTimeAsync(CHILD_IDLE_RELEASE_MS - 1);
    expect(turn.requests).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(turn.requests).toEqual([{ quietMs: CHILD_IDLE_RELEASE_MS, viewedOnly: false }]);
    turn.idle.stop();

    const created = world();
    created.idle.start();
    created.idle.noteCommand({ type: "createEmptyPickleSession", sessionId: SESSION });
    await vi.advanceTimersByTimeAsync(CHILD_IDLE_RELEASE_MS - 1);
    expect(created.requests).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(created.requests).toHaveLength(1);
    created.idle.stop();
  });

  it("starts the quiet period again with every command for the session and every runtime event, and not with anything else", async () => {
    const { idle, requests } = world();
    idle.start();
    await vi.advanceTimersByTimeAsync(minutes(2));
    idle.noteCommand({ type: "markSessionRead", sessionId: SESSION });
    await vi.advanceTimersByTimeAsync(minutes(2));
    idle.noteRuntimeEvent({ type: "tool" });
    await vi.advanceTimersByTimeAsync(minutes(2));
    expect(requests).toEqual([]);

    // The Host's own housekeeping, another session's commands, and a runtime event that reports nothing do not count.
    idle.noteCommand({ type: "completePickleCompletion" });
    idle.noteCommand({ type: "lendSessionLease", sessionId: SESSION });
    idle.noteCommand({ type: "followUp", sessionId: "another-pickle" });
    idle.noteRuntimeEvent({ type: "context_usage" });
    await vi.advanceTimersByTimeAsync(minutes(1));
    expect(requests).toHaveLength(1);
    idle.stop();
  });

  it("counts both ends of a completion forward as activity, and keeps the child up while it runs", async () => {
    const { idle, requests } = world();
    idle.start();
    await vi.advanceTimersByTimeAsync(minutes(2));
    let finish!: () => void;
    const forward = idle.trackCompletionForward(() => new Promise<void>((resolve) => { finish = resolve; }));
    await vi.advanceTimersByTimeAsync(minutes(5));
    expect(requests).toEqual([]);
    finish();
    await forward;
    await vi.advanceTimersByTimeAsync(minutes(3) - 1);
    expect(requests).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toHaveLength(1);
    idle.stop();
  });

  it.each([
    ["a running turn", (facts: ReturnType<typeof world>["facts"]) => { facts.session = idleSession({ status: "running" }); }],
    ["a queued turn", (facts: ReturnType<typeof world>["facts"]) => { facts.session = idleSession({ status: "queued" }); }],
    ["an archived Pickle", (facts: ReturnType<typeof world>["facts"]) => { facts.session = idleSession({ archived: true }); }],
    ["a question waiting for an answer", (facts: ReturnType<typeof world>["facts"]) => { facts.session = idleSession({ pendingExtensionUiRequest: { id: "q", sessionId: SESSION, method: "select", title: "Pick", createdAt: "2026-10-23T00:00:00.000Z" } as never }); }],
    ["queued follow-up input", (facts: ReturnType<typeof world>["facts"]) => { facts.session = idleSession({ queuedFollowUps: ["later"] as never }); }],
    ["queued steering input", (facts: ReturnType<typeof world>["facts"]) => { facts.session = idleSession({ queuedSteers: ["now"] as never }); }],
    ["a scheduled message", (facts: ReturnType<typeof world>["facts"]) => { facts.session = idleSession({ scheduledMessages: [{ id: "m1", text: "ping", fireAt: "2026-10-23T12:00:00.000Z" }] as never }); }],
    ["a terminal tail", (facts: ReturnType<typeof world>["facts"]) => { facts.terminalTail = true; }],
    ["input in flight", (facts: ReturnType<typeof world>["facts"]) => { facts.inputInFlight = true; }],
    ["a reload in flight", (facts: ReturnType<typeof world>["facts"]) => { facts.reload = true; }],
    ["async work the coordinator reports", (facts: ReturnType<typeof world>["facts"]) => { facts.asyncBlocker = "runtime busy or async work outstanding"; }],
    ["a Pi session file that is gone, so the Pickle could not come back", (facts: ReturnType<typeof world>["facts"]) => { facts.piSessionFile = false; }],
    ["a working folder that is gone, so the Pickle could not come back", (facts: ReturnType<typeof world>["facts"]) => { facts.workingFolder = false; }],
  ])("keeps the child up for %s, asks nothing, and tries again a threshold later", async (_name, block) => {
    const { idle, facts, requests } = world();
    block(facts);
    idle.start();
    await vi.advanceTimersByTimeAsync(CHILD_VIEW_IDLE_RELEASE_MS);
    expect(requests).toEqual([]);

    facts.session = idleSession();
    facts.asyncBlocker = undefined;
    facts.inputInFlight = facts.terminalTail = facts.reload = false;
    facts.piSessionFile = facts.workingFolder = true;
    await vi.advanceTimersByTimeAsync(CHILD_VIEW_IDLE_RELEASE_MS - 1);
    expect(requests).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toHaveLength(1);
    idle.stop();
  });

  it("does nothing when its threshold is 0, and asks again a threshold after the Host said no", async () => {
    const off = world({ viewOnlyMs: 0 });
    off.idle.start();
    await vi.advanceTimersByTimeAsync(minutes(60));
    expect(off.requests).toEqual([]);
    off.idle.stop();

    const denied = world();
    denied.decide(() => Promise.resolve(false));
    denied.idle.start();
    await vi.advanceTimersByTimeAsync(CHILD_VIEW_IDLE_RELEASE_MS);
    expect(denied.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(CHILD_VIEW_IDLE_RELEASE_MS - 1);
    expect(denied.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(denied.requests).toHaveLength(2);
    denied.idle.stop();
  });

  it("asks again after the Host does not answer", async () => {
    const silent = world();
    silent.decide(() => Promise.reject(new Error("The Host did not answer the idle release request in time")));
    silent.idle.start();
    await vi.advanceTimersByTimeAsync(CHILD_VIEW_IDLE_RELEASE_MS);
    await vi.advanceTimersByTimeAsync(CHILD_VIEW_IDLE_RELEASE_MS);
    expect(silent.requests).toHaveLength(2);
    silent.idle.stop();
  });
});

describe("whether the Pickle could come back", () => {
  const root = mkdtempSync(join(tmpdir(), "picky-idle-eligibility-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const sessionFile = join(root, "pi-session.jsonl");
  writeFileSync(sessionFile, "{}\n");

  it("finds the Pi session file from the session's record or its log, and only while it exists", () => {
    expect(piSessionFileExists(idleSession({ piSessionFilePath: sessionFile }))).toBe(true);
    expect(piSessionFileExists(idleSession({ logs: [`pi session: ${sessionFile}`] }))).toBe(true);
    expect(piSessionFileExists(idleSession({ piSessionFilePath: join(root, "moved.jsonl") }))).toBe(false);
    expect(piSessionFileExists(idleSession())).toBe(false);
    expect(piSessionFileExists(undefined)).toBe(false);
  });

  it("finds the working folder only while it is a directory on disk", () => {
    expect(workingFolderExists(idleSession({ cwd: root }))).toBe(true);
    expect(workingFolderExists(idleSession({ cwd: join(root, "deleted-worktree") }))).toBe(false);
    expect(workingFolderExists(idleSession({ cwd: sessionFile }))).toBe(false);
    expect(workingFolderExists(idleSession({ cwd: "" }))).toBe(false);
    expect(workingFolderExists(undefined)).toBe(false);
  });
});

describe("committing an approved release", () => {
  async function approved() {
    const w = world();
    w.decide(() => Promise.resolve(true));
    w.idle.start();
    await vi.advanceTimersByTimeAsync(CHILD_VIEW_IDLE_RELEASE_MS);
    expect(w.requests).toHaveLength(1);
    return w;
  }

  it("fences the session when nothing happened since the request and the Pickle is still quiet", async () => {
    const w = await approved();
    const commit = w.idle.commit();
    await vi.advanceTimersByTimeAsync(1);
    await commit;
    expect(w.commits()).toBe(1);
  });

  it("refuses, and stays up, when a command for the session arrived after the request", async () => {
    const w = await approved();
    const commit = w.idle.commit();
    const refused = expect(commit).rejects.toThrow(/used after the request/);
    w.idle.noteCommand({ type: "followUp", sessionId: SESSION });
    await vi.advanceTimersByTimeAsync(1);
    await refused;
    expect(w.commits()).toBe(0);

    // It asks again a threshold after the activity.
    await vi.advanceTimersByTimeAsync(CHILD_IDLE_RELEASE_MS);
    expect(w.requests.length).toBeGreaterThan(1);
    w.idle.stop();
  });

  it("refuses when the Pickle stopped being quiet without any activity the clock saw", async () => {
    const w = await approved();
    w.facts.inputInFlight = true;
    const refused = expect(w.idle.commit()).rejects.toThrow(/input in flight/);
    await vi.advanceTimersByTimeAsync(1);
    await refused;
    expect(w.commits()).toBe(0);
    w.idle.stop();
  });

  it("refuses an approval it never asked for", async () => {
    const w = world();
    w.idle.start();
    await expect(w.idle.commit()).rejects.toThrow(/No idle release was requested/);
    w.idle.stop();
  });
});

describe("the thresholds", () => {
  it.each([
    [undefined, 5, 5], ["", 5, 5], ["abc", 5, 5], ["-1", 5, 5], ["1.5", 5, 5], ["0", 5, 0], ["1500", 5, 1500],
  ])("reads %j as %d with a default of %d", (value, fallback, expected) => {
    expect(parseIdleReleaseMs(value as string | undefined, fallback)).toBe(expected);
  });
});
