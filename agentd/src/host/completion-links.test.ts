/**
 * The Host's own connection to every daemon (docs/multi-platform-plan.md 6.7, step 2g): a daemon always has a holder of
 * `pickleCompletion` to send a finished Pickle to, the Host routes it, and the main agent's share goes to the primary.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { CompletionLinks, DEFAULT_MAIN_DELIVERY_TIMEOUT_MS, type IdleReleaseHost } from "./completion-links.js";
import type { PickleCompletion } from "./completion-router.js";
import type { SessionTopology } from "./session-directory.js";
import type { UpstreamSocketHandlers } from "./upstream-link.js";
import type { InboxAgentOperation, InboxAgentResult } from "../domain/inbox.js";
import type { GithubAgentOperation, GithubAgentResult } from "../domain/github-follow.js";
import { VaultRequestError, type VaultAgentOperation, type VaultAgentResult } from "../domain/vault.js";

type Sent = Record<string, unknown> & { type: string; id: string };

/** One socket the Host opened to a daemon, seen from the daemon's side. */
interface DaemonConnection {
  daemon: string;
  handlers: UpstreamSocketHandlers;
  sent: Sent[];
  closed: boolean;
  /** The daemon's `hello`, which is what makes the link ready. */
  hello(): void;
  /** The daemon asks for a completion to be routed. */
  request(requestId: string, completion?: Partial<PickleCompletion>): void;
  /** The daemon closes the socket. */
  drop(): void;
}

function harness(route: (completion: PickleCompletion) => Promise<void> = async () => {}, options: { onSessionHeld?: (daemon: string, sessionId: string) => void; mainDeliveryTimeoutMs?: number; idleRelease?: IdleReleaseHost; idleReleaseReplyTimeoutMs?: number; inbox?: (sessionId: string, operation: InboxAgentOperation) => Promise<InboxAgentResult>; github?: (sessionId: string, operation: GithubAgentOperation) => Promise<GithubAgentResult>; vault?: (sessionId: string, operation: VaultAgentOperation, linkId: string) => Promise<VaultAgentResult>; vaultLinkClosed?: (linkId: string) => void } = {}) {
  const connections: DaemonConnection[] = [];
  const topology = {
    primary: 1000 as number | undefined,
    children: [] as Array<{ sessionId: string; generation: number; port: number }>,
    primaryPort() { return this.primary; },
    liveChildren() { return this.children; },
    childFor(sessionId: string) { return this.children.find((child) => child.sessionId === sessionId); },
  };
  const links = new CompletionLinks({
    connector: ({ daemon }, handlers) => {
      const connection: DaemonConnection = {
        daemon, handlers, sent: [], closed: false,
        hello: () => handlers.onMessage(JSON.stringify({ type: "hello" })),
        request: (requestId, completion = {}) => handlers.onMessage(JSON.stringify({
          type: "pickleCompletionRequested", requestId, sessionId: "s1", prompt: "Pickle finished.", completionId: "s1:4", title: "Audit", status: "completed",
          notifyMainOnCompletion: true, notifyMacOSOnCompletion: false, ...completion,
        })),
        drop: () => { connection.closed = true; handlers.onClose(); },
      };
      connections.push(connection);
      return { send: (text) => { connection.sent.push(JSON.parse(text) as Sent); }, close: () => { connection.closed = true; } };
    },
    topology: topology as Pick<SessionTopology, "primaryPort" | "liveChildren" | "childFor">,
    route,
    backoff: { initialMs: 10, maxMs: 10 },
    ...options,
  });
  const of = (daemon: string) => connections.filter((connection) => connection.daemon === daemon);
  return { links, topology, connections, of };
}

afterEach(() => { vi.useRealTimers(); });

