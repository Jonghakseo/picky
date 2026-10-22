/**
 * A finished Pickle's completion through a real Host (mock runtime that ends every turn): the child daemon asks the Host's link
 * where it goes, and the Host decides (docs/multi-platform-plan.md 6.7, step 2g). No app is involved: the "desktop client" is a Node
 * peer that registered the way the app does. The mock primary has no main runtime, so it refuses the main agent's share with its own
 * reason, which is what a Host without a main runtime must answer.
 */
import { afterEach, describe, expect, it } from "vitest";
import { contextPacket, startRealHost, type Peer, type RealHost } from "./__tests__/real-host.js";

let host: RealHost | undefined;
afterEach(async () => {
  await host?.stop();
  host = undefined;
});

const noticesOf = (peer: Peer, sessionId: string) => peer.frames.filter((frame) => frame.type === "pickleCompletionNotice" && frame.sessionId === sessionId);
const outputLines = (real: RealHost, text: string) => real.output().split("\n").filter((line) => line.includes(text));
const delay = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function start(): Promise<{ desktop: Peer; phone: Peer; creator: Peer }> {
  host = await startRealHost({ env: { PICKY_AGENTD_MOCK_COMPLETE_TURNS: "1" } });
  const desktop = await host.open();
  await desktop.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "desktop" }, 60_000);
  const phone = await host.open();
  await phone.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
  return { desktop, phone, creator: await host.open() };
}

async function finishATurn(creator: Peer, sessionId: string, channels: { main: boolean; macOS: boolean }): Promise<void> {
  await creator.request({
    type: "createEmptyPickleSession", sessionId, context: contextPacket(`context-${sessionId}`, host!.supportDir),
    notifyMainOnCompletion: channels.main, notifyMacOSOnCompletion: channels.macOS,
  }, 120_000);
  await creator.request({ type: "controlPickle", pickleAction: "followUp", sessionId, text: "work" }, 60_000);
}

describe("a Pickle finishing under a Host", () => {
  it("sends the macOS banner notice to the desktop client once, and never to a core client, with the main agent's share off", async () => {
    const { desktop, phone, creator } = await start();

    await finishATurn(creator, "s1", { main: false, macOS: true });
    await desktop.waitFor((frame) => frame.type === "pickleCompletionNotice" && frame.sessionId === "s1", 0, 60_000);
    await delay(500);

    expect(noticesOf(desktop, "s1")).toMatchObject([{ sessionId: "s1", status: "completed", completionId: expect.stringMatching(/^s1:/) }]);
    expect(noticesOf(phone, "s1")).toEqual([]);
    expect(outputLines(host!, "completion not delivered to the main agent")).toEqual([]);
  }, 300_000);

  it("hands the main agent's share to the primary once, and answers its refusal instead of retrying", async () => {
    const { desktop, creator } = await start();

    await finishATurn(creator, "s2", { main: true, macOS: true });
    await desktop.waitFor((frame) => frame.type === "pickleCompletionNotice" && frame.sessionId === "s2", 0, 60_000);
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && outputLines(host!, "completion not delivered to the main agent").length === 0) await delay(50);
    await delay(500);

    const refusals = outputLines(host!, "completion not delivered to the main agent");
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toContain("Main runtime is not configured for Pickle completion delivery");
    expect(noticesOf(desktop, "s2")).toHaveLength(1);
  }, 300_000);

  it("announces nothing when both channels are off, and says there was no one to show a banner to when no desktop client is connected", async () => {
    host = await startRealHost({ env: { PICKY_AGENTD_MOCK_COMPLETE_TURNS: "1" } });
    // A phone keeps the sessions view a new child reports into; it is a core client, not a desktop one.
    const phone = await host.open();
    await phone.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
    const creator = await host.open();

    await finishATurn(creator, "s3", { main: false, macOS: false });
    await finishATurn(creator, "s4", { main: false, macOS: true });
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && outputLines(host, "completion notice has no desktop client").length === 0) await delay(50);
    await delay(300);

    const lines = outputLines(host, "completion notice has no desktop client");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("sessionId=\"s4\"");
  }, 300_000);

  it("keeps a banner that had no desktop client to go to, and gives it to the first desktop client that registers, once", async () => {
    host = await startRealHost({ env: { PICKY_AGENTD_MOCK_COMPLETE_TURNS: "1" } });
    const phone = await host.open();
    await phone.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "core" }, 60_000);
    const creator = await host.open();

    await finishATurn(creator, "s5", { main: false, macOS: true });
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && outputLines(host, "completion notice has no desktop client").length === 0) await delay(50);

    const desktop = await host.open();
    await desktop.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "desktop" }, 60_000);
    await desktop.waitFor((frame) => frame.type === "pickleCompletionNotice" && frame.sessionId === "s5", 0, 60_000);
    const laterDesktop = await host.open();
    await laterDesktop.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "desktop" }, 60_000);
    await delay(500);

    expect(noticesOf(desktop, "s5")).toMatchObject([{ sessionId: "s5", status: "completed", completionId: expect.stringMatching(/^s5:/) }]);
    expect(noticesOf(laterDesktop, "s5")).toEqual([]);
    expect(noticesOf(phone, "s5")).toEqual([]);
  }, 300_000);
});
