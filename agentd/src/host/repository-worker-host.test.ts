import type { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRepository, bigText, hangEveryGitCommand, isAlive, type TestRepository } from "./__tests__/repository-fixture.js";
import { ProcessRunner } from "./repository/process-runner.js";
import { serializeRepositoryDocument } from "./repository/repository-document.js";
import { queryRepository } from "./repository/repository-service.js";
import type { RepositoryFacts, RepositoryQuery } from "./repository/repository-types.js";
import { RepositoryWorkerHost, type AnswerPart, type QueryHandle } from "./repository/repository-worker-host.js";

// The worker thread with real git in real repositories. The documents themselves are pinned by the scenario files; these tests
// are about what the worker adds: the answer reaching the main thread whole and in order, parts only when asked for, a worker that
// dies or idles out, and git processes that end with their query.

// Each test makes a repository with several git processes, which are slow to start on Windows.
vi.setConfig({ testTimeout: 30_000 });

/** A high surrogate without its low half, or a low one without its high half. */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

const GIT: RepositoryFacts = { isGitRepository: true };
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function repositoryWithBigDiff(): TestRepository {
  const repository = createRepository();
  cleanups.push(() => repository.cleanUp());
  repository.write("big.txt", bigText(20_000, "before"));
  repository.write("small.txt", "one\n");
  repository.commitAll("one");
  // Every line of the 1.2 MB file changes: the diff is several parts long.
  repository.write("big.txt", bigText(20_000, "after"));
  return repository;
}

function workerHost(options: ConstructorParameters<typeof RepositoryWorkerHost>[0] = {}): RepositoryWorkerHost {
  const host = new RepositoryWorkerHost(options);
  cleanups.push(() => host.shutdown(2_000));
  return host;
}

interface Answer {
  parts: AnswerPart[];
  failed: boolean;
  handle: QueryHandle;
}

/** Starts a query; `autoNext` asks for every following part as soon as one arrives (a client that always has room). */
function ask(host: RepositoryWorkerHost, cwd: string, query: RepositoryQuery, options: { fingerprintOnly?: boolean; autoNext?: boolean } = {}): Answer {
  const answer = { parts: [] as AnswerPart[], failed: false } as Answer;
  answer.handle = host.start({ cwd, query, fingerprintOnly: options.fingerprintOnly ?? false }, {
    part: (part) => {
      answer.parts.push(part);
      if (options.autoNext && !part.final) answer.handle.next();
    },
    failed: () => { answer.failed = true; },
  });
  return answer;
}

