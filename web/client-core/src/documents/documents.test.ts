import { mkdir, rm, utimes, writeFile, readFile, readdir } from "node:fs/promises";
import { join, posix, win32 } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InProcessPage } from "../bridge/in-process";
import type { CommandContext } from "../commands/context";
import { repositoryRows } from "../commands/repository";
import type { DocumentWindow, SavedReview, WindowTopic } from "../page/protocol";
import { StdioShell } from "../shell/stdio";
import { openClientStores } from "../sqlite-stores";
import { memoryStores, type ClientStores } from "../stores";
import { fakeHost, listed, run, startCore, state, testFolder } from "../testing/core-page";
import { until, type FakeHost } from "../testing/fake-host";
import { FakeShell } from "../testing/fake-shell";
import { fileInside } from "./local-file";
import { pruneReports } from "./report-files";
import { repositoryKey } from "./reviews";

let folder: string;
beforeEach(async () => { folder = await testFolder("picky-documents-"); });
afterEach(() => { vi.useRealTimers(); });

const review: SavedReview = {
  comments: [{ id: "c1", anchor: { path: "src/a.ts", side: "new", startLine: 3, endLine: 4, revision: "workingTree" }, excerpt: "const a = 1;", text: "Why one?" }],
  overallNote: "Close, but not there",
};

/** Answers every repository question; a probe finds `folder`. */
const answerProbe = (host: FakeHost): void => {
  host.answer = (command, reply) => {
    if (command.type !== "queryRepository") return undefined;
    reply({ type: "repositoryResult", commandId: command.id, part: 0, final: true, body: JSON.stringify({ kind: "probe", root: folder, isGitRepository: false }), fingerprint: "f" });
    return "handled";
  };
};

async function opened(stores?: ClientStores, log?: (event: string, fields?: Record<string, unknown>) => void) {
  const host = await fakeHost();
  host.add({ id: "a", title: "Fix login", cwd: folder, status: "running" });
  host.add({ id: "b" });
  const shell = new FakeShell();
  const page = startCore(host, { shell, ...(stores ? { stores } : {}), ...(log ? { log } : {}) });
  await listed(page);
  return { host, shell, page };
}

function follow(page: InProcessPage, topic: WindowTopic) {
  page.client.subscribe(topic, () => {});
  return () => state(page, topic);
}
const asked = (window: () => { requests: Array<{ window: DocumentWindow }> }) => window().requests.map((request) => request.window);

describe("a window of one Pickle", () => {
  // parity: P06-001, P07-001
  it("is asked of the shell, gets every later request itself, and nothing opens for a Pickle that is not there", async () => {
    const { shell, page } = await opened();
    await run(page, "shell.openWindow", { window: { kind: "review", sessionId: "a", show: "branch" } });
    const window = follow(page, "window/review:a");
    await until("the page knows what it is for", () => window().requests.length === 1);
    expect(window()).toMatchObject({ availability: "ready", pickle: { title: "Fix login", status: "running", cwd: folder }, requests: [{ window: { show: "branch" } }] });
    await run(page, "shell.openWindow", { window: { kind: "review", sessionId: "a", show: "uncommitted" } });
    await until("the open window hears of the second one", () => (window().requests[0]!.window as { show?: string }).show === "uncommitted");
    expect(window().requests).toHaveLength(1);
    expect(shell.calls).toEqual([["openWindow", { kind: "review", sessionId: "a", show: "branch" }], ["openWindow", { kind: "review", sessionId: "a", show: "uncommitted" }]]);
    await run(page, "shell.openWindow", { window: { kind: "review", sessionId: "gone" } });
    expect(shell.calls).toHaveLength(2);
  });

  it("holds one request for each tab of a report window until that tab, or the window, is closed", async () => {
    const { shell, page } = await opened();
    const report = (messageId: string): DocumentWindow => ({ kind: "report", sessionId: "a", messageId });
    for (const id of ["m1", "m2", "m1"]) await run(page, "shell.openWindow", { window: report(id) });
    const window = follow(page, "window/report:a");
    await until("both tabs", () => window().requests.length === 2);
    expect(asked(window)).toEqual([report("m2"), report("m1")]);
    const through = window().requests.at(-1)!.revision;
    await run(page, "window.done", { kind: "report", sessionId: "a", through, window: report("m2") });
    await until("its tab is forgotten", () => window().requests.length === 1);
    await run(page, "shell.openWindow", { window: report("m3") });
    await run(page, "window.done", { kind: "report", sessionId: "a", through });
    await until("the one that came while the window closed stays", () => window().requests.length === 1 && asked(window)[0] !== undefined && (asked(window)[0] as { messageId: string }).messageId === "m3");
    shell.fails = "no such page";
    expect(await page.client.command("shell.openWindow", { window: report("m4") })).toMatchObject({ ok: false });
    expect(asked(window)).toEqual([report("m3")]);
  });
});

