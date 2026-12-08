import { describe, expect, it } from "vitest";
import type { RepositoryQueryRunner } from "../repository/repository-worker-host.js";
import type { RepositoryDocument } from "../repository/repository-types.js";
import { findPullRequest, observingPullRequestAnswers } from "./repository-lookup.js";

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

const SUMMARY: RepositoryDocument = { kind: "summary", repositoryName: "picky", branchName: "feature", hasUncommittedChanges: false, insertions: 0, deletions: 0, aheadCount: 0, behindCount: 0, remoteWebURL: "https://github.com/orbitlab/picky" };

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

describe("a client's PR badge answer", () => {
  function ask(document: RepositoryDocument, kind: "pullRequest" | "summary" = "pullRequest") {
    const seen: Array<{ cwd: string; branch: string; ref: { repo: string; number: number } }> = [];
    const runner = observingPullRequestAnswers(worker({ [document.kind]: document }), (cwd, branch, ref) => void seen.push({ cwd, branch, ref }));
    const bodies: string[] = [];
    const query = kind === "pullRequest" ? { kind, repositoryURL: "https://github.com/orbitlab/picky", branch: "feature", artifactURLs: [] } : { kind };
    runner.start({ cwd: "/work", query, fingerprintOnly: false }, { part: (part) => void bodies.push(part.body), failed: () => {} });
    return { seen, delivered: bodies.join("") };
  }

  it("reaches the client unchanged and tells the follow service about an open or draft pull request", () => {
    const open: RepositoryDocument = { kind: "pullRequest", pullRequest: { number: 812, title: "Fix", url: "https://github.com/orbitlab/picky/pull/812", state: "open" } };
    const answered = ask(open);
    expect(answered.delivered).toBe(JSON.stringify(open));
    expect(answered.seen).toEqual([{ cwd: "/work", branch: "feature", ref: { repo: "orbitlab/picky", number: 812 } }]);
    const draft: RepositoryDocument = { kind: "pullRequest", pullRequest: { number: 9, title: "WIP", url: "https://github.com/orbitlab/picky/pull/9", state: "draft" } };
    expect(ask(draft).seen.map((entry) => entry.ref.number)).toEqual([9]);
  });

  it("tells nothing for a finished pull request, no pull request, or another query", () => {
    const merged: RepositoryDocument = { kind: "pullRequest", pullRequest: { number: 5, title: "Old", url: "https://github.com/orbitlab/picky/pull/5", state: "merged" } };
    expect(ask(merged).seen).toEqual([]);
    expect(ask({ kind: "pullRequest" }).seen).toEqual([]);
    expect(ask(SUMMARY, "summary").seen).toEqual([]);
  });
});
