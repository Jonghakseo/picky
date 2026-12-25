import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProcessRunner, type ProcessRequest, type ProcessResult } from "./process-runner.js";
import { serializeRepositoryDocument } from "./repository-document.js";
import { queryRepository, runRepositoryRemote } from "./repository-service.js";
import type { RepositoryFacts, RepositoryProcessRunner, RepositoryQuery } from "./repository-types.js";
import { canCreateSymlinks, clearGitLocalEnvironment, ScenarioWorkspace, type ScenarioFile } from "./__tests__/scenario-workspace.js";

// A run inside a git hook or a linked worktree must not reach this repository.
clearGitLocalEnvironment();

// The scenario files (repository-scenarios.test.ts) pin what the service answers. These tests cover
// the service's own decisions: stable fingerprints, what an unusual end of a git process does to an
// answer, and push and pull.

// Most tests build a repository from many git processes, which are slow to start on Windows.
vi.setConfig({ testTimeout: 30_000 });

const cleanups: Array<() => void | Promise<void>> = [];

/** What a client's probe answers for these repositories (no remote, so no base) and for a plain folder. */
const GIT: RepositoryFacts = { isGitRepository: true };
const PLAIN: RepositoryFacts = { isGitRepository: false };

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function workspaceFor(scenario: ScenarioFile): ScenarioWorkspace {
  const workspace = new ScenarioWorkspace(scenario);
  // Nothing in these tests may touch a repository outside its own temporary folder.
  expect(workspace.root.startsWith(realpathSync.native(tmpdir()))).toBe(true);
  workspace.prepare();
  cleanups.push(() => workspace.cleanUp());
  return workspace;
}

function build(workspace: ScenarioWorkspace, steps: ScenarioFile["steps"]): void {
  steps.forEach((step, index) => workspace.perform(step, index));
}

function realRunner(options: ConstructorParameters<typeof ProcessRunner>[0] = {}): ProcessRunner {
  const runner = new ProcessRunner(options);
  cleanups.push(() => runner.killAll());
  return runner;
}

/** A runner that answers every request with the same canned result. */
function stubRunner(result: Partial<ProcessResult>): RepositoryProcessRunner {
  return {
    run: async () => ({
      exitCode: 0,
      signal: null,
      stdout: new Uint8Array(0),
      stderr: "",
      timedOut: false,
      cancelled: false,
      outputTruncated: false,
      ...result,
    }),
  };
}

/** A real runner whose processes start and finish after random delays, so completion order differs between reads. */
function jitteredRunner(real: ProcessRunner): RepositoryProcessRunner {
  const pause = () => new Promise((resolve) => setTimeout(resolve, Math.random() * 15));
  return {
    run: async (request: ProcessRequest) => {
      await pause();
      const result = await real.run(request);
      await pause();
      return result;
    },
  };
}

const ALL_QUERIES: RepositoryQuery[] = [
  { kind: "summary" },
  { kind: "probe" },
  { kind: "diff", scope: { kind: "uncommitted" }, repository: GIT },
  { kind: "diff", scope: { kind: "branch" }, repository: GIT },
  { kind: "commits", repository: GIT },
  { kind: "commitHashes", repository: GIT },
  { kind: "branches", repository: GIT },
  { kind: "workingTreeSummary", repository: GIT },
  { kind: "files", repository: GIT },
  { kind: "file", path: "tracked-0.txt", repository: GIT },
  { kind: "file", path: "untracked/f000.txt", repository: GIT },
];

async function fingerprints(runner: RepositoryProcessRunner, cwd: string): Promise<string[]> {
  const result: string[] = [];
  for (const query of ALL_QUERIES) {
    const answer = await queryRepository({ runner }, cwd, query);
    result.push(serializeRepositoryDocument(answer).fingerprint);
  }
  return result;
}

