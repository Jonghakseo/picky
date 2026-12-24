/**
 * The Vault inside a real Task worker (docs/vault-implementation.md 15): the bundled Pi CLI in RPC mode with the production worker
 * arguments and a fake provider, calling the real stand-in tools, which reach the real primary-side handler over a WebSocket, which
 * speaks to the real Host service the way the daemon's link does. Only the user (the answer to the question), the app (the value),
 * and the network are stand-ins. No user configuration is read.
 */
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { isolatedPath, requiredSystemEnvironment } from "../../__tests__/fake-program.js";
import { homeVariables } from "../../__tests__/test-home.js";
import { DaemonVaultAccess } from "../../application/vault-access.js";
import { toForwardSlashes } from "../../platform/paths.js";
import { writeConnectionInfo } from "../../connection-info-store.js";
import { VaultAgentOperationSchema, VaultAgentResultSchema } from "../../domain/vault.js";
import { taskVaultCommandHandlers } from "../../features/task-vault/handlers.js";
import { PickyDatabase } from "../../host/picky-db.js";
import { answerAgentVaultRequest } from "../../host/vault-agent-requests.js";
import { VaultService, type VaultValueProvider } from "../../host/vault-service.js";
import { VaultStore } from "../../host/vault-store.js";
import { CommandEnvelopeSchema, PROTOCOL_VERSION, type PickyExtensionUiRequest } from "../../protocol.js";
import { createWorkerWithVault, taskWorkerCommandEnvironment, taskWorkerExtensionArgs } from "./picky-task-runtime.js";
import { ENV_TASK_APP_SUPPORT_DIR, ENV_TASK_VAULT_KEY } from "./protocol.js";
import { createRpcWorker } from "./rpc-worker.js";
import type { TaskWorker } from "./types.js";
import { TaskVaultCalls } from "./vault-calls.js";

const here = dirname(fileURLToPath(import.meta.url));
const fakeProvider = join(here, "fixtures", "fake-provider.mjs");
const selection = { provider: "task-fake", model: "mock-a", thinking: "off" } as const;
const TOKEN = "el_live_worker_5b1e77c0";
const TASK_ID = "task-vault";

interface Marker { kind?: string; toolResult?: { name?: string; isError?: boolean; text?: string } }

interface Harness {
  worker: TaskWorker;
  calls: TaskVaultCalls;
  service: VaultService;
  key: string;
  work: string;
  asked: PickyExtensionUiRequest[];
  errors: string[];
  run(prompt: string): Promise<Marker>;
  dispose(): Promise<void>;
}

let active: Harness | undefined;
afterEach(async () => {
  const harness = active;
  active = undefined;
  await harness?.dispose();
});

