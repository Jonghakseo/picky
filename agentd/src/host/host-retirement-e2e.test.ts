/**
 * Retiring a Host for a newer build through a real Host (mock runtime, whose turns run until they are stopped): the app of the
 * new build sends `retireHost` on `/host` (docs/host-background-mode.md, "U4: version handover"). Waiting for idle refuses new
 * work and exits 75 once the running turn ends; `now` exits 75 at once, and the Host that follows recovers the cut-off Pickle.
 */
import { afterEach, describe, expect, it } from "vitest";
import { contextPacket, startRealHost, type Peer, type RealHost } from "./__tests__/real-host.js";

const hosts: RealHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) await host.stop();
});

const delay = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function startOldBuild(supportDir?: string): Promise<RealHost> {
  const host = await startRealHost({ env: { PICKY_HOST_RETIRE_POLL_MS: "200" }, ...(supportDir ? { supportDir } : {}) });
  hosts.push(host);
  return host;
}

async function startWorkingPickle(host: RealHost, sessionId: string): Promise<Peer> {
  const client = await host.open();
  await client.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
  await client.request({ type: "createEmptyPickleSession", sessionId, context: contextPacket(`context-${sessionId}`, host.supportDir) }, 120_000);
  await client.request({ type: "controlPickle", pickleAction: "followUp", sessionId, text: "work until stopped" }, 60_000);
  return client;
}

async function hostStatus(control: Peer): Promise<Record<string, unknown>> {
  return control.request({ type: "hostStatus" }, 30_000);
}

async function waitForWork(control: Peer, runningPickles: number): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 30_000;
  let status = await hostStatus(control);
  while ((status.work as { runningPickles: number }).runningPickles !== runningPickles && Date.now() < deadline) {
    await delay(200);
    status = await hostStatus(control);
  }
  return status;
}

describe("retiring a Host for a newer build", () => {
  it("waits for idle: refuses new work while a Pickle's turn runs, and exits 75 once it ends", async () => {
    const host = await startOldBuild();
    const client = await startWorkingPickle(host, "s1");
    const control = await host.open("/host");
    expect(await waitForWork(control, 1)).toMatchObject({ type: "hostStatusReport", retiring: false, adopting: false, work: { runningPickles: 1 } });

    // A request that names another run (meant for a Host that already left) is refused, and this Host keeps serving.
    expect(await control.requestRaw({ type: "retireHost", when: "now", runId: "another-run" })).toMatchObject({ type: "error", code: "hostRunMismatch" });
    const { runId } = await hostStatus(control);
    expect(await control.request({ type: "retireHost", when: "idle", runId })).toMatchObject({ type: "hostRetiring", when: "idle" });
    expect(await hostStatus(control)).toMatchObject({ retiring: true, work: { runningPickles: 1 } });

    // New work is refused with a reason a person can act on; reading and stopping go on.
    const creation = await client.requestRaw({ type: "createEmptyPickleSession", sessionId: "s2", context: contextPacket("context-s2", host.supportDir) });
    expect(creation).toMatchObject({ type: "error", code: "hostRetiring" });
    expect(String(creation.message)).toContain("updated version");
    expect(await client.requestRaw({ type: "controlPickle", pickleAction: "followUp", sessionId: "s1", text: "more" })).toMatchObject({ type: "error", code: "hostRetiring" });
    expect(await client.requestRaw({ type: "submitMainFromExternal", text: "hello", captureContext: false })).toMatchObject({ type: "error", code: "hostRetiring" });
    expect(await client.requestRaw({ type: "getPickle", sessionId: "s1" })).not.toMatchObject({ type: "error" });

    // Still running: the Host waits.
    await delay(1_000);
    expect(await Promise.race([host.exited, delay(0).then(() => "running")])).toBe("running");

    await client.request({ type: "controlPickle", pickleAction: "abort", sessionId: "s1" }, 60_000);
    const exit = await Promise.race([host.exited, delay(30_000).then(() => undefined)]);
    expect(exit).toEqual({ code: 75, signal: null });
    expect(host.output()).toContain("host retiring, no work left");
  }, 300_000);

  it("stops now with exit 75, and the next Host recovers the Pickle whose turn was cut off", async () => {
    const first = await startOldBuild();
    await startWorkingPickle(first, "s1");
    const control = await first.open("/host");
    await waitForWork(control, 1);

    await control.request({ type: "retireHost", when: "now" });
    expect(await Promise.race([first.exited, delay(30_000).then(() => undefined)])).toEqual({ code: 75, signal: null });
    // The first Host's daemons were stopped with it; its directory is the next Host's.
    hosts.splice(hosts.indexOf(first), 1);

    const next = await startOldBuild(first.supportDir);
    const client = await next.open();
    // The restart recovery the app's own restart gets: the turn is marked blocked, and a follow-up continues it.
    const pickle = await client.request({ type: "getPickle", sessionId: "s1" }, 60_000);
    expect(pickle).toMatchObject({ session: { id: "s1", status: "blocked", lastSummary: expect.stringContaining("send a follow-up") } });
    const status = await hostStatus(await next.open("/host"));
    expect(status).toMatchObject({ retiring: false, work: { runningPickles: 0 } });
  }, 300_000);
});
