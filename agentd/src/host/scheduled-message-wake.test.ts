/**
 * The Host starts a child Pickle before a message scheduled in it falls due, reading the session's own file as the Host does
 * after an app restart or a child exit. The child start itself is faked here; `child-lifecycle.test.ts` covers what it does.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listChildSessionHomes, readScheduledDueTimes, ScheduledMessageWake, type WakeOutcome } from "./scheduled-message-wake.js";

let appSupportDir: string;
beforeEach(async () => { appSupportDir = await mkdtemp(path.join(tmpdir(), "picky-scheduled-wake-")); });
afterEach(async () => {
  vi.useRealTimers();
  await rm(appSupportDir, { recursive: true, force: true });
});

const START = Date.parse("2026-10-25T09:45:00.000Z");

async function storeSession(sessionId: string, fields: Record<string, unknown>): Promise<void> {
  const home = path.join(appSupportDir, "sessions", sessionId);
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, `${sessionId}.json`), JSON.stringify({ id: sessionId, status: "completed", ...fields }));
}

function scheduled(dueAt: number): { id: string; text: string; dueAt: string; createdAt: string } {
  return { id: "delay-1", text: "check the results", dueAt: new Date(dueAt).toISOString(), createdAt: new Date(START).toISOString() };
}

function waker(outcomes: WakeOutcome[] = []): { wake: ScheduledMessageWake; woken: Array<{ sessionId: string; at: number }> } {
  const woken: Array<{ sessionId: string; at: number }> = [];
  const wake = new ScheduledMessageWake({
    listChildSessions: () => listChildSessionHomes(appSupportDir),
    readDueTimes: (sessionId) => readScheduledDueTimes(appSupportDir, sessionId),
    wake: (sessionId) => { woken.push({ sessionId, at: Date.now() }); return outcomes.shift() ?? "starting"; },
    leadMs: 15_000,
    retryMs: 1_000,
  });
  return { wake, woken };
}

it("starts a child the lead time before its scheduled message is due, not when the Host starts", async () => {
  vi.useFakeTimers({ now: START });
  await storeSession("c1", { scheduledMessages: [scheduled(START + 15 * 60_000)] });
  const { wake, woken } = waker();
  await wake.start();
  await vi.advanceTimersByTimeAsync(15 * 60_000 - 15_001);
  expect(woken).toEqual([]);

  // The timer fires, and the Host reads the file again before it starts the child.
  await vi.advanceTimersByTimeAsync(1);
  await vi.waitFor(() => expect(woken.map((entry) => entry.sessionId)).toEqual(["c1"]));
  expect(woken[0]!.at).toBeLessThan(START + 15 * 60_000);
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(woken).toHaveLength(1);
  wake.stop();
});

it("starts a child whose message fell due while the app was closed right away, and leaves archived and unscheduled Pickles alone", async () => {
  vi.useFakeTimers({ now: START });
  await storeSession("overdue", { scheduledMessages: [scheduled(START - 60 * 60_000)] });
  await storeSession("archived", { archived: true, scheduledMessages: [scheduled(START - 60_000)] });
  await storeSession("idle", { scheduledMessages: [] });
  const { wake, woken } = waker();
  await wake.start();
  await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
  expect(woken.map((entry) => entry.sessionId)).toEqual(["overdue"]);
  wake.stop();
});

it("asks again while the session's lease is still moving back from the child that exited", async () => {
  vi.useFakeTimers({ now: START });
  await storeSession("c1", { scheduledMessages: [scheduled(START - 1_000)] });
  const { wake, woken } = waker(["retry", "retry", "starting"]);
  await wake.note("c1");
  for (const count of [2, 3]) {
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(woken).toHaveLength(count));
  }
  await vi.advanceTimersByTimeAsync(10_000);
  expect(woken).toHaveLength(3);
  expect(woken[1]!.at - woken[0]!.at).toBeGreaterThanOrEqual(1_000);
  expect(woken[2]!.at - woken[1]!.at).toBeGreaterThanOrEqual(1_000);
  wake.stop();
});

it("drops an armed wake when the session's file no longer lists the message", async () => {
  vi.useFakeTimers({ now: START });
  await storeSession("c1", { scheduledMessages: [scheduled(START + 60 * 60_000)] });
  const { wake, woken } = waker();
  await wake.start();
  // The user cancelled it from the Pickle, whose child has exited since.
  await storeSession("c1", { scheduledMessages: [] });
  await wake.note("c1");
  await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
  expect(woken).toEqual([]);
  wake.stop();
});
