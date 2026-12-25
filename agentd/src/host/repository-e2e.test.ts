/**
 * The Host's repository queries with a real Host (mock runtime): a client that registers `repository` asks for the answers of the
 * repository service and gets them, cut into parts, from the Host's worker thread. The service's own answers are pinned by
 * `contracts/repository/`; this file is about the transport: the answer reassembles into the document the service produces, other
 * sessions' frames flow while it is sent, two clients do not mix, a cancelled or abandoned query ends its git processes, and a
 * worker that dies or idles out is replaced.
 *
 * Everything is throwaway (`__tests__/real-host.ts`): free ports, a temporary support directory, temporary repositories. It never
 * touches the user's Picky or its support folder.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { bigText, createRepository, hangEveryGitCommand, isAlive, type TestRepository } from "./__tests__/repository-fixture.js";
import { writeFakeCommand } from "./__tests__/fake-command.js";
import { contextPacket, startRealHost, type Frame, type Peer, type RealHost } from "./__tests__/real-host.js";
import { ProcessRunner } from "./repository/process-runner.js";
import { serializeRepositoryDocument } from "./repository/repository-document.js";
import { queryRepository } from "./repository/repository-service.js";
import type { RepositoryFacts, RepositoryQuery } from "./repository/repository-types.js";

const IDLE_MS = 2_000;
let host: RealHost;
const repositories: TestRepository[] = [];

/**
 * A stand-in for the user's `gh`, first on the Host's `PATH`: the PR badge's query never reaches GitHub in a test. It records its
 * folder and arguments, then prints what `mode` holds (`rows` prints the fixture list, `fail` exits 1). While `mode` is `hold` it
 * waits, like a `gh` that waits on GitHub.
 */
const standIn = mkdtempSync(path.join(tmpdir(), "picky-stand-in-gh-"));
const GH_ROWS = [{ number: 7, title: "Stand-in pull request", url: "https://github.com/acme/product/pull/7", state: "OPEN", isDraft: true, headRefName: "feature/x", headRepositoryOwner: { login: "acme" } }];

function writeStandIn(): void {
  writeFileSync(path.join(standIn, "rows.json"), JSON.stringify(GH_ROWS));
  writeFileSync(path.join(standIn, "mode"), "rows");
  // It answers `--version` like a current gh without recording it: the Host reads the version before it chooses a gh (gh-locator.ts).
  writeFakeCommand(standIn, "gh", `import { appendFileSync, readFileSync } from "node:fs";
const file = (name) => ${JSON.stringify(standIn + path.sep)} + name;
const mode = () => readFileSync(file("mode"), "utf8");
const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("gh version 2.103.3 (2026-10-01)");
} else {
  appendFileSync(file("calls"), process.cwd() + "\\n" + args.join(" ") + "\\n");
  while (mode() === "hold") await new Promise((resolve) => setTimeout(resolve, 50));
  if (mode() === "fail") {
    console.error("not logged in");
    process.exitCode = 1;
  } else {
    process.stdout.write(readFileSync(file("rows.json"), "utf8"));
  }
}
`);
}

beforeAll(async () => {
  writeStandIn();
  // A heap this small stops a worker that reads a 19 MB commit; every other answer here is a few MB and fits.
  host = await startRealHost({
    env: { PICKY_REPOSITORY_WORKER_IDLE_MS: String(IDLE_MS), PICKY_REPOSITORY_WORKER_HEAP_MB: "48", PATH: `${standIn}${path.delimiter}${process.env.PATH ?? ""}` },
  });
}, 180_000);

