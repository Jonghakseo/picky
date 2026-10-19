import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

let root: string;
let store: MemoryFileStore;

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
  store = new MemoryFileStore({ baseDir: () => root });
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
    expect(await readFiles()).toEqual(EXTENSION_FILES);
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
    expect(files["user/MEMORY.md"]).toBe("# Memory Index\n");
  });

  it("edits an entry in a topic file whose name has capitals without losing it", async () => {
    await writeFiles({ "user/Tooling.md": `# Tooling\n\n<!-- @entry: ${Buffer.from("옛 제목").toString("base64")} -->\n본문\n` });
    const [original] = (await store.list()).entries;
    await store.save({ scope: "user", topic: "Tooling", title: "새 제목", content: "본문", tier: "log" }, original.memoryId);
    const entries = (await store.list()).entries;
    expect(entries.map(({ topic, title, tier }) => ({ topic, title, tier }))).toEqual([{ topic: "Tooling", title: "새 제목", tier: "log" }]);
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

  it("uses the extension's directory rules", () => {
    expect(defaultMemoryBaseDir({}, "/home/u")).toBe("/home/u/.pi/memory");
    expect(defaultMemoryBaseDir({ PI_CODING_AGENT_DIR: "/home/u/.pi/agent/" }, "/home/u")).toBe("/home/u/.pi/memory");
    expect(defaultMemoryBaseDir({ PI_CODING_AGENT_DIR: "/custom/agent" }, "/home/u")).toBe("/custom/agent/memory");
  });
});
