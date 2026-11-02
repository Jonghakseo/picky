/**
 * The GitHub connector through the Host's session endpoint: any client (the CLI too) may send its commands and gets the ack, a client
 * that registered `github` is kept up to date, and no daemon ever sees a GitHub command or the capability.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeClient, FakeNetwork, FakeTopology, type FakeDaemon } from "./__tests__/session-testkit.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import { GithubConnectorService } from "./github/connector-service.js";
import type { GhTool } from "./github/gh-locator.js";
import { MemoryGithubWatchStore } from "./github/watch-store.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";

let network: FakeNetwork;
let primary: FakeDaemon;
let topology: FakeTopology;
let service: GithubConnectorService;
let world: { tool: GhTool | undefined };

function endpointWith(github: GithubConnectorService | undefined): SessionEndpoint {
  return new SessionEndpoint({ topology, connector: network.connector, directory: new SessionDirectory("host-test"), ...(github ? { github } : {}), timing: { backoff: { initialMs: 1, maxMs: 4 } } });
}

beforeEach(() => {
  topology = new FakeTopology();
  network = new FakeNetwork();
  primary = network.addDaemon(1000);
  topology.setPrimary(1000);
  world = { tool: { path: "/opt/homebrew/bin/gh", source: "homebrew", version: "2.99.0" } };
  service = new GithubConnectorService({
    store: new MemoryGithubWatchStore(),
    locate: async () => world.tool,
    readAuth: async () => ({ kind: "connected", login: "octocat", scopes: ["repo"] }),
    installer: { pinnedVersion: "2.103.3", install: () => new Promise(() => {}) },
    startLogin: () => ({ cancel: () => {}, done: new Promise(() => {}) }),
    throttle: () => ({ mode: "normal" }),
  });
});
afterEach(() => service.stop());

function connect(endpoint: SessionEndpoint): { client: FakeClient; send: (frame: object) => void } {
  const client = new FakeClient();
  const connection = endpoint.connect(client);
  return { client, send: (frame) => connection.receive(JSON.stringify(frame)) };
}

const command = (id: string, type: string, fields: object = {}) => ({ id, protocolVersion: PROTOCOL_VERSION, type, ...fields });
const register = (id: string, capabilities: string[]) => command(id, "registerAppCapabilities", { capabilities: ["sessionProjectionV2", ...capabilities], profile: "desktop" });

describe("a client that registers github", () => {
  it("is sent the card state, then every change, and the daemons never see the capability", async () => {
    const endpoint = endpointWith(service);
    const app = connect(endpoint);
    const phone = connect(endpoint);
    app.send(register("r1", ["github"]));
    phone.send({ ...register("r2", ["github"]), profile: "core" });
    await network.quiesce();
    await expect.poll(() => app.client.framesOfType("githubConnectorUpdated").length).toBeGreaterThan(1);
    expect(app.client.framesOfType("githubConnectorUpdated").at(-1)).toMatchObject({ state: "connected", login: "octocat", tool: { source: "homebrew", version: "2.99.0" }, watching: true });
    expect(primary.current.frames.find((frame) => frame.type === "registerAppCapabilities")?.capabilities).not.toContain("github");

    const cli = connect(endpoint);
    cli.send(command("c1", "githubSetWatching", { enabled: false }));
    await expect.poll(() => cli.client.framesOfType("ack").length).toBe(1);
    expect(app.client.framesOfType("githubConnectorUpdated").at(-1)).toMatchObject({ watching: false });
    expect(phone.client.framesOfType("githubConnectorUpdated").at(-1)).toMatchObject({ watching: false });
    expect(cli.client.framesOfType("githubConnectorUpdated")).toEqual([]);
    expect(primary.current.frames.filter((frame) => frame.type === "githubSetWatching")).toEqual([]);
  });
});

describe("the GitHub commands", () => {
  it("answer githubStatus to a client that never registered, with the command's id and then the ack", async () => {
    const cli = connect(endpointWith(service));
    cli.send(command("c1", "githubStatus", { refresh: true }));
    await expect.poll(() => cli.client.framesOfType("ack").length).toBe(1);
    expect(cli.client.frames.map((frame) => frame.type).filter((type) => type === "githubConnectorUpdated" || type === "ack")).toEqual(["githubConnectorUpdated", "ack"]);
    expect(cli.client.framesOfType("githubConnectorUpdated")[0]).toMatchObject({ commandId: "c1", state: "connected" });
    expect(primary.current.frames.filter((frame) => frame.type === "githubStatus")).toEqual([]);
  });

  it("refuse a download while the user has a gh, and a login with none to run", async () => {
    const cli = connect(endpointWith(service));
    cli.send(command("c1", "githubStatus"));
    await expect.poll(() => cli.client.framesOfType("ack").length).toBe(1);
    cli.send(command("c2", "githubInstall"));
    await expect.poll(() => cli.client.framesOfType("error").length).toBe(1);
    expect(cli.client.framesOfType("error")[0]).toMatchObject({ code: "githubInvalid", commandId: "c2" });

    world.tool = undefined;
    cli.send(command("c3", "githubStatus", { refresh: true }));
    await expect.poll(() => cli.client.framesOfType("ack").length).toBe(2);
    cli.send(command("c4", "githubLogin"));
    await expect.poll(() => cli.client.framesOfType("error").length).toBe(2);
    expect(cli.client.framesOfType("error")[1]).toMatchObject({ code: "githubToolMissing", commandId: "c4" });
  });

  it("reject a command that is not valid", async () => {
    const cli = connect(endpointWith(service));
    cli.send(command("c1", "githubSetWatching", { enabled: "yes" }));
    await expect.poll(() => cli.client.framesOfType("error").length).toBe(1);
    expect(cli.client.framesOfType("error")[0]).toMatchObject({ code: "githubInvalid", commandId: "c1" });
  });

  it("say so when the Host has no connector, and still take the capability off a registration", async () => {
    const endpoint = endpointWith(undefined);
    const app = connect(endpoint);
    app.send(register("r1", ["github"]));
    await network.quiesce();
    expect(primary.current.frames.find((frame) => frame.type === "registerAppCapabilities")?.capabilities).not.toContain("github");
    app.send(command("c1", "githubStatus"));
    await expect.poll(() => app.client.framesOfType("error").length).toBe(1);
    expect(app.client.framesOfType("error")[0]).toMatchObject({ code: "githubUnavailable" });
  });
});