describe("fingerprints", () => {
  // Every query kind runs twice against real git, and the diffs read several hundred files. During a release's test:ci at
  // load average 60 it took 6.2 s, past the 5 s default, so it gets a budget sized for a busy machine.
  it("are equal for two reads of an unchanged repository with several hundred untracked files", async () => {
    const workspace = workspaceFor({
      steps: [
        { op: "write", path: "tracked-0.txt", text: "zero\n" },
        { op: "write", path: "tracked-1.txt", text: "one\n" },
        { op: "git", args: ["remote", "add", "origin", "$PARENT/nowhere.git"] },
        { op: "commit", message: "base" },
        { op: "write", path: "tracked-0.txt", text: "zero\nchanged\n" },
        { op: "writeMany", pattern: "untracked/f%03d.txt", count: 300, text: "line a\nline b\n" },
        { op: "write", path: "untracked/big.txt", text: "x".repeat(300_000) },
      ],
    });
    build(workspace, workspace.scenarioSteps());
    const runner = jitteredRunner(realRunner());

    const first = await fingerprints(runner, workspace.root);
    const second = await fingerprints(runner, workspace.root);

    expect(second).toEqual(first);
    // Not an artifact of every answer being an error: the working-tree diff lists all 301 untracked files.
    const diff = await queryRepository({ runner }, workspace.root, { kind: "diff", scope: { kind: "uncommitted" }, repository: GIT });
    expect("files" in diff ? diff.files.length : 0).toBe(302);
  }, 30_000);

  it("change when the repository changes", async () => {
    const workspace = workspaceFor({ steps: [{ op: "write", path: "a.txt", text: "a\n" }, { op: "commit", message: "base" }] });
    build(workspace, workspace.scenarioSteps());
    const runner = realRunner();
    const read = async () => serializeRepositoryDocument(await queryRepository({ runner }, workspace.root, { kind: "diff", scope: { kind: "uncommitted" }, repository: GIT }));

    const before = await read();
    writeFileSync(path.join(workspace.root, "a.txt"), "a\nb\n");
    expect((await read()).fingerprint).not.toBe(before.fingerprint);
  });

  it("do not depend on the order of an object's keys", () => {
    const one = serializeRepositoryDocument({ kind: "workingTreeSummary", filesChanged: 1, additions: 2, deletions: 3 });
    const other = serializeRepositoryDocument({ deletions: 3, additions: 2, filesChanged: 1, kind: "workingTreeSummary" });
    expect(other.fingerprint).toBe(one.fingerprint);
  });
});

describe("answers too large to send", () => {
  it("become resultTooLarge when the text passes the limit", () => {
    const document = { kind: "files", paths: Array.from({ length: 100 }, (_, index) => `folder/file-${index}.txt`), isTruncated: false } as const;

    const small = serializeRepositoryDocument(document, 200);
    expect(small.document).toMatchObject({ kind: "files", error: { code: "resultTooLarge" } });
    expect(JSON.parse(small.text)).toEqual(small.document);

    const fits = serializeRepositoryDocument(document, Buffer.byteLength(small.text) + 10_000);
    expect(fits.document).toBe(document);
  });

  it("are never built from a git output the runner cut at its cap", async () => {
    const workspace = workspaceFor({ steps: [{ op: "write", path: "a.txt", text: "a\n" }, { op: "commit", message: "base" }] });
    build(workspace, workspace.scenarioSteps());
    const real = realRunner();
    // Everything the review lane prints is reported as cut, but the probe's own commands must still run.
    const runner: RepositoryProcessRunner = {
      run: async (request) => {
        const result = await real.run(request);
        return request.args.includes("diff") ? { ...result, outputTruncated: true } : result;
      },
    };

    const diff = await queryRepository({ runner }, workspace.root, { kind: "diff", scope: { kind: "uncommitted" }, repository: GIT });

    expect(diff).toMatchObject({ kind: "diff", error: { code: "resultTooLarge" } });
    expect(diff).not.toHaveProperty("files");
  });
});

