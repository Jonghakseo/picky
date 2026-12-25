import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PickyAgentSessionSchema } from "../protocol.js";
import { HubStatisticsService, parsePiUsageJsonl } from "./hub-statistics-service.js";

function session(id: string, revision: number, overrides: Record<string, unknown> = {}) {
  return PickyAgentSessionSchema.parse({
    id,
    revision,
    title: `Task ${id}`,
    status: "completed",
    cwd: "/work/picky",
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-02T00:00:00.000Z",
    ...overrides,
  });
}

/**
 * The clock for tests that keep usage in history: history drops samples older than its retention window, so a
 * fixed sample day read with the real clock fell out of the window once that day was 100 days old.
 */
const sampleDayNow = () => Date.parse("2026-09-02T13:00:00.000Z");

function assistantEntry(id: string, overrides: Record<string, unknown> = {}) {
  return {
    type: "message",
    id,
    timestamp: "2026-09-02T12:00:00.000Z",
    message: {
      role: "assistant",
      provider: "anthropic",
      model: "claude",
      usage: { input: 10, output: 20, reasoning: 3, cacheRead: 4, cacheWrite: 5 },
      ...overrides,
    },
  };
}

describe("HubStatisticsService", () => {
  it("scans flat and child session metadata, prefers the highest revision, and reads Pi assistant usage entries", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-statistics-"));
    const sessions = join(root, "sessions");
    const piFile = join(root, "pickle.jsonl");
    const mainPiFile = join(root, "main.jsonl");
    await mkdir(join(sessions, "pickle-1"), { recursive: true });
    await writeFile(join(sessions, "pickle-1.json"), JSON.stringify(session("pickle-1", 1, { title: "Older", piSessionFilePath: piFile })));
    await writeFile(join(sessions, "pickle-1", "pickle-1.json"), JSON.stringify(session("pickle-1", 2, { title: "Newest", piSessionFilePath: piFile })));
    await writeFile(piFile, [JSON.stringify(assistantEntry("pickle-answer")), "not JSON"].join("\n"));
    await writeFile(mainPiFile, JSON.stringify(assistantEntry("main-answer", { provider: "openai", model: "gpt", usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } })));
    await writeFile(join(root, "picky.json"), JSON.stringify({ sessionFilePath: mainPiFile, messages: [] }));

    const snapshot = await new HubStatisticsService(root).snapshot();

    expect(snapshot.records).toHaveLength(1);
    // The Pickle owns its own transcript; the main agent's usage is attributed to no Pickle.
    expect(snapshot.records[0]).toMatchObject({ id: "pickle-1", title: "Newest", project: "picky", totalTokens: 39 });
    expect(snapshot.usageSamples).toEqual(expect.arrayContaining([
      expect.objectContaining({ day: "2026-09-02", provider: "anthropic", project: "picky", owner: "pickle", inputTokens: 10, outputTokens: 20, cacheTokens: 9 }),
      expect.objectContaining({ day: "2026-09-02", provider: "openai", project: "Picky", owner: "main", inputTokens: 1, outputTokens: 2, cacheTokens: 7 }),
    ]));
    expect(snapshot.pendingClassificationCount).toBe(1);
  });

  it("counts a subagent's usage recorded in the Pickle's transcript under that Pickle, and no other recorded usage", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-statistics-subagent-"));
    const sessions = join(root, "sessions");
    const piFile = join(root, "pickle.jsonl");
    await mkdir(sessions, { recursive: true });
    await writeFile(join(sessions, "pickle-1.json"), JSON.stringify(session("pickle-1", 1, { piSessionFilePath: piFile })));
    // The shape Pi's SessionManager.appendUsage writes; the subagent provider records kind "subagent", note <agent>.
    const recorded = (id: string, kind: string, usage: Record<string, number>) => ({
      type: "usage", id, parentId: "pickle-answer", timestamp: "2026-09-02T12:05:00.000Z",
      kind, provider: "openai", model: "gpt-child", usage, note: "worker",
    });
    await writeFile(piFile, [
      JSON.stringify(assistantEntry("pickle-answer")),
      JSON.stringify(recorded("child-1", "subagent", { input: 100, output: 200, cacheRead: 30, cacheWrite: 40 })),
      JSON.stringify(recorded("child-2", "subagent", { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 })),
      JSON.stringify(recorded("warm-1", "cache_warm", { input: 5000, output: 1, cacheRead: 0, cacheWrite: 5000 })),
    ].join("\n"));

    const snapshot = await new HubStatisticsService(root).snapshot();

    // 39 from the Pickle's own answer, 373 from the two child messages; the cache warm-up is left out.
    expect(snapshot.records[0]).toMatchObject({ id: "pickle-1", totalTokens: 39 + 373 });
    const child = snapshot.usageSamples.filter((sample) => sample.model === "gpt-child");
    expect(child).toEqual([expect.objectContaining({
      day: "2026-09-02", provider: "openai", project: "picky", owner: "pickle",
      inputTokens: 101, outputTokens: 202, cacheTokens: 70, cacheReadTokens: 30, cacheWriteTokens: 40,
    })]);
  });

  it("counts a session file written in a legacy shape that the session store migrates on load", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-statistics-legacy-"));
    const sessions = join(root, "sessions");
    await mkdir(sessions, { recursive: true });
    // Older builds wrote `agent_report` messages and no revision; the store reads them as `agent_text` and revision 0.
    const { revision: _revision, ...legacy } = session("legacy-1", 0, { title: "Legacy Pickle" });
    await writeFile(join(sessions, "legacy-1.json"), JSON.stringify({
      ...legacy,
      messages: [{ id: "m1", kind: "agent_report", createdAt: "2026-09-02T00:00:00.000Z", text: "Done" }],
    }));

    const snapshot = await new HubStatisticsService(root).snapshot();

    expect(snapshot.records.map((record) => record.id)).toEqual(["legacy-1"]);
  });

  it("counts a session file whose release approval still carries the retired childGeneration", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-statistics-child-generation-"));
    const sessions = join(root, "sessions");
    await mkdir(sessions, { recursive: true });
    const approval = { operationId: "op-1", releaseToken: "token-1", sessionId: "released-1", daemonInstanceId: "daemon-1", runtimeInstanceId: "runtime-1", childGeneration: 2, archiveIntentId: "intent-1", workRevision: 3, controlGeneration: 2 };
    await writeFile(join(sessions, "released-1.json"), JSON.stringify({
      ...session("released-1", 1),
      asyncControl: { controlGeneration: 2, admissionState: "closed", operations: [], releasePrepared: approval },
    }));

    const snapshot = await new HubStatisticsService(root).snapshot();

    expect(snapshot.records.map((record) => record.id)).toEqual(["released-1"]);
  });

  it("keeps main-agent and Pickle usage apart even when both fall under the Picky project", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-usage-owner-"));
    const sessions = join(root, "sessions");
    const pickleFile = join(root, "home-pickle.jsonl");
    const mainFile = join(root, "main.jsonl");
    await mkdir(sessions, { recursive: true });
    // Same day, provider, and model; only the owner tells them apart.
    await writeFile(pickleFile, JSON.stringify(assistantEntry("pickle-answer")));
    await writeFile(mainFile, JSON.stringify(assistantEntry("main-answer", { usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } })));
    await writeFile(join(sessions, "home.json"), JSON.stringify(session("home", 1, { piSessionFilePath: pickleFile, cwd: "~" })));
    await writeFile(join(root, "picky.json"), JSON.stringify({ sessionFilePath: mainFile, messages: [] }));

    const snapshot = await new HubStatisticsService(root).snapshot();

    const picky = snapshot.usageSamples.filter((sample) => sample.project === "Picky");
    expect(picky).toHaveLength(2);
    expect(picky.find((sample) => sample.owner === "main")).toMatchObject({ inputTokens: 1, outputTokens: 2 });
    expect(picky.find((sample) => sample.owner === "pickle")).toMatchObject({ inputTokens: 10, outputTokens: 20 });
  });

  it("keeps main-agent usage from earlier transcripts after the main agent rolls over", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-usage-main-rollover-"));
    const first = join(root, "main-1.jsonl");
    const second = join(root, "main-2.jsonl");
    await writeFile(first, JSON.stringify(assistantEntry("before", { usage: { input: 5, output: 0, cacheRead: 0, cacheWrite: 0 } })));
    await writeFile(second, JSON.stringify(assistantEntry("after", { usage: { input: 7, output: 0, cacheRead: 0, cacheWrite: 0 } })));
    const mainInput = (snapshot: Awaited<ReturnType<HubStatisticsService["snapshot"]>>) => snapshot.usageSamples
      .filter((sample) => sample.owner === "main")
      .reduce((total, sample) => total + sample.inputTokens, 0);

    await writeFile(join(root, "picky.json"), JSON.stringify({ sessionFilePath: first, messages: [] }));
    expect(mainInput(await new HubStatisticsService(root).snapshot())).toBe(5);

    // Rollover: the state now points at a fresh transcript, and the old one may be gone.
    await writeFile(join(root, "picky.json"), JSON.stringify({ sessionFilePath: second, messages: [] }));
    await rm(first);
    const service = new HubStatisticsService(root);
    expect(mainInput(await service.snapshot())).toBe(12);
    // Reading again does not count the current transcript twice.
    expect(mainInput(await service.snapshot())).toBe(12);
  });

  it("counts Task, cron, and memory cleanup usage under their own owners, and keeps Task and cron totals after their files go", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-usage-owners-"));
    try {
      const taskFile = join(root, "main-tasks", "task-1", "session.jsonl");
      const agentDirs = [join(root, "pi-user"), join(root, "pi-picky")];
      const cronFiles = [
        join(agentDirs[0]!, "cron", "runs", "job-a", "run-1.session.jsonl"),
        join(agentDirs[1]!, "cron", "runs", "job-b", "run-2.session.jsonl"),
      ];
      const usage = (input: number) => ({ usage: { input, output: 0, cacheRead: 0, cacheWrite: 0 } });
      await mkdir(join(root, "main-tasks", "task-1"), { recursive: true });
      await writeFile(taskFile, JSON.stringify(assistantEntry("task-answer", usage(3))));
      for (const [index, file] of cronFiles.entries()) {
        await mkdir(join(file, ".."), { recursive: true });
        await writeFile(file, JSON.stringify(assistantEntry(`cron-answer-${index}`, usage(10 * (index + 1)))));
      }
      await mkdir(join(root, "Statistics"), { recursive: true });
      await writeFile(
        join(root, "Statistics", "memory-cleanup-usage.jsonl"),
        `${JSON.stringify(assistantEntry("cleanup-answer", usage(7)))}\n`,
      );
      const inputByOwner = (snapshot: Awaited<ReturnType<HubStatisticsService["snapshot"]>>) => {
        const totals: Record<string, number> = {};
        for (const sample of snapshot.usageSamples) totals[sample.owner ?? "none"] = (totals[sample.owner ?? "none"] ?? 0) + sample.inputTokens;
        return totals;
      };

      const before = await new HubStatisticsService(root, { cronAgentDirs: agentDirs, now: sampleDayNow }).snapshot();
      expect(inputByOwner(before)).toEqual({ task: 3, cron: 30, memoryCleanup: 7 });

      // Retention removes the Task folder and cron prunes its runs; the totals stay.
      await rm(join(root, "main-tasks"), { recursive: true });
      await rm(join(root, "pi-user"), { recursive: true });
      await rm(join(root, "pi-picky"), { recursive: true });
      const after = await new HubStatisticsService(root, { cronAgentDirs: agentDirs, now: sampleDayNow }).snapshot();
      expect(inputByOwner(after)).toEqual({ task: 3, cron: 30, memoryCleanup: 7 });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("records a Task's usage in history before its folder is purged", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-usage-preserve-task-"));
    try {
      const taskFile = join(root, "main-tasks", "task-1", "session.jsonl");
      await mkdir(join(root, "main-tasks", "task-1"), { recursive: true });
      await writeFile(taskFile, JSON.stringify(assistantEntry("task-answer", { usage: { input: 3, output: 0, cacheRead: 0, cacheWrite: 0 } })));
      await new HubStatisticsService(root, { now: sampleDayNow }).preserveTaskUsage([taskFile]);
      await rm(join(root, "main-tasks"), { recursive: true });

      const snapshot = await new HubStatisticsService(root, { now: sampleDayNow }).snapshot();

      expect(snapshot.usageSamples.filter((sample) => sample.owner === "task").map((sample) => sample.inputTokens)).toEqual([3]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reads a history file written before Task and cron usage were kept", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-usage-old-history-"));
    try {
      await mkdir(join(root, "Statistics"), { recursive: true });
      await writeFile(join(root, "Statistics", "history.json"), JSON.stringify({
        version: 1,
        records: {},
        usage: { old: [{ day: "2026-08-01", provider: "anthropic", model: "claude", inputTokens: 4, outputTokens: 0, cacheTokens: 0 }] },
      }));

      const snapshot = await new HubStatisticsService(root).snapshot();

      expect(snapshot.usageSamples).toMatchObject([{ owner: "pickle", inputTokens: 4 }]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("prices usage at the cost Pi recorded, falls back to the list price, and prices history kept before costs", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-usage-cost-"));
    try {
      const sessions = join(root, "sessions");
      const piFile = join(root, "pickle.jsonl");
      await mkdir(sessions, { recursive: true });
      await writeFile(join(sessions, "pickle-1.json"), JSON.stringify(session("pickle-1", 1, { piSessionFilePath: piFile })));
      await writeFile(piFile, [
        // Pi priced this reply; its cost wins over any list price.
        JSON.stringify(assistantEntry("priced", { usage: { input: 10, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0.5 } } })),
        // A subagent's usage recorded in the parent transcript, with its own cost.
        JSON.stringify({
          type: "usage", id: "child", timestamp: "2026-09-02T12:05:00.000Z", kind: "subagent",
          provider: "anthropic", model: "claude", usage: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0.25 } },
        }),
        // No recorded cost: priced at the model's list price.
        JSON.stringify(assistantEntry("unpriced", { usage: { input: 30, output: 0, cacheRead: 0, cacheWrite: 0 } })),
        // A model without a known price adds tokens and no cost.
        JSON.stringify(assistantEntry("unknown", { model: "custom", usage: { input: 5, output: 0, cacheRead: 0, cacheWrite: 0 } })),
        // Pi records a total of 0 for a model it has no price for; that is no price, not a free reply.
        JSON.stringify(assistantEntry("unknown-zero", { model: "custom", usage: { input: 5, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } } })),
      ].join("\n"));
      await mkdir(join(root, "Statistics", "pi-usage-cache", "v1"), { recursive: true });
      await writeFile(join(root, "Statistics", "history.json"), JSON.stringify({
        version: 1,
        records: {},
        usage: { gone: [{ day: "2026-08-01", provider: "anthropic", model: "claude", inputTokens: 40, outputTokens: 0, cacheTokens: 0 }] },
      }));
      const estimateCostUsd = vi.fn((usage: { model: string; inputTokens: number }) => (
        usage.model === "claude" ? usage.inputTokens / 100 : undefined
      ));
      const service = new HubStatisticsService(root, { estimateCostUsd, now: () => Date.parse("2026-09-02T13:00:00.000Z") });

      const snapshot = await service.snapshot();

      const cost = (day: string, model: string) => snapshot.usageSamples.find((sample) => sample.day === day && sample.model === model)?.costUsd;
      expect(cost("2026-09-02", "claude")).toBeCloseTo(0.5 + 0.25 + 0.3);
      expect(cost("2026-09-02", "custom")).toBeUndefined();
      expect(cost("2026-08-01", "claude")).toBeCloseTo(0.4);
      const recentClaude = snapshot.recentUsageSamples?.find((sample) => sample.model === "claude");
      expect(recentClaude?.costUsd).toBeCloseTo(1.05);
      // The Pickle's cost is kept in history, so it survives the transcript.
      const history = JSON.parse(await readFile(join(root, "Statistics", "history.json"), "utf8"));
      expect(history.usage["pickle-1"].find((sample: { model: string }) => sample.model === "claude").costUsd).toBeCloseTo(1.05);
      // Cached parses from before costs were read are dropped, so every transcript is read again.
      await expect(readdir(join(root, "Statistics", "pi-usage-cache"))).resolves.toEqual(["v2"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("sums the last 24 hours by UTC hour per owner and leaves older messages out", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-usage-recent-"));
    try {
      const now = Date.parse("2026-09-02T12:30:00.000Z");
      const hour = (iso: string, id: string, input: number) => assistantEntry(id, {
        timestamp: Date.parse(iso),
        usage: { input, output: 1, cacheRead: 2, cacheWrite: 3 },
      });
      const taskFile = join(root, "main-tasks", "task-1", "session.jsonl");
      const mainFile = join(root, "main.jsonl");
      await mkdir(join(root, "main-tasks", "task-1"), { recursive: true });
      await writeFile(taskFile, [
        hour("2026-09-02T10:05:00.000Z", "t1", 1),
        hour("2026-09-02T10:55:00.000Z", "t2", 2),
        // Just outside the window.
        hour("2026-09-01T12:00:00.000Z", "t-old", 100),
      ].map((entry) => JSON.stringify(entry)).join("\n"));
      await writeFile(mainFile, JSON.stringify(hour("2026-09-02T11:10:00.000Z", "m1", 5)));
      await writeFile(join(root, "picky.json"), JSON.stringify({ sessionFilePath: mainFile, messages: [] }));

      const snapshot = await new HubStatisticsService(root, { now: () => now }).snapshot();

      expect(snapshot.generatedAt).toBe("2026-09-02T12:30:00.000Z");
      expect(snapshot.recentUsageSamples).toEqual([
        {
          hourStart: "2026-09-02T10:00:00.000Z", provider: "anthropic", model: "claude", project: "Picky", owner: "task",
          inputTokens: 3, outputTokens: 2, cacheTokens: 10, cacheReadTokens: 4, cacheWriteTokens: 6,
        },
        {
          hourStart: "2026-09-02T11:00:00.000Z", provider: "anthropic", model: "claude", project: "Picky", owner: "main",
          inputTokens: 5, outputTokens: 1, cacheTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 3,
        },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("counts each stable Pi message ID once across shared paths, fork copies, and the main agent", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-usage-dedup-"));
    const sessions = join(root, "sessions");
    const shared = join(root, "shared.jsonl");
    const forkOne = join(root, "fork-one.jsonl");
    const forkTwo = join(root, "fork-two.jsonl");
    const main = join(root, "main.jsonl");
    await mkdir(sessions, { recursive: true });
    await writeFile(shared, JSON.stringify(assistantEntry("shared-answer")) + "\n");
    await writeFile(forkOne, [assistantEntry("fork-base"), assistantEntry("same-text-one")].map((entry) => JSON.stringify(entry)).join("\n"));
    await writeFile(forkTwo, [assistantEntry("fork-base"), assistantEntry("same-text-two")].map((entry) => JSON.stringify(entry)).join("\n"));
    await writeFile(main, [assistantEntry("fork-base"), assistantEntry("main-answer")].map((entry) => JSON.stringify(entry)).join("\n"));
    await Promise.all([
      writeFile(join(sessions, "shared-a.json"), JSON.stringify(session("shared-a", 1, { piSessionFilePath: shared, cwd: "/work/alpha" }))),
      writeFile(join(sessions, "shared-b.json"), JSON.stringify(session("shared-b", 1, { piSessionFilePath: shared, cwd: "/work/beta" }))),
      writeFile(join(sessions, "fork-one.json"), JSON.stringify(session("fork-one", 1, { piSessionFilePath: forkOne, cwd: "/work/alpha" }))),
      writeFile(join(sessions, "fork-two.json"), JSON.stringify(session("fork-two", 1, { piSessionFilePath: forkTwo, cwd: "/work/beta" }))),
      writeFile(join(root, "picky.json"), JSON.stringify({ sessionFilePath: main, messages: [] })),
    ]);

    const service = new HubStatisticsService(root);
    const snapshots = [await service.snapshot(), await service.snapshot(), await new HubStatisticsService(root).snapshot()];
    // Deduplication and ownership survive both memory and persisted cache hits.
    for (const snapshot of snapshots) {
      expect(snapshot.usageSamples.reduce((total, sample) => total + sample.inputTokens, 0)).toBe(50);
      expect(snapshot.usageSamples.reduce((total, sample) => total + sample.outputTokens, 0)).toBe(100);
      for (const [project, expected] of [["alpha", 20], ["beta", 20], ["Picky", 10]] as const) {
        expect(snapshot.usageSamples.filter((sample) => sample.project === project)
          .reduce((total, sample) => total + sample.inputTokens, 0)).toBe(expected);
      }
      // Per-Pickle totals reuse the same ownership, so no message counts twice.
      const pickleUsage = snapshot.usageSamples.filter((sample) => sample.project === "alpha" || sample.project === "beta")
        .reduce((total, sample) => total + sample.inputTokens + sample.outputTokens + sample.cacheTokens, 0);
      expect(snapshot.records.reduce((total, record) => total + record.totalTokens, 0)).toBe(pickleUsage);
    }
  });

  it("bounds the parsed Pi usage cache after scanning many stale sessions", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-usage-cache-"));
    const sessions = join(root, "sessions");
    await mkdir(sessions, { recursive: true });
    await Promise.all(Array.from({ length: 65 }, async (_, index) => {
      const id = `pickle-${index}`;
      const piFile = join(root, `${id}.jsonl`);
      await writeFile(piFile, JSON.stringify(assistantEntry(`answer-${index}`)));
      await writeFile(join(sessions, `${id}.json`), JSON.stringify(session(id, 1, { piSessionFilePath: piFile })));
    }));

    const service = new HubStatisticsService(root);
    await service.snapshot();

    const cache = Reflect.get(service, "piUsageCache") as Map<string, unknown>;
    expect(cache.size).toBeLessThanOrEqual(64);
  });

  it("reuses compact per-source records across the LRU limit and reparses only changed sources", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-usage-derived-cache-"));
    try {
      const sessions = join(root, "sessions");
      await mkdir(sessions, { recursive: true });
      const piFiles = await Promise.all(Array.from({ length: 65 }, async (_, index) => {
        const id = `pickle-${index}`;
        const piFile = join(root, `${id}.jsonl`);
        await writeFile(piFile, JSON.stringify(assistantEntry(`answer-${index}`, index === 0 ? { content: "SENSITIVE_TRANSCRIPT_PROMPT" } : {})));
        await writeFile(join(sessions, `${id}.json`), JSON.stringify(session(id, 1, { piSessionFilePath: piFile })));
        return piFile;
      }));

      let parseCount = 0;
      const parsedPaths: string[] = [];
      const parser = async (filePath: string) => {
        parseCount += 1;
        parsedPaths.push(filePath);
        return await parsePiUsageJsonl(filePath);
      };
      const serviceReadFile = vi.fn((path: string, encoding: "utf8") => readFile(path, encoding));
      const service = new HubStatisticsService(root, { parsePiUsageJsonl: parser, fileSystem: { readFile: serviceReadFile, unlink } });

      await service.snapshot();
      expect(parseCount).toBe(65);

      const derivedDirectory = join(root, "Statistics", "pi-usage-cache", "v2");
      const derivedRecords = (await readdir(derivedDirectory)).filter((file) => file.endsWith(".json"));
      expect(derivedRecords).toHaveLength(65);
      await Promise.all(derivedRecords.map(async (file) => {
        const record = JSON.parse(await readFile(join(derivedDirectory, file), "utf8")) as Record<string, unknown>;
        expect(record).toMatchObject({ version: 1 });
        expect(record).not.toHaveProperty("content");
        expect(JSON.stringify(record)).not.toContain("SENSITIVE_TRANSCRIPT_PROMPT");
      }));

      parseCount = 0;
      serviceReadFile.mockClear();
      await service.snapshot();
      expect(parseCount).toBe(0);
      const derivedReads = serviceReadFile.mock.calls.filter(([path]) => (
        String(path).startsWith(derivedDirectory + sep)
      ));
      // Hydration may read all 65 records, but pruning must not read them again.
      expect(derivedReads).toHaveLength(65);
      const residentCache = Reflect.get(service, "piUsageCache") as Map<string, unknown>;
      expect(residentCache.size).toBeLessThanOrEqual(64);
      const residentEntryCaches = Object.values(service).filter((value) => (
        value instanceof Map && [...value.values()].some((entry) => (
          typeof entry === "object" && entry !== null && Array.isArray(Reflect.get(entry, "entries"))
        ))
      ));
      expect(residentEntryCaches).toHaveLength(1);
      expect(residentEntryCaches[0]).toBe(residentCache);
      expect((Reflect.get(service, "piUsageReads") as Map<string, unknown>).size).toBe(0);
      expect(Reflect.get(service, "piUsageDerivedCache")).toBeUndefined();

      const restarted = new HubStatisticsService(root, { parsePiUsageJsonl: parser });
      parseCount = 0;
      await restarted.snapshot();
      expect(parseCount).toBe(0);

      const changed = piFiles[17]!;
      await writeFile(changed, [assistantEntry("answer-17"), assistantEntry("answer-17-new")].map((entry) => JSON.stringify(entry)).join("\n"));

      parseCount = 0;
      parsedPaths.length = 0;
      const changedSnapshot = await restarted.snapshot();
      expect(parsedPaths).toEqual([changed]);
      expect(parseCount).toBe(1);
      expect(changedSnapshot.usageSamples.reduce((total, sample) => total + sample.inputTokens, 0)).toBe(660);

      await rm(piFiles[18]!);
      const newID = "pickle-new";
      const newFile = join(root, `${newID}.jsonl`);
      await writeFile(newFile, JSON.stringify(assistantEntry("answer-new")));
      await writeFile(join(sessions, `${newID}.json`), JSON.stringify(session(newID, 1, { piSessionFilePath: newFile })));

      parseCount = 0;
      parsedPaths.length = 0;
      const deletedAndNewSnapshot = await restarted.snapshot();
      expect(parsedPaths).toEqual([newFile]);
      expect(parseCount).toBe(1);
      // pickle-18's transcript is gone, but its recorded usage stays in the statistics history.
      expect(deletedAndNewSnapshot.usageSamples.reduce((total, sample) => total + sample.inputTokens, 0)).toBe(670);
      const changedRecords = await Promise.all((await readdir(derivedDirectory))
        .filter((file) => file.endsWith(".json"))
        .map(async (file) => JSON.parse(await readFile(join(derivedDirectory, file), "utf8")) as { sourcePath: string }));
      expect(changedRecords).toHaveLength(65);
      expect(changedRecords.map((record) => record.sourcePath)).not.toContain(piFiles[18]!);

      parseCount = 0;
      await restarted.snapshot();
      expect(parseCount).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
    // About 200 small files, each written and renamed: seconds on Windows, where every new file is scanned.
  }, 30_000);

  it("does not prune a missing source while an overlapping snapshot still owns it", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-usage-overlap-prune-"));
    let unblockParser: (() => void) | undefined;
    try {
      const sessions = join(root, "sessions");
      const piFile = join(root, "pickle.jsonl");
      await mkdir(sessions, { recursive: true });
      await writeFile(piFile, JSON.stringify(assistantEntry("answer")));
      const sessionPath = join(sessions, "pickle.json");
      await writeFile(sessionPath, JSON.stringify(session("pickle", 1, { piSessionFilePath: piFile })));

      let blockParser = false;
      let signalParserStarted!: () => void;
      const parserStarted = new Promise<void>((resolve) => {
        signalParserStarted = resolve;
      });
      const service = new HubStatisticsService(root, {
        parsePiUsageJsonl: async (filePath) => {
          const entries = await parsePiUsageJsonl(filePath);
          if (blockParser) {
            signalParserStarted();
            await new Promise<void>((resolve) => {
              unblockParser = resolve;
            });
          }
          return entries;
        },
      });
      await service.snapshot();
      const derivedDirectory = join(root, "Statistics", "pi-usage-cache", "v2");

      blockParser = true;
      await writeFile(piFile, [assistantEntry("answer"), assistantEntry("answer-new")].map((entry) => JSON.stringify(entry)).join("\n"));
      const activeSnapshot = service.snapshot();
      await parserStarted;
      await Promise.all([rm(piFile), rm(sessionPath)]);

      await service.snapshot();
      expect((await readdir(derivedDirectory)).filter((file) => file.endsWith(".json"))).toHaveLength(1);

      unblockParser?.();
      await activeSnapshot;
      await service.snapshot();
      expect((await readdir(derivedDirectory)).filter((file) => file.endsWith(".json"))).toHaveLength(0);
    } finally {
      unblockParser?.();
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(["ENOENT", "EACCES"])("does not fail snapshots when orphan-cache deletion returns %s", async (code) => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-usage-prune-error-"));
    const serviceUnlink = vi.fn((path: string) => unlink(path));
    try {
      const sessions = join(root, "sessions");
      const piFile = join(root, "pickle.jsonl");
      await mkdir(sessions, { recursive: true });
      await writeFile(piFile, JSON.stringify(assistantEntry("answer")));
      const sessionPath = join(sessions, "pickle.json");
      await writeFile(sessionPath, JSON.stringify(session("pickle", 1, { piSessionFilePath: piFile })));
      const service = new HubStatisticsService(root, { fileSystem: { readFile, unlink: serviceUnlink } });
      await service.snapshot();
      await Promise.all([rm(piFile), rm(sessionPath)]);

      serviceUnlink.mockClear();
      serviceUnlink.mockImplementationOnce(async (path) => {
        // Model another prune winning the unlink, or an OS access failure.
        if (code === "ENOENT") await unlink(path);
        throw Object.assign(new Error("Derived-cache deletion failed"), { code });
      });

      // The removed Pickle survives in the statistics history; the snapshot must still resolve.
      await expect(service.snapshot()).resolves.toMatchObject({ records: [expect.objectContaining({ id: "pickle" })] });
      expect(serviceUnlink).toHaveBeenCalledTimes(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rebuilds a corrupt per-source record without failing statistics", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-usage-corrupt-derived-"));
    try {
      const sessions = join(root, "sessions");
      const piFile = join(root, "pickle.jsonl");
      await mkdir(sessions, { recursive: true });
      await writeFile(piFile, JSON.stringify(assistantEntry("answer")));
      await writeFile(join(sessions, "pickle.json"), JSON.stringify(session("pickle", 1, { piSessionFilePath: piFile })));

      let parseCount = 0;
      const parser = async (filePath: string) => {
        parseCount += 1;
        return await parsePiUsageJsonl(filePath);
      };
      await new HubStatisticsService(root, { parsePiUsageJsonl: parser }).snapshot();
      const derivedDirectory = join(root, "Statistics", "pi-usage-cache", "v2");
      const [derivedFile] = await readdir(derivedDirectory);
      await writeFile(join(derivedDirectory, derivedFile!), "not JSON");

      parseCount = 0;
      const recovered = await new HubStatisticsService(root, { parsePiUsageJsonl: parser }).snapshot();
      expect(parseCount).toBe(1);
      expect(recovered.usageSamples[0]).toMatchObject({ inputTokens: 10, outputTokens: 20 });

      const recordWithBody = {
        ...JSON.parse(await readFile(join(derivedDirectory, derivedFile!), "utf8")),
        content: "SENSITIVE_TRANSCRIPT_PROMPT",
      };
      await writeFile(join(derivedDirectory, derivedFile!), JSON.stringify(recordWithBody));
      parseCount = 0;
      await new HubStatisticsService(root, { parsePiUsageJsonl: parser }).snapshot();
      expect(parseCount).toBe(1);
      expect(await readFile(join(derivedDirectory, derivedFile!), "utf8")).not.toContain("SENSITIVE_TRANSCRIPT_PROMPT");

      parseCount = 0;
      await new HubStatisticsService(root, { parsePiUsageJsonl: parser }).snapshot();
      expect(parseCount).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("removes temporary records when an atomic cache replacement fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-usage-derived-rename-failure-"));
    try {
      const sessions = join(root, "sessions");
      const piFile = join(root, "pickle.jsonl");
      await mkdir(sessions, { recursive: true });
      await writeFile(piFile, JSON.stringify(assistantEntry("answer")));
      await writeFile(join(sessions, "pickle.json"), JSON.stringify(session("pickle", 1, { piSessionFilePath: piFile })));
      const cacheDirectory = join(root, "Statistics", "pi-usage-cache", "v2");
      const cacheFileName = createHash("sha256").update(piFile).digest("hex") + ".json";
      // Writing a sibling temp file succeeds; replacing this directory does not.
      await mkdir(join(cacheDirectory, cacheFileName), { recursive: true });

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const snapshot = await new HubStatisticsService(root).snapshot();
        expect(snapshot.usageSamples[0]).toMatchObject({ inputTokens: 10, outputTokens: 20 });
      }

      expect(await readdir(cacheDirectory)).toEqual([cacheFileName]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("returns usage when a per-source cache write fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-usage-derived-write-failure-"));
    try {
      const sessions = join(root, "sessions");
      const piFile = join(root, "pickle.jsonl");
      await mkdir(sessions, { recursive: true });
      await writeFile(piFile, JSON.stringify(assistantEntry("answer")));
      await writeFile(join(sessions, "pickle.json"), JSON.stringify(session("pickle", 1, { piSessionFilePath: piFile })));
      await mkdir(join(root, "Statistics"), { recursive: true });
      await writeFile(join(root, "Statistics", "pi-usage-cache"), "blocks the derived cache directory");

      let parseCount = 0;
      const parser = async (filePath: string) => {
        parseCount += 1;
        return await parsePiUsageJsonl(filePath);
      };
      const snapshot = await new HubStatisticsService(root, { parsePiUsageJsonl: parser }).snapshot();
      expect(snapshot.usageSamples[0]).toMatchObject({ inputTokens: 10, outputTokens: 20 });
      expect(parseCount).toBe(1);

      parseCount = 0;
      await new HubStatisticsService(root, { parsePiUsageJsonl: parser }).snapshot();
      expect(parseCount).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps a deleted Pickle's record and usage so statistics never roll back", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-statistics-history-"));
    try {
      const sessions = join(root, "sessions");
      await mkdir(sessions, { recursive: true });
      const keptFile = join(root, "kept.jsonl");
      const purgedFile = join(root, "purged.jsonl");
      await writeFile(keptFile, JSON.stringify(assistantEntry("kept-answer")) + "\n");
      await writeFile(purgedFile, JSON.stringify(assistantEntry("purged-answer")) + "\n");
      await writeFile(join(sessions, "kept.json"), JSON.stringify(session("kept", 1, { piSessionFilePath: keptFile })));
      await writeFile(join(sessions, "purged.json"), JSON.stringify(session("purged", 1, {
        title: "Long refactor",
        piSessionFilePath: purgedFile,
        changedFiles: [{ path: "a.ts", status: "modified" }],
      })));
      const before = await new HubStatisticsService(root).snapshot();

      // Simulate the archived-Pickle purge: the session and its transcript disappear.
      await unlink(join(sessions, "purged.json"));
      await unlink(purgedFile);
      const after = await new HubStatisticsService(root).snapshot();

      expect(after.records.map((record) => record.id).sort()).toEqual(["kept", "purged"]);
      expect(after.records.find((record) => record.id === "purged")).toMatchObject({
        title: "Long refactor",
        changedFileCount: 1,
        totalTokens: 39,
      });
      const tokens = (snapshot: typeof before) => snapshot.usageSamples
        .reduce((total, sample) => total + sample.inputTokens + sample.outputTokens + sample.cacheTokens, 0);
      expect(tokens(after)).toBe(tokens(before));
      // A Pickle that is gone cannot be classified, so it never counts as pending.
      expect(after.pendingClassificationCount).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("backfills changed-file totals from legacy tool history and retains them after deletion", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-changed-files-"));
    try {
      const metadataPath = join(root, "sessions", "legacy.json");
      await mkdir(join(root, "sessions"), { recursive: true });
      await writeFile(metadataPath, JSON.stringify(session("legacy", 1)));
      const service = new HubStatisticsService(root);
      expect((await service.snapshot()).records[0]?.changedFileCount).toBe(0);

      // Older Pickles have file mutation history but no explicit "Changed file:" report.
      await writeFile(metadataPath, JSON.stringify(session("legacy", 2, {
        changedFiles: [],
        tools: [
          { toolCallId: "write-1", name: "write", status: "succeeded", argsPreview: '{"path":"a.ts","content":"long...' },
          { toolCallId: "edit-1", name: "edit", status: "succeeded", argsPreview: '{"path":"/work/picky/a.ts","edits":[...' },
          { toolCallId: "edit-2", name: "edit", status: "succeeded", argsPreview: '{"path":"b.ts"}' },
          { toolCallId: "edit-3", name: "edit", status: "failed", argsPreview: '{"path":"c.ts"}' },
        ],
      })));
      const snapshot = await new HubStatisticsService(root).snapshot();
      expect(snapshot.records[0]).toMatchObject({ id: "legacy", changedFileCount: 2 });
      const history = JSON.parse(await readFile(join(root, "Statistics", "history.json"), "utf8"));
      expect(history.records.legacy.changedFileCount).toBe(2);

      await unlink(metadataPath);
      expect((await new HubStatisticsService(root).snapshot()).records[0]?.changedFileCount).toBe(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("clears classifications of retired Pickles on reset while keeping their records", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-statistics-history-reset-"));
    try {
      await mkdir(join(root, "sessions"), { recursive: true });
      await mkdir(join(root, "Statistics"), { recursive: true });
      await writeFile(join(root, "sessions", "gone.json"), JSON.stringify(session("gone", 1)));
      await writeFile(join(root, "Statistics", "classifications.json"), JSON.stringify({
        version: 1,
        entries: { gone: { category: "research", fingerprint: "f", classifiedAt: "2026-09-03T00:00:00.000Z", attempts: 1 } },
      }));
      const service = new HubStatisticsService(root);
      expect((await service.snapshot()).records[0]?.category).toBe("research");
      await unlink(join(root, "sessions", "gone.json"));

      const reset = await service.reset();

      expect(reset.records).toEqual([expect.objectContaining({ id: "gone", category: "unclassified" })]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // parity: P11-307
  it("resets persisted classifications and returns an unclassified replacement snapshot", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-statistics-"));
    await mkdir(join(root, "sessions"), { recursive: true });
    await mkdir(join(root, "Statistics"), { recursive: true });
    await writeFile(join(root, "sessions", "pickle-1.json"), JSON.stringify(session("pickle-1", 0)));
    await writeFile(join(root, "Statistics", "classifications.json"), JSON.stringify({
      version: 1,
      entries: { "pickle-1": { category: "fix", fingerprint: "one", classifiedAt: "2026-09-03T00:00:00.000Z", attempts: 1 } },
    }));
    const service = new HubStatisticsService(root);

    expect((await service.snapshot()).records[0]?.category).toBe("fix");
    const reset = await service.reset();

    expect(reset.records[0]?.category).toBe("unclassified");
    await expect(readFile(join(root, "Statistics", "classifications.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("defaults classification consent to false for missing and malformed persisted state", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-classification-consent-"));
    const service = new HubStatisticsService(root);

    expect((await service.snapshot()).classificationEnabled).toBe(false);
    await mkdir(join(root, "Statistics"), { recursive: true });
    await writeFile(join(root, "Statistics", "classification-settings.json"), "not JSON");

    expect((await service.snapshot()).classificationEnabled).toBe(false);
  });

  // parity: P11-304
  it("persists explicit classification consent across service instances and reset", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-classification-consent-"));
    await mkdir(join(root, "sessions"), { recursive: true });
    await writeFile(join(root, "sessions", "pickle-1.json"), JSON.stringify(session("pickle-1", 0)));
    const service = new HubStatisticsService(root);

    expect((await service.configureClassification(true)).classificationEnabled).toBe(true);
    expect((await new HubStatisticsService(root).snapshot()).classificationEnabled).toBe(true);
    expect((await service.reset()).classificationEnabled).toBe(true);
  });

  it("does not report a consent change when persistence fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-classification-consent-"));
    await mkdir(join(root, "Statistics", "classification-settings.json"), { recursive: true });
    const service = new HubStatisticsService(root);

    await expect(service.configureClassification(true)).rejects.toBeDefined();
    expect((await service.snapshot()).classificationEnabled).toBe(false);
  });

  it("ignores malformed JSONL lines without losing valid assistant usage", async () => {
    const root = await mkdtemp(join(tmpdir(), "picky-hub-jsonl-"));
    const file = join(root, "session.jsonl");
    await writeFile(file, "bad\n" + JSON.stringify(assistantEntry("valid-answer", { usage: { input: 1, output: 2 } })));

    expect(await parsePiUsageJsonl(file)).toEqual([{
      messageId: "valid-answer",
      timestamp: "2026-09-02T12:00:00.000Z",
      provider: "anthropic",
      model: "claude",
      inputTokens: 1,
      outputTokens: 2,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    }]);
  });
});
