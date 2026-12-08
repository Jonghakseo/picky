import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installInternalPickyCli } from "../../application/internal-picky-cli.js";
import { writeConnectionInfo } from "../../connection-info-store.js";
import { PROTOCOL_VERSION, type EventEnvelope, type PickyAgentSession, type PickyContextPacket } from "../../protocol.js";
import { MockRuntime } from "../../runtime/mock-runtime.js";
import { AgentdServer } from "../../server.js";
import { SessionStore } from "../../session-store.js";
import { SessionSupervisor } from "../../session-supervisor.js";
import { createPickyCliCallerBinding, type PickyCliCallerBinding } from "../../runtime/picky-cli-context.js";
import { attachCreationHost, type CreationHost } from "../../__tests__/creation-host.js";
import { taskWorkerEnvironment } from "../../runtime/task/picky-task-runtime.js";
import { ENV_WORKER_MARKER } from "../../runtime/task/protocol.js";
import { applySessionProjectionSnapshot, applySessionProjectionTransaction, emptySessionProjectionState, materializeSessionProjection } from "../../domain/session-projection-reducer.js";

const execFileAsync = promisify(execFile);
const here = fileURLToPath(new URL(".", import.meta.url));
const cliEntry = resolve(here, "..", "..", "cli.ts");
const tsxBin = resolve(here, "..", "..", "..", "node_modules", ".bin", "tsx");
const tsxLoader = resolve(here, "..", "..", "..", "node_modules", "tsx", "dist", "loader.mjs");
const internalCliModuleUrl = pathToFileURL(resolve(here, "..", "..", "application", "internal-picky-cli.ts")).href;

let server: AgentdServer;
let supervisor: SessionSupervisor;
let port: number;
let appSupportDir: string;
let appSockets: WebSocket[];
let appCommandSequence = 0;
/** The stand-in for the Host, which creates the Pickles the primary asks for (the CLI's `pickle-create`). */
let creationHost: CreationHost;
const callerBindings: PickyCliCallerBinding[] = [];

beforeEach(async () => {
  appSupportDir = await mkdtemp(join(tmpdir(), "picky-cli-e2e-"));
  supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(appSupportDir));
  await supervisor.load();
  server = new AgentdServer({ port: 0, token: "cli-e2e-token", supervisor });
  port = await server.start();
  creationHost = await attachCreationHost({ url: `ws://127.0.0.1:${port}?token=cli-e2e-token`, supervisor });
  appSockets = [];
  appCommandSequence = 0;
  await writeConnectionInfo(appSupportDir, {
    protocolVersion: PROTOCOL_VERSION,
    url: `ws://127.0.0.1:${port}`,
    token: "cli-e2e-token",
    port,
    pid: process.pid,
    appSupportDir,
    defaultCwd: appSupportDir,
    startedAt: new Date().toISOString(),
  });
});

afterEach(async () => {
  for (const binding of callerBindings.splice(0)) binding.dispose();
  for (const socket of appSockets) socket.close();
  await Promise.all(appSockets.map(async (socket) => {
    if (socket.readyState !== WebSocket.CLOSED) await once(socket, "close");
  }));
  await creationHost.close();
  await server.stop();
});

async function runCli(args: string[], env: NodeJS.ProcessEnv = {}, timeoutMs?: number): Promise<{ stdout: string; stderr: string; code: number }> {
  return await runExecutable(tsxBin, [cliEntry, ...args], {
    ...process.env,
    PICKY_APP_SUPPORT_DIR: appSupportDir,
    ...env,
  }, timeoutMs);
}

async function runExecutable(executable: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs?: number): Promise<{ stdout: string; stderr: string; code: number }> {
  try {
    const result = await execFileAsync(executable, args, { env, timeout: timeoutMs });
    return { stdout: result.stdout, stderr: result.stderr, code: 0 };
  } catch (error) {
    const result = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: result.stdout ?? "", stderr: result.stderr ?? "", code: result.code ?? 1 };
  }
}

