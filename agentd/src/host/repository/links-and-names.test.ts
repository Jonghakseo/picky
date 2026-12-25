/**
 * What the recorded scenarios (`__tests__/repository-scenarios.test.ts`) cannot build where a user may not make symbolic links and a file
 * name may not hold `"` or `\`, which is Windows: here the same questions about what every system can hold.
 */
import { lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { linkFolder } from "../../__tests__/test-links.js";
import { createRepository, type TestRepository } from "../__tests__/repository-fixture.js";
import { ProcessRunner } from "./process-runner.js";
import { queryRepository } from "./repository-service.js";
import type { RepositoryDiffScope, RepositoryQuery } from "./repository-types.js";

vi.setConfig({ testTimeout: 60_000 });

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function repository(): TestRepository {
  const made = createRepository();
  cleanups.push(() => made.cleanUp());
  return made;
}

/** Asks about a folder, as a Git repository unless told otherwise. */
function asking(root: string, isGitRepository = true) {
  const runner = new ProcessRunner();
  cleanups.push(() => runner.killAll());
  return (query: Record<string, unknown>) => queryRepository({ runner }, root, { repository: { isGitRepository }, ...query } as RepositoryQuery);
}

const uncommitted: { kind: "diff"; scope: RepositoryDiffScope } = { kind: "diff", scope: { kind: "uncommitted" } };

describe("file names a shell or Git would write differently", () => {
  const names = ["100% %PATH% ^&!.txt", "[a] (b)#'c'.txt", "café.txt", "sp ace/inner file.txt", "한글 폴더/보고서.txt"];

  it("come out of every answer as they are", async () => {
    const { root, write, commitAll } = repository();
    for (const name of names) write(name, `${name}\n`);
    commitAll("base");
    for (const name of names) write(name, `${name}\nmore\n`);
    write("새 파일 {1}.txt", "new\n");
    const ask = asking(root);

    const diff = await ask(uncommitted) as { files: Array<{ path: string; status: string; additions: number }> };
    expect(diff.files.map(({ path: file, status, additions }) => [file.normalize("NFC"), status, additions]).sort()).toEqual([...names.map((name) => [name, "modified", 1]), ["새 파일 {1}.txt", "added", 1]].sort());
    expect((await ask({ kind: "files" }) as { paths: string[] }).paths.map((file) => file.normalize("NFC")).sort()).toEqual([...names, "새 파일 {1}.txt"].sort());
    for (const name of names) expect(await ask({ kind: "file", path: name })).toMatchObject({ state: "text", lines: [name, "more"] });
  });
});

describe("a link in a repository", () => {
  // On Windows a user links folders with a junction, which needs no rights.
  it("to a folder outside shows nothing of what is in there", async () => {
    const { root, write, commitAll } = repository();
    write("sub/x.txt", "x\n");
    commitAll("base");
    const outside = path.join(root, "..", "outside");
    mkdirSync(outside);
    writeFileSync(path.join(outside, "secret.txt"), "a secret line\n");
    linkFolder(outside, path.join(root, "link-out"));
    linkFolder(path.join(root, "sub"), path.join(root, "link-in"));
    const ask = asking(root);

    const diff = await ask(uncommitted) as { files: Array<{ path: string; isUnreadable: boolean; additions: number }> };
    expect(JSON.stringify(diff)).not.toContain("a secret line");
    // Git names the link; Git for Windows walks into a junction and names the files behind it.
    const shown = diff.files.map(({ path: file, isUnreadable, additions }) => [file, isUnreadable, additions]);
    if (process.platform === "win32") expect(shown).toEqual([["link-in/x.txt", false, 1], ["link-out/secret.txt", true, 0]]);
    else expect(shown).toEqual([["link-in", false, 1], ["link-out", false, 1]]);
    const added = shown.reduce((total, [, , additions]) => total + Number(additions), 0);
    expect(await ask({ kind: "workingTreeSummary" })).toMatchObject({ additions: added });
    expect(await ask({ kind: "summary" })).toMatchObject({ insertions: added });
    for (const file of ["link-out", "link-out/secret.txt"]) expect(await ask({ kind: "file", path: file })).toEqual({ kind: "file", state: "unreadable" });
    expect(await ask({ kind: "file", path: "link-in/x.txt" })).toMatchObject({ state: "text", lines: ["x"] });
    expect(await asking(root, false)({ kind: "files" })).toMatchObject({ paths: ["link-in", "link-out", "sub/x.txt"] });
  });

  it("that Git keeps is unchanged as Git checked it out, and its replacement by a file is a change", async () => {
    const { root, git, write, commitAll } = repository();
    write("other.txt", "other\n");
    commitAll("base");
    write("../target", "other.txt");
    git("update-index", "--add", "--cacheinfo", `120000,${git("hash-object", "-w", "../target").trim()},link`);
    git("commit", "-q", "-m", "a link");
    git("checkout", "--", "link");
    const ask = asking(root);

    expect(await ask(uncommitted)).toMatchObject({ files: [] });
    // Without the right to make links, Git for Windows writes a file that holds the link's target.
    const isFile = lstatSync(path.join(root, "link")).isFile();
    expect(await ask({ kind: "file", path: "link" })).toMatchObject({ state: "text", lines: [isFile ? "other.txt" : "other"] });

    rmSync(path.join(root, "link"));
    write("link", "now regular\n");
    expect(await ask(uncommitted)).toMatchObject({ files: [{ path: "link", additions: 1, deletions: 1 }] });
    expect(await ask({ kind: "workingTreeSummary" })).toMatchObject({ filesChanged: 1, additions: 1, deletions: 1 });
  });
});

describe("a folder without Git", () => {
  it("lists and reads its files, and says for everything else that it is no repository", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "picky-plain-folder-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
    for (const file of ["a.txt", "src/b.txt", "node_modules/x.js", ".hidden.txt"]) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), `${file}\n`);
    }
    const ask = asking(root, false);

    expect(await ask({ kind: "probe" })).toMatchObject({ isGitRepository: false });
    for (const query of [{ kind: "summary" }, uncommitted, { kind: "commits" }, { kind: "commitHashes" }, { kind: "workingTreeSummary" }]) expect(await ask(query)).toMatchObject({ kind: query.kind, error: { code: "notGitRepository" } });
    expect(await ask({ kind: "branches" })).toEqual({ kind: "branches", branches: [] });
    expect(await ask({ kind: "files" })).toEqual({ kind: "files", paths: ["a.txt", "src/b.txt"], isTruncated: false });
    for (const file of ["src/b.txt", "node_modules/x.js"]) expect(await ask({ kind: "file", path: file })).toMatchObject({ state: "text", lines: [file] });
    expect(await ask({ kind: "file", path: "missing.txt" })).toEqual({ kind: "file", state: "missing" });
    expect(await ask({ kind: "file", path: "../outside.txt" })).toEqual({ kind: "file", state: "unreadable" });
  });
});
