import { describe, expect, it } from "vitest";
import type { RepositoryQueryRunner } from "../repository/repository-worker-host.js";
import type { RepositoryDocument } from "../repository/repository-types.js";
import { findPullRequest } from "./repository-lookup.js";

/** A repository worker that answers each kind of query with a canned document. */
function worker(documents: Partial<Record<RepositoryDocument["kind"], RepositoryDocument>>): RepositoryQueryRunner {
  return {
    start: (request, sink) => {
      sink.part({ part: 0, final: true, body: JSON.stringify(documents[request.query.kind]) });
      return { next: () => {}, cancel: () => {} } as ReturnType<RepositoryQueryRunner["start"]>;
    },
    runRemote: () => {},
  };
}

const SUMMARY: RepositoryDocument = { kind: "summary", repositoryName: "picky", branchName: "feature", hasUncommittedChanges: false, insertions: 0, deletions: 0, aheadCount: 0, behindCount: 0, remoteWebURL: "https://github.com/creatrip/picky" };

describe("looking up a branch's pull request", () => {
  it("tells the caller when gh failed on GitHub's request limit, and finds nothing", async () => {
    let limited = 0;
    const runner = worker({ summary: SUMMARY, pullRequest: { kind: "pullRequest", rateLimited: true } });
    expect(await findPullRequest(runner, "/work", "feature", () => void (limited += 1))).toBeUndefined();
    expect(limited).toBe(1);
  });

  it("does not report a branch that simply has no pull request", async () => {
    let limited = 0;
    const runner = worker({ summary: SUMMARY, pullRequest: { kind: "pullRequest" } });
    expect(await findPullRequest(runner, "/work", "feature", () => void (limited += 1))).toBeUndefined();
    expect(limited).toBe(0);
  });
});
