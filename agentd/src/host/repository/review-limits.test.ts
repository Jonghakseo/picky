import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { createRepository } from "../__tests__/repository-fixture.js";
import { listPlainFolder } from "./plain-files.js";
import { ProcessRunner } from "./process-runner.js";
import { queryRepository } from "./repository-service.js";
import type { RepositoryQuery } from "./repository-types.js";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// The review window names these numbers to the user, so they are written out here and not taken from the code.
// parity: P06-031
it("cuts what the review window shows at the sizes it names, and says that it did", async () => {
  const repository = createRepository();
  const runner = new ProcessRunner();
  cleanups.push(() => repository.cleanUp(), () => runner.killAll());
  // 101 commits in one git process: each start is slow on Windows.
  const commits = Array.from({ length: 101 }, (_, index) => `commit refs/heads/main\ncommitter T <t@example.com> ${1_700_000_000 + index} +0000\ndata 1\n${index % 10}\n`);
  execFileSync("git", ["-C", repository.root, "fast-import", "--quiet"], { input: commits.join("") });
  const ask = (query: RepositoryQuery) => queryRepository({ runner }, repository.root, query);
  const line = `${"x".repeat(63)}\n`;
  const [viewed, untracked] = [2 * 1024 * 1024, 1024 * 1024];

  expect((await ask({ kind: "commits", repository: { isGitRepository: true } }) as { commits: unknown[] }).commits).toHaveLength(100);

  const linesOf = async (file: string) => await ask({ kind: "file", path: file, repository: { isGitRepository: true } }) as { lines: string[]; isTruncated: boolean };
  writeFileSync(path.join(repository.root, "fits.txt"), line.repeat(viewed / 64));
  writeFileSync(path.join(repository.root, "large.txt"), line.repeat(viewed / 64 + 1));
  expect((await linesOf("fits.txt")).isTruncated).toBe(false);
  const large = await linesOf("large.txt");
  expect([large.isTruncated, large.lines.join("\n").length <= viewed, large.lines.length]).toEqual([true, true, viewed / 64]);

  const diff = await ask({ kind: "diff", scope: { kind: "uncommitted" }, repository: { isGitRepository: true } }) as { files: { path: string; additions: number }[] };
  expect(diff.files.map(({ path: file, additions }) => [file, additions])).toEqual([["fits.txt", untracked / 64], ["large.txt", untracked / 64]]);
}, 60_000);

// parity: P06-031
it.runIf(process.platform !== "win32")("lists at most 50,000 files of a folder", async () => {
  const printed = Buffer.from(Array.from({ length: 50_001 }, (_, index) => `./${index}\0`).join(""));
  const run = async () => ({ exitCode: 0, signal: null, stdout: printed, stderr: "", timedOut: false, cancelled: false, outputTruncated: false });
  const { paths, isTruncated } = await listPlainFolder("/folder", { runner: { run } });
  expect([paths.length, isTruncated]).toEqual([50_000, true]);
});
