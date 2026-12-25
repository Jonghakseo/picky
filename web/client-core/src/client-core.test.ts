import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PickySessionProjectionMutation } from "@src/protocol";
import { DEFAULT_RELAY_TIMING } from "@src/host/session-relay-timing";
import { PROTOCOL_VERSION } from "@src/protocol-base";
import type { InProcessPage } from "./bridge/in-process";
import { SESSION_COMMAND_TIMEOUT_MS } from "./commands/context";
import { findHostEndpoint, isOwnLiveHost } from "./host/connection-info";
import { memoryStores } from "./stores";
import { FAST, fakeHost, listed, openSession, rowIds, settled, startCore, state, status } from "./testing/core-page";
import { FAKE_TOKEN, until, type FakeHost } from "./testing/fake-host";

const rename = (title: string) => [{ type: "metaPatch", patch: { title } } as const];

describe("connecting to the Host", () => {
  // parity: P23-002, P23-010
  it.each([
    { name: "a core client, which takes no notice from another client, without a presenter", presenter: undefined, profile: "core", capabilities: [] },
    { name: "a desktop client with one", presenter: { onUnacknowledged: () => {} }, profile: "desktop", capabilities: ["inbox", "vault", "hubActivity", "vaultImport", "vaultList", "vaultHostValues", "remoteAccess"] },
  ])("registers as $name, with the capabilities it serves, and keeps the token out of page messages", async ({ presenter, profile, capabilities }) => {
    const host = await fakeHost();
    host.add({ id: "a" });
    const page = startCore(host, presenter ? { presenter } : {});
    await listed(page);
    const registrations = host.commandsOf("registerAppCapabilities");
    expect(registrations).toHaveLength(1);
    expect(registrations[0]).toMatchObject({ profile, capabilities: ["sessionProjectionV2", "dockLayout", "pickleFolders", "repository", "github", "appSettings", "meetings", "pluginCatalog", "cronJobs", ...capabilities] });
    expect(host.connections[0]?.authorization).toBe(`Bearer ${FAKE_TOKEN}`);
    expect(page.received.join("")).not.toContain(FAKE_TOKEN);
  });

  // parity: P20-198
  it("says that no Host runs, and connects by itself when one appears", async () => {
    const host = await fakeHost();
    await host.unpublish();
    const page = startCore(host);
    await until("the missing Host is reported", () => status(page) === "hostMissing");
    expect(host.connections).toHaveLength(0);
    await host.publish();
    await listed(page);
  });

  it("never takes the token to another computer, whatever the connection file says", async () => {
    const elsewhere = { protocolVersion: PROTOCOL_VERSION, token: FAKE_TOKEN, pid: 1 };
    const anyHost = async () => true;
    const host = await fakeHost();
    const file = join(host.supportDir, "agentd-connection.json");
    for (const url of [`ws://127.0.0.1.example.com:${host.port}`, `wss://127.0.0.1:${host.port}`, "ws://example.com"]) {
      await writeFile(file, JSON.stringify({ ...elsewhere, url }));
      expect(await findHostEndpoint(host.supportDir, anyHost)).toMatchObject({ kind: "missing" });
    }
    await writeFile(file, JSON.stringify({ ...elsewhere, url: `ws://127.0.0.1:${host.port}` }));
    expect(await findHostEndpoint(host.supportDir, anyHost)).toMatchObject({ kind: "found" });
  });

  it("tells a Host that is still starting from one that refuses the token", async () => {
    const host = await fakeHost();
    host.refuseWith = 503;
    const page = startCore(host);
    await until("starting is reported", () => status(page) === "hostStarting");
    host.refuseWith = 401;
    await until("the refusal is reported", () => status(page) === "unauthorized");
    host.refuseWith = undefined;
    await listed(page);
  });

  it("sends nothing to a Host that speaks another protocol version", async () => {
    const host = await fakeHost();
    host.supportedVersions = ["1999-01-01"];
    const page = startCore(host);
    await until("the mismatch is reported", () => status(page) === "protocolMismatch");
    expect(host.commands).toEqual([]);
  });

  it("does not open a session connection to a Host of another build", async () => {
    const host = await fakeHost();
    const page = startCore(host, { expectedBuildId: "build-2" });
    await until("the other build is reported", () => status(page) === "buildMismatch");
    expect(host.connections).toEqual([]);
    expect(state(page, "connection").host).toMatchObject({ buildId: "build-1", runId: "run-1" });
    await host.publish({ hostBuildId: "build-2", hostRunId: "run-2" });
    await listed(page);
    expect(state(page, "connection").host).toMatchObject({ buildId: "build-2", runId: "run-2" });
  });

  // parity: P21-094
  it("reports a registration the Host keeps refusing, and recovers when it accepts", async () => {
    const host = await fakeHost();
    host.answer = (command, reply) => {
      if (command.type !== "registerAppCapabilities") return undefined;
      reply({ type: "error", code: "bad_message", message: "no", commandId: command.id });
      return "handled";
    };
    const page = startCore(host);
    await until("the refusals are reported", () => status(page) === "registrationRejected");
    host.answer = undefined;
    await listed(page);
  });
});

