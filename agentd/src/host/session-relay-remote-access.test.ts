/** Who is served remote access on the Host's session endpoint, and that a Host beside the Mac app serves nobody. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ControlHarness, settled, TOKEN } from "./remote-access/__tests__/control-harness.js";
import { FakeClient, FakeNetwork, FakeTopology, type FakeDaemon } from "./__tests__/session-testkit.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";

const PROTOCOL = "2026-08-25";
let harness: ControlHarness;
let network: FakeNetwork;
let topology: FakeTopology;
let primary: FakeDaemon;

beforeEach(() => {
  harness = new ControlHarness({ enabled: true, entrance: "localOnly" }, { token: TOKEN });
  topology = new FakeTopology();
  network = new FakeNetwork();
  primary = network.addDaemon(1000);
  topology.setPrimary(1000);
});
afterEach(() => harness.dispose());

/** `drives`: this Host runs remote access itself; otherwise the Mac app does. */
function endpointThat(drives: boolean): SessionEndpoint {
  return new SessionEndpoint({
    topology, connector: network.connector, directory: new SessionDirectory("host-test"), timing: { backoff: { initialMs: 1, maxMs: 4 } },
    ...(drives ? { remoteAccess: { control: harness.control, directory: harness.directory } } : {}),
  });
}
function connect(endpoint: SessionEndpoint): { client: FakeClient; send: (type: string, fields?: object) => Promise<string>; closed: () => void } {
  const client = new FakeClient();
  const connection = endpoint.connect(client);
  let count = 0;
  return {
    client,
    closed: () => connection.closed(),
    send: async (type, fields = {}) => {
      const id = `${type}-${(count += 1)}`;
      connection.receive(JSON.stringify({ id, protocolVersion: PROTOCOL, type, ...fields }));
      await network.quiesce();
      await settled();
      return id;
    },
  };
}
const register = { capabilities: ["sessionProjectionV2", "remoteAccess"], profile: "desktop" };
const remoteFrames = (client: FakeClient) => client.frames.filter(({ type }) => String(type).startsWith("remote"));
/** Everything the Host sent to the primary, on every connection. */
const toPrimary = () => primary.connections.flatMap(({ frames }) => frames);
const messenger = { action: "messengerStatus", messenger: { channel: "telegram" } };

