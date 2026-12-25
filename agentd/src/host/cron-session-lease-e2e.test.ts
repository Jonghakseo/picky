/**
 * A sleeping Pickle's cron deliveries with real processes: a Host, its primary, and the Pickle's children (mock runtime that resumes
 * saved sessions). The cron package is the external boundary: its delegate module is stood in for by a small module written here, which
 * keeps the lease as a file and answers a delivery on a Unix socket the way the package's module does (`deferred`), and the test is the
 * cron daemon that connects to it. Each mock runtime reports that module as its session's delegate, as the cron extension does.
 *
 * What runs for real: the child sending the delegate with its idle release request, the Host taking the lease after the child exits, the
 * delivery waking the Pickle through the lifecycle, the lease going into the next child's environment, that child seeing it, the lease
 * coming back when the child sleeps again, and the Host giving it up when it quits. The extension adopting the reservation and the
 * daemon's live redelivery are the package's own e2e (`daemon.e2e.test.ts` in pi-extension's cron package).
 *
 * Everything is throwaway: free ports, a temporary support directory and socket, `PICKY_AGENTD_PARENT_PID` set to this test process.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hostRunsScheduledJobs } from "../platform/job-scheduler.js";
import { contextPacket, startRealHost, type Peer, type RealHost } from "./__tests__/real-host.js";

const SESSION_ID = "pickle-cron";

/** Writes the lease to `<agentDir>/<piSessionId>.lease.json` and listens where that file says; every delivery is deferred. */
const FAKE_DELEGATE_MODULE = `
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export async function claimDelegatedSessionOwner({ agentDir, sessionId, onDeferred }) {
  mkdirSync(agentDir, { recursive: true });
  const leasePath = join(agentDir, sessionId + ".lease.json");
  const generation = randomUUID();
  const endpoint = join(process.env.FAKE_CRON_SOCKET_DIR, generation.slice(0, 8) + ".sock");
  const write = (state) => writeFileSync(leasePath, JSON.stringify({ pid: process.pid, generation, endpoint, state }));
  const mine = () => { try { return JSON.parse(readFileSync(leasePath, "utf8")).generation === generation; } catch { return false; } };
  const server = createServer((socket) => socket.once("data", () => {
    socket.end(JSON.stringify({ ok: false, deferred: true, error: "session owner is waking" }) + "\\n");
    onDeferred?.({ id: "delivery" });
  }));
  await new Promise((resolve) => server.listen(endpoint, resolve));
  write("active");
  let state = "active";
  const close = () => new Promise((resolve) => server.close(() => resolve()));
  return {
    get state() { return state; },
    async reserveForSuccessor() { await close(); write("reserved"); state = "reserved"; return "reservation-" + generation; },
    releaseReservation() { state = "stopped"; if (!mine()) return "adopted"; rmSync(leasePath); return "released"; },
    async stop() { if (state === "active") await close(); state = "stopped"; if (mine()) rmSync(leasePath); },
  };
}
`;

let real: RealHost | undefined;
let scratch: string | undefined;
afterEach(async () => {
  await real?.stop();
  real = undefined;
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  scratch = undefined;
});

const children = async (control: Peer) => (await control.request({ type: "listPickleDaemons" })).children as Array<{ generation: number }>;
const exited = (control: Peer, generation: number) => control.waitFor((frame) => frame.type === "pickleDaemonExited" && frame.sessionId === SESSION_ID && frame.generation === generation, 0, 120_000);
const hostLog = (host: RealHost, text: string) => host.output().split("\n").filter((line) => line.includes(text));

function lease(host: RealHost): { pid: number; endpoint: string; state: string; generation: string } | undefined {
  try {
    return JSON.parse(readFileSync(join(host.supportDir, "mock-cron-agent", `${SESSION_ID}.lease.json`), "utf8")) as { pid: number; endpoint: string; state: string; generation: string };
  } catch {
    return undefined;
  }
}