describe("the links to the daemons", () => {
  it("opens one to the primary and one to every live child, each registering as a core client: all for pickleCompletion, inboxRequests, githubRequests, and vaultRequests, a child also for pickleIdleRelease", () => {
    const { links, topology, connections } = harness();
    topology.children = [{ sessionId: "s1", generation: 1, port: 2001 }, { sessionId: "s2", generation: 3, port: 2002 }];

    links.sync();
    for (const connection of connections) connection.hello();

    expect(connections.map((connection) => connection.daemon).sort()).toEqual(["child:s1#1", "child:s2#3", "primary"]);
    for (const connection of connections) {
      const capabilities = connection.daemon === "primary" ? ["pickleCompletion", "inboxRequests", "githubRequests", "vaultRequests"] : ["pickleCompletion", "pickleIdleRelease", "inboxRequests", "githubRequests", "vaultRequests"];
      expect(connection.sent).toMatchObject([{ type: "registerAppCapabilities", capabilities, profile: "core" }]);
    }
    links.stop();
  });

  it("opens a link when a child starts, closes it when the child exits, and leaves the others alone", () => {
    const { links, topology, of } = harness();
    links.sync();
    topology.children = [{ sessionId: "s1", generation: 1, port: 2001 }];
    links.sync();
    links.sync();
    expect(of("child:s1#1")).toHaveLength(1);

    topology.children = [];
    links.sync();

    expect(of("child:s1#1")[0]?.closed).toBe(true);
    expect(of("primary")[0]?.closed).toBe(false);
    links.stop();
  });

  it("opens a link to a respawned child as a new daemon", () => {
    const { links, topology, of } = harness();
    topology.children = [{ sessionId: "s1", generation: 1, port: 2001 }];
    links.sync();
    topology.children = [{ sessionId: "s1", generation: 2, port: 2002 }];
    links.sync();

    expect(of("child:s1#1")[0]?.closed).toBe(true);
    expect(of("child:s1#2")).toHaveLength(1);
    links.stop();
  });

  it("registers again on a new socket after the daemon's connection drops while the daemon lives, so a daemon is never left without its holder", async () => {
    const { links, of } = harness();
    links.sync();
    of("primary")[0]?.hello();

    of("primary")[0]?.drop();
    await vi.waitFor(() => expect(of("primary")).toHaveLength(2));
    of("primary")[1]?.hello();

    expect(of("primary")[1]?.sent).toMatchObject([{ type: "registerAppCapabilities", capabilities: ["pickleCompletion", "inboxRequests", "githubRequests", "vaultRequests"] }]);
    links.stop();
  });
});

describe("a child that has its session", () => {
  const owned = (id: unknown, sessions: unknown) => JSON.stringify({ type: "pickleSessionsSnapshot", commandId: id, sessions });

  it("is asked for it on every connection, and only its own answer about its own session counts", () => {
    const held: string[] = [];
    const { links, topology, of } = harness(undefined, { onSessionHeld: (daemon, sessionId) => held.push(`${daemon} ${sessionId}`) });
    topology.children = [{ sessionId: "s1", generation: 1, port: 2001 }];
    links.sync();
    of("primary")[0]?.hello();
    const child = of("child:s1#1")[0]!;
    child.hello();
    const query = child.sent.find((frame) => frame.type === "listOwnedSessions")!;
    expect(of("primary")[0]?.sent.map((frame) => frame.type)).toEqual(["registerAppCapabilities"]);

    child.handlers.onMessage(owned("another", [{ id: "s1" }]));
    expect(held).toEqual([]);
    child.handlers.onMessage(owned(query.id, [{ id: "s1" }]));
    child.handlers.onMessage(owned(query.id, [{ id: "s1" }]));
    expect(held).toEqual(["child:s1#1 s1"]);
    links.stop();
  });

  it("is not taken to have it when it lists none, as before a creation", () => {
    const held: string[] = [];
    const { links, topology, of } = harness(undefined, { onSessionHeld: (_daemon, sessionId) => held.push(sessionId) });
    topology.children = [{ sessionId: "s1", generation: 1, port: 2001 }];
    links.sync();
    const child = of("child:s1#1")[0]!;
    child.hello();
    child.handlers.onMessage(owned(child.sent[1]!.id, []));
    expect(held).toEqual([]);
    links.stop();
  });
});