describe("a git process that does not end normally", () => {
  const folder = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "picky-repository-service-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  };

  it.each([
    ["a timeout", { timedOut: true }, /timed out/],
    ["a cancellation", { cancelled: true }, /cancelled/],
    ["a process that cannot start", { spawnError: "spawn git ENOENT" }, /ENOENT/],
  ] as const)("is gitFailed for %s, not a partial answer", async (_name, result, message) => {
    for (const query of [{ kind: "summary" }, { kind: "probe" }, { kind: "branches", repository: GIT }] as const) {
      const answer = await queryRepository({ runner: stubRunner(result) }, folder(), query);
      expect(answer).toMatchObject({ kind: query.kind, error: { code: "gitFailed" } });
      expect(JSON.stringify(answer)).toMatch(message);
    }
  });

  it("is given up on after five seconds for the dock chip and thirty for the review window", async () => {
    const budgets = async (query: RepositoryQuery): Promise<number[]> => {
      const seen = new Set<number>();
      const stub = stubRunner({ stdout: Buffer.from("true\n") });
      await queryRepository({ runner: { run: (request) => { seen.add(request.timeoutMs); return stub.run(request); } } }, folder(), query);
      return [...seen];
    };
    expect(await budgets({ kind: "summary" })).toEqual([5_000]);
    expect(await budgets({ kind: "diff", scope: { kind: "uncommitted" }, repository: GIT })).toEqual([30_000]);
  });

  it("answers gitFailed for a query that was cancelled before it started", async () => {
    const controller = new AbortController();
    controller.abort();
    const answer = await queryRepository({ runner: realRunner(), signal: controller.signal }, folder(), { kind: "probe" });
    expect(answer).toMatchObject({ kind: "probe", error: { code: "gitFailed", message: expect.stringContaining("cancelled") } });
  });
});

describe("a HEAD git fails to read", () => {
  /** Real git, but the first `failures` questions for HEAD's commit end the way an unreadable reference does. */
  const unreadable = (real: ProcessRunner, failures: number): RepositoryProcessRunner => ({
    run: async (request) => {
      const result = await real.run(request);
      return request.args.join(" ") === "rev-parse --verify --quiet HEAD" && failures-- > 0 ? { ...result, exitCode: 1, stdout: new Uint8Array(0) } : result;
    },
  });
  const uncommitted: RepositoryQuery = { kind: "diff", scope: { kind: "uncommitted" }, repository: GIT };
  const summary: RepositoryQuery = { kind: "workingTreeSummary", repository: GIT };

  it("is asked for again, and never answered with every file as added", async () => {
    const workspace = workspaceFor({ steps: [{ op: "write", path: "a.txt", text: "a\n" }, { op: "commit", message: "base", label: "base" }] });
    build(workspace, workspace.scenarioSteps());
    const real = realRunner();
    expect(await queryRepository({ runner: unreadable(real, 1) }, workspace.root, uncommitted)).toMatchObject({ kind: "diff", files: [] });
    expect(await queryRepository({ runner: unreadable(real, 1) }, workspace.root, summary)).toMatchObject({ filesChanged: 0, additions: 0 });
    for (const query of [uncommitted, summary]) {
      expect(await queryRepository({ runner: unreadable(real, 9) }, workspace.root, query)).toMatchObject({ error: { code: "gitFailed", message: "git could not read HEAD" } });
    }
  });

  it("is an empty tree while the branch has no commit", async () => {
    const workspace = workspaceFor({ steps: [{ op: "write", path: "a.txt", text: "a\n" }] });
    build(workspace, workspace.scenarioSteps());
    expect(await queryRepository({ runner: realRunner() }, workspace.root, uncommitted)).toMatchObject({ files: [{ path: "a.txt", status: "added" }] });
  });
});

describe("revisions typed by a client", () => {
  it("cannot reach git as an option", async () => {
    const workspace = workspaceFor({ steps: [{ op: "write", path: "a.txt", text: "a\n" }, { op: "commit", message: "base", label: "base" }] });
    build(workspace, workspace.scenarioSteps());
    const runner = realRunner();
    const leak = path.join(workspace.parent, "leak.patch");

    const answers = await Promise.all([
      queryRepository({ runner }, workspace.root, { kind: "diff", scope: { kind: "range", from: workspace.substitute("$base"), to: `--output=${leak}` }, repository: GIT }),
      queryRepository({ runner }, workspace.root, { kind: "diff", scope: { kind: "commit", hash: `--output=${leak}` }, repository: GIT }),
      queryRepository({ runner }, workspace.root, { kind: "file", path: "a.txt", revision: { kind: "commit", hash: `--output=${leak}` }, repository: GIT }),
      queryRepository({ runner }, workspace.root, { kind: "files", revision: { kind: "commit", hash: `--output=${leak}` }, repository: GIT }),
    ]);

    expect(answers[0]).toMatchObject({ error: { code: "gitFailed" } });
    expect(answers[1]).toMatchObject({ error: { code: "gitFailed" } });
    expect(answers[2]).toEqual({ kind: "file", state: "missing" });
    expect(answers[3]).toEqual({ kind: "files", paths: [], isTruncated: false });
    expect(existsSync(leak)).toBe(false);
  });
});