describe("a slow or restarting Host", () => {
  it("stays on a registration whose snapshots keep coming, however late the answer is", async () => {
    const host = await fakeHost();
    for (let index = 0; index < 8; index += 1) host.add({ id: `s${index}` });
    host.answer = (command, reply) => {
      if (command.type !== "registerAppCapabilities") return undefined;
      const ids = [...host.sessions.keys()];
      ids.forEach((id, index) => setTimeout(() => reply(host.snapshot(id)), 40 * index));
      setTimeout(() => {
        reply({ type: "sessionProjectionBootstrapComplete", epoch: host.epoch, bootstrapId: command.id, sessionIds: ids });
        reply({ type: "ack", commandId: command.id });
      }, 40 * ids.length);
      return "handled";
    };
    const page = startCore(host, { timing: { ...FAST, registrationIdleMs: 150, stepTimeoutMs: 150, commandTimeoutMs: 100 } });
    await listed(page);
    expect(host.commandsOf("registerAppCapabilities")).toHaveLength(1);
    expect(rowIds(page)).toHaveLength(8);
  });

  it("tries again when a registration goes silent, without calling it a refusal", async () => {
    const host = await fakeHost();
    host.answer = (command) => (command.type === "registerAppCapabilities" ? "handled" : undefined);
    const page = startCore(host, { timing: { ...FAST, registrationIdleMs: 20 } });
    const seen = new Set<string | undefined>();
    page.client.subscribe("connection", (state) => void seen.add(state.status));
    await until("it tried several times", () => host.commandsOf("registerAppCapabilities").length > 5);
    expect(seen).not.toContain("registrationRejected");
    host.answer = undefined;
    await listed(page);
  });

  it("does not make a Host that comes back pay for the time it was away", async () => {
    const host = await fakeHost();
    const page = startCore(host, { timing: { ...FAST, startupWindowMs: 0, retryMs: 50, maxRetryMs: 60_000, maxAbsentRetryMs: 50 } });
    await listed(page);
    await host.unpublish();
    host.refuseWith = 503;
    host.dropClients();
    await until("the missing Host is reported", () => status(page) === "hostMissing");
    // Counted as failures, the attempts of this second would make the wait after the next one 1.6 s.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await host.publish();
    await until("the start is reported", () => status(page) === "hostStarting");
    host.refuseWith = undefined;
    await until("it connected at the next short retry", () => status(page) === "connected", 800);
  });

  it("forgets earlier failures for a new run of the Host and when asked to connect", async () => {
    const host = await fakeHost();
    host.refuseWith = 401;
    const page = startCore(host, { timing: { ...FAST, startupWindowMs: 0, retryMs: 20, maxRetryMs: 60_000 } });
    // Four waits that start at 20 ms take 300 ms; after five failures they would take ten seconds.
    const startsShort = async (what: string): Promise<void> => {
      const before = host.connections.length;
      await until(what, () => host.connections.length >= before + 4, 3_000);
    };
    await until("several attempts failed", () => host.connections.length >= 6);
    await host.publish({ hostRunId: "run-2" });
    await until("the new run was tried", () => page.client.state("connection")?.host?.runId === "run-2");
    await startsShort("the new run's waits start short");
    await until("several more attempts failed", () => host.connections.length >= 12, 10_000);
    page.core.reconnectHost();
    await startsShort("the waits start short when asked to connect");
  }, 20_000);

  it("gives its token to a live Host of this user only", async () => {
    const host = await fakeHost();
    // The recorded pid is this test's process, which runs but is no Host.
    const page = startCore(host, { verifyHost: undefined });
    await until("the leftover file is reported as no Host", () => status(page) === "hostMissing");
    expect(host.connections).toEqual([]);
    expect(await isOwnLiveHost(host.supportDir, process.pid)).toBe(false);
    // A process of another user: init on POSIX, the System process on Windows.
    expect(await isOwnLiveHost(host.supportDir, process.platform === "win32" ? 4 : 1)).toBe(false);
  });
});

describe("losing and regaining the Host", () => {
  // parity: P22-045, P21-095, P21-098, P21-099, P20-203, P20-204
  it("keeps every card while the connection is down and drops only what the next complete list leaves out", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    host.add({ id: "b" });
    const page = startCore(host);
    await listed(page);
    host.refuseWith = 503;
    host.dropClients();
    await until("the loss is reported", () => status(page) !== "connected");
    expect(rowIds(page)).toEqual(["a", "b"]);
    host.sessions.delete("b");
    host.refuseWith = undefined;
    await until("the Host's list decided", () => rowIds(page).join() === "a");
  });

  // parity: P22-046, P23-017, P20-204
  it("removes nothing on a partial list", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    host.add({ id: "b" });
    const page = startCore(host);
    await listed(page);
    host.sessions.delete("b");
    host.partial = true;
    host.dropClients();
    await until("the partial list arrived", () => page.client.state("connection")?.sessions === "partial");
    await settled(page);
    expect(rowIds(page)).toEqual(["a", "b"]);
  });

  // parity: P22-046, P20-204
  it("removes nothing when a completion names another registration or its snapshots came from two epochs", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    host.add({ id: "b" });
    const page = startCore(host);
    await listed(page);
    host.broadcast({ type: "sessionProjectionBootstrapComplete", epoch: host.epoch, bootstrapId: "an-earlier-one", sessionIds: [] });
    host.answer = (command, reply) => {
      if (command.type !== "registerAppCapabilities") return undefined;
      reply(host.snapshot("a"));
      reply({ ...host.snapshot("a"), epoch: "another-epoch" });
      reply({ type: "sessionProjectionBootstrapComplete", epoch: host.epoch, bootstrapId: command.id, sessionIds: ["a"] });
      reply({ type: "ack", commandId: command.id });
      return "handled";
    };
    host.dropClients();
    await until("it registered again", () => host.commandsOf("registerAppCapabilities").length === 2 && status(page) === "connected");
    await settled(page);
    expect(rowIds(page)).toEqual(["a", "b"]);
  });

  it("bootstraps again at once when the Host closes with 4000", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    // Any other close would wait a minute.
    const page = startCore(host, { timing: { ...FAST, startupRetryMs: 60_000, retryMs: 60_000, maxRetryMs: 60_000 } });
    await listed(page);
    host.add({ id: "b" });
    host.dropClients(4000);
    await until("the new list arrived", () => rowIds(page).join() === "a,b");
  });

  // parity: P22-088, P23-018, P21-103
  it("drops a Pickle another client deleted, and says so to a page that has it open", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    host.add({ id: "b" });
    const page = startCore(host);
    await listed(page);
    openSession(page, "b");
    host.broadcast({ type: "sessionProjectionRemoved", sessionId: "b" });
    await until("the card left", () => rowIds(page).join() === "a");
    expect(state(page, "session/b")).toEqual({ availability: "missing" });
  });

  // parity: P23-023, P22-051, P23-025
  it("forgets live presence with the connection, because nothing would clear it", async () => {
    const host = await fakeHost();
    host.add({ id: "a", status: "running" });
    const page = startCore(host);
    await listed(page);
    const view = openSession(page, "a");
    host.broadcast({ type: "sessionReplyWritingUpdated", sessionId: "a", writing: true });
    host.broadcast({ type: "sessionAutoRetryUpdated", sessionId: "a", retry: { attempt: 1, maxAttempts: 3, errorMessage: "overloaded" } });
    await until("the presence shows", () => view().presence.writing && view().presence.retry?.attempt === 1);
    host.refuseWith = 503;
    host.dropClients();
    await until("the presence is gone", () => !view().presence.writing && view().presence.retry === null);
    expect(view().meta.title).toBe("a");
  });
});

