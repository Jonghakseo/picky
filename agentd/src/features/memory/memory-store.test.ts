import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UNUSED_IDLE_DAYS, UNUSED_MIN_INDEXED_SESSIONS } from "./cleanup-policy.js";
import { MemoryFileStore, defaultMemoryBaseDir, type MemoryStoreError } from "./memory-store.js";

// Files written by the real Memory Layer 0.6.0 `storage.ts` for three saves:
// user/general "규칙 하나" (profile, two lines), user/general "기록 둘" (log),
// project github-com-x-y/tooling "프로젝트 메모" (note). The IDs are what its
// `memory_recall` reports for those entries.
const EXTENSION_FILES: Record<string, string> = {
  "projects/github-com-x-y/MEMORY.md": "# Memory Index\n\n## tooling.md\n- 프로젝트 메모\n",
  "projects/github-com-x-y/tooling.md": "# Tooling\n\n<!-- @entry: 7ZSE66Gc7KCd7Yq4IOuplOuqqA== -->\n본문 3\n",
  "projects/github-com-x-y/tooling.memory-layer-tiers.json": "{\"version\":1,\"entries\":{\"4ee2fb95e425b83025ef0d2dcf7d31c9b5538c09399535ac21d86d428712e028\":[\"note\"]}}\n",
  "user/MEMORY.md": "# Memory Index\n\n## general.md\n- 규칙 하나\n- 기록 둘\n",
  "user/general.md": "# General\n\n<!-- @entry: 6rec7LmZIO2VmOuCmA== -->\n본문 1\n둘째 줄\n\n<!-- @entry: 6riw66GdIOuRmA== -->\n본문 2\n",
  "user/general.memory-layer-tiers.json": "{\"version\":1,\"entries\":{\"95618bee0012a7d223d259062a5efd14fa25e9aef2f08639f4d554ce846b1941\":[\"profile\"],\"c4e3d29ae8e8360498bf40191bb2c19d7d68a6355efe7652bcaa677978c39d46\":[\"log\"]}}\n",
};
const EXTENSION_IDS = { rule: "31c9b66736fa", log: "37762e946d83", project: "ab7b1e8e33cd" };
// The save-time sidecars 0.7.0 adds next to them, for saves made at `SAVED_AT`.
const SAVED_AT = Date.parse("2026-11-01T00:00:00.000Z");
const EXTENSION_TIME_FILES: Record<string, string> = {
  "projects/github-com-x-y/tooling.memory-layer-times.json": `{"version":1,"entries":{"4ee2fb95e425b83025ef0d2dcf7d31c9b5538c09399535ac21d86d428712e028":{"savedAt":${SAVED_AT}}}}\n`,
  "user/general.memory-layer-times.json": `{"version":1,"entries":{"95618bee0012a7d223d259062a5efd14fa25e9aef2f08639f4d554ce846b1941":{"savedAt":${SAVED_AT}},"c4e3d29ae8e8360498bf40191bb2c19d7d68a6355efe7652bcaa677978c39d46":{"savedAt":${SAVED_AT}}}}\n`,
};
const DAY_MS = 86_400_000;

let root: string;
let store: MemoryFileStore;
let clock: number;

async function writeFiles(files: Record<string, string>): Promise<void> {
  for (const [relative, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await fs.writeFile(path.join(root, relative), content, "utf8");
  }
}

async function readFiles(): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  async function walk(dir: string) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else files[path.relative(root, full)] = await fs.readFile(full, "utf8");
    }
  }
  await walk(root);
  return files;
}