describe("a query that names its repository", () => {
  /** Counts the git processes a query starts, and lets them run for real. */
  function countingRunner(): { runner: RepositoryProcessRunner; started: Array<readonly string[]> } {
    const real = realRunner();
    const started: Array<readonly string[]> = [];
    return {
      started,
      runner: {
        run: (request: ProcessRequest) => {
          started.push(request.args);
          return real.run(request);
        },
      },
    };
  }

  function committedRepository(): ScenarioWorkspace {
    const workspace = workspaceFor({ steps: [{ op: "write", path: "a.txt", text: "a\n" }, { op: "commit", message: "base", label: "base" }] });
    build(workspace, workspace.scenarioSteps());
    return workspace;
  }

  // A probe is five git processes and the review window asks seven questions in a row, so a query that looks the repository up
  // again made the window open up to 59 % slower on small repositories. The process count is the contract here.
  // parity: P06-019
  it("starts no git to find the repository: a working-tree file read starts none, a file listing only its ls-files", async () => {
    const workspace = committedRepository();
    const { runner, started } = countingRunner();

    const file = await queryRepository({ runner }, workspace.root, { kind: "file", path: "a.txt", repository: GIT });
    expect(file).toMatchObject({ kind: "file", state: "text", lines: ["a"] });
    expect(started).toEqual([]);

    const files = await queryRepository({ runner }, workspace.root, { kind: "files", repository: GIT });
    expect(files).toEqual({ kind: "files", paths: ["a.txt"], isTruncated: false });
    expect(started).toHaveLength(1);
    expect(started[0]).toContain("ls-files");
  });

  it("answers folderMissing for a folder that is gone, without starting git", async () => {
    const workspace = committedRepository();
    const { runner, started } = countingRunner();

    const answer = await queryRepository({ runner }, path.join(workspace.parent, "gone"), { kind: "branches", repository: GIT });

    expect(answer).toMatchObject({ kind: "branches", error: { code: "folderMissing" } });
    expect(started).toEqual([]);
  });

  it.each([
    ["a base ref that is an option", { isGitRepository: true, baseRef: "--output=/tmp/leak" }],
    ["a base ref that names a range", { isGitRepository: true, baseRef: "main..other" }],
    ["a base ref with a space", { isGitRepository: true, baseRef: "origin/ma in" }],
    ["a base ref with a control character", { isGitRepository: true, baseRef: "origin/main\n--stat" }],
    ["a base commit that is not an object hash", { isGitRepository: true, baseCommit: "origin/main" }],
    ["a base commit that is an option", { isGitRepository: true, baseCommit: "--output=/tmp/leak" }],
  ] as Array<[string, RepositoryFacts]>)("refuses %s as gitFailed before git starts", async (_name, facts) => {
    const workspace = committedRepository();
    const { runner, started } = countingRunner();

    const answers = await Promise.all([
      queryRepository({ runner }, workspace.root, { kind: "diff", scope: { kind: "branch" }, repository: facts }),
      queryRepository({ runner }, workspace.root, { kind: "commits", repository: facts }),
      queryRepository({ runner }, workspace.root, { kind: "file", path: "a.txt", repository: facts }),
    ]);

    for (const answer of answers) expect(answer).toMatchObject({ error: { code: "gitFailed", message: expect.stringContaining("bad revision") } });
    expect(started).toEqual([]);
  });

  it.each(["--output=/tmp/leak", "a..b", "a b", "a\u0007b"])("refuses the branch name %j as gitFailed before git starts", async (branch) => {
    const workspace = committedRepository();
    const { runner, started } = countingRunner();

    const answers = await Promise.all([
      queryRepository({ runner }, workspace.root, { kind: "commits", branch, repository: GIT }),
      queryRepository({ runner }, workspace.root, { kind: "commitHashes", branch, repository: GIT }),
    ]);

    for (const answer of answers) expect(answer).toMatchObject({ error: { code: "gitFailed" } });
    expect(started).toEqual([]);
  });

  it("measures the current branch from the base commit the client names", async () => {
    const workspace = workspaceFor({
      steps: [
        { op: "write", path: "a.txt", text: "a\n" },
        { op: "commit", message: "base", label: "base" },
        { op: "write", path: "b.txt", text: "b\n" },
        { op: "commit", message: "new work", label: "work" },
      ],
    });
    build(workspace, workspace.scenarioSteps());
    const baseCommit = workspace.substitute("$base");

    const answer = await queryRepository({ runner: realRunner() }, workspace.root, {
      kind: "commits",
      repository: { isGitRepository: true, baseCommit },
    });

    expect(answer).toMatchObject({ kind: "commits" });
    const commits = "commits" in answer ? answer.commits : [];
    expect(commits.map((commit) => [commit.subject, commit.isInBase])).toEqual([
      ["new work", false],
      ["base", true],
    ]);
  });
});