describe("a Pickle that starts over", () => {
  // parity: P22-048
  it("shows nothing the old conversation was doing", async () => {
    const host = await fakeHost();
    host.add({ id: "a", status: "running", messages: [{ id: "m", kind: "agent_text", createdAt: "2026-12-01T00:00:00.000Z", text: "old" }] });
    const page = startCore(host);
    await listed(page);
    const view = openSession(page, "a");
    host.broadcast({ type: "sessionReplyWritingUpdated", sessionId: "a", writing: true });
    await until("the presence shows", () => view().presence.writing);
    host.commit("a", [{ type: "messageRemove", messageId: "m" }, { type: "logsSet", logs: [] }, { type: "toolsSet", tools: [] }, { type: "artifactsSet", artifacts: [] }]);
    await until("the conversation is empty", () => view().messages?.items.length === 0);
    expect(view().presence.writing).toBe(false);
  });
});

describe("repairing a missed update", () => {
  // parity: P22-041, P23-016, P21-100
  it("asks once for a snapshot, then applies the updates that came meanwhile, while other Pickles go on", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    host.add({ id: "b" });
    const page = startCore(host);
    await listed(page);
    let release: (() => void) | undefined;
    host.answer = (command, reply) => {
      if (command.type !== "getSessionProjectionSnapshot") return undefined;
      const snapshot = { ...host.snapshot("a", command.requestId as string), revision: 2 };
      release = () => {
        reply(snapshot);
        reply({ type: "ack", commandId: command.id });
      };
      return "handled";
    };
    const a = openSession(page, "a");
    host.commit("a", rename("lost"), { lost: true });
    host.commit("a", rename("third"));
    host.commit("a", [{ type: "metaPatch", patch: { lastSummary: "fourth" } }]);
    await until("a snapshot was asked for", () => release !== undefined);
    host.broadcast({ type: "sessionProjectionTransaction", sessionId: "b", epoch: host.epoch, baseRevision: 1, revision: 2, mutations: rename("b moved on") });
    await until("the other Pickle went on", () => state(page, "dock").rows.b?.title === "b moved on");
    expect(a().meta.title).toBe("a");
    release!();
    await until("the Pickle caught up", () => a().meta.title === "third" && a().meta.lastSummary === "fourth");
    expect(host.commandsOf("getSessionProjectionSnapshot")).toHaveLength(1);
    expect(host.commandsOf("registerAppCapabilities")).toHaveLength(1);
  });

  // parity: P20-195, P20-200, P20-201
  it("reads on after a message that is broken, and takes one of 16 MB", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    const page = startCore(host);
    await listed(page);
    host.broadcastText("{ not json");
    host.commit("a", rename("x".repeat(16 * 1024 * 1024)));
    host.commit("a", rename("after both"));
    await until("the update after them is there", () => state(page, "dock").rows.a?.title === "after both");
    expect(host.commandsOf("registerAppCapabilities")).toHaveLength(1);
  });

  // parity: P22-042, P21-101, P20-205
  it("makes a new connection when the snapshot never comes", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    const page = startCore(host);
    await listed(page);
    host.answer = (command) => (command.type === "getSessionProjectionSnapshot" ? "handled" : undefined);
    host.commit("a", rename("lost"), { lost: true });
    host.sessions.get("a")!.projection.title = "from the new bootstrap";
    host.commit("a", rename("unseen"));
    await until("the bootstrap repaired it", () => state(page, "dock").rows.a?.title === "from the new bootstrap");
    expect(host.commandsOf("getSessionProjectionSnapshot")).toHaveLength(1);
    expect(host.commandsOf("registerAppCapabilities")).toHaveLength(2);
    // A Pickle that stalls again soon must not cost the others another connection.
    host.commit("a", rename("lost too"), { lost: true });
    host.commit("a", rename("unseen too"));
    await until("it was asked for again", () => host.commandsOf("getSessionProjectionSnapshot").length === 2);
    await new Promise((resolve) => setTimeout(resolve, 2 * FAST.recoveryDeadlineMs));
    expect(host.commandsOf("registerAppCapabilities")).toHaveLength(2);
  });

  const owner = { sessionId: "b", piSessionId: "p", runtimeInstanceId: "r", providerId: "x", providerInstanceId: "y" };
  const ticket = { ...owner, completionId: "c", rootTaskId: "t", target: "model", state: "pending", controlGeneration: 0 } as const;
  // parity: P23-004, P23-012, P23-014
  it.each<[string, PickySessionProjectionMutation]>([
    ["another Pickle's question", { type: "extensionUiRequestSet", request: { id: "q", sessionId: "b", method: "confirm", createdAt: "2026-12-01T00:00:00.000Z" } }],
    ["another Pickle's background work", { type: "asyncTaskDetailSet", detail: { tasks: [], tickets: [ticket] } }],
    ["a change this build does not know", { type: "inventedLater" } as never],
  ])("drops an update with %s as a whole and repairs the gap with the next one", async (_name, unreadable) => {
    const host = await fakeHost();
    host.add({ id: "a" });
    const page = startCore(host);
    await listed(page);
    host.commit("a", [...rename("half applied"), unreadable]);
    host.sessions.get("a")!.projection.title = "whole";
    host.commit("a", [{ type: "metaPatch", patch: { pinned: true } }]);
    await until("the snapshot repaired it", () => state(page, "dock").rows.a?.title === "whole");
    expect(page.received.join("")).not.toContain("half applied");
    expect(host.commandsOf("getSessionProjectionSnapshot")).toHaveLength(1);
  });

  // parity: P22-037
  it("shows a list the Host left out as unknown, and asks for it once when the Pickle is opened", async () => {
    const host = await fakeHost();
    host.add({ id: "a", title: "large" }, ["tools", "messages"]);
    const page = startCore(host);
    await listed(page);
    expect(host.commandsOf("getSessionProjectionSnapshot")).toHaveLength(0);
    const view = openSession(page, "a");
    expect(view()).toMatchObject({ messages: null, tools: null, artifacts: { items: [] }, incomplete: ["messages", "tools"] });
    await until("the whole session was asked for", () => host.commandsOf("getSessionProjectionSnapshot").length === 1);
    host.commit("a", [{ type: "toolUpsert", tool: { toolCallId: "t1", name: "bash", status: "running" } }]);
    await until("the one call shows", () => view().tools?.items.length === 1);
    expect(view().incomplete).toContain("tools");
    host.commit("a", [{ type: "toolsSet", tools: [] }]);
    await until("the list is whole again", () => !view().incomplete.includes("tools"));
    expect(host.commandsOf("getSessionProjectionSnapshot")).toHaveLength(1);
  });
});