async function until<T>(read: () => T | undefined, what: string, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** One delivery, as the cron daemon sends it: a frame, one answer line. */
function deliver(endpoint: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(endpoint);
    let answer = "";
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(`${JSON.stringify({ id: "d1", prompt: "check the PR group" })}\n`));
    socket.on("data", (chunk: string) => { answer += chunk; if (answer.includes("\n")) { socket.destroy(); resolve(JSON.parse(answer) as Record<string, unknown>); } });
    socket.on("error", reject);
  });
}

// The package's daemon does not run on Windows, so there is no lease to hold there: the test below is its counterpart.
describe.skipIf(hostRunsScheduledJobs())("a sleeping Pickle's cron session lease", () => {
  it("is held by the Host while the Pickle sleeps, wakes it for a delivery, goes to the next child, and comes back when it sleeps again", async () => {
    scratch = mkdtempSync(join(tmpdir(), "pcl-"));
    const modulePath = join(scratch, "session-delegate.mjs");
    writeFileSync(modulePath, FAKE_DELEGATE_MODULE);
    const host = await startRealHost({
      env: {
        PICKY_AGENTD_MOCK_ASYNC_TRACKING: "1",
        PICKY_AGENTD_MOCK_PI_SESSION_FILES: "1",
        PICKY_AGENTD_MOCK_RESUME: "1",
        PICKY_AGENTD_MOCK_CRON_DELEGATE_MODULE: modulePath,
        FAKE_CRON_SOCKET_DIR: scratch,
        PICKY_CHILD_IDLE_RELEASE_MS: "700",
        PICKY_CHILD_VIEW_IDLE_RELEASE_MS: "500",
      },
    });
    real = host;
    const control = await host.open("/host");
    const client = await host.open();
    await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
    expect((await client.request({ type: "createEmptyPickleSession", sessionId: SESSION_ID, context: contextPacket("context-1", host.supportDir) }, 120_000)).type).toBe("ack");

    // Generation 1 sleeps; the Host, not a child, holds the lease now.
    await exited(control, 1);
    const held = await until(() => (lease(host)?.state === "active" ? lease(host) : undefined), "the Host's lease");
    expect(held.pid).toBe(host.pid);
    expect(await children(control)).toEqual([]);

    // The daemon delivers: nothing was accepted (it retries on its next tick), and the Pickle wakes as generation 2 with the lease in
    // its environment. The Host takes the cron lease and gives the session back to the primary at the same time after the child's
    // exit. A delivery that lands before the primary has the session again starts no child: the Host logs `retry` and leaves it to
    // the daemon's next try. On a loaded machine the one delivery this test used to send landed there, and nothing ever woke the
    // Pickle. So the test delivers again, as the daemon does, until the Host starts the child.
    for (let attempt = 1, deadline = Date.now() + 60_000; ; attempt += 1) {
      expect(await deliver(held.endpoint)).toEqual({ ok: false, deferred: true, error: "session owner is waking" });
      const decision = await until(() => hostLog(host, "cron delivery wakes Pickle")[attempt - 1], "the Host's decision on the delivery");
      if (decision.includes('outcome="starting"')) break;
      expect(decision).toContain('outcome="retry"');
      if (Date.now() > deadline) throw new Error("Timed out waiting for the Host to start the child for a delivery");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await until(() => (hostLog(host, "cron session reservation handed over").length > 0 ? true : undefined), "the child to receive the lease");
    // Generation 2 can already be asleep again here (its idle clock is 700 ms in this test, and a loaded machine takes longer than
    // that to answer the next request), which also gives the lease back to the Host. So read what happened, not what is now:
    // the Host reserved the lease for one child, and that child was generation 2, running or already exited.
    // The child logs the handover before its server binds, and the Host lists a child only once its port is known, so right after
    // the log generation 2 can be neither listed nor exited yet. Wait until it shows up in one of the two.
    expect(hostLog(host, "cron session lease reserved for child")).toHaveLength(1);
    const wokenGenerations = async () => {
      const exitedGenerations = control.frames.filter((frame) => frame.type === "pickleDaemonExited" && frame.sessionId === SESSION_ID).map((frame) => frame.generation as number);
      const woken = new Set([...(await children(control)).map((child) => child.generation), ...exitedGenerations]);
      woken.delete(1);
      return [...woken];
    };
    let woken = await wokenGenerations();
    for (const deadline = Date.now() + 60_000; woken.length === 0 && Date.now() < deadline; woken = await wokenGenerations()) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(woken).toEqual([2]);
    expect(existsSync(held.endpoint)).toBe(false);

    // The mock has no cron extension to adopt it. When generation 2 sleeps, its unadopted reservation goes and the Host holds the lease again.
    await exited(control, 2);
    const again = await until(() => (lease(host)?.state === "active" && lease(host)?.generation !== held.generation ? lease(host) : undefined), "the lease after the second sleep");
    expect(again.pid).toBe(host.pid);
    expect(hostLog(host, "cron session reservation ended").some((line) => line.includes("released"))).toBe(true);

    // The Host quits the way the app quits it: the lease goes, so the cron daemon would resume the session itself, as before.
    await host.terminate();
    expect(lease(host)).toBeUndefined();
    expect(existsSync(again.endpoint)).toBe(false);
  }, 300_000);
});

describe.runIf(hostRunsScheduledJobs())("a sleeping Pickle's scheduled job where the Host is the scheduler", () => {
  it("wakes the Pickle and says its prompt there", async () => {
    const host = await startRealHost({ env: { PICKY_AGENTD_MOCK_ASYNC_TRACKING: "1", PICKY_AGENTD_MOCK_PI_SESSION_FILES: "1", PICKY_AGENTD_MOCK_RESUME: "1", PICKY_CHILD_IDLE_RELEASE_MS: "700", PICKY_CHILD_VIEW_IDLE_RELEASE_MS: "500" } });
    real = host;
    const control = await host.open("/host");
    const client = await host.open();
    await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
    await client.request({ type: "createEmptyPickleSession", sessionId: SESSION_ID, context: contextPacket("context-1", host.supportDir) }, 120_000);
    await exited(control, 1);
    expect(await children(control)).toEqual([]);

    // What the `cron` tool stores for a job of this conversation, due now.
    const { piSessionFilePath: sessionFile } = JSON.parse(readFileSync(join(host.supportDir, "sessions", SESSION_ID, `${SESSION_ID}.json`), "utf8")) as { piSessionFilePath: string };
    // The mock runtime's session file is empty; Pi starts one with the session's id.
    writeFileSync(sessionFile, `${JSON.stringify({ type: "session", id: "pi-session-1" })}\n`);
    const cronDir = join(host.supportDir, "pi-agent", "cron");
    mkdirSync(cronDir, { recursive: true });
    const promptFile = join(cronDir, "check.md");
    writeFileSync(promptFile, "check the PR group\n");
    const job = { id: "check", name: "Check", enabled: true, kind: "cron", schedule: "0 9 1 1 *", nextRunAt: "2026-01-01T00:00:00.000Z", promptFile, cwd: host.supportDir, scope: "session", sessionId: "pi-session-1", sessionFile };
    writeFileSync(join(cronDir, "jobs.json"), JSON.stringify({ version: 2, jobs: [job], history: [] }));

    const said = async () => JSON.stringify((await client.request({ type: "getPickle", sessionId: SESSION_ID, messages: 20 })).session).includes("check the PR group");
    await expect.poll(said, { timeout: 120_000, interval: 500 }).toBe(true);
    const generations = [...(await children(control)).map((child) => child.generation), ...control.frames.filter((frame) => frame.type === "pickleDaemonExited").map((frame) => frame.generation)];
    expect(Math.max(...generations as number[])).toBeGreaterThanOrEqual(2);
  }, 300_000);
});