describe("a review between two windows", () => {
  // parity: P06-165, P07-140, P07-011
  it("comes back after a restart, without what was only put aside for the next window", async () => {
    const { page } = await opened(openClientStores(folder));
    await run(page, "review.save", { sessionId: "a", ...review });
    await run(page, "review.keep", { sessionId: "a", view: { mode: "files" } });
    expect(await run(page, "review.load", { sessionId: "a" })).toEqual({ saved: review, kept: { mode: "files" } });
    expect(await run(page, "review.load", { sessionId: "b" })).toEqual({ saved: null, kept: null });
    await page.core.stop();
    const { page: again } = await opened(openClientStores(folder));
    expect(await run(again, "review.load", { sessionId: "a" })).toEqual({ saved: review, kept: null });
    await run(again, "review.save", { sessionId: "a", comments: [], overallNote: "  " });
    expect((await run(again, "review.load", { sessionId: "a" })).saved).toBeNull();
  });

  // parity: P06-166
  it("counts as none when it cannot be read", async () => {
    const stores = memoryStores();
    stores.reviews.set("a", { comments: [{ text: "from another version" }], overallNote: 3 });
    const { page } = await opened(stores);
    expect(await run(page, "review.load", { sessionId: "a" })).toEqual({ saved: null, kept: null });
  });

  // parity: P06-167, P07-013
  it("is erased with its Pickle, and a window that still writes brings nothing back", async () => {
    const stores = memoryStores();
    stores.reviews.set("long gone", review);
    const { host, page } = await opened(stores);
    expect(stores.reviews.ids()).toEqual([]);
    const window = follow(page, "window/review:a");
    await run(page, "review.save", { sessionId: "a", ...review });
    await run(page, "review.keep", { sessionId: "a", view: { mode: "files" } });
    host.broadcast({ type: "sessionProjectionRemoved", sessionId: "a" });
    await until("the window is told to close", () => window().availability === "missing");
    await run(page, "review.save", { sessionId: "a", ...review });
    expect(stores.reviews.ids()).toEqual([]);
    expect(await run(page, "review.load", { sessionId: "a" })).toEqual({ saved: null, kept: null });
  });

  it("outlives a Host that lists nothing for a moment, and so does its window", async () => {
    const { host, page } = await opened();
    const window = follow(page, "window/review:a");
    await run(page, "review.save", { sessionId: "a", ...review });
    const held = [...host.sessions];
    host.sessions.clear();
    host.dropClients();
    await until("the empty list arrived", () => window().availability !== "ready" && state(page, "connection").sessions === "complete");
    expect(window().availability).toBe("loading");
    for (const [id, session] of held) host.sessions.set(id, session);
    host.dropClients();
    await until("the Pickle is back", () => window().availability === "ready");
    expect((await run(page, "review.load", { sessionId: "a" })).saved).toEqual(review);
  });

  // parity: P06-127, P07-065
  it("keeps the pins of each repository in their order across restarts, and forgets a repository without any", async () => {
    const stores = openClientStores(folder);
    const { page } = await opened(stores);
    await run(page, "review.setPins", { root: "/work/shop", branches: ["b", "a"] });
    await run(page, "review.setPins", { root: "/work/other", branches: ["main"] });
    await run(page, "review.setPins", { root: "/work/other", branches: [] });
    expect(stores.branchPins.ids()).toEqual(["/work/shop"]);
    await page.core.stop();
    const { page: again } = await opened(openClientStores(folder));
    expect(await run(again, "review.pins", { root: "/work/shop/" })).toEqual({ branches: ["b", "a"] });
    expect(await run(again, "review.pins", { root: "/work/other" })).toEqual({ branches: [] });
  });

  it("knows a Windows repository however its path is written", () => {
    expect(new Set(["C:\\Work\\Shop", "c:/work/shop/", "C:\\work\\shop\\"].map(repositoryKey)).size).toBe(1);
    expect(repositoryKey("C:\\")).not.toBe(repositoryKey("D:\\"));
    expect(repositoryKey("/work/Shop")).not.toBe(repositoryKey("/work/shop"));
  });
});