describe("command results", () => {
  // parity: P21-093
  it("follow what this client registered on the connection, also when the Host has not taken that yet", async () => {
    const host = await fakeHost();
    const page = startCore(host, { timing: { ...FAST, registrationIdleMs: 5_000 } });
    let register: (() => void) | undefined;
    host.answer = (command, reply) => {
      if (command.type !== "registerAppCapabilities") return undefined;
      register = () => reply({ type: "ack", commandId: command.id });
      return "handled";
    };
    await until("it registers", () => register !== undefined);
    const sent = page.client.command("main.send", { text: "early" });
    await until("the message left", () => host.commandsOf("routeTask").length === 1);
    // The trace of the request leaves beside it.
    expect(host.commands.map(({ type }) => type).filter((type) => type !== "publishDebugTrace")).toEqual(["registerAppCapabilities", "routeTask"]);
    register!();
    expect(await sent).toMatchObject({ ok: true });
  });

  // parity: P23-007, P20-207
  it("tells accepted, refused, and unknown apart, and never sends a command twice", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    const page = startCore(host);
    await listed(page);
    host.answer = (command, reply) => {
      if (command.type !== "followUp") return undefined;
      if (command.text === "refuse") reply({ type: "error", code: "workingDirectoryMissing", message: "gone", commandId: command.id });
      return command.text === "accept" ? undefined : "handled";
    };
    const send = (text: string) => page.client.command("session.send", { sessionId: "a", kind: "followUp", text });
    expect(await send("accept")).toEqual({ ok: true, value: null });
    expect(await send("refuse")).toEqual({ ok: false, error: { code: "workingDirectoryMissing", message: "gone", uncertain: false } });
    expect(await send("silence")).toMatchObject({ ok: false, error: { code: "noAnswer", uncertain: true } });
    const cut = send("cut off");
    await until("it reached the Host", () => host.commandsOf("followUp").length === 4);
    host.dropClients();
    expect(await cut).toMatchObject({ ok: false, error: { code: "noAnswer", uncertain: true } });
    await until("it registered again", () => host.commandsOf("registerAppCapabilities").length === 2 && status(page) === "connected");
    expect(await send("accept")).toMatchObject({ ok: true });
    expect(host.commandsOf("followUp").map(({ text }) => text)).toEqual(["accept", "refuse", "silence", "cut off", "accept"]);
  });

  it("fails for certain while the Host is away, and refuses what it cannot read", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    const page = startCore(host);
    await listed(page);
    expect(await page.client.command("session.send", { sessionId: "a", kind: "shout" as never, text: "x" })).toMatchObject({ ok: false, error: { code: "invalid", uncertain: false } });
    expect(await page.client.command("toString" as never, {} as never)).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(await page.client.command("session.send", { sessionId: "nobody", kind: "steer", text: "x" })).toMatchObject({ ok: false, error: { code: "notFound" } });
    host.refuseWith = 503;
    host.dropClients();
    await until("the loss is reported", () => status(page) !== "connected");
    expect(await page.client.command("session.send", { sessionId: "a", kind: "steer", text: "x" })).toMatchObject({ ok: false, error: { code: "notConnected", uncertain: false } });
    expect(host.commandsOf("steer")).toHaveLength(0);
  });

  it("starts nothing for an archived Pickle but a restore, and deletes only archived ones", async () => {
    const host = await fakeHost();
    host.add({ id: "old", archived: true });
    host.add({ id: "active" });
    const page = startCore(host);
    await listed(page);
    const before = host.commands.length;
    expect(await page.client.command("session.send", { sessionId: "old", kind: "followUp", text: "hi" })).toMatchObject({ ok: false, error: { code: "archived" } });
    expect(await page.client.command("session.setFast", { sessionId: "old", enabled: true })).toMatchObject({ ok: false, error: { code: "archived" } });
    await page.client.command("session.warm", { sessionId: "old" });
    expect(await page.client.command("session.delete", { sessionId: "active" })).toMatchObject({ ok: false, error: { code: "notArchived" } });
    expect(host.commands.slice(before)).toEqual([]);
    expect(await page.client.command("session.restore", { sessionId: "old" })).toMatchObject({ ok: true });
    expect(host.commands.at(-1)).toMatchObject({ type: "setPickleArchived", archived: false });
    expect(await page.client.command("session.delete", { sessionId: "old" })).toMatchObject({ ok: true });
    expect(state(page, "dock").archived.count).toBe(0);
  });

  // parity: P22-124, P20-210
  it("renames for a typed /name instead of sending it as a message", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    const page = startCore(host);
    await listed(page);
    await page.client.command("session.send", { sessionId: "a", kind: "followUp", text: "/name  Release notes" });
    expect(host.commandsOf("renameSession")).toMatchObject([{ sessionId: "a", title: "Release notes" }]);
    expect(host.commandsOf("followUp")).toEqual([]);
  });

  // parity: P22-158
  it("joins the parts of a repository answer, and stops the Host when the page cancels", async () => {
    const host = await fakeHost();
    const page = startCore(host);
    await listed(page);
    host.answer = (command, reply) => {
      if (command.type !== "queryRepository") return undefined;
      if ((command.query as { kind: string }).kind === "probe") return "handled";
      reply({ type: "repositoryResult", commandId: command.id, part: 0, final: false, body: '{"branch":' });
      reply({ type: "repositoryResult", commandId: command.id, part: 1, final: true, body: '"main"}', fingerprint: "f1" });
      return "handled";
    };
    expect(await page.client.command("repository.query", { cwd: "/work", query: { kind: "summary" } })).toEqual({ ok: true, value: { document: { branch: "main" }, fingerprint: "f1", bytes: 17 } });
    const controller = new AbortController();
    const waiting = page.client.command("repository.query", { cwd: "/work", query: { kind: "probe" } }, controller.signal);
    await until("the question left", () => host.commandsOf("queryRepository").length === 2);
    controller.abort();
    expect(await waiting).toMatchObject({ ok: false, error: { code: "cancelled" } });
    await until("the Host was told", () => host.commandsOf("cancelRepositoryQuery").length === 1);
    expect(host.commandsOf("cancelRepositoryQuery")[0]?.commandId).toBe(host.commandsOf("queryRepository")[1]?.id);
  });
});

