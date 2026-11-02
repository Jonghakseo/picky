import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PULL_REQUEST_TIMEOUT_MS, type ProcessRequest, type ProcessResult } from "./process-runner.js";
import { queryRepository } from "./repository-service.js";
import type { RepositoryDocument, RepositoryProcessRunner, RepositoryQuery } from "./repository-types.js";

// The selection rules are pinned by contracts/repository/pull-requests.json (domain/repository/pull-request.test.ts). These tests
// cover what the Host adds around them: how `gh` is started, and that every way it can fail is "no pull request", as on the Mac.

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(): string {
  const created = mkdtempSync(path.join(tmpdir(), "picky-pr-query-"));
  folders.push(created);
  return created;
}

const REPOSITORY = "https://github.com/acme/product";
const ROW = { number: 42, title: "Add partner sheets", url: "https://github.com/acme/product/pull/42", state: "OPEN", isDraft: false, headRefName: "feature/x", headRepositoryOwner: { login: "acme" } };

function ask(overrides: Partial<Extract<RepositoryQuery, { kind: "pullRequest" }>> = {}): RepositoryQuery {
  return { kind: "pullRequest", repositoryURL: REPOSITORY, branch: "feature/x", artifactURLs: [], ...overrides };
}

/** A runner that records what it was asked to start and answers with one canned result. */
function ghRunner(result: Partial<ProcessResult>): { runner: RepositoryProcessRunner; requests: ProcessRequest[] } {
  const requests: ProcessRequest[] = [];
  return {
    requests,
    runner: {
      run: async (request) => {
        requests.push(request);
        return { exitCode: 0, signal: null, stdout: new Uint8Array(0), stderr: "", timedOut: false, cancelled: false, outputTruncated: false, ...result };
      },
    },
  };
}

const printed = (rows: unknown): Partial<ProcessResult> => ({ stdout: new TextEncoder().encode(JSON.stringify(rows)) });
const none: RepositoryDocument = { kind: "pullRequest" };

describe("the PR badge's question", () => {
  it("runs gh once in the session folder, within six seconds", async () => {
    const cwd = folder();
    const { runner, requests } = ghRunner(printed([ROW]));
    const answer = await queryRepository({ runner }, cwd, ask());

    expect(answer).toEqual({ kind: "pullRequest", pullRequest: { number: 42, title: "Add partner sheets", url: ROW.url, state: "open" } });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      command: "gh",
      cwd,
      timeoutMs: PULL_REQUEST_TIMEOUT_MS,
      args: ["pr", "list", "--repo", "acme/product", "--state", "all", "--head", "feature/x", "--limit", "20", "--json", "number,title,url,state,isDraft,headRefName,headRepositoryOwner"],
    });
    expect(PULL_REQUEST_TIMEOUT_MS).toBe(6_000);
  });

  it("lets an artifact link choose between the rows of a reused branch name", async () => {
    const earlier = { ...ROW, number: 41, url: "https://github.com/acme/product/pull/41", state: "MERGED" };
    const later = { ...ROW, number: 42, state: "MERGED" };
    const { runner } = ghRunner(printed([earlier, later]));
    const answer = await queryRepository({ runner }, folder(), ask({ artifactURLs: ["https://github.com/acme/product/pull/41?tab=files"] }));
    expect(answer).toMatchObject({ pullRequest: { number: 41, state: "merged" } });
  });

  it.each([
    ["gh is not installed", { spawnError: "spawn gh ENOENT", exitCode: null }],
    ["gh runs out of its six seconds", { timedOut: true, exitCode: null }],
    ["gh exits with an error (not logged in, offline)", { exitCode: 1, stderr: "gh auth login" }],
    ["gh is ended by a signal", { exitCode: null, signal: "SIGKILL" as const }],
    ["gh prints more than the output cap", { outputTruncated: true, ...printed([ROW]) }],
    ["gh prints something that is not the list", { stdout: new TextEncoder().encode("Welcome to GitHub CLI") }],
    ["gh prints no rows", printed([])],
  ] as Array<[string, Partial<ProcessResult>]>)("is no pull request when %s", async (_name, result) => {
    expect(await queryRepository({ runner: ghRunner(result).runner }, folder(), ask())).toEqual(none);
  });

  it("is no pull request, marked rate limited, when gh fails because GitHub is limiting requests", async () => {
    const limited = ghRunner({ exitCode: 1, stderr: "GraphQL: API rate limit already exceeded for user ID 1. (HTTP 403)" });
    expect(await queryRepository({ runner: limited.runner }, folder(), ask())).toEqual({ kind: "pullRequest", rateLimited: true });
  });

  it("is no pull request, without starting gh, when the request names no repository", async () => {
    for (const query of [ask({ repositoryURL: "https://github.com/acme" }), ask({ repositoryURL: "file:///acme/product" }), ask({ repositoryURL: "not a url" })]) {
      const { runner, requests } = ghRunner(printed([ROW]));
      expect(await queryRepository({ runner }, folder(), query)).toEqual(none);
      expect(requests).toHaveLength(0);
    }
  });

  it("answers folderMissing for a folder that is gone, without starting gh", async () => {
    const { runner, requests } = ghRunner(printed([ROW]));
    expect(await queryRepository({ runner }, path.join(folder(), "gone"), ask())).toEqual({ kind: "pullRequest", error: { code: "folderMissing" } });
    expect(requests).toHaveLength(0);
  });

  it.each([
    ["a branch that reads as an option", { branch: "--repo=evil/repo" }],
    ["a branch that reads as a range", { branch: "a..b" }],
    ["a branch with a space", { branch: "feature x" }],
    ["a branch with surrounding spaces", { branch: " feature/x " }],
    ["an address that is not a web URL", { repositoryURL: "ftp://github.com/acme/product" }],
    ["an owner that reads as an option", { repositoryURL: "https://github.com/-evil/product" }],
    ["a name that reads as an option", { repositoryURL: "https://github.com/acme/-product" }],
  ] as Array<[string, Partial<Extract<RepositoryQuery, { kind: "pullRequest" }>>]>)("is refused before gh starts for %s", async (_name, overrides) => {
    const { runner, requests } = ghRunner(printed([ROW]));
    const answer = await queryRepository({ runner }, folder(), ask(overrides));
    expect(answer).toMatchObject({ kind: "pullRequest", error: { code: "gitFailed" } });
    expect(requests).toHaveLength(0);
  });

  it("answers gitFailed for a query that was cancelled, never a pull request", async () => {
    const controller = new AbortController();
    controller.abort();
    const before = ghRunner(printed([ROW]));
    expect(await queryRepository({ runner: before.runner, signal: controller.signal }, folder(), ask())).toMatchObject({ error: { code: "gitFailed" } });
    expect(before.requests).toHaveLength(0);

    const during = ghRunner({ cancelled: true, exitCode: null });
    expect(await queryRepository({ runner: during.runner }, folder(), ask())).toMatchObject({ error: { code: "gitFailed" } });
  });
});