async function createHarness(answer: () => unknown): Promise<Harness> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "picky-task-vault-")));
  const markers = join(root, "markers.jsonl");
  const contextFile = join(root, "context.json");
  const appSupportDir = join(root, "support");
  const work = join(root, "work");
  await Promise.all(["home", "work", "agent", "sessions", "tmp", "support"].map((dir) => mkdir(join(root, dir), { recursive: true })));
  await writeFile(markers, "");
  await writeFile(contextFile, JSON.stringify({ brief: "vault brief", entries: [] }));

  // The Host: the real service on a database in memory, with an app that hands the value over.
  const database = new PickyDatabase(":memory:");
  const service = new VaultService({ store: new VaultStore(database), fetch: (async () => new Response("{}")) as typeof fetch });
  const provider: VaultValueProvider = { requestVaultValue: (requestId) => { queueMicrotask(() => service.completeValueRequest(provider, { requestId, value: TOKEN })); } };
  service.attachValueProvider(provider);
  service.attach({ sendVaultSnapshot: () => undefined }, { desktop: true });
  service.createItem({ id: "i1", name: "ElevenLabs", kind: "token", target: { hosts: [], header: "xi-api-key", prefix: "" }, approval: "ask" });

  // The primary: the daemon's link to the Host carries JSON checked by these schemas, both ways.
  const asked: PickyExtensionUiRequest[] = [];
  const calls = new TaskVaultCalls({
    task: (taskId) => (taskId === TASK_ID ? { title: "나레이션 만들기", cwd: work, external: false } : undefined),
    access: (task) => new DaemonVaultAccess({
      request: async (sessionId, operation) => VaultAgentResultSchema.parse(JSON.parse(JSON.stringify(
        await answerAgentVaultRequest(service, sessionId, VaultAgentOperationSchema.parse(JSON.parse(JSON.stringify(operation))), "link-1"),
      ))),
      sessionLabel: () => "Picky",
      isExternalTurn: () => task.external,
      task: () => task.title,
    }),
    ask: async (build) => { asked.push(build()); return answer(); },
    commandEnvironment: () => taskWorkerCommandEnvironment({ ...requiredSystemEnvironment(), PATH: isolatedPath(dirname(process.execPath)), PICKY_AGENTD_TOKEN: "daemon-token" }, join(appSupportDir, "bin")),
    questionSessionId: "picky",
  });

  // The session endpoint: every command a worker sends is `runTaskVaultTool`.
  const endpoint = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => { endpoint.once("listening", resolve); });
  endpoint.on("connection", (socket) => {
    const handlers = taskVaultCommandHandlers({
      socket,
      taskVault: calls,
      send: (target, event) => { target.send(JSON.stringify({ id: randomUUID(), protocolVersion: PROTOCOL_VERSION, timestamp: new Date().toISOString(), ...event })); },
    });
    socket.on("message", (data) => {
      const command = CommandEnvelopeSchema.parse(JSON.parse(String(data)));
      if (command.type === "runTaskVaultTool") void handlers.runTaskVaultTool(command);
    });
  });
  const port = (endpoint.address() as { port: number }).port;
  await writeConnectionInfo(appSupportDir, { protocolVersion: PROTOCOL_VERSION, url: `ws://127.0.0.1:${port}`, token: "session-token", port, pid: process.pid, appSupportDir, defaultCwd: work, startedAt: new Date().toISOString() });

  // The production factory's own wrapper makes the key and ends it with the process; only the environment around it is the test's.
  const errors: string[] = [];
  let key = "";
  const worker = createWorkerWithVault(calls, TASK_ID, { onReport: () => {}, onActivity: () => {}, onExit: (error) => { if (error) errors.push(error); }, onError: (error) => errors.push(error) }, (vaultEnv, events) => {
    key = vaultEnv[ENV_TASK_VAULT_KEY] ?? "";
    return createRpcWorker({
      taskId: TASK_ID,
      cwd: work,
      sessionFile: join(root, "sessions", "vault.jsonl"),
      contextFile,
      readonly: false,
      requestTimeoutMs: 45_000,
      env: {
        ...requiredSystemEnvironment(),
        ...homeVariables(join(root, "home")),
        PATH: isolatedPath(dirname(process.execPath)),
        TMPDIR: join(root, "tmp"),
        PI_CODING_AGENT_DIR: join(root, "agent"),
        PI_OFFLINE: "1",
        NO_COLOR: "1",
        PICKY_TASK_TEST_MARKERS: markers,
        [ENV_TASK_APP_SUPPORT_DIR]: appSupportDir,
        ...vaultEnv,
      },
      extraArgs: ["--no-skills", "--no-prompt-templates", "--no-context-files", ...taskWorkerExtensionArgs(), "--extension", fakeProvider],
    }, events);
  });
  let started = false;
  let seen = 0;
  const readMarkers = async (): Promise<Marker[]> => (await readFile(markers, "utf8")).split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line) as Marker);
  const run = async (prompt: string): Promise<Marker> => {
    if (started) await worker.update({ revision: 1, prompt, selection });
    else await worker.start({ revision: 1, prompt, selection });
    started = true;
    return vi.waitFor(async () => {
      const fresh = (await readMarkers()).slice(seen);
      const index = fresh.findIndex((marker) => marker.kind === "after-tool");
      expect(index, errors.join("; ")).toBeGreaterThanOrEqual(0);
      seen += index + 1;
      return fresh[index]!;
    }, { timeout: 30_000, interval: 100 });
  };
  active = {
    worker, calls, service, key, work, asked, errors, run,
    dispose: async () => {
      await worker.stop().catch(() => false);
      await new Promise<void>((resolve) => { endpoint.close(() => resolve()); for (const client of endpoint.clients) client.terminate(); });
      service.stop();
      database.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
  return active;
}

it("a Task lists the Vault, is allowed a command by the user in the main conversation, and gets the output without the value", async () => {
  const harness = await createHarness(() => ({ value: { scope: "once" } }));

  const listed = await harness.run("CMD:TOOL vault_list");
  expect(listed.toolResult).toMatchObject({ name: "vault_list", isError: false });
  expect(listed.toolResult?.text).toContain("ElevenLabs (token): hosts any");

  // The command prints the variable, the worker's mark, the daemon's own variable, and where it runs. `${IFS}` stands for the spaces
  // the fixture cannot carry.
  const ran = await harness.run('CMD:TOOL vault_run_command {"item":"ElevenLabs","env":"ELEVENLABS_API_KEY","command":"echo${IFS}$ELEVENLABS_API_KEY${IFS}worker=$PICKY_TASK_WORKER${IFS}daemon=$PICKY_AGENTD_TOKEN;PWD_COMMAND"}'.replace("PWD_COMMAND", process.platform === "win32" ? "pwd${IFS}-W" : "pwd"));
  expect(ran.toolResult).toMatchObject({ name: "vault_run_command", isError: false });
  expect(ran.toolResult?.text).toContain(`[redacted] worker=1 daemon=\n${toForwardSlashes(harness.work)}`);
  expect(ran.toolResult?.text).not.toContain(TOKEN);
  expect(ran.toolResult?.text).not.toContain("daemon-token");

  expect(harness.asked).toHaveLength(1);
  expect(harness.asked[0]).toMatchObject({
    sessionId: "picky",
    presentation: { code: "vaultUseApproval", params: { item: "ElevenLabs", requesterKind: "main", requesterTask: "나레이션 만들기", route: "command", scopes: ["once", "always"] } },
  });
  expect(harness.service.listUses({})).toMatchObject([{ itemName: "ElevenLabs", route: "command", approval: "asked", outcome: "used", requester: { kind: "main", task: "나레이션 만들기" } }]);
  expect(JSON.stringify(harness.service.listUses({}))).not.toContain(TOKEN);
  expect(harness.errors).toEqual([]);
}, 120_000);

it("a Task the user said no to runs nothing, and a worker that has ended can no longer ask", async () => {
  const harness = await createHarness(() => ({ cancelled: true }));

  const denied = await harness.run('CMD:TOOL vault_run_command {"item":"ElevenLabs","env":"ELEVENLABS_API_KEY","command":"touch${IFS}ran.txt"}');
  expect(denied.toolResult).toMatchObject({ name: "vault_run_command", isError: false });
  expect(denied.toolResult?.text).toMatch(/did not allow/);
  await expect(readFile(join(harness.work, "ran.txt"))).rejects.toThrow();
  expect(harness.service.listUses({})).toMatchObject([{ outcome: "denied" }]);

  await harness.worker.stop();
  await expect(harness.calls.call({ taskId: TASK_ID, key: harness.key, callId: "late", tool: "vault_list", params: {} })).rejects.toThrow(/cannot use the Vault/);
}, 120_000);