describe("what a topic leaves out", () => {
  const at = "2026-12-01T00:00:00.000Z";
  const long = (end: string) => `${"long text ".repeat(6_000)}${end}`;

  it("lets a page overwrite a cut queued or timed message only after it read all of it", async () => {
    const host = await fakeHost();
    const queue = (end: string) => ({
      queuedSteers: [], queuedFollowUps: [{ id: "q", text: long(end), enqueuedAt: at }, { id: "short", text: "short", enqueuedAt: at }],
      scheduledMessages: [{ id: "s", text: long(end), dueAt: at, createdAt: at }], heldInputs: [{ id: "h", kind: "steering" as const, text: long(end), enqueuedAt: at, heldAt: at }],
    });
    host.add({ id: "a", ...queue("one") });
    const page = startCore(host);
    await listed(page);
    const view = openSession(page, "a");
    const cut = view().queue!.followUps.items[0]!;
    expect(cut).toMatchObject({ id: "q", cut: true });
    expect(cut.text.length).toBeLessThan(long("one").length);
    const edit = (itemId: string, editToken?: string) => page.client.command("session.queue.edit", { sessionId: "a", itemId, text: "new", ...(editToken ? { editToken } : {}) });
    for (const refused of [await edit("q"), await edit("h"), await edit("q", cut.fullHash), await page.client.command("session.scheduled.edit", { sessionId: "a", scheduledId: "s", text: "new" })]) {
      expect(refused).toMatchObject({ ok: false, error: { code: "cutItem", uncertain: false } });
    }
    expect(host.commandsOf("editQueuedFollowUp")).toEqual([]);
    expect(await edit("short")).toMatchObject({ ok: true });

    const read = await page.client.command("session.item", { sessionId: "a", list: "followUps", fullHash: cut.fullHash! });
    if (!read.ok) throw new Error(read.error.message);
    expect(read.value.item).toMatchObject({ id: "q", text: long("one") });
    host.commit("a", [{ type: "queueSet", ...queue("two"), steeringMode: "all", followUpMode: "all" }]);
    await until("the page hears that the hidden end changed", () => view().queue!.followUps.items[0]!.fullHash !== cut.fullHash);
    expect(await edit("q", read.value.editToken)).toMatchObject({ ok: false, error: { code: "cutItem" } });
    expect(await page.client.command("session.item", { sessionId: "a", list: "followUps", fullHash: cut.fullHash! })).toMatchObject({ ok: false, error: { code: "notFound" } });
    const again = await page.client.command("session.item", { sessionId: "a", list: "followUps", fullHash: view().queue!.followUps.items[0]!.fullHash! });
    expect(await edit("q", again.ok ? again.value.editToken : "")).toMatchObject({ ok: true });
    expect(host.commandsOf("editQueuedFollowUp").at(-1)).not.toHaveProperty("editToken");
  });

  it("reads older items, the final answer, and a main message in full", async () => {
    const host = await fakeHost();
    host.add({ id: "a", finalAnswer: long("answer"), tools: Array.from({ length: 250 }, (_, index) => ({ toolCallId: `t${index}`, name: "bash", status: "succeeded" as const })) });
    host.answer = (command, reply) => {
      if (command.type !== "listMainMessages") return undefined;
      reply({ type: "mainMessagesSnapshot", messages: [{ role: "assistant", text: long("main"), createdAt: at }] });
      return "handled";
    };
    const page = startCore(host);
    await listed(page);
    const view = openSession(page, "a");
    const calls = view().tools!.items.map(({ toolCallId }) => toolCallId);
    let { older } = view().tools!;
    expect(older).toBe(150);
    while (older > 0) {
      const read = await page.client.command("session.items", { sessionId: "a", list: "tools", before: older });
      if (!read.ok) throw new Error(read.error.message);
      calls.unshift(...read.value.items.map((item) => ("toolCallId" in item ? item.toolCallId! : "?")));
      older = read.value.older;
    }
    expect(calls).toEqual(Array.from({ length: 250 }, (_, index) => `t${index}`));
    expect(view().finalAnswer).toMatchObject({ cut: true });
    expect(await page.client.command("session.finalAnswer", { sessionId: "a" })).toEqual({ ok: true, value: { text: long("answer") } });
    await until("the main transcript arrived", () => state(page, "main").loaded && state(page, "main").messages.items.length === 1);
    const main = state(page, "main").messages.items[0]!;
    expect(main).toMatchObject({ cut: true });
    expect(await page.client.command("main.message", { messageId: main.id })).toMatchObject({ value: { text: long("main") } });
  });
});

describe("answers that take their time", () => {
  it("waits longer for a Pickle's command than the Host holds it", async () => {
    expect(SESSION_COMMAND_TIMEOUT_MS).toBeGreaterThan(DEFAULT_RELAY_TIMING.childStartingHoldMs);
    const host = await fakeHost();
    host.add({ id: "a" });
    const page = startCore(host, { timing: { ...FAST, commandTimeoutMs: 40, sessionCommandMs: 2_000 } });
    await listed(page);
    host.answer = (command, reply) => {
      if (!["steer", "abort", "createEmptyPickleSession"].includes(command.type)) return undefined;
      setTimeout(() => reply({ type: "ack", commandId: command.id }), 150);
      return "handled";
    };
    expect(await page.client.command("session.send", { sessionId: "a", kind: "steer", text: "wake up" })).toEqual({ ok: true, value: null });
    expect(await page.client.command("session.abort", { sessionId: "a" })).toEqual({ ok: true, value: null });
    expect(await page.client.command("pickle.create", { cwd: "/work" })).toMatchObject({ ok: true, value: { firstMessage: "none" } });
  });

  // parity: P20-207
  it("takes silence for a command that answers when it is done as accepted, but not a lost connection", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    const page = startCore(host);
    await listed(page);
    host.answer = (command) => (command.type === "followUp" ? "handled" : undefined);
    const send = (text: string) => page.client.command("session.send", { sessionId: "a", kind: "followUp", text });
    const outcomes = await Promise.all(["/compact", "!sleep 100", "/skill:web look", "/Users/me is a folder", "!"].map(send));
    expect(outcomes.map(({ ok }) => ok)).toEqual([true, true, false, false, false]);
    const cut = send("/compact");
    await until("it reached the Host", () => host.commandsOf("followUp").length === 6);
    host.dropClients();
    expect(await cut).toMatchObject({ ok: false, error: { uncertain: true } });
  });

  it("removes a deleted Pickle when the confirmation comes after the wait", async () => {
    const host = await fakeHost();
    host.add({ id: "old", archived: true });
    host.add({ id: "kept", archived: true });
    const page = startCore(host, { timing: { ...FAST, sessionCommandMs: 30 } });
    await listed(page);
    const late: Array<() => void> = [];
    host.answer = (command, reply) => {
      if (command.type !== "deleteSession") return undefined;
      const answer = command.sessionId === "old" ? { type: "ack" } : { type: "error", code: "busy", message: "no" };
      late.push(() => reply({ ...answer, commandId: command.id }));
      return "handled";
    };
    for (const sessionId of ["old", "kept"]) expect(await page.client.command("session.delete", { sessionId })).toMatchObject({ ok: false, error: { uncertain: true } });
    expect(state(page, "dock").archived.count).toBe(2);
    for (const answer of late) answer();
    await until("the ghost is gone", () => state(page, "dock").archived.count === 1);
    expect(await page.client.command("archive.list", {})).toMatchObject({ value: { rows: [{ id: "kept" }] } });
  });

  it("does not end the running answer when a second message is refused", async () => {
    const host = await fakeHost();
    const page = startCore(host);
    await listed(page);
    const refuseMain = (refuse: boolean) => {
      host.answer = (command, reply) => {
        if (command.type !== "routeTask" || !refuse) return undefined;
        reply({ type: "error", code: "busy", message: "no", commandId: command.id });
        return "handled";
      };
    };
    refuseMain(true);
    expect(await page.client.command("main.send", { text: "first" })).toMatchObject({ ok: false });
    expect(state(page, "main").busy).toBe(false);
    refuseMain(false);
    expect(await page.client.command("main.send", { text: "second" })).toMatchObject({ ok: true });
    refuseMain(true);
    expect(await page.client.command("main.send", { text: "third" })).toMatchObject({ ok: false });
    expect(state(page, "main").busy).toBe(true);
  });
});

