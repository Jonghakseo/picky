import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { registerMemoryCommands } from "./memory-cli.js";
import { runFakeCli, type FakeHandler, type FakeOptions } from "./__tests__/fake-cli-deps.js";

const memory = (memoryId: string, fields: Record<string, unknown> = {}) => ({ memoryId, scope: "user", projectId: null, topic: "general", title: memoryId, content: "body", tier: "profile", ...fields });

const release = memory("m-release", { topic: "release", title: "Release steps", content: "Tag, then upload", tier: "log" });
const mention = memory("m-mention", { title: "Weekly routine", content: "Check the release notes" });
const picky = memory("m-picky", { scope: "project", projectId: "github-com-me-picky", topic: "release", title: "Release branch", content: "main", tier: "log" });
const note = memory("m-note", { scope: "project", projectId: "github-com-me-blog", title: "Draft", content: "unrelated", tier: "note" });

const listing = (readErrors: string[] = []): FakeHandler => () => ({
  type: "memoryList",
  ok: true,
  errorMessage: null,
  snapshot: { baseDir: "/memory", entries: [note, release, picky, mention], projects: [{ projectId: "github-com-me-picky", displayName: "me-picky" }], readErrors },
});
const completed = (operation: string, result: Record<string, unknown> = {}): FakeHandler => () => ({ type: "memoryOperationCompleted", operation, ok: true, errorCode: null, errorMessage: null, ...result });
const refused = (operation: string, errorCode: string): FakeHandler => completed(operation, { ok: false, errorCode, errorMessage: `refused: ${errorCode}` });

const run = (argv: string[], handlers: Record<string, FakeHandler> = {}, options: FakeOptions = {}) => runFakeCli(registerMemoryCommands, argv, { listMemories: listing(), ...handlers }, options);
const idsOf = (out: string): string[] => (JSON.parse(out) as { memories: Array<{ memoryId: string }> }).memories.map((entry) => entry.memoryId);

describe("picky memory-list, memory-search, and memory-show", () => {
  it("lists what every filter passed lets through", async () => {
    const cases: Array<[string[], string[]]> = [
      [[], ["m-note", "m-release", "m-picky", "m-mention"]],
      [["--scope", "project"], ["m-note", "m-picky"]],
      [["--project", "github-com-me-picky"], ["m-picky"]],
      [["--tier", "log"], ["m-release", "m-picky"]],
      [["--topic", "release", "--scope", "user"], ["m-release"]],
    ];
    for (const [filters, expected] of cases) {
      expect(idsOf((await run(["memory-list", ...filters, "--json"])).out), filters.join(" ")).toEqual(expected);
    }
    const contradictory = await run(["memory-list", "--scope", "user", "--project", "github-com-me-picky"]);
    expect(contradictory.failure?.code).toBe(64);
    expect(contradictory.frames).toEqual([]);
  });

  it("ranks a search as memory_recall does: importance first, then the better match, within the filters", async () => {
    // The profile memory only mentions the word; the log ones have it in the title and the topic. "steps" decides between those two.
    expect(idsOf((await run(["memory-search", "release steps", "--json"])).out)).toEqual(["m-mention", "m-release", "m-picky"]);
    expect(idsOf((await run(["memory-search", "release steps", "--scope", "project", "--json"])).out)).toEqual(["m-picky"]);
    expect((await run(["memory-search", " "])).failure?.code).toBe(64);
  });

  it("names the memory files it could not read, in text, in JSON, and when an id is not found", async () => {
    const handlers = { listMemories: listing(["user/broken.md"]) };
    expect((await run(["memory-list"], handlers)).out).toContain("# could not read: user/broken.md");
    expect((await run(["memory-search", "release"], handlers)).out).toContain("# could not read: user/broken.md");
    expect(JSON.parse((await run(["memory-list", "--json"], handlers)).out)).toMatchObject({ schemaVersion: 1, readErrors: ["user/broken.md"] });
    expect((await run(["memory-show", "gone"], handlers)).failure?.message).toContain("user/broken.md");
  });

  it("shows one memory in full, and fails with notFound for an id nobody has", async () => {
    const shown = await run(["memory-show", "m-picky"]);
    expect(shown.out).toContain("[project:github-com-me-picky/log] release/Release branch");
    expect(shown.out).toContain("\nmain\n");
    expect(JSON.parse((await run(["memory-show", "m-picky", "--json"])).out)).toEqual({ schemaVersion: 1, memory: picky });
    const missing = await run(["memory-show", "gone", "--json"]);
    expect(missing.failure?.code).toBe(1);
    expect(JSON.parse(missing.out)).toMatchObject({ schemaVersion: 1, memoryId: "gone", errorCode: "notFound" });
  });
});