async function until(condition: () => boolean, what: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const finished = (answer: Answer): boolean => answer.failed || answer.parts.at(-1)?.final === true;

/** What the service answers when called directly, as the text and fingerprint a client should end up with. */
async function direct(cwd: string, query: RepositoryQuery): Promise<{ text: string; fingerprint: string }> {
  const runner = new ProcessRunner();
  const { text, fingerprint } = serializeRepositoryDocument(await queryRepository({ runner }, cwd, query));
  return { text, fingerprint };
}

describe("the repository worker", () => {
  it("answers with the document the service produces, cut into ordered parts, and the fingerprint on the last", async () => {
    const repository = repositoryWithBigDiff();
    const host = workerHost();
    const query: RepositoryQuery = { kind: "diff", scope: { kind: "uncommitted" }, repository: GIT };
    const answer = ask(host, repository.root, query, { autoNext: true });
    await until(() => finished(answer), "the answer");

    const expected = await direct(repository.root, query);
    expect(answer.parts.length).toBeGreaterThan(2);
    expect(answer.parts.map((part) => part.part)).toEqual(answer.parts.map((_, index) => index));
    expect(answer.parts.slice(0, -1).every((part) => !part.final && part.fingerprint === undefined)).toBe(true);
    expect(answer.parts.at(-1)).toMatchObject({ final: true, fingerprint: expected.fingerprint });
    expect(answer.parts.map((part) => part.body).join("")).toBe(expected.text);
    expect(answer.parts.at(-1)?.stats?.bytes).toBe(Buffer.byteLength(expected.text));
  });

  it("sends the next part only when asked for it", async () => {
    const repository = repositoryWithBigDiff();
    const host = workerHost();
    const answer = ask(host, repository.root, { kind: "diff", scope: { kind: "uncommitted" }, repository: GIT });
    await until(() => answer.parts.length === 1, "the first part");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(answer.parts).toHaveLength(1);

    answer.handle.next();
    await until(() => answer.parts.length === 2, "the second part");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(answer.parts).toHaveLength(2);
  });

  it("never cuts a character in two when a part ends in the middle of a surrogate pair", async () => {
    const repository = createRepository();
    cleanups.push(() => repository.cleanUp());
    repository.write("emoji.txt", "seed\n");
    repository.commitAll("one");
    // An answer whose text is made of two-code-unit characters, so that some part boundary falls between the halves of one.
    repository.write("emoji.txt", `${"😀".repeat(400_000)}\n`);
    const host = workerHost();
    const query: RepositoryQuery = { kind: "file", path: "emoji.txt", repository: GIT };
    const answer = ask(host, repository.root, query, { autoNext: true });
    await until(() => finished(answer), "the answer");
    expect(answer.parts.length).toBeGreaterThan(1);
    for (const part of answer.parts) expect(part.body, `part ${part.part}`).not.toMatch(LONE_SURROGATE);
    expect(answer.parts.map((part) => part.body).join("")).toBe((await direct(repository.root, query)).text);
  });

  it("answers a fingerprint-only query with one empty final part carrying the fingerprint of the full answer", async () => {
    const repository = repositoryWithBigDiff();
    const host = workerHost();
    const query: RepositoryQuery = { kind: "diff", scope: { kind: "uncommitted" }, repository: GIT };
    const answer = ask(host, repository.root, query, { fingerprintOnly: true });
    await until(() => finished(answer), "the answer");
    expect(answer.parts).toEqual([expect.objectContaining({ part: 0, final: true, body: "", fingerprint: (await direct(repository.root, query)).fingerprint })]);
  });

  it("answers two queries at once, each with its own parts", async () => {
    const repository = repositoryWithBigDiff();
    const host = workerHost();
    const diff: RepositoryQuery = { kind: "diff", scope: { kind: "uncommitted" }, repository: GIT };
    const probe: RepositoryQuery = { kind: "probe" };
    const first = ask(host, repository.root, diff, { autoNext: true });
    const second = ask(host, repository.root, probe, { autoNext: true });
    await until(() => finished(first) && finished(second), "both answers");
    expect(first.parts.map((part) => part.body).join("")).toBe((await direct(repository.root, diff)).text);
    expect(second.parts.map((part) => part.body).join("")).toBe((await direct(repository.root, probe)).text);
  });

  it("fails the queries in flight when the worker dies, and the next query starts a new worker", async () => {
    const repository = repositoryWithBigDiff();
    const workers: Worker[] = [];
    const host = workerHost({ onWorkerStarted: (worker) => workers.push(worker) });
    const query: RepositoryQuery = { kind: "diff", scope: { kind: "uncommitted" }, repository: GIT };
    const interrupted = ask(host, repository.root, query);
    await until(() => interrupted.parts.length === 1, "the first part");

    await workers[0]?.terminate();
    await until(() => interrupted.failed, "the failure");
    expect(interrupted.parts).toHaveLength(1);
    expect(host.running).toBe(false);

    const next = ask(host, repository.root, query, { autoNext: true });
    await until(() => finished(next), "the next answer");
    expect(next.failed).toBe(false);
    expect(workers).toHaveLength(2);
    expect(next.parts.map((part) => part.body).join("")).toBe((await direct(repository.root, query)).text);
  });

  it("stops after the idle time and starts again for the next query", async () => {
    const repository = repositoryWithBigDiff();
    const workers: Worker[] = [];
    const host = workerHost({ idleMs: 150, onWorkerStarted: (worker) => workers.push(worker) });
    const first = ask(host, repository.root, { kind: "probe" }, { autoNext: true });
    await until(() => finished(first), "the first answer");
    expect(host.running).toBe(true);
    await until(() => !host.running, "the idle stop", 5_000);

    const second = ask(host, repository.root, { kind: "probe" }, { autoNext: true });
    await until(() => finished(second), "the second answer");
    expect(workers).toHaveLength(2);
  });

  it("does not stop while an answer is waiting for its next part", async () => {
    const repository = repositoryWithBigDiff();
    const host = workerHost({ idleMs: 100 });
    const answer = ask(host, repository.root, { kind: "diff", scope: { kind: "uncommitted" }, repository: GIT });
    await until(() => answer.parts.length === 1, "the first part");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(host.running).toBe(true);
    answer.handle.next();
    await until(() => answer.parts.length === 2, "the second part");
  });
});

describe("git processes of a repository query", () => {
  it("end when the query is cancelled", async () => {
    const repository = createRepository();
    cleanups.push(() => repository.cleanUp());
    repository.write("a.txt", "a\n");
    repository.commitAll("one");
    repository.write("a.txt", "b\n");
    const hung = hangEveryGitCommand(repository);
    const host = workerHost();
    const answer = ask(host, repository.root, { kind: "workingTreeSummary", repository: GIT });
    await until(() => hung.pids().length > 0, "git to start");
    const pids = hung.pids();
    expect(pids.every(isAlive)).toBe(true);

    answer.handle.cancel();
    await until(() => pids.every((pid) => !isAlive(pid)), "git to end", 10_000);
    expect(answer.parts).toEqual([]);
    expect(answer.failed).toBe(false);
  });

  it("end when the worker dies without a shutdown, which left them running", async () => {
    const repository = createRepository();
    cleanups.push(() => repository.cleanUp());
    repository.write("a.txt", "a\n");
    repository.commitAll("one");
    repository.write("a.txt", "b\n");
    const hung = hangEveryGitCommand(repository);
    const workers: Worker[] = [];
    const host = workerHost({ onWorkerStarted: (worker) => workers.push(worker) });
    const answer = ask(host, repository.root, { kind: "workingTreeSummary", repository: GIT });
    await until(() => hung.pids().length > 0, "git to start");
    const pids = hung.pids();
    expect(pids.every(isAlive)).toBe(true);

    // The same end the OS gives a worker that runs out of memory: no shutdown message, no chance to clean up.
    await workers[0]?.terminate();

    await until(() => answer.failed, "the query to fail");
    await until(() => pids.every((pid) => !isAlive(pid)), "git to end", 10_000);
  });

  it("end when the Host shuts down, and the query in flight fails", async () => {
    const repository = createRepository();
    cleanups.push(() => repository.cleanUp());
    repository.write("a.txt", "a\n");
    repository.commitAll("one");
    repository.write("a.txt", "b\n");
    const hung = hangEveryGitCommand(repository);
    const host = workerHost();
    const answer = ask(host, repository.root, { kind: "workingTreeSummary", repository: GIT });
    await until(() => hung.pids().length > 0, "git to start");
    const pids = hung.pids();

    await host.shutdown(5_000);
    expect(pids.every((pid) => !isAlive(pid))).toBe(true);
    expect(answer.failed).toBe(true);

    const late = ask(host, repository.root, { kind: "probe" });
    await until(() => late.failed, "a query after shutdown to fail");
  });
});