afterAll(async () => {
  await host?.stop();
  rmSync(standIn, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  for (const repository of repositories.splice(0)) repository.cleanUp();
});

const peers: Peer[] = [];
afterEach(() => {
  for (const peer of peers.splice(0)) peer.close();
});

async function client(capabilities: string[] = ["sessionProjectionV2", "repository"]): Promise<Peer> {
  const peer = await host.open();
  peers.push(peer);
  await peer.request({ type: "registerAppCapabilities", capabilities, profile: "core" }, 60_000);
  return peer;
}

function repositoryWithBigDiff(): TestRepository {
  const repository = createRepository();
  repositories.push(repository);
  repository.write("big.txt", bigText(20_000, "before"));
  repository.write("small.txt", "one\n");
  repository.commitAll("one");
  repository.write("big.txt", bigText(20_000, "after"));
  return repository;
}

const resultsFor = (peer: Peer, commandId: string): Frame[] => peer.frames.filter((frame) => frame.type === "repositoryResult" && frame.commandId === commandId);

/** Sends a query and waits for the final part (or an error) of its answer. */
async function ask(peer: Peer, cwd: string, query: RepositoryQuery, extra: Record<string, unknown> = {}): Promise<{ commandId: string; parts: Frame[]; text: string; fingerprint: string | undefined }> {
  const from = peer.frames.length;
  const commandId = peer.fire({ type: "queryRepository", cwd, query, ...extra });
  const last = await peer.waitFor((frame) => frame.commandId === commandId && (frame.type === "error" || (frame.type === "repositoryResult" && frame.final === true)), from, 60_000);
  if (last.type === "error") throw new Error(`query failed: ${String(last.code)} ${String(last.message)}`);
  const parts = resultsFor(peer, commandId);
  return { commandId, parts, text: parts.map((part) => String(part.body)).join(""), fingerprint: parts.at(-1)?.fingerprint as string | undefined };
}

async function direct(cwd: string, query: RepositoryQuery): Promise<{ text: string; fingerprint: string }> {
  const runner = new ProcessRunner();
  const { text, fingerprint } = serializeRepositoryDocument(await queryRepository({ runner }, cwd, query));
  return { text, fingerprint };
}

const logLines = (text: string): string[] => host.output().split("\n").filter((line) => line.includes(text));
async function eventually(check: () => boolean, what: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const GIT: RepositoryFacts = { isGitRepository: true };

describe("repository queries through a real Host", () => {
  it("refuses a client without the capability and a query that is not valid", async () => {
    const plain = await client(["sessionProjectionV2"]);
    expect(await plain.requestRaw({ type: "queryRepository", cwd: "/tmp", query: { kind: "probe" } })).toMatchObject({ type: "error", code: "repositoryNotRegistered" });

    const registered = await client();
    expect(await registered.requestRaw({ type: "queryRepository", cwd: "/tmp", query: { kind: "blame" } })).toMatchObject({ type: "error", code: "invalidCommand" });
    expect(await registered.requestRaw({ type: "queryRepository", query: { kind: "probe" } })).toMatchObject({ type: "error", code: "invalidCommand" });
  });

  it("answers probe, diff, and file with the documents the service produces, and a fingerprint-only query with the same fingerprint", async () => {
    const repository = repositoryWithBigDiff();
    const peer = await client();
    for (const query of [
      { kind: "probe" },
      { kind: "diff", scope: { kind: "uncommitted" }, repository: GIT },
      { kind: "file", path: "small.txt", repository: GIT },
    ] satisfies RepositoryQuery[]) {
      const answer = await ask(peer, repository.root, query);
      const expected = await direct(repository.root, query);
      expect(answer.text, query.kind).toBe(expected.text);
      expect(answer.fingerprint, query.kind).toBe(expected.fingerprint);
      expect(answer.parts.map((part) => part.part), query.kind).toEqual(answer.parts.map((_, index) => index));

      const fingerprintOnly = await ask(peer, repository.root, query, { fingerprintOnly: true });
      expect(fingerprintOnly.parts).toMatchObject([{ part: 0, final: true, body: "", fingerprint: expected.fingerprint }]);
    }
  }, 120_000);

  it("sends a long answer in several ordered parts while the session frames of the same client keep arriving", async () => {
    const repository = repositoryWithBigDiff();
    const peer = await client();
    expect((await peer.request({ type: "createEmptyPickleSession", sessionId: "pickle-1", context: contextPacket("context-1", host.supportDir) }, 120_000)).type).toBe("ack");

    // Renames keep the session producing frames for as long as the answer is on its way.
    let renaming = true;
    const renames: string[] = [];
    const renamer = (async () => {
      for (let index = 0; renaming; index += 1) {
        renames.push(peer.fire({ type: "renameSession", sessionId: "pickle-1", title: `title ${index}` }));
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
    })();
    const from = peer.frames.length;
    const renamesBeforeQuery = renames.length;
    const query: RepositoryQuery = { kind: "diff", scope: { kind: "uncommitted" }, repository: GIT };
    const answer = await ask(peer, repository.root, query);
    renaming = false;
    await renamer;

    const expected = await direct(repository.root, query);
    expect(answer.parts.length).toBeGreaterThan(2);
    expect(answer.parts.map((part) => part.part)).toEqual(answer.parts.map((_, index) => index));
    expect(answer.text).toBe(expected.text);
    expect(renames.length, "renames sent while the answer was on its way").toBeGreaterThan(renamesBeforeQuery);

    // Every one of them is answered on the same connection, in the order it was sent. Whether a
    // frame lands between two parts depends on timing; that the Host lets one through while an
    // answer waits is pinned down in session-relay-repository.test.ts.
    await peer.waitFor((frame) => frame.type === "ack" && frame.commandId === renames.at(-1), from, 60_000);
    const sent = new Set(renames);
    const acked = peer.frames.filter((frame) => frame.type === "ack" && sent.has(String(frame.commandId))).map((frame) => frame.commandId);
    expect(acked).toEqual(renames);
  }, 180_000);

  it("answers two clients asking at once, each with its own parts", async () => {
    const repository = repositoryWithBigDiff();
    const first = await client();
    const second = await client();
    const diff: RepositoryQuery = { kind: "diff", scope: { kind: "uncommitted" }, repository: GIT };
    const probe: RepositoryQuery = { kind: "probe" };
    const [a, b] = await Promise.all([ask(first, repository.root, diff), ask(second, repository.root, probe)]);
    expect(a.text).toBe((await direct(repository.root, diff)).text);
    expect(b.text).toBe((await direct(repository.root, probe)).text);
    expect(second.frames.filter((frame) => frame.type === "repositoryResult" && frame.commandId === a.commandId)).toEqual([]);
  }, 120_000);

  // parity: P23-245
  it("ends a query's git processes when it is cancelled, and when its client disconnects", async () => {
    const repository = createRepository();
    repositories.push(repository);
    repository.write("a.txt", "a\n");
    repository.commitAll("one");
    repository.write("a.txt", "b\n");
    const hung = hangEveryGitCommand(repository);
    const peer = await client();

    const cancelled = peer.fire({ type: "queryRepository", cwd: repository.root, query: { kind: "workingTreeSummary", repository: GIT } });
    await eventually(() => hung.pids().length > 0, "git to start");
    const firstPids = hung.pids();
    expect(firstPids.every(isAlive)).toBe(true);
    peer.fire({ type: "cancelRepositoryQuery", commandId: cancelled });
    await eventually(() => firstPids.every((pid) => !isAlive(pid)), "git to end after the cancel");
    expect(resultsFor(peer, cancelled)).toEqual([]);
    expect(peer.frames.filter((frame) => frame.type === "error" && frame.commandId === cancelled)).toEqual([]);

    const abandoned = await client();
    abandoned.fire({ type: "queryRepository", cwd: repository.root, query: { kind: "workingTreeSummary", repository: GIT } });
    await eventually(() => hung.pids().length > firstPids.length, "git to start again");
    const secondPids = hung.pids().filter((pid) => !firstPids.includes(pid));
    expect(secondPids.length).toBeGreaterThan(0);
    abandoned.close();
    await eventually(() => secondPids.every((pid) => !isAlive(pid)), "git to end after the disconnect");
  }, 120_000);

  it("fails the query of a worker that runs out of memory, and the next query gets a new worker", async () => {
    const repository = createRepository();
    repositories.push(repository);
    repository.write("huge.txt", bigText(400_000, "huge"));
    repository.commitAll("one");
    const peer = await client();
    const from = peer.frames.length;
    const commandId = peer.fire({ type: "queryRepository", cwd: repository.root, query: { kind: "diff", scope: { kind: "commit", hash: "HEAD" }, repository: GIT } });
    const failure = await peer.waitFor((frame) => frame.commandId === commandId && frame.type === "error", from, 60_000);
    expect(failure).toMatchObject({ code: "repositoryUnavailable" });
    // Counted only now: making the commit can take longer than the idle time, and then the failed query started a worker too.
    const startedBefore = logLines("repository worker started").length;

    const probe = await ask(peer, repository.root, { kind: "probe" });
    expect(probe.text).toBe((await direct(repository.root, { kind: "probe" })).text);
    expect(logLines("repository worker started").length).toBe(startedBefore + 1);
  }, 120_000);

  it("stops its worker when it has been idle, and starts one for the next query", async () => {
    const repository = repositoryWithBigDiff();
    const peer = await client();
    await ask(peer, repository.root, { kind: "probe" });
    const stoppedBefore = logLines("repository worker stopped").length;
    await eventually(() => logLines("repository worker stopped").length > stoppedBefore, "the idle stop", IDLE_MS + 15_000);

    const startedBefore = logLines("repository worker started").length;
    const answer = await ask(peer, repository.root, { kind: "probe" });
    expect(answer.text).toBe((await direct(repository.root, { kind: "probe" })).text);
    expect(logLines("repository worker started").length).toBe(startedBefore + 1);
  }, 120_000);

  it("logs the command id, the kind, and the sizes of an answer, never its content", async () => {
    const repository = repositoryWithBigDiff();
    const peer = await client();
    const answer = await ask(peer, repository.root, { kind: "file", path: "small.txt", repository: GIT });
    await eventually(() => logLines(`commandId=${JSON.stringify(answer.commandId)}`).length > 0, "the log line");
    const [line] = logLines(`commandId=${JSON.stringify(answer.commandId)}`);
    expect(line).toContain("repository query answered");
    expect(line).toContain('kind="file"');
    expect(line).toMatch(/bytes=\d+/);
    expect(line).not.toContain("small.txt");
    expect(line).not.toContain(repository.root);
  }, 60_000);

  describe("push and pull", () => {
    /** A repository with one commit, pushed to a bare origin next to it (both go away with the repository's parent folder). */
    function repositoryWithOrigin(): { repository: TestRepository; origin: string; headAtOrigin(): string } {
      const repository = createRepository();
      repositories.push(repository);
      const origin = path.join(repository.root, "..", "origin.git");
      execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
      repository.write("a.txt", "a\n");
      repository.commitAll("one");
      repository.git("remote", "add", "origin", origin);
      repository.git("push", "-q", "-u", "origin", "main");
      return { repository, origin, headAtOrigin: () => execFileSync("git", ["--git-dir", origin, "rev-parse", "main"], { encoding: "utf8" }).trim() };
    }

    /** Waits for the one `repositoryRemoteResult` of a command. */
    async function remote(peer: Peer, cwd: string, action: "push" | "pull"): Promise<{ commandId: string; result: Frame }> {
      const from = peer.frames.length;
      const commandId = peer.fire({ type: "runRepositoryRemote", cwd, action });
      const result = await peer.waitFor((frame) => frame.commandId === commandId && (frame.type === "repositoryRemoteResult" || frame.type === "error"), from, 60_000);
      return { commandId, result };
    }

    // parity: P22-155, P23-246
    it("pushes to the origin and answers with git's exit code and output", async () => {
      const { repository, headAtOrigin } = repositoryWithOrigin();
      repository.write("a.txt", "b\n");
      repository.commitAll("two");
      const peer = await client();

      const { commandId, result } = await remote(peer, repository.root, "push");
      expect(result).toMatchObject({ type: "repositoryRemoteResult", commandId, exitCode: 0 });
      expect(String(result.output)).toContain("main -> main");
      expect(headAtOrigin()).toBe(repository.git("rev-parse", "HEAD").trim());
    }, 120_000);

    // parity: P22-155
    it("answers a pull with git's own message in the output, for a pull that fails and for one that succeeds", async () => {
      const { repository } = repositoryWithOrigin();
      const peer = await client();

      const upToDate = await remote(peer, repository.root, "pull");
      expect(upToDate.result).toMatchObject({ type: "repositoryRemoteResult", exitCode: 0 });
      expect(String(upToDate.result.output)).toContain("up to date");

      repository.git("remote", "set-url", "origin", path.join(repository.root, "..", "missing.git"));
      const failed = await remote(peer, repository.root, "pull");
      expect(failed.result.type).toBe("repositoryRemoteResult");
      expect(failed.result.exitCode).not.toBe(0);
      expect(String(failed.result.output)).toContain("missing.git");
    }, 120_000);

    it("answers a non-zero exit code with git's message for a folder that is not a repository", async () => {
      const peer = await client();
      const { result } = await remote(peer, host.supportDir, "push");
      expect(result.type).toBe("repositoryRemoteResult");
      expect(result.exitCode).not.toBe(0);
      expect(String(result.output)).not.toBe("");
    }, 60_000);

    it("refuses a client without the capability and an action that is not push or pull", async () => {
      const plain = await client(["sessionProjectionV2"]);
      expect(await plain.requestRaw({ type: "runRepositoryRemote", cwd: "/tmp", action: "push" })).toMatchObject({ type: "error", code: "repositoryNotRegistered" });
      const registered = await client();
      expect(await registered.requestRaw({ type: "runRepositoryRemote", cwd: "/tmp", action: "fetch" })).toMatchObject({ type: "error", code: "invalidCommand" });
      expect(await registered.requestRaw({ type: "runRepositoryRemote", cwd: "tmp", action: "push" })).toMatchObject({ type: "error", code: "invalidCommand" });
    }, 60_000);

    // parity: P22-157, P23-246
    it("lets a push finish when its client cancels and disconnects, longer than the worker's idle time, and logs no output", async () => {
      const { repository, headAtOrigin } = repositoryWithOrigin();
      const hooks = path.join(repository.root, "..", "hooks");
      const started = path.join(repository.root, "..", "hook-started");
      mkdirSync(hooks);
      // Sleeps for longer than the worker's idle time (`IDLE_MS`): the worker must stay up for a run in flight.
      writeFileSync(path.join(hooks, "pre-push"), `#!/bin/sh\necho $$ > '${started}'\nsleep ${(IDLE_MS / 1000) + 1}\nexit 0\n`);
      chmodSync(path.join(hooks, "pre-push"), 0o755);
      repository.git("config", "core.hooksPath", hooks);
      repository.write("a.txt", "slow\n");
      repository.commitAll("two");
      const before = headAtOrigin();
      const wanted = repository.git("rev-parse", "HEAD").trim();
      expect(before).not.toBe(wanted);

      const peer = await client();
      const commandId = peer.fire({ type: "runRepositoryRemote", cwd: repository.root, action: "push" });
      await eventually(() => existsSync(started), "the push to reach its hook");
      peer.fire({ type: "cancelRepositoryQuery", commandId });
      peer.close();

      await eventually(() => headAtOrigin() === wanted, "the origin to get the commit", 30_000);
      await eventually(() => logLines(`commandId=${JSON.stringify(commandId)}`).some((line) => line.includes("repository remote finished")), "the log line");
      const line = logLines(`commandId=${JSON.stringify(commandId)}`).find((entry) => entry.includes("repository remote finished")) ?? "";
      expect(line).toContain('action="push"');
      expect(line).toContain("exitCode=0");
      expect(line).toContain("delivered=false");
      expect(line).toMatch(/outputBytes=\d+/);
      expect(line).not.toContain("main -> main");
      expect(line).not.toContain(repository.root);
    }, 120_000);
  });

  describe("the PR badge's question", () => {
    const calls = (): string[] => (existsSync(path.join(standIn, "calls")) ? readFileSync(path.join(standIn, "calls"), "utf8").split("\n").filter(Boolean) : []);
    const badge = (extra: Record<string, unknown> = {}): RepositoryQuery => ({ kind: "pullRequest", repositoryURL: "https://github.com/acme/product", branch: "feature/x", artifactURLs: [], ...extra }) as RepositoryQuery;

    // parity: P22-160
    it("runs gh in the session folder and answers the pull request it prints", async () => {
      const repository = createRepository();
      repositories.push(repository);
      writeFileSync(path.join(standIn, "mode"), "rows");
      const before = calls().length;
      const peer = await client();

      const answer = await ask(peer, repository.root, badge());
      expect(JSON.parse(answer.text)).toEqual({ kind: "pullRequest", pullRequest: { number: 7, title: "Stand-in pull request", url: GH_ROWS[0]?.url, state: "draft" } });
      expect(answer.fingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(calls().slice(before, before + 2)).toEqual([
        // The folder the Host started gh in, by its real path.
        expect.stringContaining(path.basename(repository.root)),
        "pr list --repo acme/product --state all --head feature/x --limit 20 --json number,title,url,state,isDraft,headRefName,headRepositoryOwner",
      ]);
    }, 60_000);

    it("answers no pull request, not an error, when gh fails", async () => {
      const repository = createRepository();
      repositories.push(repository);
      writeFileSync(path.join(standIn, "mode"), "fail");
      try {
        const answer = await ask(await client(), repository.root, badge());
        expect(JSON.parse(answer.text)).toEqual({ kind: "pullRequest" });
      } finally {
        writeFileSync(path.join(standIn, "mode"), "rows");
      }
    }, 60_000);

    it("answers a chip's summary while the PR badges' gh is still running, as when every card asks at once after a restart", async () => {
      const repository = createRepository();
      repositories.push(repository);
      repository.write("a.txt", "a\n");
      repository.commitAll("one");
      const peer = await client();
      const before = calls().length;
      writeFileSync(path.join(standIn, "mode"), "hold");
      let badgesAnswered = 0;
      const badges = Array.from({ length: 4 }, async () => {
        const answer = await ask(peer, repository.root, badge());
        badgesAnswered += 1;
        return answer;
      });
      try {
        await eventually(() => calls().length > before, "gh to start");
        const summary = await ask(peer, repository.root, { kind: "summary" });
        expect(JSON.parse(summary.text)).toMatchObject({ kind: "summary", branchName: "main" });
        expect(badgesAnswered).toBe(0);
      } finally {
        writeFileSync(path.join(standIn, "mode"), "rows");
      }
      for (const answer of await Promise.all(badges)) expect(JSON.parse(answer.text)).toMatchObject({ kind: "pullRequest", pullRequest: { number: 7 } });
    }, 60_000);

    it("refuses a branch that could read as an option before gh starts, and a request that lacks a field", async () => {
      const repository = createRepository();
      repositories.push(repository);
      const peer = await client();
      const before = calls().length;

      const refused = await ask(peer, repository.root, badge({ branch: "--repo=evil/repo" }));
      expect(JSON.parse(refused.text)).toMatchObject({ kind: "pullRequest", error: { code: "gitFailed" } });
      expect(await peer.requestRaw({ type: "queryRepository", cwd: repository.root, query: { kind: "pullRequest", repositoryURL: "https://github.com/acme/product" } })).toMatchObject({ type: "error", code: "invalidCommand" });
      expect(calls().length).toBe(before);
    }, 60_000);
  });

  // Last: it stops the Host.
  it("ends the git processes of a query in flight when the Host shuts down", async () => {
    const repository = createRepository();
    repositories.push(repository);
    repository.write("a.txt", "a\n");
    repository.commitAll("one");
    repository.write("a.txt", "b\n");
    const hung = hangEveryGitCommand(repository);
    const peer = await client();
    peer.fire({ type: "queryRepository", cwd: repository.root, query: { kind: "workingTreeSummary", repository: GIT } });
    await eventually(() => hung.pids().length > 0, "git to start");
    const pids = hung.pids();

    await host.terminate();
    expect(pids.every((pid) => !isAlive(pid))).toBe(true);
  }, 120_000);
});
