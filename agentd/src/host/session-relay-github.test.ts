/**
 * The GitHub connector through the Host's session endpoint: any client (the CLI too) may send its commands and gets the ack, a client
 * that registered `github` is kept up to date, and no daemon ever sees a GitHub command or the capability.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeClient, FakeNetwork, FakeTopology, snapshotFrame, type FakeDaemon } from "./__tests__/session-testkit.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import { GithubConnectorError, GithubConnectorService } from "./github/connector-service.js";
import { pullRequestHints } from "./github/pr-creation-hints.js";
import type { FollowClient, GithubFollowService } from "./github/follow-service.js";
import type { GhTool } from "./github/gh-locator.js";
import { MemoryGithubWatchStore } from "./github/watch-store.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";

let network: FakeNetwork;
let primary: FakeDaemon;
let topology: FakeTopology;
let service: GithubConnectorService;
let world: { tool: GhTool | undefined };

function endpointWith(github: GithubConnectorService | undefined, githubFollow?: GithubFollowService): SessionEndpoint {
  return new SessionEndpoint({ topology, connector: network.connector, directory: new SessionDirectory("host-test"), ...(github ? { github } : {}), ...(githubFollow ? { githubFollow } : {}), timing: { backoff: { initialMs: 1, maxMs: 4 } } });
}

beforeEach(() => {
  topology = new FakeTopology();
  network = new FakeNetwork();
  primary = network.addDaemon(1000);
  topology.setPrimary(1000);
  world = { tool: { path: "/opt/homebrew/bin/gh", source: "homebrew", version: "2.99.0" } };
  service = new GithubConnectorService({
    store: new MemoryGithubWatchStore(),
    locate: async () => ({ tool: world.tool }),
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

describe("the followed pull request commands", () => {
  const REF = { repo: "orbitlab/picky", number: 812 };

  /** The follow service as the relay sees it: it records the calls and answers with what a test sets. */
  function fakeFollow() {
    const calls: Array<[string, ...unknown[]]> = [];
    const clients = new Set<FollowClient>();
    const state: { fail?: Error; detail?: object; action?: object } = {};
    const guard = async <T>(name: string, args: unknown[], value: T): Promise<T> => {
      calls.push([name, ...args]);
      if (state.fail) throw state.fail;
      return value;
    };
    const follow = {
      attach: (client: FollowClient) => {
        clients.add(client);
        client.sendResponseStyles({ revision: 0, language: "en", defaultStyleId: "ask", styles: [] });
        client.sendPullRequests({ revision: 1, full: true, watching: true, sessions: [] });
      },
      detach: (client: FollowClient) => void clients.delete(client),
      trackSessions: (_client: FollowClient, ids: string[], language?: string, visible?: string) => void calls.push(["track", ids, language, visible]),
      listStyles: (_client: FollowClient, id: string, language?: string) => void calls.push(["listStyles", id, language]),
      saveStyle: (_client: FollowClient, id: string, input: unknown) => void calls.push(["saveStyle", id, input]),
      deleteStyle: (_client: FollowClient, id: string, styleId: string) => void calls.push(["deleteStyle", id, styleId]),
      resetStyle: (_client: FollowClient, id: string, styleId: string) => void calls.push(["resetStyle", id, styleId]),
      setDefaultStyle: (_client: FollowClient, id: string, styleId: string) => void calls.push(["setDefaultStyle", id, styleId]),
      preview: (input: unknown) => {
        calls.push(["preview", input]);
        return { text: "T", context: "C", instruction: "I", example: true };
      },
      followedBy: (sessionId: string) => {
        calls.push(["followedBy", sessionId]);
        return { sessionId, watching: true, pullRequests: [] };
      },
      setAutoManage: (...args: unknown[]) => void calls.push(["setAutoManage", ...args]),
      unlink: (...args: unknown[]) => void calls.push(["unlink", ...args]),
      relink: (...args: unknown[]) => guard("relink", args, undefined),
      handOff: (...args: unknown[]) => guard("handOff", args, undefined),
      dismissActivity: (...args: unknown[]) => void calls.push(["dismiss", ...args]),
      detail: (...args: unknown[]) => guard("detail", args, state.detail),
      runAction: (...args: unknown[]) => guard("runAction", args, state.action),
      projectionSeen: (sessionId: string, frame: Record<string, unknown>) => void calls.push(["hinted", sessionId, pullRequestHints(frame)]),
    } as unknown as GithubFollowService;
    return { follow, calls, clients, state };
  }

  it("send the followed pull requests to a client that registered github, and drop its tracked sessions when it leaves", async () => {
    const { follow, clients, calls } = fakeFollow();
    const app = connect(endpointWith(service, follow));
    app.send(register("r1", ["github"]));
    await expect.poll(() => app.client.framesOfType("githubPullRequestsUpdated").length).toBe(1);
    expect(app.client.framesOfType("githubPullRequestsUpdated")[0]).toMatchObject({ revision: 1, full: true, watching: true, sessions: [] });
    expect(clients.size).toBe(1);
    app.send(command("t1", "githubTrackSessions", { sessionIds: ["s1", "s2"] }));
    await expect.poll(() => app.client.framesOfType("ack").length).toBe(1);
    expect(calls).toEqual([["track", ["s1", "s2"], undefined, undefined]]);
  });

  it("pass each command's session, pull request, and fields to the follow, and acknowledge it", async () => {
    const { follow, calls } = fakeFollow();
    const cli = connect(endpointWith(service, follow));
    const send = async (id: string, type: string, fields: object) => {
      const acks = cli.client.framesOfType("ack").length;
      cli.send(command(id, type, { sessionId: "s1", ...REF, ...fields }));
      await expect.poll(() => cli.client.framesOfType("ack").length).toBe(acks + 1);
    };
    await send("a1", "githubSetAutoManage", { on: true, mode: "act", note: "n" });
    // A style or note change says nothing about the switch: the follow keeps it (and a pause).
    await send("a1b", "githubSetAutoManage", { styleId: "act", note: "" });
    await send("a2", "githubUnlink", {});
    await send("a3", "githubRelink", {});
    await send("a4", "githubHandOff", {});
    await send("a5", "githubDismissActivity", {});
    expect(calls).toEqual([
      ["setAutoManage", "s1", REF, true, { mode: "act", styleId: undefined, note: "n" }],
      ["setAutoManage", "s1", REF, undefined, { mode: undefined, styleId: "act", note: "" }],
      ["unlink", "s1", REF],
      ["relink", "s1", REF],
      ["handOff", "s1", REF, { styleId: undefined, instruction: undefined }],
      ["dismiss", "s1", REF],
    ]);
  });

  it("pass the style commands through, answer a preview to the asker, and tell the follow the language the app shows", async () => {
    const { follow, calls } = fakeFollow();
    const app = connect(endpointWith(service, follow));
    const send = async (id: string, type: string, fields: object) => {
      const acks = app.client.framesOfType("ack").length;
      app.send(command(id, type, fields));
      await expect.poll(() => app.client.framesOfType("ack").length).toBe(acks + 1);
    };
    await send("t1", "githubTrackSessions", { sessionIds: ["s1"], language: "ko", sessionId: "s1" });
    await send("s1", "githubResponseStyles", { language: "en" });
    await send("s2", "githubSaveResponseStyle", { name: "Mine", instruction: "My way.", makeDefault: true });
    await send("s3", "githubDeleteResponseStyle", { styleId: "style-1" });
    await send("s4", "githubResetResponseStyle", { styleId: "act" });
    await send("s5", "githubSetDefaultResponseStyle", { styleId: "act" });
    await send("p1", "githubResponsePreview", { instruction: "Draft" });
    expect(calls).toEqual([
      ["track", ["s1"], "ko", "s1"],
      ["listStyles", "s1", "en"],
      ["saveStyle", "s2", expect.objectContaining({ name: "Mine", instruction: "My way.", makeDefault: true })],
      ["deleteStyle", "s3", "style-1"],
      ["resetStyle", "s4", "act"],
      ["setDefaultStyle", "s5", "act"],
      ["preview", expect.objectContaining({ instruction: "Draft" })],
    ]);
    expect(app.client.framesOfType("githubResponsePreview")).toMatchObject([{ commandId: "p1", text: "T", example: true }]);
  });

  it("refuse a style that is too long, a built-in reset of a custom id, and a half-written command before the follow is asked", async () => {
    const { follow, calls } = fakeFollow();
    const app = connect(endpointWith(service, follow));
    app.send(command("e1", "githubSaveResponseStyle", { name: "x".repeat(41), instruction: "ok" }));
    app.send(command("e2", "githubSaveResponseStyle", { name: "ok", instruction: "" }));
    app.send(command("e3", "githubResetResponseStyle", { styleId: "style-1" }));
    app.send(command("e4", "githubTrackSessions", { sessionIds: [], language: "fr" }));
    await expect.poll(() => app.client.framesOfType("error").length).toBe(4);
    expect(app.client.framesOfType("error")).toMatchObject([{ commandId: "e1", code: "githubInvalid" }, { commandId: "e2", code: "githubInvalid" }, { commandId: "e3", code: "githubInvalid" }, { commandId: "e4", code: "githubInvalid" }]);
    expect(calls).toEqual([]);
  });

  it("answer the followed pull requests of a session to the asker alone, before the ack, for a client that never registered", async () => {
    const { follow, calls } = fakeFollow();
    const endpoint = endpointWith(service, follow);
    const cli = connect(endpoint);
    const app = connect(endpoint);
    app.send(register("r1", ["github"]));
    await network.quiesce();
    cli.send(command("f1", "githubFollowedPullRequests", { sessionId: "s1" }));
    await expect.poll(() => cli.client.framesOfType("ack").length).toBe(1);
    expect(cli.client.frames.map((frame) => frame.type).filter((type) => type === "githubFollowedPullRequests" || type === "ack")).toEqual(["githubFollowedPullRequests", "ack"]);
    expect(cli.client.framesOfType("githubFollowedPullRequests")[0]).toMatchObject({ commandId: "f1", sessionId: "s1", watching: true, pullRequests: [] });
    expect(app.client.framesOfType("githubFollowedPullRequests")).toEqual([]);
    expect(calls).toEqual([["followedBy", "s1"]]);
    expect(primary.current.frames.filter((frame) => frame.type === "githubFollowedPullRequests")).toEqual([]);
  });

  it("answer an opened popover with the detail for the asker alone, and a closed one with nothing", async () => {
    const { follow, state, calls } = fakeFollow();
    const app = connect(endpointWith(service, follow));
    const other = connect(endpointWith(service, follow));
    state.detail = { sessionId: "s1", repo: REF.repo, number: 812, threads: [], unresolvedTotal: 0, threadsTotal: 0, moreThreads: 0, ciJobs: [], passedCount: 3, checkedAt: "2026-11-03T05:20:00.000Z" };
    app.send(command("d1", "githubPullRequestDetail", { sessionId: "s1", ...REF, open: true }));
    await expect.poll(() => app.client.framesOfType("ack").length).toBe(1);
    expect(app.client.framesOfType("githubPullRequestDetail")).toMatchObject([{ commandId: "d1", sessionId: "s1", passedCount: 3 }]);
    expect(other.client.framesOfType("githubPullRequestDetail")).toEqual([]);
    state.detail = undefined;
    app.send(command("d2", "githubPullRequestDetail", { sessionId: "s1", ...REF, open: false }));
    await expect.poll(() => app.client.framesOfType("ack").length).toBe(2);
    expect(app.client.framesOfType("githubPullRequestDetail")).toHaveLength(1);
    expect(calls.map((call) => call[3])).toEqual([true, false]);
  });

  it("answer an action with its result before the ack, a refusal included, and pass only the fields that kind uses", async () => {
    const { follow, state, calls } = fakeFollow();
    const app = connect(endpointWith(service, follow));
    state.action = { sessionId: "s1", repo: REF.repo, number: 812, kind: "merge", ok: false, message: "Head branch was modified." };
    app.send(command("x1", "githubAction", { sessionId: "s1", ...REF, kind: "merge", method: "squash", headSha: "9fceb02", deleteBranch: true }));
    await expect.poll(() => app.client.framesOfType("ack").length).toBe(1);
    expect(app.client.frames.map((frame) => frame.type).filter((type) => type === "githubActionResult" || type === "ack")).toEqual(["githubActionResult", "ack"]);
    expect(app.client.framesOfType("githubActionResult")[0]).toMatchObject({ commandId: "x1", kind: "merge", ok: false, message: "Head branch was modified." });
    expect(calls[0]).toEqual(["runAction", "s1", REF, { kind: "merge", method: "squash", headSha: "9fceb02", deleteBranch: true, rebase: undefined, login: undefined }]);
  });

  // parity: P22-190
  it("turn the follow's refusal into the command's error, and reject a bad repository name or kind before the follow is asked", async () => {
    const { follow, state, calls } = fakeFollow();
    const app = connect(endpointWith(service, follow));
    state.fail = new GithubConnectorError("githubUnavailable", "The Pickle could not be reached: no daemon");
    app.send(command("h1", "githubHandOff", { sessionId: "s1", ...REF }));
    await expect.poll(() => app.client.framesOfType("error").length).toBe(1);
    expect(app.client.framesOfType("error")[0]).toMatchObject({ commandId: "h1", code: "githubUnavailable" });
    app.send(command("h2", "githubHandOff", { sessionId: "s1", repo: "bad repo", number: 1 }));
    app.send(command("h3", "githubAction", { sessionId: "s1", ...REF, kind: "force-push" }));
    await expect.poll(() => app.client.framesOfType("error").length).toBe(3);
    expect(app.client.framesOfType("error").slice(1)).toMatchObject([{ commandId: "h2", code: "githubInvalid" }, { commandId: "h3", code: "githubInvalid" }]);
    expect(calls).toHaveLength(1);
  });

  it("tell the follow when a Pickle's finished work suggests a new pull request, from transactions only", async () => {
    const { follow, calls } = fakeFollow();
    const app = connect(endpointWith(service, follow));
    app.send(register("r1", ["github"]));
    await network.quiesce();
    primary.current.emit(snapshotFrame("s1", { epoch: "e1", revision: 1 }));
    const url = "https://github.com/orbitlab/picky/pull/812";
    const transaction = (revision: number, mutations: object[]) => ({ type: "sessionProjectionTransaction", sessionId: "s1", epoch: "e1", baseRevision: revision - 1, revision, mutations });
    primary.current.emit(transaction(2, [{ type: "toolUpsert", tool: { toolCallId: "t1", name: "bash", status: "running", preview: "gh pr create --fill" } }]));
    primary.current.emit(transaction(3, [{ type: "toolUpsert", tool: { toolCallId: "t1", name: "bash", status: "succeeded", preview: "git push && gh pr create --fill", resultPreview: `ok\n${url}` } }]));
    primary.current.emit(transaction(4, [{ type: "artifactsSet", artifacts: [{ id: "a", kind: "github", title: "#812", url: `${url}/`, updatedAt: new Date().toISOString() }] }]));
    primary.current.emit(transaction(5, [{ type: "metaPatch", patch: { title: "nothing about a PR" } }]));
    await network.quiesce();
    // The clients still get every frame; the follow is told only about finished work that names a pull request or makes one.
    expect(app.client.framesOfType("sessionProjectionTransaction")).toHaveLength(4);
    expect(calls.filter((call) => call[0] === "hinted" && (call[2] as string[]).length > 0)).toEqual([
      ["hinted", "s1", ["tool:t1", "url:https://github.com/orbitlab/picky/pull/812"]],
      ["hinted", "s1", ["url:https://github.com/orbitlab/picky/pull/812"]],
    ]);
  });

  it("say so when the Host does not follow pull requests", async () => {
    const cli = connect(endpointWith(service));
    cli.send(command("u1", "githubHandOff", { sessionId: "s1", ...REF }));
    await expect.poll(() => cli.client.framesOfType("error").length).toBe(1);
    expect(cli.client.framesOfType("error")[0]).toMatchObject({ commandId: "u1", code: "githubUnavailable" });
  });
});