describe("a Pickle this client creates", () => {
  const ID = "session-00000000-0000-4000-8000-000000000001";

  it("is loading, not missing, until its first snapshot, and takes a command and a draft meanwhile", async () => {
    const host = await fakeHost();
    const page = startCore(host);
    await listed(page);
    page.client.subscribe(`session/${ID}`, () => {});
    expect(state(page, `session/${ID}`)).toEqual({ availability: "missing" });
    expect(await page.client.command("pickle.create", { sessionId: ID, cwd: "/work" })).toEqual({ ok: true, value: { sessionId: ID, firstMessage: "none" } });
    expect(host.commandsOf("createEmptyPickleSession")[0]).toMatchObject({ sessionId: ID });
    expect(state(page, `session/${ID}`)).toEqual({ availability: "loading" });
    expect(await page.client.command("draft.set", { draftId: ID, editorRevision: 0, text: "typed early" })).toMatchObject({ ok: true });
    const sent = page.client.command("session.send", { sessionId: ID, kind: "followUp", text: "hello" });
    host.add({ id: ID });
    host.broadcast(host.snapshot(ID));
    expect(await sent).toMatchObject({ ok: true });
    expect(state(page, `session/${ID}`)).toMatchObject({ availability: "ready" });
  });

  // parity: P21-113
  it("puts the folder the user chose among the recent ones, also with a worktree, and only when it was created", async () => {
    const host = await fakeHost();
    const page = startCore(host);
    await listed(page);
    host.answer = (command, reply) => {
      if (command.type !== "createEmptyPickleSession") return undefined;
      reply({ type: "error", code: "failed", message: "no", commandId: command.id });
      return "handled";
    };
    expect(await page.client.command("pickle.create", { cwd: "/refused" })).toMatchObject({ ok: false });
    host.answer = undefined;
    expect(await page.client.command("pickle.create", { cwd: "/repository", newWorktree: true })).toMatchObject({ ok: true });
    await until("a folder was recorded", () => host.commandsOf("recordPickleFolder").length > 0);
    expect(host.commandsOf("recordPickleFolder").map(({ cwd }) => cwd)).toEqual(["/repository"]);
  });

  it("is missing again when the Host refuses it or its next complete list leaves it out", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    const page = startCore(host);
    await listed(page);
    page.client.subscribe(`session/${ID}`, () => {});
    let refuse = true;
    host.answer = (command, reply) => {
      if (command.type !== "duplicatePickleSession" && command.type !== "createEmptyPickleSession") return undefined;
      if (refuse) reply({ type: "error", code: "workingDirectoryMissing", message: "gone", commandId: command.id });
      return "handled";
    };
    expect(await page.client.command("pickle.duplicate", { sessionId: "a", newSessionId: ID })).toMatchObject({ ok: false, error: { uncertain: false } });
    expect(state(page, `session/${ID}`)).toEqual({ availability: "missing" });
    refuse = false;
    expect(await page.client.command("pickle.create", { sessionId: ID })).toMatchObject({ ok: false, error: { uncertain: true } });
    expect(state(page, `session/${ID}`)).toEqual({ availability: "loading" });
    host.dropClients();
    await until("the Host's list decided", () => page.client.state("connection")?.sessions === "complete" && page.client.state(`session/${ID}`)?.availability === "missing");
  });

  it("takes only an id the Host would make itself", async () => {
    const host = await fakeHost();
    const page = startCore(host);
    await listed(page);
    for (const sessionId of ["main", "session-../../x", "session-1"]) expect(await page.client.command("pickle.create", { sessionId })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(host.commandsOf("createEmptyPickleSession")).toEqual([]);
  });
});