describe("picky memory-edit", () => {
  const saved = { ...picky, memoryId: "m-new", title: "Release train" };

  it("saves only what was passed over the memory as it is, and reports the old and the new id", async () => {
    const handlers = { saveMemory: completed("save", { memory: saved }) };
    const edited = await run(["memory-edit", "m-picky", "--title", "Release train", "--yes", "--json"], handlers);
    expect(edited.frames.at(-1)).toEqual({
      type: "saveMemory",
      memoryId: "m-picky",
      memoryDraft: { scope: "project", projectId: "github-com-me-picky", topic: "release", title: "Release train", content: "main", tier: "log" },
    });
    expect(JSON.parse(edited.out)).toMatchObject({ schemaVersion: 1, previousMemoryId: "m-picky", memoryId: "m-new", edited: true, ok: true, memory: saved });
    const text = (await run(["memory-edit", "m-picky", "--title", "Release train", "--yes"], handlers)).out;
    expect(text).toContain("previous id: m-picky\nid: m-new\n");
  });

  it("without --yes sends no change and shows what the store would save", async () => {
    const dry = await run(["memory-edit", "m-picky", "--topic", "Release Notes", "--tier", "log", "--json"]);
    expect(dry.frames).toEqual([{ type: "listMemories" }]);
    expect(JSON.parse(dry.out)).toEqual({ schemaVersion: 1, memoryId: "m-picky", edited: false, needsConfirmation: true, changes: { topic: { from: "release", to: "release-notes" } }, memory: picky });
    expect((await run(["memory-edit", "m-picky", "--content", "develop"])).out).toContain("content, now:\nmain\ncontent, after:\ndevelop\nRun again with --yes");
    expect(JSON.parse((await run(["memory-edit", "m-picky", "--tier", "log", "--json"])).out)).toMatchObject({ needsConfirmation: false, changes: {} });

    // The store leaves a memory in its file when the topic is not passed or names that file, so no topic change is shown.
    for (const [topic, options] of [["my_topic", []], ["Tooling", []], ["Tooling", ["--topic", "tooling"]]] as const) {
      const handlers = { listMemories: () => ({ type: "memoryList", ok: true, errorMessage: null, snapshot: { baseDir: "/memory", entries: [memory("m-file", { topic })], projects: [], readErrors: [] } }) };
      const same = await run(["memory-edit", "m-file", "--tier", "note", ...options, "--json"], handlers);
      expect((JSON.parse(same.out) as { changes: unknown }).changes, `${topic} ${options.join(" ")}`).toEqual({ tier: { from: "profile", to: "note" } });
    }

    const invalid = await run(["memory-edit", "m-picky", "--title", "", "--json"]);
    expect(invalid.failure?.code).toBe(1);
    expect(JSON.parse(invalid.out)).toMatchObject({ edited: false, errorCode: "invalid" });
  });

  it("reads the content from a file or standard input, and refuses an unusable command line before asking Picky", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "picky-memory-cli-"));
    try {
      const file = path.join(folder, "content.md");
      await writeFile(file, "from a file");
      const handlers = { saveMemory: completed("save", { memory: saved }) };
      const contentSent = async (source: string, options?: FakeOptions) => ((await run(["memory-edit", "m-picky", "--content-file", source, "--yes"], handlers, options)).frames.at(-1)?.memoryDraft as { content: string }).content;
      expect(await contentSent(file)).toBe("from a file");
      expect(await contentSent("-", { stdin: "from standard input" })).toBe("from standard input");
      for (const options of [[], ["--content", "a", "--content-file", file], ["--content-file", path.join(folder, "missing.md")]]) {
        const rejected = await run(["memory-edit", "m-picky", ...options, "--yes"], handlers);
        expect(rejected.failure?.code, options.join(" ")).toBe(64);
        expect(rejected.frames).toEqual([]);
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("passes on the code the daemon refuses with and fails", async () => {
    for (const code of ["notFound", "duplicateTitle", "invalid", "busy"]) {
      const result = await run(["memory-edit", "m-picky", "--title", "Other", "--yes", "--json"], { saveMemory: refused("save", code) });
      expect(result.error).toMatchObject({ code, message: `refused: ${code}` });
      expect(JSON.parse(result.out)).toMatchObject({ schemaVersion: 1, memoryId: "m-picky", edited: false, ok: false, errorCode: code });
    }
  });
});

describe("picky memory-remove", () => {
  it("deletes only with --yes, and otherwise shows the memory it would delete", async () => {
    const dry = await run(["memory-remove", "m-picky", "--json"]);
    expect(dry.frames).toEqual([{ type: "listMemories" }]);
    expect(JSON.parse(dry.out)).toEqual({ schemaVersion: 1, memoryId: "m-picky", removed: false, needsConfirmation: true, memory: picky });
    expect((await run(["memory-remove", "gone"])).failure?.code).toBe(1);

    const removed = await run(["memory-remove", "m-picky", "--yes", "--json"], { deleteMemory: completed("delete") });
    expect(removed.frames).toEqual([{ type: "deleteMemory", memoryId: "m-picky" }]);
    expect(JSON.parse(removed.out)).toMatchObject({ schemaVersion: 1, memoryId: "m-picky", removed: true, ok: true });
  });

  it("passes on the code the daemon refuses with and fails", async () => {
    const result = await run(["memory-remove", "m-picky", "--yes", "--json"], { deleteMemory: refused("delete", "busy") });
    expect(result.error).toMatchObject({ code: "busy" });
    expect(JSON.parse(result.out)).toMatchObject({ removed: false, errorCode: "busy" });
  });
});