describe("a folder that is not a repository", () => {
  it("is listed with names as the filesystem holds them, skipping hidden and heavy folders", async () => {
    // A Windows user without Developer Mode cannot make the link; the rest of the listing is the same.
    const symlinks = canCreateSymlinks();
    const workspace = workspaceFor({
      repository: "plain",
      steps: [
        { op: "write", path: "\u00dcn\u00ef/c.txt", text: "c\n" },
        { op: "write", path: "a.txt", text: "a\n" },
        { op: "write", path: "node_modules/x.js", text: "x\n" },
        { op: "write", path: "src/build/inner.txt", text: "i\n" },
        { op: "write", path: "build", text: "a file named build is a file\n" },
        { op: "write", path: ".hidden/h.txt", text: "h\n" },
        ...(symlinks ? [{ op: "symlink", path: "link-to-dir", target: "src" }] : []),
      ],
    });
    build(workspace, workspace.scenarioSteps());

    const answer = await queryRepository({ runner: realRunner() }, workspace.root, { kind: "files", repository: PLAIN });

    expect(answer).toEqual({
      kind: "files",
      paths: ["a.txt", "build", ...(symlinks ? ["link-to-dir"] : []), "\u00dcn\u00ef/c.txt"],
      isTruncated: false,
    });
  });
});

