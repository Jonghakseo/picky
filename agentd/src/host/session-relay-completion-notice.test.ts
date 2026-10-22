/**
 * The macOS banner notice (docs/multi-platform-plan.md 6.7, step 2g): the Host sends it to the clients that registered as desktop
 * clients and to nobody else. Only the app knows whether the Pickle's card is open, so it, not the Host, decides to show the banner.
 */
import { describe, expect, it } from "vitest";
import { FakeClient, FakeNetwork, FakeTopology, registrationCommand } from "./__tests__/session-testkit.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";

const NOTICE = { completionId: "s1:4", sessionId: "s1", title: "Audit", status: "completed" as const, summary: "All good" };

function setup() {
  const topology = new FakeTopology();
  const network = new FakeNetwork();
  network.addDaemon(1000);
  topology.setPrimary(1000);
  const endpoint = new SessionEndpoint({ topology, connector: network.connector, directory: new SessionDirectory("host-test"), timing: { backoff: { initialMs: 1, maxMs: 4 } } });
  const connect = (): { client: FakeClient; send: (frame: object) => void } => {
    const client = new FakeClient();
    const connection = endpoint.connect(client);
    return { client, send: (frame) => connection.receive(JSON.stringify(frame)) };
  };
  return { endpoint, network, connect };
}

describe("notifyDesktopClients", () => {
  it("reaches the desktop clients, one notice each, and no core client and no client that never registered", async () => {
    const { endpoint, network, connect } = setup();
    const app = connect();
    const secondApp = connect();
    const phone = connect();
    const cli = connect();
    app.send(registrationCommand("app", "desktop"));
    secondApp.send(registrationCommand("app-2", "desktop"));
    phone.send(registrationCommand("phone", "core"));
    await network.quiesce();

    const sent = endpoint.notifyDesktopClients(NOTICE);

    expect(sent).toBe(2);
    expect(app.client.framesOfType("pickleCompletionNotice")).toMatchObject([NOTICE]);
    expect(secondApp.client.framesOfType("pickleCompletionNotice")).toMatchObject([NOTICE]);
    expect(phone.client.framesOfType("pickleCompletionNotice")).toEqual([]);
    expect(cli.client.framesOfType("pickleCompletionNotice")).toEqual([]);
  });

  it("treats an older app that declares no profile as a desktop client by its capabilities", async () => {
    const { endpoint, network, connect } = setup();
    const legacy = connect();
    legacy.send({ id: "legacy", protocolVersion: "2026-08-25", type: "registerAppCapabilities", capabilities: ["externalEntry", "sessionProjectionV2"] });
    await network.quiesce();

    expect(endpoint.notifyDesktopClients(NOTICE)).toBe(1);
    expect(legacy.client.framesOfType("pickleCompletionNotice")).toHaveLength(1);
  });

  it("reaches nobody, and says so, when no desktop client is connected", async () => {
    const { endpoint, network, connect } = setup();
    const phone = connect();
    phone.send(registrationCommand("phone", "core"));
    await network.quiesce();

    expect(endpoint.notifyDesktopClients(NOTICE)).toBe(0);
  });
});