describe("a file of the reviewed repository", () => {
  // parity: P06-141, P06-142
  it("opens as it is on disk; what is gone shows the closest folder that is left, or nothing at all", async () => {
    await mkdir(join(folder, "src/deep"), { recursive: true });
    await writeFile(join(folder, "src/a.ts"), "a");
    const { host, shell, page } = await opened();
    answerProbe(host);
    const file = (path: string, action: "open" | "reveal" | "resolve") => run(page, "review.file", { sessionId: "a", path, action });
    expect(await file("src/a.ts", "open")).toEqual({ path: join(folder, "src/a.ts") });
    expect(await file("src/a.ts", "reveal")).toEqual({ path: join(folder, "src/a.ts") });
    expect(await file("src/gone/b.ts", "open")).toEqual({ path: null });
    expect(await file("src/gone/b.ts", "reveal")).toEqual({ path: join(folder, "src") });
    expect(await file("gone.ts", "resolve")).toEqual({ path: join(folder, "gone.ts") });
    expect(shell.calls).toEqual([["openFile", join(folder, "src/a.ts")], ["revealFile", join(folder, "src/a.ts")], ["openFile", join(folder, "src")]]);
    await rm(folder, { recursive: true });
    expect(await file("src/a.ts", "reveal")).toEqual({ path: null });
    expect(shell.calls).toHaveLength(3);
    // The repository is what the Host found, once: a page cannot name one.
    expect(host.commandsOf("queryRepository")).toHaveLength(1);
  });

  // parity: P06-145
  it("is never one outside the repository", async () => {
    const { host, shell, page } = await opened();
    answerProbe(host);
    for (const path of ["../secret", "src/../../secret", "/etc/passwd", ".", "a/.."]) expect(await run(page, "review.file", { sessionId: "a", path, action: "open" })).toEqual({ path: null, outside: true });
    expect(shell.calls).toEqual([]);
    const windows = (path: string) => fileInside("C:\\work\\shop", path, win32);
    expect(windows("src/a.ts")).toBe("C:\\work\\shop\\src\\a.ts");
    for (const path of ["..\\x", "src\\..\\..\\x", "C:\\Windows\\notepad.exe", "C:x", "D:x", "\\\\server\\share\\x", "\\Windows", "src/a.ts:stream", "NUL", "src/con.txt", "LPT1.log"]) expect(windows(path), path).toBeUndefined();
    for (const path of ["console.ts", "src/..hidden/x", "company/aux-files.md"]) expect(windows(path), path).toBeDefined();
    expect(fileInside("/work/shop", "a:b", posix)).toBe("/work/shop/a:b");
  });
});