describe("the macOS folder walk", () => {
  const onMac = process.platform === "darwin";
  const plainFolder = (): ScenarioWorkspace => {
    const workspace = workspaceFor({
      repository: "plain",
      steps: [
        { op: "write", path: "a.txt", text: "a\n" },
        { op: "write", path: "src/b.txt", text: "b\n" },
        { op: "write", path: ".hidden.txt", text: "h\n" },
      ],
    });
    build(workspace, workspace.scenarioSteps());
    return workspace;
  };
  const walkerAnswers = (result: Partial<ProcessResult>): RepositoryProcessRunner => {
    const real = realRunner();
    const canned = stubRunner(result);
    return { run: (request) => (request.command === "/usr/bin/find" ? canned.run(request) : real.run(request)) };
  };

  it("falls back to the Node walk when find cannot run", async () => {
    const workspace = plainFolder();
    for (const result of [{ spawnError: "spawn /usr/bin/find ENOENT" }, { exitCode: 64 }]) {
      const answer = await queryRepository({ runner: walkerAnswers(result) }, workspace.root, { kind: "files", repository: PLAIN });
      expect(answer).toEqual({ kind: "files", paths: ["a.txt", "src/b.txt"], isTruncated: false });
    }
  });

  it("leaves out a folder that may not be read, and lists the others", async () => {
    const workspace = plainFolder();
    const closed = path.join(workspace.root, "src");
    // Everyone (S-1-1-0) may not list it, whatever else is allowed.
    const icacls = (...change: string[]) => execFileSync("icacls.exe", [closed, ...change], { stdio: "ignore" });
    if (process.platform === "win32") icacls("/deny", "*S-1-1-0:(RD)");
    else chmodSync(closed, 0o000);
    try {
      const answer = await queryRepository({ runner: walkerAnswers({ spawnError: "spawn /usr/bin/find ENOENT" }) }, workspace.root, { kind: "files", repository: PLAIN });
      expect(answer).toEqual({ kind: "files", paths: ["a.txt"], isTruncated: false });
    } finally {
      if (process.platform === "win32") icacls("/remove:d", "*S-1-1-0");
      else chmodSync(closed, 0o700);
    }
  });

  it.skipIf(!onMac)("lists what find printed when it could not read one folder (exit 1)", async () => {
    const workspace = plainFolder();
    const stdout = Buffer.from("./b.txt\0./a.txt\0");
    const answer = await queryRepository({ runner: walkerAnswers({ exitCode: 1, stdout }) }, workspace.root, { kind: "files", repository: PLAIN });
    expect(answer).toEqual({ kind: "files", paths: ["a.txt", "b.txt"], isTruncated: false });
  });

  it.skipIf(!onMac)("ends the query when find runs out of time, not with half a listing", async () => {
    const workspace = plainFolder();
    const answer = await queryRepository({ runner: walkerAnswers({ timedOut: true }) }, workspace.root, { kind: "files", repository: PLAIN });
    expect(answer).toMatchObject({ kind: "files", error: { code: "gitFailed", message: expect.stringContaining("timed out") } });
  });
});

describe("push and pull", () => {
  /** Git without the developer's configuration and without any prompt. */
  function hermeticEnvironment(): NodeJS.ProcessEnv {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
    return { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
  }

  it("pushes a commit to a local bare origin", async () => {
    const workspace = workspaceFor({
      steps: [
        { op: "git", args: ["init", "-q", "--bare", "-b", "main", "$ORIGIN"], in: "$PARENT" },
        { op: "write", path: "a.txt", text: "a\n" },
        { op: "commit", message: "first" },
        { op: "git", args: ["remote", "add", "origin", "$ORIGIN"] },
        { op: "git", args: ["push", "-q", "-u", "origin", "main"] },
        { op: "write", path: "b.txt", text: "b\n" },
        { op: "commit", message: "second", label: "second" },
      ],
    });
    build(workspace, workspace.scenarioSteps());
    const origin = path.join(workspace.parent, "origin.git");
    expect(workspace.git(["rev-parse", "main"], origin).trim()).not.toBe(workspace.substitute("$second"));

    const result = await runRepositoryRemote({ runner: realRunner({ baseEnv: hermeticEnvironment }) }, workspace.root, "push");

    expect(result.exitCode).toBe(0);
    expect(workspace.git(["rev-parse", "main"], origin).trim()).toBe(workspace.substitute("$second"));
  });

  it("reports git's message when a pull fails", async () => {
    const workspace = workspaceFor({
      steps: [
        { op: "write", path: "a.txt", text: "a\n" },
        { op: "commit", message: "first" },
        { op: "git", args: ["remote", "add", "origin", "$PARENT/does-not-exist.git"] },
        { op: "git", args: ["config", "branch.main.remote", "origin"] },
        { op: "git", args: ["config", "branch.main.merge", "refs/heads/main"] },
      ],
    });
    build(workspace, workspace.scenarioSteps());

    const result = await runRepositoryRemote({ runner: realRunner({ baseEnv: hermeticEnvironment }) }, workspace.root, "pull");

    expect(result.exitCode).toBeGreaterThan(0);
    expect(result.output).toContain("does-not-exist.git");
    expect(result.output).toMatch(/does not appear to be a git repository/);
  });

  // parity: P23-246
  it("is exit code -1 with the reason when git cannot run", async () => {
    const result = await runRepositoryRemote({ runner: stubRunner({ spawnError: "spawn git ENOENT" }) }, tmpdir(), "push");
    expect(result).toEqual({ exitCode: -1, output: "spawn git ENOENT" });
  });
});