describe("a daemon's completion request", () => {
  it("is routed by the Host, and answered with success once the Host delivered it", async () => {
    const routed: PickleCompletion[] = [];
    const { links, topology, of } = harness(async (completion) => { routed.push(completion); });
    topology.children = [{ sessionId: "s1", generation: 1, port: 2001 }];
    links.sync();
    const child = of("child:s1#1")[0]!;
    child.hello();

    child.request("completion-1");

    await vi.waitFor(() => expect(child.sent.map((frame) => frame.type)).toEqual(["registerAppCapabilities", "completePickleCompletion"]));
    expect(child.sent[1]).toMatchObject({ requestId: "completion-1" });
    expect(child.sent[1]).not.toHaveProperty("errorMessage");
    expect(routed).toMatchObject([{ sessionId: "s1", completionId: "s1:4", prompt: "Pickle finished.", notifyMainOnCompletion: true, notifyMacOSOnCompletion: false }]);
    links.stop();
  });

  it("is answered with the reason when the Host could not deliver it, and the Host does not try again by itself", async () => {
    const route = vi.fn(async () => { throw new Error("Main runtime is not configured for Pickle completion delivery"); });
    const { links, of } = harness(route);
    links.sync();
    const primary = of("primary")[0]!;
    primary.hello();

    primary.request("completion-2");

    await vi.waitFor(() => expect(primary.sent[1]).toMatchObject({ type: "completePickleCompletion", requestId: "completion-2", errorMessage: "Main runtime is not configured for Pickle completion delivery" }));
    expect(route).toHaveBeenCalledTimes(1);
    links.stop();
  });

  it("is refused, not routed, when it is missing what the Host needs", async () => {
    const route = vi.fn(async () => {});
    const { links, of } = harness(route);
    links.sync();
    const primary = of("primary")[0]!;
    primary.hello();

    primary.handlers.onMessage(JSON.stringify({ type: "pickleCompletionRequested", requestId: "completion-3", sessionId: "s1" }));

    await vi.waitFor(() => expect(primary.sent[1]).toMatchObject({ type: "completePickleCompletion", requestId: "completion-3", errorMessage: expect.any(String) }));
    expect(route).not.toHaveBeenCalled();
    links.stop();
  });

  it("ignores every other frame a daemon sends on the link", () => {
    const route = vi.fn(async () => {});
    const { links, of } = harness(route);
    links.sync();
    const primary = of("primary")[0]!;
    primary.hello();

    primary.handlers.onMessage(JSON.stringify({ type: "sessionProjectionTransaction", sessionId: "s1" }));
    primary.handlers.onMessage("not json");

    expect(route).not.toHaveBeenCalled();
    expect(primary.sent).toHaveLength(1);
    links.stop();
  });
});