async function connectApp(
  capabilities: Array<"externalEntry" | "sessionProjectionV2">,
  onEvent: (event: EventEnvelope, socket: WebSocket) => void,
): Promise<WebSocket> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}?token=cli-e2e-token`);
  let registered = false;
  const registrationId = `app-command-${appCommandSequence + 1}`;
  socket.on("message", (data) => {
    const event = JSON.parse(data.toString()) as EventEnvelope;
    if (event.type === "ack" && event.commandId === registrationId) registered = true;
    onEvent(event, socket);
  });
  await once(socket, "open");
  sendAppCommand(socket, { type: "registerAppCapabilities", capabilities });
  appSockets.push(socket);
  await waitUntil(() => registered);
  return socket;
}

function sendAppCommand(socket: WebSocket, command: Record<string, unknown>): void {
  socket.send(JSON.stringify({
    id: `app-command-${++appCommandSequence}`,
    protocolVersion: PROTOCOL_VERSION,
    ...command,
  }));
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function context(text: string): PickyContextPacket {
  return {
    id: `context-${text}`,
    source: "text",
    capturedAt: "2026-08-25T00:00:00.000Z",
    transcript: text,
    cwd: appSupportDir,
    screenshots: [],
    inkMarks: [],
    warnings: [],
  };
}

describe("picky CLI against a real agentd server", () => {
  it("changes one Pickle's completion notifications through the owner and reads back the persisted state", async () => {
    const created = await supervisor.createEmptyPickleSession(context("notify"));

    const before = await runCli(["pickle-notify", created.id, "--json"]);
    expect(before, before.stderr).toMatchObject({ code: 0 });
    expect(JSON.parse(before.stdout)).toEqual({ schemaVersion: 1, id: created.id, notifications: { main: false, macos: false }, changed: false });

    const changed = await runCli(["pickle-notify", created.id, "--main", "on", "--macos", "on"]);
    expect(changed, changed.stderr).toMatchObject({ code: 0 });
    expect(changed.stdout).toBe(`Updated ${created.id} notifications: main=on macos=on\n`);
    const persisted = await new SessionStore(appSupportDir).loadReadOnly(created.id);
    expect(persisted).toMatchObject({ notifyMainOnCompletion: true, notifyMacOSOnCompletion: true });

    const partial = await runCli(["pickle-notify", created.id, "--macos", "off", "--json"]);
    expect(JSON.parse(partial.stdout)).toMatchObject({ notifications: { main: true, macos: false }, changed: true });
    expect(supervisor.get(created.id)).toMatchObject({ notifyMainOnCompletion: true, notifyMacOSOnCompletion: false, status: created.status });
  });

  it.each(["pickle", "picky"])("resolves a live %s caller through the real owner and rejects its expired generation", async (kind) => {
    const created = kind === "pickle" ? await supervisor.createEmptyPickleSession(context("identity")) : undefined;
    const binding = createPickyCliCallerBinding(created?.id ?? "picky");
    callerBindings.push(binding);
    binding.bindPiSession("pi-identity");
    const env = { PICKY_CLI_CONTEXT: JSON.stringify(binding.current()), PI_SESSION_ID: "pi-identity" };
    // The app's rename arrives as a normal command; whoami must report it while the id stays `picky`.
    if (!created) {
      const app = await connectApp(["externalEntry"], () => {});
      sendAppCommand(app, { type: "setMainAgentDisplayName", mainAgentDisplayName: "루미" });
      await waitUntil(() => supervisor.mainAgentDisplayName() === "루미");
    }
    const result = await runCli(["whoami", "--json"], env);
    expect(result, result.stderr).toMatchObject({ code: 0 });
    if (created) {
      // The dock group is the Host's to add (`host/session-relay-compose.test.ts`): a daemon on its own reports none.
      expect(JSON.parse(result.stdout)).toEqual({ schemaVersion: 1, kind: "pickle", id: created.id, name: created.title, status: created.status, cwd: created.cwd, createdAt: created.createdAt, group: null });
    } else {
      expect(JSON.parse(result.stdout)).toMatchObject({ schemaVersion: 1, kind: "picky", id: "picky", name: "루미", status: "idle", createdAt: null, group: null });
      expect(supervisor.list()).toEqual([]);
    }
    binding.invalidate();
    const stale = await runCli(["whoami", "--json"], env);
    expect(stale.code).toBe(1);
    expect(stale.stdout).toBe("");
    expect(stale.stderr).toContain("replaced");
  });

  it("renames an empty Pickle through the daemon that holds it and the durable v2 projection without starting work", async () => {
    const created = await supervisor.createEmptyPickleSession(context("rename empty"));
    const before = supervisor.get(created.id)!;
    const binding = createPickyCliCallerBinding(created.id);
    callerBindings.push(binding);
    binding.bindPiSession("pi-rename");
    let projection = emptySessionProjectionState(created.id);
    await connectApp(["sessionProjectionV2"], (event) => {
      if (event.type === "sessionProjectionSnapshot" && event.sessionId === created.id) projection = applySessionProjectionSnapshot(projection, event);
      if (event.type === "sessionProjectionTransaction" && event.sessionId === created.id) projection = applySessionProjectionTransaction(projection, event) ?? projection;
    });
    await waitUntil(() => Boolean(materializeSessionProjection(projection)));

    const result = await runCli(["pickle-rename", "--self", "Saved label", "--json"], { PICKY_CLI_CONTEXT: JSON.stringify(binding.current()), PI_SESSION_ID: "pi-rename" });
    expect(result, result.stderr).toMatchObject({ code: 0 });
    const saved = await new SessionStore(appSupportDir).loadReadOnly(created.id);
    await waitUntil(() => materializeSessionProjection(projection)?.title === "Saved label");
    const rendered = materializeSessionProjection(projection)!;
    expect(saved).toMatchObject({ title: "Saved label", titleOrigin: "user", status: before.status });
    expect(saved?.archived).toBe(before.archived);
    expect(rendered).toMatchObject({ title: "Saved label", titleOrigin: "user", status: before.status });
    expect(rendered.messages).toEqual(before.messages ?? []);
    expect(JSON.parse(result.stdout)).toEqual({ schemaVersion: 1, id: created.id, name: "Saved label", revision: saved!.revision });
    expect(rendered.revision).toBe(saved!.revision);

    const repeated = await runCli(["pickle-rename", created.id, "Saved label", "--json"]);
    expect(repeated.code).toBe(0);
    expect(JSON.parse(repeated.stdout).revision).toBe(saved!.revision);
    const expiredEnv = { PICKY_CLI_CONTEXT: JSON.stringify(binding.current()), PI_SESSION_ID: "pi-rename" };
    binding.invalidate();
    const staleNoOp = await runCli(["pickle-rename", "--self", "Saved label", "--json"], expiredEnv);
    expect(staleNoOp.code).toBe(1);
    expect(staleNoOp.stderr).toContain("replaced");
    expect((await new SessionStore(appSupportDir).loadReadOnly(created.id))?.revision).toBe(saved!.revision);
  });

  it("refuses to rename an unknown Pickle and the main agent, and a Pickle on behalf of another caller", async () => {
    const created = await supervisor.createEmptyPickleSession(context("rename refused"));
    const other = await supervisor.createEmptyPickleSession(context("rename other"));
    const binding = createPickyCliCallerBinding(other.id);
    callerBindings.push(binding);
    binding.bindPiSession("pi-other");
    const socket = new WebSocket(`ws://127.0.0.1:${port}?token=cli-e2e-token`);
    appSockets.push(socket);
    const errors: Array<Extract<EventEnvelope, { type: "error" }>> = [];
    socket.on("message", (data) => {
      const event = JSON.parse(data.toString()) as EventEnvelope;
      if (event.type === "error") errors.push(event);
    });
    await once(socket, "open");

    // The CLI sends the caller's context only for `--self`; a client that sends another Pickle's context is refused, and nothing is written.
    sendAppCommand(socket, { type: "renamePickle", sessionId: created.id, title: "Taken over", callerContext: binding.current() });
    await waitUntil(() => errors.length > 0);
    expect(errors[0].message).toBe("Caller does not match the target Pickle");
    expect((await new SessionStore(appSupportDir).loadReadOnly(created.id))?.title).not.toBe("Taken over");

    const unknown = await runCli(["pickle-rename", "pickle-missing", "Nothing", "--json"]);
    const main = await runCli(["pickle-rename", "picky", "Not a Pickle", "--json"]);
    expect(unknown).toMatchObject({ code: 1, stdout: "" });
    expect(unknown.stderr).toContain("Picky does not have a Pickle for session pickle-missing yet.");
    expect(main).toMatchObject({ code: 1, stdout: "" });
    expect(main.stderr).toContain("Only Pickle names can be changed");
  });

  it("renames through renameSession on any authenticated socket: the HUD's rename reaches the owner through the Host with no app capability", async () => {
    const created = await supervisor.createEmptyPickleSession(context("hud rename"));
    const socket = new WebSocket(`ws://127.0.0.1:${port}?token=cli-e2e-token`);
    appSockets.push(socket);
    await once(socket, "open");

    sendAppCommand(socket, { type: "renameSession", sessionId: created.id, title: "Renamed by the HUD" });

    await waitUntil(() => supervisor.get(created.id)?.title === "Renamed by the HUD");
    expect((await new SessionStore(appSupportDir).loadReadOnly(created.id))?.title).toBe("Renamed by the HUD");
  });

  it("refuses a main-agent Pickle created through the CLI and creates nothing", async () => {
    // The main agent creates Pickles with pickle_delegation so the conversation records them.
    // An inherited main-agent identity must be redirected, never silently create a Pickle.
    const before = supervisor.list().length;
    const result = await runCli([
      "pickle-create", "Main handoff", "--instructions", "Use the main turn", "--from-main",
    ]);

    expect(result.code).toBe(64);
    expect(result.stderr).toContain("pickle_delegation");
    expect(supervisor.list()).toHaveLength(before);
  });

  it("creates an external no-context Pickle through the supervisor", async () => {
    // Regression: a caller-neutral Pickle must not inherit main-agent routing from
    // the daemon environment and be rejected for lacking a main-turn context.
    const result = await runCli([
      "pickle-create", "External Pickle", "--instructions", "Use the external route", "--no-context", "--json",
    ]);

    expect(result.code).toBe(0);
    const ack = JSON.parse(result.stdout) as { sessionId?: string };
    expect(ack.sessionId).toBeDefined();
    expect(supervisor.get(ack.sessionId!)).toMatchObject({
      id: ack.sessionId,
      title: "External Pickle",
    });
  });

  it("waits for the terminal pickleSessionUpdated reply of a Pickle the primary holds", async () => {
    // The CLI never subscribes to session projection; `--wait` relies on the
    // daemon answering `awaitPickleSessionTerminal` once the session finishes.
    type ServerSend = {
      send(socket: WebSocket, payload: { type: string; sessionId?: string; session?: PickyAgentSession }): unknown;
    };
    const privateServer = server as unknown as ServerSend;
    const originalSend = privateServer.send.bind(server);
    let terminalPatch: Promise<void> | undefined;
    const sentTypes: string[] = [];
    vi.spyOn(privateServer, "send").mockImplementation((socket, payload) => {
      const result = originalSend(socket, payload);
      sentTypes.push(payload.type);
      if (payload.type === "externalEntryAck" && payload.sessionId && !terminalPatch) {
        // Queue after the ack frame, so the child CLI has installed its --wait
        // reply matcher before it receives the terminal event.
        terminalPatch = (supervisor as unknown as {
          patch(sessionId: string, patch: Partial<PickyAgentSession>): Promise<void>;
        }).patch(payload.sessionId, { status: "completed", finalAnswer: "Thin terminal answer" });
      }
      return result;
    });

    const result = await runCli([
      "pickle-create", "Wait for thin event", "--instructions", "Wait until done", "--no-context", "--wait",
    ]);

    await terminalPatch;
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Thin terminal answer");
    expect(sentTypes.filter((type) => type === "pickleSessionUpdated")).toEqual(["pickleSessionUpdated"]);
    expect(sentTypes.some((type) => type.startsWith("sessionProjection") || type === "sessionUpdated" || type === "sessionMetaUpdated")).toBe(false);
  });

  it("waits through blocked and resumed states of a Pickle the primary holds before printing the final answer", async () => {
    type ServerDispatch = {
      dispatchCommand(socket: WebSocket, command: { type: string; sessionId?: string }): Promise<void>;
    };
    const privateServer = server as unknown as ServerDispatch;
    const originalDispatch = privateServer.dispatchCommand.bind(server);
    let waitedSessionId: string | undefined;
    vi.spyOn(privateServer, "dispatchCommand").mockImplementation(async (socket, command) => {
      await originalDispatch(socket, command);
      if (command.type !== "awaitPickleSessionTerminal") return;
      // The real handler has installed its waiter. A broadcaster also listens
      // for projection commits, so listenerCount alone cannot prove readiness.
      waitedSessionId = command.sessionId!;
      const patch = supervisor as unknown as {
        patch(sessionId: string, patch: Partial<PickyAgentSession>): Promise<void>;
      };
      await patch.patch(waitedSessionId, { status: "blocked", lastSummary: "Waiting for input" });
      await patch.patch(waitedSessionId, { status: "running", lastSummary: "Resumed" });
      await patch.patch(waitedSessionId, { status: "completed", finalAnswer: "Recovered final answer" });
    });

    const result = await runCli([
      "pickle-create", "Wait through block", "--instructions", "Resume after input", "--no-context", "--wait",
    ], {}, 10_000);

    expect(waitedSessionId).toBeDefined();
    expect(supervisor.get(waitedSessionId!)?.status).toBe("completed");
    expect(result).toMatchObject({ code: 0 });
    expect(result.stdout).toContain("Recovered final answer");
  }, 15_000);

  it("reports a missing Pickle from the real getPickle handler", async () => {
    // Regression: a bad session id must travel through the real getPickle
    // error envelope instead of a CLI process exiting successfully without notice.
    const result = await runCli(["pickle-steer", "missing-pickle", "focus", "--from-main"]);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Pickle session not found: missing-pickle");
  });

  it("prints Pickle summaries without inventing a message journal", async () => {
    // Regression: a list is made of summaries. Their empty `messages` must say it is not a journal, or a client would show an empty conversation.
    const created = await supervisor.createEmptyPickleSession(context("summary"));

    const result = await runCli(["pickle-list", "--raw-json"]);

    expect(result.code).toBe(0);
    const snapshot = JSON.parse(result.stdout) as { sessions: Array<{ id: string; messages: unknown[]; messageJournalAvailable?: boolean }> };
    expect(snapshot.sessions).toEqual([expect.objectContaining({ id: created.id, messages: [], messageJournalAvailable: false })]);
  });

  it("lets the main agent count and page more than 20 Pickles through the daemon", async () => {
    // 23 active + 2 archived Pickles. The daemon answers in recent-activity order and running Pickles
    // move between calls (here: touched between pages); the walk must still visit each active Pickle once.
    const ids: string[] = [];
    for (let index = 0; index < 25; index += 1) ids.push((await supervisor.createEmptyPickleSession(context(`paging ${index}`))).id);
    for (const id of ids.slice(23)) await supervisor.setSessionArchived(id, true);

    const rows: string[] = [];
    const footers: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page += 1) {
      const result = await runCli(["pickle-list", "--from-main", ...(cursor ? ["--cursor", cursor] : [])]);
      expect(result.code).toBe(0);
      const lines = result.stdout.trim().split("\n");
      footers.push(lines.at(-1)!);
      rows.push(...lines.slice(0, -1));
      cursor = lines.at(-1)!.match(/--cursor (\S+)$/)?.[1];
      if (!cursor) break;
      // Activity between pages moves Pickles that are still unseen to the top of the daemon's order.
      for (const id of ids.slice(10 + page, 14 + page)) await supervisor.setNotifyMainOnCompletion(id, page % 2 === 0);
    }

    const listed = rows.map((row) => row.split("\t")[0]);
    expect(listed).toHaveLength(23);
    expect([...listed].sort()).toEqual(ids.slice(0, 23).sort());
    expect(footers).toEqual([
      expect.stringMatching(/^# total=23 scope=active \(not archived\) showing=1-10; next: /),
      expect.stringMatching(/^# total=23 scope=active \(not archived\) showing=11-20; next: /),
      "# total=23 scope=active (not archived) showing=21-23; end of list",
    ]);

    const included = await runCli(["pickle-list", "--include-archived", "--json", "--limit", "30"]);
    expect(JSON.parse(included.stdout)).toMatchObject({ total: 25, nextCursor: null });
  });

  it("executes the installed wrapper as a caller-neutral external CLI", async () => {
    // Regression: the generated wrapper must execute with shell-safe arguments and
    // must not let ambient PICKY_CLI_CALLER route a Pickle through main handoff.
    const wrapperEnv: NodeJS.ProcessEnv = { ...process.env, PATH: process.env.PATH };
    const wrapper = await installInternalPickyCli({
      appSupportDir,
      env: wrapperEnv,
      execPath: process.execPath,
      execArgv: ["--import", tsxLoader],
      moduleUrl: internalCliModuleUrl,
    });

    const version = await runExecutable(wrapper, ["--version"], wrapperEnv);
    const creation = await runExecutable(wrapper, [
      "pickle-create", "Wrapped Pickle", "--instructions", "Use the wrapper", "--no-context", "--json",
    ], { ...wrapperEnv, PICKY_CLI_CALLER: "mainAgent" });

    expect(version).toMatchObject({ code: 0, stdout: "0.1.0\n" });
    expect(creation.code).toBe(0);
    const ack = JSON.parse(creation.stdout) as { sessionId?: string };
    expect(supervisor.get(ack.sessionId!)).toMatchObject({
      id: ack.sessionId,
      title: "Wrapped Pickle",
    });
  });

  it("lets a Task worker find picky on its PATH and handle existing Pickles, but not create, stop, or regroup them", async () => {
    await installInternalPickyCli({
      appSupportDir,
      env: { ...process.env },
      execPath: process.execPath,
      execArgv: ["--import", tsxLoader],
      moduleUrl: internalCliModuleUrl,
    });
    // The worker's environment as the Task runtime builds it. The parent's PATH lacks the wrapper
    // folder and its PICKY_* pointers lead elsewhere; only the wrapper the runtime puts first on
    // PATH can bring the worker back to this Picky. The PATH holds system folders only, so a
    // `picky` installed on this machine can never answer for the test and reach the user's Picky.
    const workerEnv: NodeJS.ProcessEnv = {
      ...taskWorkerEnvironment({ ...process.env, PATH: ["/usr/bin", "/bin"].join(delimiter), PICKY_APP_SUPPORT_DIR: join(appSupportDir, "elsewhere"), PICKY_AGENTD_TOKEN: "daemon-only" }, join(appSupportDir, "bin")),
      [ENV_WORKER_MARKER]: "1",
    };
    const picky = (...args: string[]) => runExecutable("/bin/sh", ["-c", 'picky "$@"', "sh", ...args], workerEnv);
    const target = await supervisor.createEmptyPickleSession(context("worker target"));

    const listed = await picky("pickle-list", "--json");
    expect(listed, listed.stderr).toMatchObject({ code: 0 });
    expect(listed.stdout).toContain(target.id);

    const followed = await picky("pickle-followup", target.id, "Check the failing test again");
    expect(followed, followed.stderr).toMatchObject({ code: 0 });
    await waitUntil(() => (supervisor.get(target.id)?.logs ?? []).some((line) => line.includes("Check the failing test again")));

    const renamed = await picky("pickle-rename", target.id, "Worker renamed");
    expect(renamed, renamed.stderr).toMatchObject({ code: 0 });
    expect(supervisor.get(target.id)?.title).toBe("Worker renamed");

    const notified = await picky("pickle-notify", target.id, "--macos", "on");
    expect(notified, notified.stderr).toMatchObject({ code: 0 });
    expect(supervisor.get(target.id)?.notifyMacOSOnCompletion).toBe(true);

    const pickleCount = supervisor.list().length;
    for (const refused of [
      ["pickle-create", "Nested", "--instructions", "Do it for me", "--no-context"],
      ["pickle-abort", target.id],
      ["pickle-group-create", "Worker group", target.id],
      ["submit", "Tell the main agent"],
      ["settings-set", "some-key", "value"],
    ]) {
      const result = await picky(...refused);
      expect(result.code, `${refused[0]}: ${result.stderr}`).toBe(77);
      expect(result.stderr).toContain(`picky ${refused[0]}\` is not available inside a Picky Task`);
    }
    expect(supervisor.list()).toHaveLength(pickleCount);
    expect(supervisor.get(target.id)?.status).not.toBe("cancelled");

    // Archiving last: an archived Pickle refuses further input.
    const archived = await picky("pickle-archive", target.id);
    expect(archived, archived.stderr).toMatchObject({ code: 0 });
    expect(supervisor.get(target.id)?.archived).toBe(true);
    // Ten wrapper runs, each a fresh Node process loading tsx: about 2 s alone, past the default 5 s in the parallel pre-push suite.
  }, 30_000);
});
