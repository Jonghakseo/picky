/**
 * A background Host while no app is connected (docs/host-background-mode.md, "앱이 없는 동안"), with real processes (mock runtime):
 * a finished Pickle's banner becomes one inbox item in the app's language, the app that connects later is told once and reading the
 * Pickle settles it; every request for the app's share ends at once with a reason; and the Host keeps the computer awake only while work runs.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { contextPacket, type Frame, type Peer } from "./__tests__/real-host.js";
import { createPickle, delay, logText, open, runCleanups, startHost, supportFolder, waitUntil, type RunningHost } from "./__tests__/background-host.js";
import { inspectProcess } from "../platform/process-inspector.js";
import { isPidAlive } from "./process.js";

afterEach(runCleanups);

/** Far below every test's own budget: an answer that takes longer counts as a hang. */
const PROMPT_ANSWER_MS = 10_000;

async function registered(host: RunningHost, supportDir: string, profile: "core" | "desktop", capabilities: string[] = []): Promise<Peer> {
  const peer = await open(host, supportDir);
  await peer.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", ...capabilities], profile }, 60_000);
  return peer;
}

/** The process that keeps the computer awake: on Windows the product's own, on a Mac a stand-in for /usr/bin/caffeinate. */
function keepingAwake(supportDir: string): { environment: Record<string, string>; started: () => number[]; expectWatches: (hostPid: number) => Promise<void> } {
  if (process.platform === "win32") {
    const started = () => [...logText(supportDir).matchAll(/ sleep prevention held pid=(\d+)/g)].map((match) => Number(match[1]));
    return {
      environment: {},
      started,
      expectWatches: async (hostPid) => {
        const command = (await inspectProcess(started()[0]!))?.commandLine;
        expect(command).toContain(`Get-Process -Id ${hostPid}`);
        expect(command).toContain("SetThreadExecutionState");
      },
    };
  }
  // Records what it was started with, then waits to be stopped.
  const record = join(supportDir, "caffeinate.log");
  const standIn = join(supportDir, "caffeinate");
  writeFileSync(standIn, `#!/bin/sh\necho "$$ $*" >> "${record}"\nexec sleep 600\n`);
  chmodSync(standIn, 0o755);
  const lines = () => (existsSync(record) ? readFileSync(record, "utf8").trim().split("\n").filter(Boolean) : []);
  return {
    environment: { PICKY_HOST_CAFFEINATE_PATH: standIn },
    started: () => lines().map((line) => Number.parseInt(line, 10)),
    expectWatches: async (hostPid) => { expect(lines()[0]!.split(" ").slice(1)).toEqual(["-i", "-w", String(hostPid)]); },
  };
}