describe("unread and warm hints", () => {
  // parity: P22-068, P22-069, P22-070, P22-071, P21-191
  it("hides the dot at once, keeps it hidden until the daemon agrees, and shows it again when the read failed", async () => {
    const host = await fakeHost();
    host.add({ id: "a", unread: true });
    host.add({ id: "read" });
    host.add({ id: "old", unread: true, archived: true });
    const page = startCore(host);
    await listed(page);
    const unread = () => state(page, "dock").rows.a?.unread;
    expect(unread()).toBe(true);
    let refuse = true;
    host.answer = (command, reply) => {
      if (command.type !== "markSessionRead" || !refuse) return undefined;
      setTimeout(() => reply({ type: "error", code: "failed", message: "no", commandId: command.id }), 60);
      return "handled";
    };
    const failing = page.client.command("session.markRead", { sessionId: "a" });
    await until("the dot is hidden before any answer", () => unread() === false);
    expect(await failing).toMatchObject({ ok: false });
    expect(unread()).toBe(true);

    refuse = false;
    await page.client.command("session.markRead", { sessionId: "a" });
    host.commit("a", rename("renamed while the clear is on its way"));
    await until("the rename shows", () => state(page, "dock").rows.a?.title.startsWith("renamed") === true);
    expect(unread()).toBe(false);
    host.commit("a", [{ type: "metaPatch", patch: { unread: null } }]);
    host.commit("a", [{ type: "metaPatch", patch: { unread: true } }]);
    await until("a later mark is news", () => unread() === true);

    await page.client.command("session.markRead", { sessionId: "read" });
    await page.client.command("session.markRead", { sessionId: "old" });
    expect(host.commandsOf("markSessionRead")).toHaveLength(2);
  });

  // parity: P22-065, P22-066, P21-139, P02-134
  it("wakes a Pickle once for focus and typing together", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    host.add({ id: "b" });
    const page = startCore(host);
    await listed(page);
    await page.client.command("session.warm", { sessionId: "a" });
    await page.client.command("draft.set", { draftId: "a", editorRevision: 0, text: "h" });
    await page.client.command("draft.set", { draftId: "main", editorRevision: 0, text: "h" });
    await page.client.command("draft.set", { draftId: "b", editorRevision: 0, text: "h" });
    await until("both hints left", () => host.commandsOf("warmSession").length >= 2);
    expect(host.commandsOf("warmSession").map(({ sessionId }) => sessionId)).toEqual(["a", "b"]);
  });
});

describe("the dock layout and folders", () => {
  const layoutFrame = (revision: number, seeded: boolean, ids: string[]) => ({ type: "dockLayoutSnapshot", revision, seeded, layout: { entries: ids.map((id) => ({ kind: "session", id })) } });
  const foldersFrame = (seeded: boolean) => ({ type: "pickleFoldersSnapshot", revision: 1, seeded, pinned: [], recent: ["/r"], frequent: [] });
  const order = (page: InProcessPage) => state(page, "dock").entries.map((entry) => (entry.kind === "session" ? entry.id : entry.group.id));

  function layoutBeforeSnapshots(host: FakeHost, frames: Array<Record<string, unknown>>): void {
    host.answer = (command, reply) => {
      if (command.type === "registerAppCapabilities") frames.forEach(reply);
      return undefined;
    };
  }

  // parity: P22-012, P22-030
  it("hands an empty layout to a Host that has none, once, with the Pickles oldest first", async () => {
    const host = await fakeHost();
    host.add({ id: "newer", createdAt: "2026-12-02T00:00:00.000Z" });
    host.add({ id: "older", createdAt: "2026-12-01T00:00:00.000Z" });
    layoutBeforeSnapshots(host, [layoutFrame(0, false, []), foldersFrame(false)]);
    const page = startCore(host, { seedHostStores: true });
    await until("both seeds left", () => host.commandsOf("seedDockLayout").length + host.commandsOf("seedPickleFolders").length === 2);
    expect(host.commandsOf("seedDockLayout")[0]).toMatchObject({ layout: { entries: [] }, appendOrder: ["older", "newer"] });
    expect(state(page, "dock").canEdit).toBe(false);
    host.broadcast(layoutFrame(1, true, ["older", "newer"]));
    await until("the dock can be changed", () => state(page, "dock").canEdit);
    expect(host.commandsOf("seedDockLayout")).toHaveLength(1);
  });

  it("leaves an unseeded Host alone unless told otherwise, because Picky.app may still hand over its layout", async () => {
    const host = await fakeHost();
    layoutBeforeSnapshots(host, [layoutFrame(0, false, []), foldersFrame(false)]);
    const page = startCore(host);
    await listed(page);
    await until("the settings were asked for", () => host.commandsOf("getCoreSettings").length === 1);
    expect(host.commandsOf("seedDockLayout")).toEqual([]);
    expect(host.commandsOf("seedPickleFolders")).toEqual([]);
  });

  // parity: P22-011
  it("ignores an older layout on one connection and takes a lower revision after a reconnect", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    host.add({ id: "b" });
    layoutBeforeSnapshots(host, [layoutFrame(7, true, ["b", "a"])]);
    const page = startCore(host);
    await listed(page);
    expect(order(page)).toEqual(["b", "a"]);
    host.broadcast(layoutFrame(6, true, ["a", "b"]));
    host.commit("a", rename("after"));
    await until("the later frame shows", () => state(page, "dock").rows.a?.title === "after");
    expect(order(page)).toEqual(["b", "a"]);
    layoutBeforeSnapshots(host, [layoutFrame(1, true, ["a", "b"])]);
    host.dropClients();
    await until("the restarted Host's layout shows", () => order(page).join() === "a,b");
  });
});