describe("delivering a completion to the main agent", () => {
  const completion: PickleCompletion = { sessionId: "s1", prompt: "Pickle finished.", completionId: "s1:4", title: "Audit", status: "completed", summary: "All good", cwd: "/tmp/p", notifyMainOnCompletion: true, notifyMacOSOnCompletion: true };

  it("sends the primary the notify command with everything the main agent needs, and resolves once the primary acknowledged it", async () => {
    const { links, of } = harness();
    links.sync();
    const primary = of("primary")[0]!;
    primary.hello();

    const delivery = links.deliverMain(completion);
    await vi.waitFor(() => expect(primary.sent).toHaveLength(2));
    const command = primary.sent[1]!;
    primary.handlers.onMessage(JSON.stringify({ type: "ack", commandId: command.id }));

    await expect(delivery).resolves.toBeUndefined();
    expect(command).toMatchObject({ type: "notifyMainOfPickleCompletion", sessionId: "s1", prompt: "Pickle finished.", completionId: "s1:4", title: "Audit", status: "completed", summary: "All good", cwd: "/tmp/p" });
    links.stop();
  });

  it("fails with the primary's own reason when it refuses", async () => {
    const { links, of } = harness();
    links.sync();
    const primary = of("primary")[0]!;
    primary.hello();

    const delivery = links.deliverMain(completion);
    await vi.waitFor(() => expect(primary.sent).toHaveLength(2));
    primary.handlers.onMessage(JSON.stringify({ type: "error", commandId: primary.sent[1]!.id, code: "x", message: "Main runtime is not configured for Pickle completion delivery" }));

    await expect(delivery).rejects.toThrow("Main runtime is not configured for Pickle completion delivery");
    links.stop();
  });

  it("fails when the primary does not answer within the bound, and when its connection drops with the command in flight", async () => {
    vi.useFakeTimers();
    const { links, of } = harness(async () => {}, { mainDeliveryTimeoutMs: 1_000 });
    links.sync();
    const primary = of("primary")[0]!;
    primary.hello();

    const slow = links.deliverMain(completion);
    const slowOutcome = slow.then(() => "delivered", (error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(1_001);
    expect(await slowOutcome).toBe("The primary did not answer in time.");

    const interrupted = links.deliverMain({ ...completion, completionId: "s1:5" });
    const interruptedOutcome = interrupted.then(() => "delivered", (error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(1);
    primary.drop();
    expect(await interruptedOutcome).toBe("The Host's connection to the daemon closed.");
    links.stop();
  });

  it("waits for the primary's link to be ready instead of failing while the primary starts", async () => {
    vi.useFakeTimers();
    const { links, of } = harness();
    links.sync();
    const primary = of("primary")[0]!;

    const delivery = links.deliverMain(completion);
    await vi.advanceTimersByTimeAsync(300);
    expect(primary.sent).toEqual([]);
    primary.hello();
    await vi.advanceTimersByTimeAsync(300);
    const command = primary.sent.find((frame) => frame.type === "notifyMainOfPickleCompletion")!;
    primary.handlers.onMessage(JSON.stringify({ type: "ack", commandId: command.id }));

    await expect(delivery).resolves.toBeUndefined();
    links.stop();
  });

  it("gives up when the primary's link never becomes ready within the bound", async () => {
    vi.useFakeTimers();
    const { links } = harness();
    links.sync();

    const outcome = links.deliverMain(completion).then(() => "delivered", (error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(DEFAULT_MAIN_DELIVERY_TIMEOUT_MS + 1_000);

    expect(await outcome).toBe("The Host is not connected to the primary.");
    links.stop();
  });
});

describe("a child's idle release request", () => {
  function idleHarness(decision: { approved: true } | { approved: false; reason: string }, options: { idleReleaseReplyTimeoutMs?: number } = {}) {
    const calls: string[] = [];
    const idleRelease: IdleReleaseHost = {
      decideIdleRelease: (request) => { calls.push(`decide:${request.sessionId}#${request.generation}:${request.quietMs}:${request.viewedOnly}`); return decision; },
      idleReleaseAcked: (sessionId, generation) => { calls.push(`acked:${sessionId}#${generation}`); },
      idleReleaseLinkLost: (sessionId, generation) => { calls.push(`linkLost:${sessionId}#${generation}`); },
      idleReleaseUnconfirmed: (sessionId, generation) => { calls.push(`unconfirmed:${sessionId}#${generation}`); },
      idleReleaseEnded: (sessionId, generation) => { calls.push(`ended:${sessionId}#${generation}`); },
    };
    const world = harness(async () => {}, { idleRelease, ...options });
    world.topology.children = [{ sessionId: "s1", generation: 2, port: 2001 }];
    world.links.sync();
    const child = world.of("child:s1#2")[0]!;
    child.hello();
    const ask = (requestId: string, fields: Record<string, unknown> = {}) => child.handlers.onMessage(JSON.stringify({ type: "pickleIdleReleaseRequested", requestId, sessionId: "s1", quietMs: 600_000, viewedOnly: false, ...fields }));
    return { ...world, child, calls, ask };
  }

  it("is denied with the Host's decision, and the child stays: nothing else follows", () => {
    const { links, child, calls, ask } = idleHarness({ approved: false, reason: "a command was just placed on the child" });
    ask("idle-1");

    expect(child.sent[1]).toMatchObject({ type: "completePickleIdleRelease", requestId: "idle-1", approved: false });
    expect(calls).toEqual(["decide:s1#2:600000:false"]);
    links.stop();
  });

  it("is approved, and the child's ack is what makes the Host wait for its exit", async () => {
    const { links, child, calls, ask } = idleHarness({ approved: true });
    ask("idle-2", { viewedOnly: true });

    expect(child.sent[1]).toMatchObject({ type: "completePickleIdleRelease", requestId: "idle-2", approved: true });
    expect(calls).toEqual(["decide:s1#2:600000:true"]);
    child.handlers.onMessage(JSON.stringify({ type: "ack", commandId: child.sent[1]!.id }));

    await vi.waitFor(() => expect(calls).toEqual(["decide:s1#2:600000:true", "acked:s1#2"]));
    links.stop();
  });

  it("ends the hold when the child refuses the commit before it fenced anything", async () => {
    const { links, child, calls, ask } = idleHarness({ approved: true });
    ask("idle-3");
    child.handlers.onMessage(JSON.stringify({ type: "error", commandId: child.sent[1]!.id, code: "async_control_blocked", message: "Idle release refused: the Pickle was used after the request" }));

    await vi.waitFor(() => expect(calls).toContain("ended:s1#2"));
    expect(calls).not.toContain("acked:s1#2");
    expect(calls).not.toContain("unconfirmed:s1#2");
    links.stop();
  });

  it.each([
    ["runtime_release_failed", "Runtime release could not be completed: Session writes did not finish in time"],
    [undefined, "an error without a code"],
  ])("does not end the hold when the child's error (%s) may come after its fence", async (code, message) => {
    const { links, child, calls, ask } = idleHarness({ approved: true });
    ask("idle-3b");
    child.handlers.onMessage(JSON.stringify({ type: "error", commandId: child.sent[1]!.id, ...(code ? { code } : {}), message }));

    await vi.waitFor(() => expect(calls).toContain("unconfirmed:s1#2"));
    expect(calls.some((call) => call.startsWith("ended:"))).toBe(false);
    links.stop();
  });

  it("does not end the hold when the child does not answer within the bound: it may have fenced", async () => {
    vi.useFakeTimers();
    const { links, calls, ask } = idleHarness({ approved: true }, { idleReleaseReplyTimeoutMs: 1_000 });
    ask("idle-4");
    await vi.advanceTimersByTimeAsync(1_001);

    expect(calls).toContain("unconfirmed:s1#2");
    expect(calls.some((call) => call.startsWith("ended:"))).toBe(false);
    links.stop();
  });

  it("tells the lifecycle the link was lost when the child's socket closes before its answer is read, and does not call that a refusal", async () => {
    const { links, child, calls, ask } = idleHarness({ approved: true });
    ask("idle-5");
    child.drop();

    await vi.waitFor(() => expect(calls).toContain("linkLost:s1#2"));
    expect(calls.some((call) => call.startsWith("ended:"))).toBe(false);
    links.stop();
  });

  it("denies a request that names another session, and one on the primary's link, without asking the lifecycle", () => {
    const { links, child, of, calls, ask } = idleHarness({ approved: true });
    ask("idle-6", { sessionId: "s2" });
    expect(child.sent[1]).toMatchObject({ requestId: "idle-6", approved: false });

    const primary = of("primary")[0]!;
    primary.hello();
    primary.handlers.onMessage(JSON.stringify({ type: "pickleIdleReleaseRequested", requestId: "idle-7", sessionId: "s1", quietMs: 1, viewedOnly: false }));
    expect(primary.sent[1]).toMatchObject({ requestId: "idle-7", approved: false });
    expect(calls).toEqual([]);
    links.stop();
  });
});

describe("an agent's inbox request", () => {
  const item = { id: "inbox-1", title: "PR #812 배포 후 팔로업", source: { kind: "pickle" as const, sessionId: "s1" }, state: "scheduled" as const, createdAt: "2026-11-02T06:00:00.000Z", updatedAt: "2026-11-02T06:00:00.000Z", attachmentCount: 0, updates: 0, body: "", attachments: [] };
  const ask = (connection: DaemonConnection, requestId: string, sessionId: string, operation: object) =>
    connection.handlers.onMessage(JSON.stringify({ type: "inboxRequested", requestId, sessionId, operation }));
  const answers = (connection: DaemonConnection) => connection.sent.filter((frame) => frame.type === "completeInboxRequest");

  it("applies a child's request for its own Pickle and answers with the mailbox's result", async () => {
    const seen: Array<[string, InboxAgentOperation]> = [];
    const { links, topology, of } = harness(undefined, { inbox: async (sessionId, operation) => { seen.push([sessionId, operation]); return { item, replaced: false }; } });
    topology.children = [{ sessionId: "s1", generation: 1, port: 2001 }];
    links.sync();
    const child = of("child:s1#1")[0]!;
    child.hello();

    ask(child, "r1", "s1", { op: "post", title: "PR #812 배포 후 팔로업", deliverAt: "2026-11-04T06:30:00.000Z", sessionLabel: "결제 모듈 리팩터" });
    await vi.waitFor(() => expect(answers(child)).toHaveLength(1));

    expect(seen).toEqual([["s1", { op: "post", title: "PR #812 배포 후 팔로업", deliverAt: "2026-11-04T06:30:00.000Z", sessionLabel: "결제 모듈 리팩터" }]]);
    expect(answers(child)[0]).toMatchObject({ requestId: "r1", result: { item: { id: "inbox-1" }, replaced: false } });
    links.stop();
  });

  it("refuses a child that speaks for another session, and a malformed request, without touching the mailbox", async () => {
    const inbox = vi.fn(async () => ({}));
    const { links, topology, of } = harness(undefined, { inbox });
    topology.children = [{ sessionId: "s1", generation: 1, port: 2001 }];
    links.sync();
    const child = of("child:s1#1")[0]!;
    child.hello();

    ask(child, "r1", "someone-else", { op: "list" });
    ask(child, "r2", "s1", { op: "erase" });
    ask(child, "r3", "s1", { op: "post", title: "메일 특이사항", cronJobId: "mail-watch" });

    expect(answers(child)).toMatchObject([{ requestId: "r1", errorCode: "inboxCallerRejected" }, { requestId: "r2", errorCode: "inboxInvalid" }, { requestId: "r3", errorCode: "inboxCallerRejected" }]);
    expect(inbox).not.toHaveBeenCalled();
    links.stop();
  });

  it("passes the mailbox's refusal back with its code, so the agent can read why", async () => {
    const refusal = Object.assign(new Error("This source already posted 5 items in the last hour."), { code: "inboxRateLimited" });
    const { links, of } = harness(undefined, { inbox: async () => { throw refusal; } });
    links.sync();
    const primary = of("primary")[0]!;
    primary.hello();

    ask(primary, "r1", "picky", { op: "post", title: "sixth" });
    await vi.waitFor(() => expect(answers(primary)).toHaveLength(1));

    expect(answers(primary)[0]).toMatchObject({ requestId: "r1", errorCode: "inboxRateLimited", errorMessage: "This source already posted 5 items in the last hour." });
    links.stop();
  });
});

describe("a Pickle's pull request request", () => {
  const ask = (connection: DaemonConnection, requestId: string, sessionId: string, operation: object) =>
    connection.handlers.onMessage(JSON.stringify({ type: "githubRequested", requestId, sessionId, operation }));
  const answers = (connection: DaemonConnection) => connection.sent.filter((frame) => frame.type === "completeGithubRequest");

  it("applies a child's request for its own Pickle and answers with the result", async () => {
    const seen: Array<[string, GithubAgentOperation]> = [];
    const { links, topology, of } = harness(undefined, { github: async (sessionId, operation) => { seen.push([sessionId, operation]); return { repo: "o/r", number: 812, alreadyFollowing: false }; } });
    topology.children = [{ sessionId: "s1", generation: 1, port: 2001 }];
    links.sync();
    const child = of("child:s1#1")[0]!;
    child.hello();

    ask(child, "r1", "s1", { op: "follow", repo: "o/r", number: 812 });
    await vi.waitFor(() => expect(answers(child)).toHaveLength(1));

    expect(seen).toEqual([["s1", { op: "follow", repo: "o/r", number: 812 }]]);
    expect(answers(child)[0]).toMatchObject({ requestId: "r1", result: { repo: "o/r", number: 812 } });
    links.stop();
  });

  it("refuses a child that speaks for another session, and a malformed request, without touching the follow", async () => {
    const github = vi.fn(async () => ({ repo: "o/r", number: 1 }));
    const { links, topology, of } = harness(undefined, { github });
    topology.children = [{ sessionId: "s1", generation: 1, port: 2001 }];
    links.sync();
    const child = of("child:s1#1")[0]!;
    child.hello();

    ask(child, "r1", "someone-else", { op: "follow", number: 1 });
    ask(child, "r2", "s1", { op: "merge", number: 1 });

    expect(answers(child)).toMatchObject([{ requestId: "r1", errorCode: "githubInvalid" }, { requestId: "r2", errorCode: "githubInvalid" }]);
    expect(github).not.toHaveBeenCalled();
    links.stop();
  });

  it("passes the Host's refusal back with its code, so the Pickle can ask the user", async () => {
    const refusal = Object.assign(new Error("Another Pickle follows o/r#7. Ask the user."), { code: "githubFollowedElsewhere" });
    const { links, of } = harness(undefined, { github: async () => { throw refusal; } });
    links.sync();
    const primary = of("primary")[0]!;
    primary.hello();

    ask(primary, "r1", "s9", { op: "follow", repo: "o/r", number: 7 });
    await vi.waitFor(() => expect(answers(primary)).toHaveLength(1));

    expect(answers(primary)[0]).toMatchObject({ requestId: "r1", errorCode: "githubFollowedElsewhere", errorMessage: "Another Pickle follows o/r#7. Ask the user." });
    links.stop();
  });
});

describe("a command the Host sends to a daemon", () => {
  it("waits for the daemon's link, sends the command with the Host's id, and resolves at the ack", async () => {
    const { links, topology, of } = harness();
    topology.children = [{ sessionId: "s1", generation: 2, port: 2001 }];
    links.sync();
    const child = of("child:s1#2")[0]!;
    const sent = links.sendToDaemon({ kind: "child", sessionId: "s1", generation: 2 }, { type: "followUp", sessionId: "s1", text: "hello" }, 2_000);
    child.hello();
    await vi.waitFor(() => expect(child.sent.some((frame) => frame.type === "followUp")).toBe(true));
    const frame = child.sent.find((entry) => entry.type === "followUp")!;
    expect(frame).toMatchObject({ sessionId: "s1", text: "hello" });
    child.handlers.onMessage(JSON.stringify({ type: "ack", commandId: frame.id }));
    await expect(sent).resolves.toBeUndefined();
    links.stop();
  });

  it("says it was the Pickle's daemon, not the primary, when a child does not answer in time", async () => {
    vi.useFakeTimers();
    const { links, topology, of } = harness();
    topology.children = [{ sessionId: "s1", generation: 2, port: 2001 }];
    links.sync();
    const child = of("child:s1#2")[0]!;
    child.hello();
    const outcome = links.sendToDaemon({ kind: "child", sessionId: "s1", generation: 2 }, { type: "followUp", sessionId: "s1", text: "hello" }, 1_000)
      .then(() => "delivered", (error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(1_001);
    expect(await outcome).toBe("This Pickle's daemon did not answer in time.");
    links.stop();
  });

  it("rejects with the daemon's refusal", async () => {
    const { links, of } = harness();
    links.sync();
    const primary = of("primary")[0]!;
    primary.hello();
    const sent = links.sendToDaemon({ kind: "primary" }, { type: "recordSystemNote", sessionId: "s1", text: "x" }, 2_000);
    await vi.waitFor(() => expect(primary.sent.some((frame) => frame.type === "recordSystemNote")).toBe(true));
    const frame = primary.sent.find((entry) => entry.type === "recordSystemNote")!;
    primary.handlers.onMessage(JSON.stringify({ type: "error", commandId: frame.id, code: "sessionNotFound", message: "Session not found" }));
    await expect(sent).rejects.toThrow("Session not found");
    links.stop();
  });
});

describe("an agent's Vault request", () => {
  const ask = (connection: DaemonConnection, requestId: string, sessionId: string, operation: object) =>
    connection.handlers.onMessage(JSON.stringify({ type: "vaultRequested", requestId, sessionId, operation }));
  const answers = (connection: DaemonConnection) => connection.sent.filter((frame) => frame.type === "completeVaultRequest");
  const begin = { op: "begin", requester: { externalTurn: false, hasUI: true }, action: { route: "http", item: "Sentry API", method: "GET", url: "https://sentry.io/api/0/", callId: "call-1" } };

  it("applies a child's request for its own Pickle and answers with the Vault's result", async () => {
    const seen: Array<[string, VaultAgentOperation]> = [];
    const { links, topology, of } = harness(undefined, { vault: async (sessionId, operation) => { seen.push([sessionId, operation]); return { items: [{ name: "Sentry API", kind: "token", hosts: ["sentry.io"], approval: "ask" }] }; } });
    topology.children = [{ sessionId: "s1", generation: 1, port: 2001 }];
    links.sync();
    const child = of("child:s1#1")[0]!;
    child.hello();

    ask(child, "r1", "s1", { op: "list" });
    await vi.waitFor(() => expect(answers(child)).toHaveLength(1));

    expect(seen).toEqual([["s1", { op: "list" }]]);
    expect(answers(child)[0]).toMatchObject({ requestId: "r1", result: { items: [{ name: "Sentry API", hosts: ["sentry.io"] }] } });
    links.stop();
  });

  it("refuses a child that speaks for another session, and a malformed request, without touching the Vault", async () => {
    const vault = vi.fn(async () => ({}));
    const { links, topology, of } = harness(undefined, { vault });
    topology.children = [{ sessionId: "s1", generation: 1, port: 2001 }];
    links.sync();
    const child = of("child:s1#1")[0]!;
    child.hello();

    ask(child, "r1", "someone-else", begin);
    ask(child, "r2", "s1", { op: "reveal" });
    ask(child, "r3", "s1", { ...begin, requester: { externalTurn: "no", hasUI: true } });

    expect(answers(child)).toMatchObject([{ requestId: "r1", errorCode: "vaultInvalid" }, { requestId: "r2", errorCode: "vaultInvalid" }, { requestId: "r3", errorCode: "vaultInvalid" }]);
    expect(vault).not.toHaveBeenCalled();
    links.stop();
  });

  it("lets the primary speak for the main agent and for the Pickles it runs itself", async () => {
    const seen: string[] = [];
    const { links, of } = harness(undefined, { vault: async (sessionId) => { seen.push(sessionId); return {}; } });
    links.sync();
    const primary = of("primary")[0]!;
    primary.hello();

    ask(primary, "r1", "picky", { op: "list" });
    ask(primary, "r2", "a-pickle-the-primary-runs", { op: "list" });
    await vi.waitFor(() => expect(answers(primary)).toHaveLength(2));
    expect(seen).toEqual(["picky", "a-pickle-the-primary-runs"]);
    links.stop();
  });

  it("passes the Vault's refusal back with its code and sentence, and says nothing of any other failure", async () => {
    const { links, of } = harness(undefined, {
      vault: async (_sessionId, operation) => {
        if (operation.op === "list") throw new VaultRequestError("vaultTargetNotAllowed", "That credential cannot be used for that request.");
        throw new Error("database is locked while writing tok_live_secret");
      },
    });
    links.sync();
    const primary = of("primary")[0]!;
    primary.hello();

    ask(primary, "r1", "picky", { op: "list" });
    ask(primary, "r2", "picky", begin);
    await vi.waitFor(() => expect(answers(primary)).toHaveLength(2));

    expect(answers(primary)).toMatchObject([
      { requestId: "r1", errorCode: "vaultTargetNotAllowed", errorMessage: "That credential cannot be used for that request." },
      { requestId: "r2", errorCode: "vaultRequestFailed", errorMessage: "The Vault could not answer." },
    ]);
    expect(JSON.stringify(answers(primary))).not.toContain("tok_live_secret");
    links.stop();
  });

  it("refuses every request when the Host has no Vault", () => {
    const { links, of } = harness();
    links.sync();
    const primary = of("primary")[0]!;
    primary.hello();
    ask(primary, "r1", "picky", { op: "list" });
    expect(answers(primary)).toMatchObject([{ requestId: "r1", errorCode: "vaultUnavailable" }]);
    links.stop();
  });

  describe("the link it came in on", () => {
    function linkIds(vaultLinkClosed: (linkId: string) => void = () => undefined) {
      const asked: Array<{ sessionId: string; linkId: string }> = [];
      const built = harness(undefined, { vault: async (sessionId, _operation, linkId) => { asked.push({ sessionId, linkId }); return {}; }, vaultLinkClosed });
      return { ...built, asked };
    }

    it("names the link by an id that differs from one link to another, and tells the Vault when that link's socket closes", async () => {
      const closed: string[] = [];
      const { links, topology, of, asked } = linkIds((id) => closed.push(id));
      topology.children = [{ sessionId: "s1", generation: 1, port: 2001 }];
      links.sync();
      const primary = of("primary")[0]!;
      const child = of("child:s1#1")[0]!;
      primary.hello();
      child.hello();
      ask(primary, "r1", "picky", { op: "list" });
      ask(child, "r2", "s1", { op: "list" });
      await vi.waitFor(() => expect(asked).toHaveLength(2));
      const [primaryId, childId] = [asked[0]!.linkId, asked[1]!.linkId];
      expect(primaryId).not.toBe(childId);

      child.drop();

      expect(closed).toEqual([childId]);
      links.stop();
    });

    it("tells the Vault when the daemon is gone and its link is removed, and when the Host stops", async () => {
      const closed: string[] = [];
      const { links, topology, of, asked } = linkIds((id) => closed.push(id));
      topology.children = [{ sessionId: "s1", generation: 1, port: 2001 }];
      links.sync();
      of("child:s1#1")[0]!.hello();
      of("primary")[0]!.hello();
      ask(of("child:s1#1")[0]!, "r1", "s1", { op: "list" });
      ask(of("primary")[0]!, "r2", "picky", { op: "list" });
      await vi.waitFor(() => expect(asked).toHaveLength(2));
      const [childId, primaryId] = [asked[0]!.linkId, asked[1]!.linkId];

      topology.children = [];
      links.sync();
      expect(closed).toContain(childId);
      expect(closed).not.toContain(primaryId);

      links.stop();
      expect(closed).toContain(primaryId);
    });

    it("hands the same link id to every request of one link, across a reconnect it closed in between", async () => {
      const closed: string[] = [];
      const { links, of, asked } = linkIds((id) => closed.push(id));
      links.sync();
      of("primary")[0]!.hello();
      ask(of("primary")[0]!, "r1", "picky", { op: "list" });
      await vi.waitFor(() => expect(asked).toHaveLength(1));

      of("primary")[0]!.drop();
      expect(closed).toEqual([asked[0]!.linkId]);
      await vi.waitFor(() => expect(of("primary")).toHaveLength(2));
      of("primary")[1]!.hello();
      ask(of("primary")[1]!, "r2", "picky", { op: "list" });
      await vi.waitFor(() => expect(asked).toHaveLength(2));
      // The close came before the second request, so what the first asked is over and the second starts clean.
      expect(closed).toHaveLength(1);
      links.stop();
    });
  });
});