describe("what the review window waits for and writes down", () => {
  // parity: P06-005
  it("hands a review over as one follow-up, whether the Pickle works or rests", async () => {
    const { host, page } = await opened();
    // The Host queues a follow-up behind a running response and starts one at rest by itself.
    for (const sessionId of ["a", "b"]) await run(page, "session.send", { sessionId, kind: "followUp", text: `Here is my review of ${sessionId}`, reviewComments: 2 });
    expect(host.commands.filter(({ type }) => type === "followUp" || type === "steer").map(({ type, sessionId, text }) => [type, sessionId, text])).toEqual([["followUp", "a", "Here is my review of a"], ["followUp", "b", "Here is my review of b"]]);
  });

  // parity: P06-023
  it("tells an answer that is no JSON from none", async () => {
    const { host, page } = await opened();
    host.answer = (command, reply) => {
      if (command.type !== "queryRepository") return undefined;
      reply({ type: "repositoryResult", commandId: command.id, part: 0, final: true, body: "{ half", fingerprint: "f" });
      return "handled";
    };
    expect(await page.client.command("repository.query", { cwd: folder, query: { kind: "probe" } })).toMatchObject({ ok: false, error: { code: "unreadable", uncertain: false } });
  });

  // parity: P06-020
  it("gives a small question 60 seconds and a large one 120, then tells the Host to stop", async () => {
    vi.useFakeTimers();
    const asking = (kind: string) => {
      const cancelled: unknown[] = [];
      const host: Pick<CommandContext["host"], "openStream" | "sendUnanswered"> = { openStream: () => ({ id: "q", close: () => {} }), sendUnanswered: (command) => { cancelled.push(command); } };
      const context = { host } as CommandContext;
      let outcome: unknown;
      repositoryRows()["repository.query"].run({ cwd: "/work", query: { kind } }, context, new AbortController().signal).catch((error: unknown) => { outcome = error; });
      return { cancelled, outcome: () => outcome };
    };
    for (const [kind, seconds] of [["probe", 60], ["commits", 60], ["commitHashes", 60], ["branches", 60], ["workingTreeSummary", 60], ["diff", 120], ["files", 120], ["file", 120]] as const) {
      const question = asking(kind);
      await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
      expect(question.outcome(), kind).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(question.outcome(), kind).toMatchObject({ reason: "timeout" });
      expect(question.cancelled).toEqual([{ type: "cancelRepositoryQuery", commandId: "q" }]);
    }
  });

  // parity: P06-030
  it("logs one line for a load, with times and sizes, and no path but the folder's last part", async () => {
    const lines: Array<[string, unknown]> = [];
    const { page } = await opened(undefined, (event, fields) => void lines.push([event, fields]));
    await run(page, "review.log", { sessionId: "a", sequence: "load", totalMs: 41.6, queries: [{ name: "probe", ms: 10.4, bytes: 90 }, { name: "diff", ms: 0, bytes: 0, failure: "noAnswer" }] });
    await run(page, "review.log", { sessionId: "a", sequence: "check", totalMs: 5, changed: false, queries: [{ name: "diff.fingerprint", ms: 5, bytes: 0 }] });
    const name = folder.split(/[\\/]/).at(-1);
    expect(lines.filter(([event]) => event.startsWith("review"))).toEqual([
      ["review load", { folder: name, totalMs: 42, queries: "probe=10ms/90B diff=failed(noAnswer)" }],
      ["review check", { folder: name, totalMs: 5, queries: "diff.fingerprint=5ms/0B", result: "same" }],
    ]);
    expect(await page.client.command("review.log", { sessionId: "a", sequence: "load", totalMs: 1, queries: [{ name: "/Users/me/secret", ms: 1, bytes: 1 }] })).toMatchObject({ ok: false, error: { code: "invalid" } });
  });

  it("asks the shell for the warning sound, which nothing answers", () => {
    const output = new PassThrough();
    new StdioShell(new PassThrough(), output, { onMessage: () => {}, onEnd: () => {}, onUnreadable: () => {} }).beep();
    expect(JSON.parse(String(output.read()))).toEqual({ type: "beep" });
  });
});

