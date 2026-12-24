import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRepository, type TestRepository } from "../__tests__/repository-fixture.js";
import { listPlainFolder, MAX_LISTED_FILES, readUntrackedFile } from "./plain-files.js";
import { ProcessRunner, type ProcessResult } from "./process-runner.js";
import { queryRepository } from "./repository-service.js";
import type { RepositoryFacts, RepositoryQuery } from "./repository-types.js";

// A query stops as soon as the text it has gathered passes the document limit, instead of building the
// whole answer first. The files it reads are the observable part: the ones past the limit are not read.
const GIT: RepositoryFacts = { isGitRepository: true };
const cleanups: Array<() => void | Promise<void>> = [];
/** Every untracked file the service asked to read, in the order it asked. */
const opened: string[] = [];
afterEach(async () => {
  opened.length = 0;
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function repositoryWithCommit(): TestRepository {
  const repository = createRepository();
  cleanups.push(() => repository.cleanUp());
  repository.write("tracked.txt", "one\n");
  repository.commitAll("one");
  return repository;
}

/** Untracked files this repository's query opened (reads of an earlier test's repository may still be finishing). */
function untrackedReads(repository: TestRepository): number {
  return opened.filter((file) => file.startsWith(path.join(repository.root, "untracked") + path.sep)).length;
}

async function ask(repository: TestRepository, query: RepositoryQuery, maxDocumentBytes: number) {
  const runner = new ProcessRunner();
  cleanups.push(() => runner.killAll());
  const counting = async (absolutePath: string) => {
    opened.push(absolutePath);
    return readUntrackedFile(absolutePath);
  };
  return queryRepository({ runner, maxDocumentBytes, readUntrackedFile: counting }, repository.root, query);
}

describe("a folder listing cut at its file cap", () => {
  // Like Swift, the listing keeps the first files the walk meets. The walk is stopped once it has printed one file past the
  // cap, but more may be in the pipe by then; they must not change the answer, or the review window's change check would
  // see a new listing on every read.
  it.runIf(process.platform === "darwin")("keeps the first files in walk order, whatever was printed after them", async () => {
    const walked = Array.from({ length: MAX_LISTED_FILES + 1 }, (_, index) => `walked/${String(index).padStart(6, "0")}.txt`);
    // These sort before every walked name, so a cut taken after sorting would keep them.
    const printedLate = ["a-printed-after-the-cut.txt", "b-printed-after-the-cut.txt"];
    const listing = (printed: readonly string[]) => listPlainFolder("/folder", { runner: { run: async () => stoppedWalk(printed) } });

    const stoppedRightAway = await listing(walked);
    const stoppedLater = await listing([...walked, ...printedLate]);

    expect(stoppedLater).toEqual(stoppedRightAway);
    expect(stoppedRightAway).toEqual({ paths: walked.slice(0, MAX_LISTED_FILES), isTruncated: true });
  });
});

/** What the runner returns for a folder walk it stopped at the record cap: `find` prints `./`-prefixed, NUL-ended paths. */
function stoppedWalk(paths: readonly string[]): ProcessResult {
  return {
    exitCode: null,
    signal: "SIGTERM",
    stdout: Buffer.from(paths.map((walkedPath) => `./${walkedPath}\0`).join("")),
    stderr: "",
    timedOut: false,
    cancelled: false,
    outputTruncated: true,
  };
}

describe("a query whose text passes the document limit", () => {
  it("answers resultTooLarge without reading the untracked files past the limit", async () => {
    const repository = repositoryWithCommit();
    const total = 100;
    for (let index = 0; index < total; index += 1) repository.write(`untracked/f${String(index).padStart(3, "0")}.txt`, `${"x".repeat(1_000)}\n`);

    const answer = await ask(repository, { kind: "diff", scope: { kind: "uncommitted" }, repository: GIT }, 10_000);

    expect(answer).toMatchObject({ kind: "diff", error: { code: "resultTooLarge" } });
    const read = untrackedReads(repository);
    // About ten files fill the limit; the reads that were already running when it passed still finish.
    expect(read).toBeGreaterThan(0);
    expect(read).toBeLessThan(30);
  });

  it("reads every untracked file when the answer fits", async () => {
    const repository = repositoryWithCommit();
    for (let index = 0; index < 20; index += 1) repository.write(`untracked/f${String(index).padStart(3, "0")}.txt`, "small\n");

    const answer = await ask(repository, { kind: "diff", scope: { kind: "uncommitted" }, repository: GIT }, 10_000);

    expect(answer).toMatchObject({ kind: "diff", files: expect.any(Array) });
    expect(untrackedReads(repository)).toBe(20);
  });

  it("answers resultTooLarge for a patch, a file listing, and a file read that are over it", async () => {
    const repository = repositoryWithCommit();
    repository.write("tracked.txt", `${"changed line\n".repeat(200)}`);
    for (let index = 0; index < 100; index += 1) repository.write(`dir/file-${index}.txt`, "x\n");
    repository.write("big.txt", `${"y".repeat(5_000)}\n`);

    expect(await ask(repository, { kind: "diff", scope: { kind: "uncommitted" }, repository: GIT }, 1_000)).toMatchObject({ error: { code: "resultTooLarge" } });
    expect(await ask(repository, { kind: "files", repository: GIT }, 500)).toMatchObject({ kind: "files", error: { code: "resultTooLarge" } });
    expect(await ask(repository, { kind: "file", path: "big.txt", repository: GIT }, 1_000)).toMatchObject({ kind: "file", error: { code: "resultTooLarge" } });
    expect(await ask(repository, { kind: "file", path: "tracked.txt", repository: GIT }, 100_000)).toMatchObject({ kind: "file", state: "text" });
  });
});