describe("a Host that drives remote access", () => {
  it("gives a window the state at once, answers its commands, and stops with its connection", async () => {
    const window = connect(endpointThat(true));
    await window.send("registerAppCapabilities", register);
    expect(remoteFrames(window.client)).toMatchObject([{ type: "remoteAccessSnapshot", state: { gateway: { kind: "stopped" }, telegram: { hasToken: true } } }]);
    expect(toPrimary().find(({ type }) => type === "registerAppCapabilities")).toMatchObject({ capabilities: ["sessionProjectionV2"] });

    const id = await window.send("getRemoteAccess");
    expect(window.client.frames.filter(({ commandId }) => commandId === id).map(({ type }) => type)).toEqual(["remoteAccessSnapshot", "ack"]);
    const refused = await window.send("saveTelegramToken", { token: "wrong-secret" });
    const answers = window.client.frames.filter(({ commandId }) => commandId === refused);
    expect(answers.at(-1)).toMatchObject({ type: "error", code: "remoteAccessTokenInvalid" });
    expect(JSON.stringify(window.client.frames)).not.toContain("wrong-secret");
    expect(toPrimary().some(({ type }) => type === "getRemoteAccess" || type === "saveTelegramToken")).toBe(false);

    const before = window.client.frames.length;
    window.closed();
    harness.gateway({ state: "starting", port: 17_640 });
    await settled();
    expect(window.client.frames).toHaveLength(before);
  });

  it("gives pairing codes and links to no client but a desktop one", async () => {
    const endpoint = endpointThat(true);
    // The gateway and the command line are clients here too, and so is a window that did not ask.
    const [remote, silent] = [connect(endpoint), connect(endpoint)];
    await remote.send("registerAppCapabilities", { ...register, profile: "core" });
    await silent.send("registerAppCapabilities", { capabilities: ["sessionProjectionV2"], profile: "desktop" });
    await harness.connect();
    harness.say({ type: "gateway.pairing", code: "K7QM-4XTR", expiresAt: "2033-05-18T03:33:20.000Z" });
    await settled();
    for (const { client, send } of [remote, silent]) {
      expect(remoteFrames(client)).toEqual([]);
      const id = await send("startRemotePairing");
      expect(client.frames.find(({ commandId }) => commandId === id)).toMatchObject({ type: "error", code: "remoteAccessNotRegistered" });
    }
    expect(harness.hub.types()).not.toContain("hub.pairing.start");
  });

  it("answers picky telegram-* itself, with the daemon's own refusals, and leaves the other app controls alone", async () => {
    const cli = connect(endpointThat(true));
    const id = await cli.send("runAppControl", messenger);
    expect(cli.client.frames.find(({ commandId }) => commandId === id)).toMatchObject({ type: "appControlResult", handledBy: "app", messenger: { state: "off", tokenSaved: true } });
    expect(JSON.stringify(cli.client.frames)).not.toContain(TOKEN);
    const invalid = await cli.send("runAppControl", { action: "messengerStatus", messenger: { channel: "telegram", token: TOKEN } });
    expect(cli.client.frames.find(({ commandId }) => commandId === invalid)).toMatchObject({ type: "error", code: "APP_CONTROL_MESSENGER_TOKEN_UNEXPECTED" });
    const nobody = connect(endpointThat(true));
    harness.control.detach(harness.window);
    const connecting = await nobody.send("runAppControl", { action: "messengerConnect", messenger: { channel: "telegram" } });
    expect(nobody.client.frames.find(({ commandId }) => commandId === connecting)).toMatchObject({ type: "error", code: "APP_CONTROL_UNAVAILABLE" });
    await cli.send("runAppControl", { action: "open", target: "picky://hub/remote" });
    expect(toPrimary().filter(({ type }) => type === "runAppControl").map(({ action }) => action)).toEqual(["open"]);
  });

  it("keeps a list of activity for each window, and reads it again when remote access is locked", async () => {
    const line = (index: number, deviceId: string): string => JSON.stringify({ at: new Date(1_797_000_000_000 + index).toISOString(), action: "upload", deviceId });
    mkdirSync(harness.directory, { recursive: true });
    const write = (count: number): void => writeFileSync(join(harness.directory, "audit.jsonl"), Array.from({ length: count }, (_, index) => `${line(index, index === 0 ? "d1" : "d2")}\n`).join(""));
    write(3);
    const endpoint = endpointThat(true);
    const [first, second] = [connect(endpoint), connect(endpoint)];
    await first.send("registerAppCapabilities", register);
    await second.send("registerAppCapabilities", register);
    const lists = (client: FakeClient) => client.framesOfType("remoteAccessActivity").filter(({ isLoading }) => isLoading === false);
    const listed = (client: FakeClient): unknown => (lists(client).at(-1)?.entries as unknown[] | undefined)?.length;
    await first.send("reloadRemoteActivity");
    await expect.poll(() => listed(first.client)).toBe(3);
    await first.send("filterRemoteActivity", { deviceId: "d1" });
    await expect.poll(() => listed(first.client)).toBe(1);
    expect(lists(second.client)).toEqual([]);

    await harness.connect();
    write(4);
    harness.say({ type: "gateway.devices", devices: [{ id: "d1", name: "iPhone", createdAt: "2033-05-18T03:33:20.000Z", online: false, pushEnabled: false }] });
    await settled();
    expect(lists(first.client).at(-1)).toMatchObject({ deviceFilter: "d1" });
    harness.say({ type: "gateway.devices", devices: [] });
    harness.say({ type: "gateway.remoteLock", locked: true });
    await expect.poll(() => listed(first.client)).toBe(4);
    expect(lists(second.client)).toEqual([]);
  });
});

describe("a Host beside the Mac app", () => {
  it("serves none of it: the app's telegram commands go where they went, and nothing new is sent", async () => {
    const app = connect(endpointThat(false));
    await app.send("registerAppCapabilities", { capabilities: ["sessionProjectionV2", "appControl"], profile: "desktop" });
    const cli = connect(endpointThat(false));
    const id = await cli.send("runAppControl", messenger);
    expect(toPrimary().filter(({ type }) => type === "runAppControl")).toEqual([{ id, protocolVersion: PROTOCOL, type: "runAppControl", ...messenger }]);
    harness.gateway({ state: "starting", port: 17_640 });
    await settled();
    expect([...remoteFrames(app.client), ...remoteFrames(cli.client)]).toEqual([]);

    // A window that asks anyway is told no, and the daemons never see the name.
    const window = connect(endpointThat(false));
    await window.send("registerAppCapabilities", register);
    const refused = await window.send("getRemoteAccess");
    expect(window.client.frames.find(({ commandId }) => commandId === refused)).toMatchObject({ type: "error", code: "remoteAccessNotRegistered" });
    expect(remoteFrames(window.client)).toEqual([]);
    expect(toPrimary().filter(({ type }) => type === "registerAppCapabilities").map(({ capabilities }) => capabilities)).toEqual([["sessionProjectionV2", "appControl"], ["sessionProjectionV2"]]);
  });
});
