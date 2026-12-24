/**
 * Picky's memory inside a real Task worker: the bundled Pi CLI in RPC mode with the production
 * worker arguments and a fake provider. No network and no user configuration; memories live under
 * the throwaway agent directory.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { isolatedPath, requiredSystemEnvironment } from "../../__tests__/fake-program.js";
import { homeVariables } from "../../__tests__/test-home.js";
import { MemoryFileStore } from "../../features/memory/memory-store.js";
import { taskWorkerExtensionArgs } from "./picky-task-runtime.js";
import { createRpcWorker } from "./rpc-worker.js";
import type { TaskWorker } from "./types.js";

const here = dirname(fileURLToPath(import.meta.url));
const fakeProvider = join(here, "fixtures", "fake-provider.mjs");
const memoryLayerPackage = join(here, "fixtures", "pi-extension-memory-layer", "index.mjs");
const selection = { provider: "task-fake", model: "mock-a", thinking: "off" } as const;

interface Marker {
  kind?: string;
  verb?: string;
  memoryIndexBlocks?: number;
  memoryIndexUpdates?: number;
  toolResult?: { name?: string; isError?: boolean; text?: string };
}

interface Harness {
  worker: TaskWorker;
  root: string;
  store: MemoryFileStore;
  errors: string[];
  exits: Array<string | undefined>;
  /** Sends one instruction and resolves with what the model saw after the tool it called answered. */
  run(prompt: string): Promise<Marker>;
}

let active: Harness | undefined;
let started = false;

afterEach(async () => {
  const harness = active;
  active = undefined;
  started = false;
  if (!harness) return;
  await harness.worker.stop().catch(() => false);
  await rm(harness.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function createHarness(options: { withMemoryLayerPackage?: "lazyTools" | "eagerTools" } = {}): Promise<Harness> {
  const root = await mkdtemp(join(tmpdir(), "picky-task-memory-"));
  const markers = join(root, "markers.jsonl");
  const contextFile = join(root, "context.json");
  const agentDir = join(root, "agent");
  await Promise.all(["home", "work", "agent", "sessions", "tmp"].map((dir) => mkdir(join(root, dir), { recursive: true })));
  await writeFile(markers, "");
  await writeFile(contextFile, JSON.stringify({ brief: "memory brief", entries: [] }));
  // The user's own package is in their Pi settings, where the CLI finds it by itself.
  if (options.withMemoryLayerPackage) await writeFile(join(agentDir, "settings.json"), JSON.stringify({ extensions: [memoryLayerPackage] }));
  const errors: string[] = [];
  const exits: Array<string | undefined> = [];
  const worker = createRpcWorker(
    {
      taskId: "task-memory",
      cwd: join(root, "work"),
      sessionFile: join(root, "sessions", "memory.jsonl"),
      contextFile,
      readonly: false,
      requestTimeoutMs: 45_000,
      env: {
        ...requiredSystemEnvironment(),
        ...homeVariables(join(root, "home")),
        PATH: isolatedPath(dirname(process.execPath)),
        TMPDIR: join(root, "tmp"),
        PI_CODING_AGENT_DIR: agentDir,
        PI_OFFLINE: "1",
        NO_COLOR: "1",
        PICKY_TASK_TEST_MARKERS: markers,
        ...(options.withMemoryLayerPackage === "eagerTools" ? { PICKY_TASK_TEST_PACKAGE_EAGER_TOOLS: "1" } : {}),
      },
      // The production worker's extension arguments, so the test covers the shipped wiring.
      extraArgs: ["--no-skills", "--no-prompt-templates", "--no-context-files", ...taskWorkerExtensionArgs(), "--extension", fakeProvider],
    },
    { onReport: () => {}, onActivity: () => {}, onExit: (error) => exits.push(error), onError: (error) => errors.push(error) },
  );
  let seen = 0;
  const readMarkers = async (): Promise<Marker[]> => (await readFile(markers, "utf8")).split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line) as Marker);
  const run = async (prompt: string): Promise<Marker> => {
    if (started) await worker.update({ revision: 1, prompt, selection });
    else await worker.start({ revision: 1, prompt, selection });
    started = true;
    return vi.waitFor(async () => {
      const fresh = (await readMarkers()).slice(seen);
      const index = fresh.findIndex((marker) => marker.kind === "after-tool");
      expect(index, errors.concat(exits.map(String)).join("; ")).toBeGreaterThanOrEqual(0);
      seen += index + 1;
      return fresh[index]!;
    }, { timeout: 30_000, interval: 100 });
  };
  // A custom agent directory keeps its memories beside it (`defaultMemoryBaseDir`).
  active = { worker, root, store: new MemoryFileStore({ baseDir: () => join(agentDir, "memory") }), errors, exits, run };
  return active;
}

const usageOf = async (harness: Harness, title: string) => (await harness.store.list()).entries.find((entry) => entry.title === title)?.usage;

it("gives a Task Picky's memory tools and one memory index, and counts what the Task reads", async () => {
  const harness = await createHarness();

  const saved = await harness.run('CMD:TOOL memory_remember {"content":"TASK_SENTINEL","title":"task-memory","scope":"user"}');
  expect(saved.toolResult).toMatchObject({ name: "memory_remember", isError: false });
  expect(saved.toolResult?.text).toContain("Title: task-memory");
  const [entry] = (await harness.store.list()).entries;
  expect(entry).toMatchObject({ scope: "user", topic: "general", title: "task-memory", content: "TASK_SENTINEL" });

  // The session started with no memory, so the next turn gives it the list (once, and no update beside it).
  // Reading the memory in full is recorded as a use of that listing.
  const read = await harness.run(`CMD:TOOL memory_recall {"id":"${entry!.memoryId}"}`);
  expect(read).toMatchObject({ memoryIndexBlocks: 1, memoryIndexUpdates: 0 });
  expect(read.toolResult?.text).toContain("[user/profile] general/task-memory");
  expect(read.toolResult?.text).toContain("TASK_SENTINEL");
  await vi.waitFor(async () => expect(await usageOf(harness, "task-memory")).toMatchObject({ recallCount: 1, usedAfterIndexCount: 1, indexedSessionCount: 1 }), { timeout: 10_000 });
  expect(harness.errors).toEqual([]);
  expect(harness.exits).toEqual([]);
}, 120_000);

// The user's Pi settings are shared with the Pi CLI, so the package stays installed for people who use both.
it.each(["lazyTools", "eagerTools"] as const)("beside the user's Memory Layer package (%s) a Task still starts, Picky answers the tools, and the index appears once", async (mode) => {
  const harness = await createHarness({ withMemoryLayerPackage: mode });
  await harness.store.remember({ scope: "user", topic: "general", title: "task-memory", content: "TASK_SENTINEL", tier: "profile" });
  const [entry] = (await harness.store.list()).entries;

  const read = await harness.run(`CMD:TOOL memory_recall {"id":"${entry!.memoryId}"}`);
  expect(read.toolResult).toMatchObject({ name: "memory_recall", isError: false });
  expect(read.toolResult?.text).toContain("TASK_SENTINEL");
  expect(read.toolResult?.text).not.toContain("ANSWERED_BY_PACKAGE");
  expect(read.memoryIndexBlocks).toBe(1);
  await vi.waitFor(async () => expect(await usageOf(harness, "task-memory")).toMatchObject({ recallCount: 1, usedAfterIndexCount: 1, indexedSessionCount: 1 }), { timeout: 10_000 });
  expect(harness.errors).toEqual([]);
  expect(harness.exits).toEqual([]);
}, 120_000);
