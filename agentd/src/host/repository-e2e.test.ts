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
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { bigText, createRepository, hangEveryGitCommand, isAlive, type TestRepository } from "./__tests__/repository-fixture.js";
import { contextPacket, startRealHost, type Frame, type Peer, type RealHost } from "./__tests__/real-host.js";
import { ProcessRunner } from "./repository/process-runner.js";
import { serializeRepositoryDocument } from "./repository/repository-document.js";
import { queryRepository } from "./repository/repository-service.js";
import type { RepositoryFacts, RepositoryQuery } from "./repository/repository-types.js";

const IDLE_MS = 2_000;
let host: RealHost;
const repositories: TestRepository[] = [];

beforeAll(async () => {
  // A heap this small stops a worker that reads a 19 MB commit; every other answer here is a few MB and fits.
  host = await startRealHost({ env: { PICKY_REPOSITORY_WORKER_IDLE_MS: String(IDLE_MS), PICKY_REPOSITORY_WORKER_HEAP_MB: "48" } });
}, 180_000);

afterAll(async () => {
  await host?.stop();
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
    const renamer = (async () => {
      for (let index = 0; renaming; index += 1) {
        peer.fire({ type: "renameSession", sessionId: "pickle-1", title: `title ${index}` });
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
    })();
    const from = peer.frames.length;
    const query: RepositoryQuery = { kind: "diff", scope: { kind: "uncommitted" }, repository: GIT };
    const answer = await ask(peer, repository.root, query);
    renaming = false;
    await renamer;

    const expected = await direct(repository.root, query);
    expect(answer.parts.length).toBeGreaterThan(2);
    expect(answer.text).toBe(expected.text);
    const arrival = peer.frames.slice(from);
    const firstPart = arrival.findIndex((frame) => frame.type === "repositoryResult" && frame.commandId === answer.commandId);
    const lastPart = arrival.length - 1 - [...arrival].reverse().findIndex((frame) => frame.type === "repositoryResult" && frame.commandId === answer.commandId);
    const between = arrival.slice(firstPart, lastPart).filter((frame) => frame.type !== "repositoryResult");
    expect(between.length, "frames of other sessions between the first and the last part").toBeGreaterThan(0);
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
    const startedBefore = logLines("repository worker started").length;

    const from = peer.frames.length;
    const commandId = peer.fire({ type: "queryRepository", cwd: repository.root, query: { kind: "diff", scope: { kind: "commit", hash: "HEAD" }, repository: GIT } });
    const failure = await peer.waitFor((frame) => frame.commandId === commandId && frame.type === "error", from, 60_000);
    expect(failure).toMatchObject({ code: "repositoryUnavailable" });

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