describe("selection, the armed target, and notices", () => {
  const completed = (completionId: string) => ({ type: "pickleCompletionNotice", completionId, sessionId: "a", title: "Done", status: "completed" });

  // parity: P21-118, P21-117, P22-064
  it("keeps a saved choice until the Host's complete list proves it gone, then falls back to the newest without saving it", async () => {
    const host = await fakeHost();
    host.add({ id: "a", updatedAt: "2026-12-05T00:00:00.000Z" });
    host.add({ id: "b", updatedAt: "2026-12-04T00:00:00.000Z" });
    host.partial = true;
    const stores = memoryStores();
    stores.selection.set("chosen-earlier");
    const page = startCore(host, { stores });
    await until("the partial list arrived", () => page.client.state("connection")?.sessions === "partial");
    expect(state(page, "ui").selectedSessionId).toBe("chosen-earlier");
    host.partial = false;
    host.dropClients();
    await until("the choice was given up", () => state(page, "ui").selectedSessionId === "a");
    expect(stores.selection.get()).toBeUndefined();
    await page.client.command("ui.select", { sessionId: "b" });
    expect(stores.selection.get()).toBe("b");
  });

  // parity: P21-119, P21-120, P21-121
  it("opens and closes cards by request, and finds the next unread Pickle in dock order", async () => {
    const host = await fakeHost();
    host.add({ id: "a", createdAt: "2026-12-01T00:00:00.000Z" });
    host.add({ id: "b", createdAt: "2026-12-02T00:00:00.000Z", unread: true });
    const page = startCore(host);
    await listed(page);
    expect(await page.client.command("ui.openNextUnread", { display: "left" })).toEqual({ ok: true, value: { sessionId: "b" } });
    const opened = state(page, "ui");
    expect(opened).toMatchObject({ selectedSessionId: "b", cardRequest: { action: "open", sessionId: "b", display: "left" } });
    await page.client.command("ui.closeCard", { sessionId: "b", display: "left" });
    expect(state(page, "ui")).toMatchObject({ selectedSessionId: "b", cardRequest: { action: "close" } });
    expect(state(page, "ui").cardRequest!.revision).toBeGreaterThan(opened.cardRequest!.revision);
    await page.client.command("session.markRead", { sessionId: "b" });
    expect(await page.client.command("ui.openNextUnread", {})).toMatchObject({ value: { sessionId: "b" } });
    await page.client.command("ui.openCard", { sessionId: "not-here-yet" });
    expect(state(page, "ui")).toMatchObject({ selectedSessionId: "b", cardRequest: { action: "open", sessionId: "not-here-yet" } });
  });

  // parity: P21-122, P21-123, P21-124, P22-144, P22-145
  it("arms once or until cleared, and a late finish does not disarm a newer target", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    host.add({ id: "b" });
    const page = startCore(host);
    await listed(page);
    const arm = (sessionId: string, sticky: boolean) => page.client.command("ui.toggleArmed", { sessionId, sticky });
    const armed = () => state(page, "ui").armedTarget;
    await arm("a", false);
    const first = armed()!;
    expect(first).toMatchObject({ sessionId: "a", sticky: false });
    await arm("a", false);
    expect(armed()).toBeNull();
    await arm("a", false);
    await page.client.command("ui.consumeArmed", { revision: first.revision });
    expect(armed()?.sessionId).toBe("a");
    await arm("a", true);
    await page.client.command("ui.consumeArmed", { revision: armed()!.revision });
    expect(armed()).toMatchObject({ sessionId: "a", sticky: true });
    await arm("b", true);
    expect(armed()).toMatchObject({ sessionId: "b", sticky: true });
    host.commit("b", [{ type: "metaPatch", patch: { archived: true } }]);
    await until("an archived Pickle is no target", () => armed() === null);
  });

  it("offers a finished Pickle's notice once per completion until it is dismissed", async () => {
    const host = await fakeHost();
    const page = startCore(host, { presenter: { onUnacknowledged: () => {} } });
    await listed(page);
    host.broadcast(completed("c1"));
    await until("the notice shows", () => state(page, "ui").notices.length === 1);
    await page.client.command("ui.dismissNotice", { completionId: "c1" });
    host.broadcast(completed("c1"));
    host.broadcast(completed("c2"));
    await until("the next one shows", () => state(page, "ui").notices.length > 0);
    expect(state(page, "ui").notices.map(({ completionId }) => completionId)).toEqual(["c2"]);
  });

  it("reports a notice nobody acknowledged, in time or before it stops, exactly once", async () => {
    const host = await fakeHost();
    const reported: string[] = [];
    const page = startCore(host, { presenter: { onUnacknowledged: ({ completionId }) => void reported.push(completionId) }, timing: { ...FAST, noticeAcknowledgeMs: 80 } });
    await listed(page);
    for (const id of ["taken", "dismissed", "ignored"]) host.broadcast(completed(id));
    await until("the notices show", () => state(page, "ui").notices.length === 3);
    await page.client.command("ui.acknowledgeNotice", { completionId: "taken" });
    await page.client.command("ui.dismissNotice", { completionId: "dismissed" });
    await until("the ignored one is reported", () => reported.length > 0);
    expect(state(page, "ui").notices.map(({ completionId }) => completionId)).toEqual(["taken", "ignored"]);
    host.broadcast(completed("last"));
    await until("the last one shows", () => state(page, "ui").notices.length === 3);
    await page.core.stop();
    expect(reported).toEqual(["ignored", "last"]);
  });
});

describe("drafts", () => {
  // parity: P22-110
  it("shares one draft between pages and refuses a change typed on an older one", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    const page = startCore(host);
    await listed(page);
    page.client.subscribe("draft/a", () => {});
    expect(await page.client.command("draft.set", { draftId: "a", editorRevision: 0, text: "first", attachments: ["/x.png"] })).toEqual({ ok: true, value: { editorRevision: 1 } });
    expect(await page.client.command("draft.set", { draftId: "a", editorRevision: 0, text: "other window" })).toMatchObject({ ok: false, error: { code: "staleDraft" } });
    await page.client.command("draft.set", { draftId: "a", editorRevision: 1, text: "first, longer" });
    expect(state(page, "draft/a")).toEqual({ text: "first, longer", attachments: ["/x.png"], replyTo: null, editorRevision: 2 });
    await page.client.command("draft.clear", { draftId: "a" });
    expect(state(page, "draft/a")).toMatchObject({ text: "", attachments: [], editorRevision: 3 });
  });

  // parity: P22-099
  it("keeps what the user is writing when a restarted Host first lists nothing", async () => {
    const host = await fakeHost();
    host.add({ id: "a" });
    host.add({ id: "b" });
    const page = startCore(host);
    await listed(page);
    page.client.subscribe("draft/a", () => {});
    await page.client.command("draft.set", { draftId: "a", editorRevision: 0, text: "half a sentence" });
    const held = [...host.sessions];
    host.sessions.clear();
    host.dropClients();
    await until("the empty list arrived", () => rowIds(page).length === 0 && page.client.state("connection")?.sessions === "complete");
    await settled(page);
    expect(state(page, "draft/a").text).toBe("half a sentence");
    for (const [id, session] of held) host.sessions.set(id, session);
    host.dropClients();
    await until("the Pickles are back", () => rowIds(page).length === 2);
    expect(state(page, "draft/a").text).toBe("half a sentence");
    host.broadcast({ type: "sessionProjectionRemoved", sessionId: "a" });
    await until("a deleted Pickle's draft goes with it", () => state(page, "draft/a").text === "");
  });

  // parity: P22-099
  it("forgets drafts of Pickles a real list leaves out, never because of an empty list", async () => {
    const host = await fakeHost();
    const stores = memoryStores();
    const draft = { text: "typed", attachments: [], replyTo: null, editorRevision: 1 };
    for (const id of ["gone", "kept"]) stores.drafts.set(id, draft);
    const page = startCore(host, { stores });
    await listed(page);
    expect(stores.drafts.ids()).toEqual(["gone", "kept"]);
    host.add({ id: "kept" });
    host.dropClients();
    await until("the real list arrived", () => rowIds(page).join() === "kept" && page.client.state("connection")?.sessions === "complete");
    expect(stores.drafts.ids()).toEqual(["kept"]);
  });
});