describe("a background Host with no app connected", () => {
  it("keeps a finished Pickle's banner as one inbox item in the app's language, tells the next app once, and settles it when the Pickle is read", async () => {
    const supportDir = await supportFolder();
    mkdirSync(join(supportDir, "Settings"), { recursive: true });
    writeFileSync(join(supportDir, "Settings", "settings.json"), JSON.stringify({ appLanguage: "ko" }));
    const host = await startHost(supportDir, { PICKY_AGENTD_MOCK_COMPLETE_TURNS: "1" });
    // A phone keeps the sessions view a new child reports into; it is a core client, not a desktop one.
    await registered(host, supportDir, "core");
    const creator = await open(host, supportDir);

    await creator.request({ type: "createEmptyPickleSession", sessionId: "s1", context: contextPacket("context-s1", supportDir), notifyMainOnCompletion: false, notifyMacOSOnCompletion: true }, 120_000);
    await creator.request({ type: "controlPickle", pickleAction: "followUp", sessionId: "s1", text: "work" }, 60_000);
    let items: Frame[] = [];
    const refresh = async (): Promise<void> => { items = ((await creator.request({ type: "listInboxItems" })).items as Frame[]) ?? []; };
    const kept = Date.now() + 60_000;
    do { await refresh(); if (items.length === 0) await delay(200); } while (items.length === 0 && Date.now() < kept);

    expect(items).toMatchObject([{ title: expect.stringMatching(/ 끝났어요$/), source: { kind: "pickle", sessionId: "s1" }, state: "new" }]);

    const app = await registered(host, supportDir, "desktop", ["inbox"]);
    await app.waitFor((frame) => frame.type === "inboxItemArrived", 0, 60_000);
    const laterApp = await registered(host, supportDir, "desktop", ["inbox"]);
    await delay(500);
    const arrivals = (peer: Peer) => peer.frames.filter((frame) => frame.type === "inboxItemArrived");
    const banners = (peer: Peer) => peer.frames.filter((frame) => frame.type === "pickleCompletionNotice");
    expect(arrivals(app)).toHaveLength(1);
    expect([arrivals(laterApp), banners(app), banners(laterApp)]).toEqual([[], [], []]);

    await app.request({ type: "markSessionRead", sessionId: "s1" }, 60_000);
    const deadline = Date.now() + 30_000;
    do { await refresh(); if (items[0]?.state !== "done") await delay(200); } while (items[0]?.state !== "done" && Date.now() < deadline);
    expect(items).toMatchObject([{ source: { sessionId: "s1" }, state: "done" }]);
  }, 300_000);

  it("creates a Pickle, talks to it, and wakes it again for a client that keeps no view of the sessions", async () => {
    const supportDir = await supportFolder();
    const host = await startHost(supportDir);
    const cli = await open(host, supportDir);
    const control = await open(host, supportDir, "/host");
    const children = async () => (await control.request({ type: "listPickleDaemons" })).children as Array<{ sessionId: string; generation: number }>;

    await cli.request({ type: "createEmptyPickleSession", sessionId: "s1", context: contextPacket("context-s1", supportDir) }, 120_000);
    expect((await cli.request({ type: "controlPickle", pickleAction: "followUp", sessionId: "s1", text: "work" }, PROMPT_ANSWER_MS)).type).toBe("pickleSessionUpdated");

    await control.request({ type: "releasePickleDaemon", sessionId: "s1", generation: 1 }, 60_000);
    expect(await children()).toEqual([]);
    // Only the woken child answers this way: the mock runtime cannot resume a saved Pi session, and the primary would refuse with a code of its own.
    expect(await cli.requestRaw({ type: "followUp", sessionId: "s1", text: "are you back?" }, 120_000)).toMatchObject({ type: "error", code: "runtimeUnavailable" });
    expect(await children()).toMatchObject([{ sessionId: "s1", generation: 2 }]);
  }, 300_000);

  it("keeps the activity ledger the Hub's home reads", async () => {
    const supportDir = await supportFolder();
    const host = await startHost(supportDir);
    const hub = await open(host, supportDir);
    await hub.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "hubActivity"], profile: "desktop" }, 60_000);
    // Known before any session: the page draws from it at once.
    expect(hub.frames.find((frame) => frame.type === "hubActivitySnapshot")).toMatchObject({ seeded: false, activity: {} });
    expect(await hub.request({ type: "recordHubActivity", activity: "reviewComment", count: 3 })).toMatchObject({ type: "hubActivitySnapshot", activity: { reviewComment: expect.any(Object) } });
    const stored = JSON.parse(readFileSync(join(supportDir, "Host", "activity-ledger.json"), "utf8")) as { ledger: { days: Record<string, Record<string, number>> } };
    expect(Object.values(stored.ledger.days.reviewComment!)).toEqual([3]);
  }, 300_000);

  it("answers each request for the app's share at once with why, and sends a CLI entry on without screen context", async () => {
    const supportDir = await supportFolder();
    const host = await startHost(supportDir);
    const cli = await open(host, supportDir);
    const answer = async (command: Record<string, unknown>): Promise<Frame> => {
      const started = Date.now();
      const reply = await cli.requestRaw(command, PROMPT_ANSWER_MS);
      expect(Date.now() - started).toBeLessThan(PROMPT_ANSWER_MS);
      return reply;
    };

    expect(await answer({ type: "runAppControl", action: "open", target: "picky://hub/meetings" })).toMatchObject({ type: "error", message: expect.stringContaining("not connected") });
    expect(await answer({ type: "controlPushToTalkFromExternal", action: "press" })).toMatchObject({ type: "error", message: expect.stringContaining("unavailable") });
    expect(await answer({ type: "submitFeedback", category: "bug", message: "a bug", diagnostics: "off" })).toMatchObject({ type: "error" });
    expect(await answer({ type: "debugApp", action: "snapshot" })).toMatchObject({ type: "error" });
    expect(await answer({ type: "getPickySettings", key: "voice.pushToTalkShortcut" })).toMatchObject({ type: "error", code: "APP_SETTINGS_CONTROL_UNAVAILABLE" });
    expect(await answer({ type: "runDeviceControl", request: { steps: [{ op: "snapshot", app: "Finder" }] } })).toMatchObject({
      type: "deviceControlResult",
      result: { status: "refused", steps: [{ next: "app_unavailable", detail: "The Picky app is not connected." }] },
    });
    // Recording captures the Mac's sound, which only the app can do.
    expect(await answer({ type: "startMeetingRecording", title: "Standup" })).toMatchObject({ type: "error", code: "meetingNoWorker" });

    const id = cli.fire({ type: "submitMainFromExternal", text: "hello", captureContext: true });
    const ack = await cli.waitFor((frame) => frame.type === "externalEntryAck" && frame.commandId === id, 0, PROMPT_ANSWER_MS);
    expect(ack).toMatchObject({ kind: "submitMain", contextOmitted: true });
    expect(ack).not.toHaveProperty("errorMessage");
  }, 300_000);

  it("keeps the computer awake for as long as it runs while a Pickle works, and lets it sleep when the work stops", async () => {
    const supportDir = await supportFolder();
    const { environment, started, expectWatches } = keepingAwake(supportDir);
    const host = await startHost(supportDir, { ...environment, PICKY_HOST_KEEP_AWAKE_INTERVAL_MS: "200" });

    await delay(1_000);
    expect(started()).toEqual([]);

    await createPickle(host, supportDir, "pickle-1", true);
    await waitUntil(() => started().length === 1, 60_000, "the computer to be kept awake");
    const pid = started()[0]!;
    await expectWatches(host.process.pid!);

    const client = await open(host, supportDir);
    await client.request({ type: "abort", sessionId: "pickle-1" }, 60_000);
    await waitUntil(() => !isPidAlive(pid), 60_000, "the computer to be let go");
    expect(started()).toHaveLength(1);
  }, 300_000);
});