async function expectStoreError(promise: Promise<unknown>, code: MemoryStoreError["code"]): Promise<void> {
  await expect(promise).rejects.toMatchObject({ name: "MemoryStoreError", code });
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "picky-memory-store-"));
  clock = SAVED_AT;
  store = new MemoryFileStore({ baseDir: () => root, now: () => clock });
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("MemoryFileStore", () => {
  it("lists what the extension wrote under the IDs memory_recall reports", async () => {
    await writeFiles(EXTENSION_FILES);
    const snapshot = await store.list();
    expect(snapshot.entries.map(({ memoryId, scope, projectId, topic, title, content, tier }) => ({ memoryId, scope, projectId, topic, title, content, tier }))).toEqual([
      { memoryId: EXTENSION_IDS.rule, scope: "user", projectId: null, topic: "general", title: "규칙 하나", content: "본문 1\n둘째 줄", tier: "profile" },
      { memoryId: EXTENSION_IDS.log, scope: "user", projectId: null, topic: "general", title: "기록 둘", content: "본문 2", tier: "log" },
      { memoryId: EXTENSION_IDS.project, scope: "project", projectId: "github-com-x-y", topic: "tooling", title: "프로젝트 메모", content: "본문 3", tier: "note" },
    ]);
    expect(snapshot.projects).toEqual([{ projectId: "github-com-x-y", displayName: "x-y" }]);
    expect(snapshot.readErrors).toEqual([]);
  });

  it("writes the same bytes the extension writes for the same saves", async () => {
    await store.save({ scope: "user", topic: "general", title: "규칙 하나", content: "본문 1\n둘째 줄", tier: "profile" });
    await store.save({ scope: "user", topic: "general", title: "기록 둘", content: "본문 2", tier: "log" });
    await store.save({ scope: "project", projectId: "github-com-x-y", topic: "tooling", title: "프로젝트 메모", content: "본문 3", tier: "note" });
    expect(await readFiles()).toEqual({ ...EXTENSION_FILES, ...EXTENSION_TIME_FILES });
  });

  it("reads the legacy heading format and 0.4.0 v2 markers", async () => {
    const v2Title = Buffer.from(JSON.stringify({ title: "v2 항목", tier: "note" })).toString("base64");
    await writeFiles({
      "user/legacy.md": "\n# Legacy\n\n## 오래된 규칙\n본문\n",
      "user/v2.md": `# V2\n\n<!-- memory-layer-entry:v2: ${v2Title} -->\n새 본문\n`,
    });
    const entries = (await store.list()).entries.map(({ topic, title, content, tier }) => ({ topic, title, content, tier }));
    expect(entries).toEqual([
      { topic: "legacy", title: "오래된 규칙", content: "본문", tier: "profile" },
      { topic: "v2", title: "v2 항목", content: "새 본문", tier: "note" },
    ]);
  });

  it("edits an entry in place, keeping its position and the new tier", async () => {
    await writeFiles(EXTENSION_FILES);
    const saved = await store.save({ scope: "user", topic: "general", title: "규칙 하나 (수정)", content: "고친 본문", tier: "note" }, EXTENSION_IDS.rule);
    const users = (await store.list()).entries.filter((entry) => entry.scope === "user");
    expect(users.map(({ memoryId, title, tier }) => ({ memoryId, title, tier }))).toEqual([
      { memoryId: saved.memoryId, title: "규칙 하나 (수정)", tier: "note" },
      { memoryId: EXTENSION_IDS.log, title: "기록 둘", tier: "log" },
    ]);
    expect((await readFiles())["user/MEMORY.md"]).toBe("# Memory Index\n\n## general.md\n- 규칙 하나 (수정)\n- 기록 둘\n");
  });

  it("moves an entry to another scope and drops a topic file it emptied", async () => {
    await writeFiles(EXTENSION_FILES);
    await store.delete(EXTENSION_IDS.rule);
    await store.save({ scope: "project", projectId: "github-com-x-y", topic: "tooling", title: "기록 둘", content: "본문 2", tier: "log" }, EXTENSION_IDS.log);
    const entries = (await store.list()).entries;
    expect(entries.map(({ scope, topic, title }) => [scope, topic, title])).toEqual([
      ["project", "tooling", "프로젝트 메모"],
      ["project", "tooling", "기록 둘"],
    ]);
    const files = await readFiles();
    expect(files["user/general.md"]).toBeUndefined();
    expect(files["user/general.memory-layer-tiers.json"]).toBeUndefined();
    expect(files["user/general.memory-layer-times.json"]).toBeUndefined();
    expect(files["user/MEMORY.md"]).toBe("# Memory Index\n");
  });

  it("edits an entry in a topic file whose name has capitals without losing it", async () => {
    await writeFiles({ "user/Tooling.md": `# Tooling\n\n<!-- @entry: ${Buffer.from("옛 제목").toString("base64")} -->\n본문\n` });
    const [original] = (await store.list()).entries;
    await store.save({ scope: "user", topic: "Tooling", title: "새 제목", content: "본문", tier: "log" }, original.memoryId);
    const entries = (await store.list()).entries;
    expect(entries.map(({ topic, title, tier }) => ({ topic, title, tier }))).toEqual([{ topic: "Tooling", title: "새 제목", tier: "log" }]);
  });

  it("changes only the importance of a memory whose topic file is not named as a slug, leaving it in that file", async () => {
    const file = (title: string) => `# Topic\n\n<!-- @entry: ${Buffer.from(title).toString("base64")} -->\n본문\n`;
    await writeFiles({ "user/Tooling.md": file("도구"), "user/my_topic.md": file("주제") });
    for (const [title, topic, typed] of [["도구", "Tooling", "Tooling"], ["도구", "Tooling", "tooling"], ["주제", "my_topic", "my_topic"]] as const) {
      const original = (await store.list()).entries.find((entry) => entry.title === title)!;
      const tier = original.tier === "note" ? "log" : "note";
      const saved = await store.save({ scope: "user", topic: typed, title, content: original.content, tier }, original.memoryId);
      expect(saved, typed).toMatchObject({ memoryId: original.memoryId, topic, tier });
      expect((await store.list()).entries.find((entry) => entry.memoryId === saved.memoryId), typed).toMatchObject({ topic, title, tier });
    }
    expect((await fs.readdir(path.join(root, "user"))).filter((name) => name.endsWith(".md")).sort()).toEqual(["MEMORY.md", "Tooling.md", "my_topic.md"]);
  });

  // A case-sensitive volume keeps `Tooling.md` and `tooling.md` apart; what is promised holds on both.
  it.each([["Tooling", "tooling"], ["도구".normalize("NFD"), "도구"]])("returns a listed ID and keeps the locks when a memory goes to a topic whose file is named %s", async (fileName, topic) => {
    await writeFiles({ ...EXTENSION_FILES, [`user/${fileName}.md`]: `# Topic\n\n<!-- @entry: ${Buffer.from("원래").toString("base64")} -->\n본문\n` });
    const locks = { move: false, edit: false, delete: true };
    await store.setLocks(EXTENSION_IDS.rule, locks);
    const draft = { scope: "user", topic, content: "본문", tier: "log" } as const;
    const listed = async (memoryId: string) => (await store.list()).entries.find((entry) => entry.memoryId === memoryId);

    const moved = await store.save({ ...draft, title: "옮긴 것" }, EXTENSION_IDS.rule);
    expect(await listed(moved.memoryId)).toMatchObject({ title: "옮긴 것", tier: "log", locks });
    const again = await store.save({ ...draft, title: "옮긴 것", tier: "note" }, moved.memoryId);
    expect(await listed(again.memoryId)).toMatchObject({ title: "옮긴 것", tier: "note", locks });
    const created = await store.save({ ...draft, title: "새 것" });
    expect(await listed(created.memoryId)).toMatchObject({ title: "새 것" });
    const remembered = await store.remember({ ...draft, title: "기억한 것" });
    expect(await listed(remembered.memoryId)).toMatchObject({ title: "기억한 것" });
    expect((await store.list()).entries.filter((entry) => entry.scope === "user").map((entry) => entry.title).sort()).toEqual(["기록 둘", "기억한 것", "새 것", "옮긴 것", "원래"].sort());
  });

  it("keeps the ID and importance of a log memory edited with CRLF line endings", async () => {
    await writeFiles(EXTENSION_FILES);
    const saved = await store.save({ scope: "user", topic: "general", title: "기록 둘", content: "첫 줄\r\n둘째 줄\r\r\n셋째 줄\r\n", tier: "log" }, EXTENSION_IDS.log);
    expect((await store.list()).entries.find((entry) => entry.memoryId === saved.memoryId)).toMatchObject({ title: "기록 둘", content: "첫 줄\n둘째 줄\n셋째 줄", tier: "log" });
  });

  it("refuses content with an entry marker line, which would split into two memories when read back", async () => {
    await writeFiles(EXTENSION_FILES);
    const before = await readFiles();
    for (const marker of ["<!-- @entry: 7KCc66qp -->", "<!-- memory-layer-entry:v2: e30= -->"]) {
      await expectStoreError(store.save({ scope: "user", topic: "general", title: "규칙 하나", content: `본문\n${marker}\n다른 본문`, tier: "profile" }, EXTENSION_IDS.rule), "invalid");
    }
    expect(await readFiles()).toEqual(before);
  });

  it("refuses a title already used in the target topic instead of overwriting it", async () => {
    await writeFiles(EXTENSION_FILES);
    await expectStoreError(store.save({ scope: "user", topic: "general", title: "기록 둘", content: "다른 본문", tier: "profile" }), "duplicateTitle");
    await expectStoreError(store.save({ scope: "user", topic: "general", title: "기록 둘", content: "본문 1", tier: "profile" }, EXTENSION_IDS.rule), "duplicateTitle");
    expect(await readFiles()).toEqual(EXTENSION_FILES);
  });

  it("reports an entry changed elsewhere instead of editing a different one", async () => {
    await writeFiles(EXTENSION_FILES);
    await writeFiles({ "user/general.md": EXTENSION_FILES["user/general.md"].replace("본문 2", "다른 세션이 고친 본문") });
    await expectStoreError(store.delete(EXTENSION_IDS.log), "notFound");
    await expectStoreError(store.save({ scope: "user", topic: "general", title: "기록 둘", content: "x", tier: "log" }, EXTENSION_IDS.log), "notFound");
  });

  it("waits for the extension's lock and reports busy while it is held", async () => {
    await writeFiles(EXTENSION_FILES);
    await writeFiles({ "user/MEMORY.md.lock": JSON.stringify({ pid: 1, ts: new Date().toISOString() }) });
    await expectStoreError(store.delete(EXTENSION_IDS.rule), "busy");
    expect((await readFiles())["user/general.md"]).toBe(EXTENSION_FILES["user/general.md"]);
  });

  it("rejects drafts the extension could not index", async () => {
    await expectStoreError(store.save({ scope: "user", topic: "general", title: "두 줄\n제목", content: "본문", tier: "profile" }), "invalid");
    await expectStoreError(store.save({ scope: "user", topic: "general", title: "제목", content: "  ", tier: "profile" }), "invalid");
    await expectStoreError(store.save({ scope: "project", projectId: "../escape", topic: "general", title: "제목", content: "본문", tier: "profile" }), "invalid");
    await expectStoreError(store.save({ scope: "user", topic: "../..", title: "제목", content: "본문", tier: "profile" }), "invalid");
  });

  it("refuses a topic named memory so the index file is never overwritten", async () => {
    await writeFiles(EXTENSION_FILES);
    const before = await readFiles();
    await expectStoreError(store.save({ scope: "user", topic: "Memory", title: "제목", content: "본문", tier: "profile" }), "invalid");
    await expectStoreError(store.save({ scope: "user", topic: "MEMORY.md", title: "제목", content: "본문", tier: "profile" }), "invalid");
    expect(await readFiles()).toEqual(before);
  });

  it("accepts a topic typed with a .md suffix", async () => {
    await store.save({ scope: "user", topic: "Tooling.md", title: "제목", content: "본문", tier: "profile" });
    expect(Object.keys(await readFiles())).toContain("user/tooling.md");
  });

  it("reads a topic file saved with CRLF line endings", async () => {
    const title = Buffer.from("윈도우 규칙", "utf8").toString("base64");
    await writeFiles({ "user/crlf.md": `# Crlf\r\n\r\n<!-- @entry: ${title} -->\r\n본문\r\n` });
    expect((await store.list()).entries.map(({ title, content }) => ({ title, content }))).toEqual([{ title: "윈도우 규칙", content: "본문" }]);
  });

  it("lists readable files and names the ones it could not read", async () => {
    await writeFiles(EXTENSION_FILES);
    await writeFiles({ "user/broken.md": "# Broken\n" });
    await fs.chmod(path.join(root, "user/broken.md"), 0o000);
    try {
      const snapshot = await store.list();
      expect(snapshot.entries).toHaveLength(3);
      expect(snapshot.readErrors).toEqual(["user/broken.md"]);
    } finally {
      await fs.chmod(path.join(root, "user/broken.md"), 0o600);
    }
  });

  it.each<[string, () => Promise<unknown>, string[]]>([
    ["edits", () => store.save({ scope: "user", topic: "general", title: "고친 규칙", content: "본문", tier: "profile" }, EXTENSION_IDS.rule), ["고친 규칙", "기록 둘"]],
    ["deletes", () => store.delete(EXTENSION_IDS.rule), ["기록 둘"]],
    ["creates", () => store.save({ scope: "user", topic: "general", title: "새 규칙", content: "본문", tier: "note" }), ["규칙 하나", "기록 둘", "새 규칙"]],
  ])("%s a memory next to a topic it cannot read", async (_operation, change, titles) => {
    await writeFiles(EXTENSION_FILES);
    await fs.mkdir(path.join(root, "user/broken.md"));
    await change();
    expect((await store.list()).entries.filter((entry) => entry.scope === "user").map((entry) => entry.title)).toEqual(titles);
    expect((await readFiles())["user/MEMORY.md"]).toBe(`# Memory Index\n\n## general.md\n${titles.map((title) => `- ${title}\n`).join("")}`);
  });

  it("fails to save into a topic it cannot read", async () => {
    await fs.mkdir(path.join(root, "user/broken.md"), { recursive: true });
    await expect(store.save({ scope: "user", topic: "broken", title: "제목", content: "본문", tier: "note" })).rejects.toMatchObject({ code: "EISDIR" });
  });

  it("replaces the memory with the same title when an agent remembers it again, and refuses ambiguous titles", async () => {
    await writeFiles(EXTENSION_FILES);
    const saved = await store.remember({ scope: "user", topic: "general", title: "규칙 하나", content: "새 본문", tier: "log" });
    const users = (await store.list()).entries.filter((entry) => entry.scope === "user");
    expect(users.map(({ memoryId, title, content, tier }) => ({ memoryId, title, content, tier }))).toEqual([
      { memoryId: saved.memoryId, title: "규칙 하나", content: "새 본문", tier: "log" },
      { memoryId: EXTENSION_IDS.log, title: "기록 둘", content: "본문 2", tier: "log" },
    ]);

    const twice = Buffer.from("같은 제목").toString("base64");
    await writeFiles({ "user/dup.md": `# Dup\n\n<!-- @entry: ${twice} -->\n하나\n\n<!-- @entry: ${twice} -->\n둘\n` });
    await expectStoreError(store.remember({ scope: "user", topic: "dup", title: "같은 제목", content: "셋", tier: "profile" }), "duplicateTitle");
  });

  describe("save times", () => {
    it("dates an entry saved before save times existed by its file, as a lower bound on its age", async () => {
      await writeFiles(EXTENSION_FILES);
      const fileTime = new Date(SAVED_AT - 40 * DAY_MS);
      await fs.utimes(path.join(root, "user/general.md"), fileTime, fileTime);

      const [rule] = (await store.list()).entries;
      expect(rule.usage).toMatchObject({ savedAt: fileTime.toISOString(), savedAtApprox: true });
      expect(await store.saveTimeOf(rule)).toEqual({ savedAt: fileTime.getTime(), approx: true });
    });

    it("keeps old entries old when another entry in their topic is saved", async () => {
      await writeFiles(EXTENSION_FILES);
      const fileTime = new Date(SAVED_AT - 40 * DAY_MS);
      await fs.utimes(path.join(root, "user/general.md"), fileTime, fileTime);

      await store.save({ scope: "user", topic: "general", title: "새 규칙", content: "본문", tier: "profile" });

      const usage = Object.fromEntries((await store.list()).entries.filter((entry) => entry.scope === "user").map((entry) => [entry.title, entry.usage]));
      expect(usage["규칙 하나"]).toMatchObject({ savedAt: fileTime.toISOString(), savedAtApprox: true });
      expect(usage["새 규칙"]).toMatchObject({ savedAt: new Date(SAVED_AT).toISOString(), savedAtApprox: false });
    });

    it("dates a memory saved again after an older writer deleted it as new, without the deleted one's history", async () => {
      const saved = await store.save({ scope: "user", topic: "general", title: "규칙", content: "본문", tier: "note" });
      await store.recordIndexed("session-a", [saved]);
      await store.recordRecall(saved, true);
      // Memory Layer 0.6.0 removes the topic and tier files and knows neither the save-time sidecar nor the access file.
      await fs.rm(path.join(root, "user/general.md"));
      await fs.rm(path.join(root, "user/general.memory-layer-tiers.json"));
      expect(Object.keys(await readFiles())).toEqual(expect.arrayContaining(["user/general.memory-layer-times.json", "user/memory-layer-access.json"]));

      clock += 50 * DAY_MS;
      await store.remember({ scope: "user", topic: "general", title: "규칙", content: "본문", tier: "note" });
      expect((await store.list()).entries[0].usage).toMatchObject({ savedAt: new Date(clock).toISOString(), savedAtApprox: false, recallCount: 0, indexedSessionCount: 0, trackedSince: null });
    });

    it("keeps the save time when only the importance changes", async () => {
      const saved = await store.save({ scope: "user", topic: "general", title: "규칙", content: "본문", tier: "note" });
      clock += 10 * DAY_MS;
      const viaHub = await store.save({ scope: "user", topic: "general", title: "규칙", content: "본문", tier: "log" }, saved.memoryId);
      await store.remember({ scope: "user", topic: "general", title: "규칙", content: "본문", tier: "profile" });
      const [entry] = (await store.list()).entries;
      expect(entry).toMatchObject({ memoryId: viaHub.memoryId, tier: "profile" });
      expect(entry.usage?.savedAt).toBe(new Date(SAVED_AT).toISOString());
    });

    it("keeps the save time of an entry that only moves, and renews it when the text changes", async () => {
      await store.save({ scope: "user", topic: "general", title: "규칙", content: "본문", tier: "profile" });
      clock += 10 * DAY_MS;
      const [original] = (await store.list()).entries;
      const moved = await store.save({ scope: "user", topic: "tooling", title: "규칙", content: "본문", tier: "profile" }, original.memoryId);
      expect((await store.list()).entries[0].usage?.savedAt).toBe(new Date(SAVED_AT).toISOString());

      await store.save({ scope: "user", topic: "tooling", title: "규칙", content: "고친 본문", tier: "profile" }, moved.memoryId);
      expect((await store.list()).entries[0].usage).toMatchObject({ savedAt: new Date(clock).toISOString(), savedAtApprox: false });
    });
  });

  describe("access records", () => {
    const ruleRef = { scope: "user" as const, projectId: null, topic: "general", title: "규칙 하나" };
    const usageOf = async (title: string) => (await store.list()).entries.find((entry) => entry.title === title)!;

    it("counts each session's index once and each full read", async () => {
      await writeFiles(EXTENSION_FILES);
      const entries = (await store.list()).entries;
      await store.recordIndexed("session-a", entries);
      await store.recordIndexed("session-a", entries);
      clock += DAY_MS;
      await store.recordIndexed("session-b", entries);
      clock += DAY_MS;
      await store.recordRecall(ruleRef, true);

      expect((await usageOf("규칙 하나")).usage).toMatchObject({
        trackedSince: new Date(SAVED_AT).toISOString(), lastIndexedAt: new Date(SAVED_AT + DAY_MS).toISOString(),
        indexedSessionCount: 2, indexedSinceUseCount: 0,
        lastRecalledAt: new Date(clock).toISOString(), recallCount: 1, usedAfterIndexCount: 1,
      });
      expect((await usageOf("기록 둘")).usage).toMatchObject({ indexedSessionCount: 2, indexedSinceUseCount: 2, recallCount: 0, lastRecalledAt: null });
      expect((await usageOf("프로젝트 메모")).usage).toMatchObject({ indexedSessionCount: 2 });
      // The topic list the extension reads is unchanged by Picky's own file.
      expect((await store.list()).entries).toHaveLength(3);
    });

    it("offers a memory for cleanup only after it went unread for its tier's time across enough sessions", async () => {
      await writeFiles({ ...EXTENSION_FILES, ...EXTENSION_TIME_FILES });
      const index = async (name: string) => store.recordIndexed(name, (await store.list()).entries);
      for (let session = 0; session < UNUSED_MIN_INDEXED_SESSIONS; session += 1) await index(`s-${session}`);

      clock = SAVED_AT + (UNUSED_IDLE_DAYS.log - 1) * DAY_MS;
      expect((await usageOf("기록 둘")).cleanup).toBeUndefined();
      // The note in the project is already past its shorter time.
      expect((await usageOf("프로젝트 메모")).cleanup).toEqual({ reason: "unused", idleDays: UNUSED_IDLE_DAYS.log - 1, indexedSessions: UNUSED_MIN_INDEXED_SESSIONS });

      clock = SAVED_AT + UNUSED_IDLE_DAYS.log * DAY_MS;
      expect((await usageOf("기록 둘")).cleanup).toEqual({ reason: "unused", idleDays: UNUSED_IDLE_DAYS.log, indexedSessions: UNUSED_MIN_INDEXED_SESSIONS });
      expect((await usageOf("규칙 하나")).cleanup).toBeUndefined();

      // A read, or the user keeping it, starts the time over.
      await store.recordRecall({ scope: "user", projectId: null, topic: "general", title: "기록 둘" }, true);
      expect(await store.keep([EXTENSION_IDS.project, "missing"])).toBe(1);
      expect((await usageOf("기록 둘")).cleanup).toBeUndefined();
      const kept = await usageOf("프로젝트 메모");
      expect(kept.cleanup).toBeUndefined();
      expect(kept.usage?.keptAt).toBe(new Date(clock).toISOString());
    });

    it("keeps a memory's cleanup locks through a rename and a move, and drops them when it is deleted or unlocked", async () => {
      await writeFiles(EXTENSION_FILES);
      const locks = async (title: string) => (await store.list()).entries.find((entry) => entry.title === title)?.locks;
      expect((await store.setLocks(EXTENSION_IDS.rule, { move: true, edit: false, delete: true })).locks).toEqual({ move: true, edit: false, delete: true });
      expect(await locks("규칙 하나")).toEqual({ move: true, edit: false, delete: true });
      expect(await locks("기록 둘")).toBeUndefined();

      const original = (await store.list()).entries.find((entry) => entry.memoryId === EXTENSION_IDS.rule)!;
      const moved = await store.save({ scope: "project", projectId: "github-com-x-y", topic: "tooling", title: "규칙 하나 (새 이름)", content: original.content, tier: original.tier }, EXTENSION_IDS.rule);
      expect(await locks("규칙 하나 (새 이름)")).toEqual({ move: true, edit: false, delete: true });

      expect((await store.setLocks(moved.memoryId, { move: false, edit: false, delete: false })).locks).toBeUndefined();
      expect(await locks("규칙 하나 (새 이름)")).toBeUndefined();
      await store.setLocks(moved.memoryId, { move: false, edit: true, delete: false });
      await store.delete(moved.memoryId);
      // A new memory under the old title starts unlocked.
      await store.save({ scope: "project", projectId: "github-com-x-y", topic: "tooling", title: "규칙 하나 (새 이름)", content: "다른 내용", tier: "note" });
      expect(await locks("규칙 하나 (새 이름)")).toBeUndefined();
      await expect(store.setLocks("missing", { move: true, edit: false, delete: false })).rejects.toMatchObject({ code: "notFound" });
    });

    it("does not count the time before tracking began, however old the entry is", async () => {
      await writeFiles(EXTENSION_FILES);
      const fileTime = new Date(SAVED_AT - 400 * DAY_MS);
      await fs.utimes(path.join(root, "user/general.md"), fileTime, fileTime);
      expect((await usageOf("기록 둘")).cleanup).toBeUndefined();

      for (let session = 0; session < UNUSED_MIN_INDEXED_SESSIONS; session += 1) await store.recordIndexed(`s-${session}`, (await store.list()).entries);
      clock = SAVED_AT + (UNUSED_IDLE_DAYS.log - 1) * DAY_MS;
      expect((await usageOf("기록 둘")).cleanup).toBeUndefined();
      clock += DAY_MS;
      expect((await usageOf("기록 둘")).cleanup?.idleDays).toBe(UNUSED_IDLE_DAYS.log);
    });

    it("keeps an entry's history when it is renamed or moved, and drops it when it is deleted", async () => {
      await writeFiles(EXTENSION_FILES);
      await store.recordIndexed("session-a", (await store.list()).entries);
      await store.recordRecall(ruleRef, true);

      const renamed = await store.save({ scope: "user", topic: "general", title: "규칙 하나 (수정)", content: "본문 1\n둘째 줄", tier: "profile" }, EXTENSION_IDS.rule);
      expect((await usageOf("규칙 하나 (수정)")).usage).toMatchObject({ recallCount: 1, indexedSessionCount: 1 });
      const moved = await store.save({ scope: "project", projectId: "github-com-x-y", topic: "tooling", title: "규칙 하나 (수정)", content: "본문 1\n둘째 줄", tier: "profile" }, renamed.memoryId);
      expect((await usageOf("규칙 하나 (수정)")).usage).toMatchObject({ recallCount: 1, indexedSessionCount: 1 });

      await store.delete(moved.memoryId);
      await store.save({ scope: "project", projectId: "github-com-x-y", topic: "tooling", title: "규칙 하나 (수정)", content: "다시 만든 것", tier: "profile" });
      expect((await usageOf("규칙 하나 (수정)")).usage).toMatchObject({ recallCount: 0, indexedSessionCount: 0, trackedSince: null });
    });

    it("starts over from an access file it cannot read instead of failing", async () => {
      await writeFiles({ ...EXTENSION_FILES, "user/memory-layer-access.json": "{ not json" });
      await store.recordRecall(ruleRef, false);
      expect((await usageOf("규칙 하나")).usage).toMatchObject({ recallCount: 1, usedAfterIndexCount: 0 });
    });
  });

  it("uses the extension's directory rules", () => {
    expect(defaultMemoryBaseDir({}, "/home/u")).toBe("/home/u/.pi/memory");
    expect(defaultMemoryBaseDir({ PI_CODING_AGENT_DIR: "/home/u/.pi/agent/" }, "/home/u")).toBe("/home/u/.pi/memory");
    expect(defaultMemoryBaseDir({ PI_CODING_AGENT_DIR: "/custom/agent" }, "/home/u")).toBe("/custom/agent/memory");
  });
});
