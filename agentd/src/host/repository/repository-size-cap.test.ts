import { afterEach, describe, expect, it } from "vitest";
import { createRepository, type TestRepository } from "../__tests__/repository-fixture.js";
import { readUntrackedFile } from "./plain-files.js";
import { ProcessRunner } from "./process-runner.js";
import { queryRepository } from "./repository-service.js";
import type { RepositoryQuery } from "./repository-types.js";

// A query stops as soon as the text it has gathered passes the document limit, instead of building the
// whole answer first. The files it reads are the observable part: the ones past the limit are not read.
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
  return opened.filter((file) => file.startsWith(`${repository.root}/untracked/`)).length;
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

describe("a query whose text passes the document limit", () => {
  it("answers resultTooLarge without reading the untracked files past the limit", async () => {
    const repository = repositoryWithCommit();
    const total = 100;
    for (let index = 0; index < total; index += 1) repository.write(`untracked/f${String(index).padStart(3, "0")}.txt`, `${"x".repeat(1_000)}\n`);

    const answer = await ask(repository, { kind: "diff", scope: { kind: "uncommitted" } }, 10_000);

    expect(answer).toMatchObject({ kind: "diff", error: { code: "resultTooLarge" } });
    const read = untrackedReads(repository);
    // About ten files fill the limit; the reads that were already running when it passed still finish.
    expect(read).toBeGreaterThan(0);
    expect(read).toBeLessThan(30);
  });

  it("reads every untracked file when the answer fits", async () => {
    const repository = repositoryWithCommit();
    for (let index = 0; index < 20; index += 1) repository.write(`untracked/f${String(index).padStart(3, "0")}.txt`, "small\n");

    const answer = await ask(repository, { kind: "diff", scope: { kind: "uncommitted" } }, 10_000);

    expect(answer).toMatchObject({ kind: "diff", files: expect.any(Array) });
    expect(untrackedReads(repository)).toBe(20);
  });

  it("answers resultTooLarge for a patch, a file listing, and a file read that are over it", async () => {
    const repository = repositoryWithCommit();
    repository.write("tracked.txt", `${"changed line\n".repeat(200)}`);
    for (let index = 0; index < 100; index += 1) repository.write(`dir/file-${index}.txt`, "x\n");
    repository.write("big.txt", `${"y".repeat(5_000)}\n`);

    expect(await ask(repository, { kind: "diff", scope: { kind: "uncommitted" } }, 1_000)).toMatchObject({ error: { code: "resultTooLarge" } });
    expect(await ask(repository, { kind: "files" }, 500)).toMatchObject({ kind: "files", error: { code: "resultTooLarge" } });
    expect(await ask(repository, { kind: "file", path: "big.txt" }, 1_000)).toMatchObject({ kind: "file", error: { code: "resultTooLarge" } });
    expect(await ask(repository, { kind: "file", path: "tracked.txt" }, 100_000)).toMatchObject({ kind: "file", state: "text" });
  });
});