describe("reports as files", () => {
  it("writes the Markdown copy a reader asks for and shows it, under a name of its own folder only", async () => {
    const { host, shell, page } = await opened();
    await run(page, "report.reveal", { fileName: "response-m1.md", markdown: "# Done" });
    const file = join(host.supportDir, "GeneratedReports", "response-m1.md");
    expect(shell.calls).toEqual([["revealFile", file]]);
    expect(await readFile(file, "utf8")).toBe("# Done");
    // The message is gone, the file is not. One without a file is refused.
    await run(page, "report.reveal", { fileName: "response-m1.md", sessionId: "a", messageId: "m1" });
    expect([shell.calls.at(-1), await readFile(file, "utf8")]).toEqual([["revealFile", file], "# Done"]);
    expect(await page.client.command("report.reveal", { fileName: "response-m2.md", sessionId: "a", messageId: "m2" })).toMatchObject({ ok: false, error: { code: "notFound" } });
    expect(shell.calls).toHaveLength(2);
    for (const fileName of ["../x.md", "a/b.md", ".hidden.md", "x.cmd"]) expect(await page.client.command("report.reveal", { fileName, markdown: "x" })).toMatchObject({ ok: false, error: { code: "invalid" } });
  });

  // parity: P07-167
  it("writes the copy of a report that opens without the shell, and of two at once the last", async () => {
    const lines: Array<[string, unknown]> = [];
    const { host, shell, page } = await opened(undefined, (event, fields) => void lines.push([event, fields]));
    const file = join(host.supportDir, "GeneratedReports", "response-m1.md");
    await run(page, "report.keep", { fileName: "response-m1.md", markdown: "# 결과\n" });
    expect([await readFile(file, "utf8"), shell.calls]).toEqual(["# 결과\n", []]);
    await Promise.all(["one", "two", "three"].map((markdown) => run(page, "report.keep", { fileName: "response-m1.md", markdown })));
    expect([await readFile(file, "utf8"), await readdir(join(host.supportDir, "GeneratedReports"))]).toEqual(["three", ["response-m1.md"]]);
    expect(await page.client.command("report.keep", { fileName: "../x.md", markdown: "x" })).toMatchObject({ ok: false, error: { code: "invalid" } });
    // What cannot be written is in the log.
    expect(await page.client.command("report.keep", { fileName: "response-m2.md", markdown: "x".repeat(1_000_001) })).toMatchObject({ ok: false, error: { code: "tooLarge" } });
    expect(await page.client.command("report.keep", { fileName: "response-m3.md", sessionId: "a", messageId: "gone" })).toMatchObject({ ok: false, error: { code: "notFound" } });
    expect(lines.filter(([event]) => event === "a report has no Markdown copy").map(([, fields]) => (fields as { fileName: string }).fileName)).toEqual(["response-m2.md", "response-m3.md"]);
  });

  // parity: P07-167
  it("writes the whole of a long message and of a run's answer, of which a page has the beginning only", async () => {
    const host = await fakeHost();
    const [long, answer] = [`# Long\n\n${"word ".repeat(300_000)}end`, `${"result ".repeat(20_000)}end`];
    host.add({ id: "a", messages: [{ id: "m1", kind: "agent_text", createdAt: "2026-12-20T03:00:00.000Z", text: `\n${long}\n` }], subagentRuns: [{ runId: 2, agent: "worker", task: "t", status: "done", invocationId: "i1", resultText: answer }] });
    const page = startCore(host, { shell: new FakeShell() });
    await listed(page);
    page.client.subscribe("session/a", () => {});
    await until("the page has its beginning", () => { const now = state(page, "session/a"); return now.availability === "ready" && now.session.messages?.items[0]?.cut === true; });
    await run(page, "report.keep", { fileName: "response-m1.md", sessionId: "a", messageId: "m1" });
    await run(page, "report.keep", { fileName: "subagent-run-i1-2.md", sessionId: "a", run: { invocationId: "i1", runId: 2 } });
    const read = (name: string): Promise<string> => readFile(join(host.supportDir, "GeneratedReports", name), "utf8");
    expect(await read("response-m1.md") === long).toBe(true);
    expect(await read("subagent-run-i1-2.md") === answer).toBe(true);
  });

  // parity: P07-168, P21-011
  it("removes Markdown reports older than 30 days and nothing else", async () => {
    const reports = join(folder, "GeneratedReports");
    await mkdir(join(reports, "sub.md"), { recursive: true });
    const now = Date.now();
    const days = (count: number) => new Date(now - count * 86_400_000);
    for (const [name, age] of [["old.md", 31], ["OLD2.MD", 40], ["edge.md", 30], ["new.md", 1], ["old.txt", 90], [".old.md", 90], ["sub.md/old.md", 90]] as const) {
      await writeFile(join(reports, name), "x");
      await utimes(join(reports, name), days(age), days(age));
    }
    await utimes(join(reports, "sub.md"), days(90), days(90));
    await pruneReports(folder, () => {}, now);
    expect((await readdir(reports)).sort()).toEqual([".old.md", "edge.md", "new.md", "old.txt", "sub.md"]);
    expect(await readdir(join(reports, "sub.md"))).toEqual(["old.md"]);
    // Neither no folder nor one that cannot be read is an error of the start.
    await pruneReports(join(folder, "nothing here"), () => {});
    await mkdir(join(folder, "other"));
    await writeFile(join(folder, "other", "GeneratedReports"), "no folder");
    await pruneReports(join(folder, "other"), () => {});
  });
});
