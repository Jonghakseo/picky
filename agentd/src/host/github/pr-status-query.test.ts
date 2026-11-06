import { describe, expect, it } from "vitest";
import { buildStatusQuery, MAX_BATCH, parseDetail, parseStatusBatch, splitRepo } from "./pr-status-query.js";

describe("the status query", () => {
  it("names each pull request by alias, up to 30 in one request, and only with plain repository names", () => {
    const refs = Array.from({ length: 35 }, (_, index) => ({ repo: "creatrip/picky", number: index + 1 }));
    const { query, aliases } = buildStatusQuery(refs);
    expect(aliases).toHaveLength(MAX_BATCH);
    expect(query).toContain('p0: repository(owner: "creatrip", name: "picky") { ...RepoFields pullRequest(number: 1) { ...PrFields } }');
    expect(query).not.toContain("p30:");
    const hostile = buildStatusQuery([{ repo: 'a"b/c', number: 1 }, { repo: "o/r) { id } #", number: 2 }, { repo: "o/r", number: 0 }, { repo: "o/r", number: 3 }]);
    expect(hostile.aliases).toEqual([{ alias: "p0", ref: { repo: "o/r", number: 3 } }]);
    expect(hostile.query).not.toContain("{ id }");
  });

  it("asks for what the chip and the popover draw", () => {
    const { query } = buildStatusQuery([{ repo: "o/r", number: 1 }]);
    for (const field of ["headRefOid", "reviewDecision", "mergeStateStatus", "autoMergeRequest", "latestReviews(first: 20)", "reviewRequests(first: 20)", "reviewThreads(first: 50)", "statusCheckRollup", "viewerPermission", "viewerDefaultMergeMethod", "deleteBranchOnMerge", "autoMergeAllowed", "rateLimit"]) expect(query).toContain(field);
  });

  it("splits a repository name, and refuses anything else", () => {
    expect(splitRepo("o/r.js")).toEqual({ owner: "o", name: "r.js" });
    for (const bad of ["", "o", "o/r/x", "o r/x", "o/r;x"]) expect(splitRepo(bad), bad).toBeUndefined();
  });
});

describe("reading the answer", () => {
  const ref = { repo: "o/r", number: 1 };
  const aliases = [{ alias: "p0", ref }, { alias: "p1", ref: { repo: "o/r", number: 2 } }];
  const pr = (overrides: object = {}) => ({
    number: 1, state: "OPEN", isDraft: false, title: "T", url: "https://github.com/o/r/pull/1", headRefOid: "h1", headRefName: "b", baseRefName: "main",
    reviewDecision: "SOMETHING_NEW", mergeStateStatus: "FUTURE_STATE", autoMergeRequest: { enabledBy: { login: "octocat" } },
    latestReviews: { nodes: [{ state: "APPROVED", author: { login: "a", __typename: "User" }, commit: { oid: "h1" } }, { state: "COMMENTED", author: { login: "b" }, commit: { oid: "" } }] },
    reviews: { nodes: [] }, comments: { nodes: [] }, reviewRequests: { nodes: [{ requestedReviewer: {} }, { requestedReviewer: { login: "c" } }] },
    reviewThreads: { totalCount: 80, nodes: [{ isResolved: false }, { isResolved: true }] },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "PENDING", contexts: { totalCount: 60, nodes: [
      { __typename: "StatusContext", context: "ci/legacy", state: "SUCCESS", targetUrl: "https://ci/1" },
      { __typename: "StatusContext", context: "ci/slow", state: "PENDING" },
      { __typename: "CheckRun", name: "cancelled", status: "COMPLETED", conclusion: "CANCELLED", detailsUrl: "https://x/2" },
    ] } } } }] },
    ...overrides,
  });
  const repository = (overrides: object = {}) => ({ autoMergeAllowed: false, mergeCommitAllowed: false, squashMergeAllowed: false, rebaseMergeAllowed: true, viewerDefaultMergeMethod: "SQUASH", deleteBranchOnMerge: false, viewerPermission: "TRIAGE", pullRequest: pr(), ...overrides });

  it("reads values GitHub may add later as unknown, and never claims a review is old when its commit is missing", () => {
    const { statuses, missing } = parseStatusBatch({ p0: repository(), p1: null }, aliases);
    const status = statuses.get("o/r#1")!;
    expect(missing).toEqual([{ repo: "o/r", number: 2 }]);
    expect(status.reviewDecision).toBe("none");
    expect(status.mergeStateStatus).toBe("UNKNOWN");
    expect(status.autoMerge).toEqual({ enabledBy: "octocat" });
    expect(status.reviewers).toEqual([{ login: "a", verdict: "approved", reviewedBeforeHead: false, isBot: false }, { login: "b", verdict: "commented", reviewedBeforeHead: false, isBot: false }]);
    expect(status.requestedReviewers).toEqual(["c"]);
    // Only the first 50 threads are in the batch; the total is GitHub's own count.
    expect(status.threads).toEqual({ unresolved: 1, total: 80 });
  });

  it("marks bot reviewers and leaves out the author's own replies, so the app counts only people expected to approve", () => {
    const latestReviews = { nodes: [
      { state: "APPROVED", author: { login: "kim", __typename: "User" }, commit: { oid: "h1" } },
      { state: "COMMENTED", author: { login: "copilot-pull-request-reviewer", __typename: "Bot" }, commit: { oid: "h1" } },
      { state: "COMMENTED", author: { login: "me", __typename: "User" }, commit: { oid: "h1" } },
    ] };
    const status = parseStatusBatch({ p0: repository({ pullRequest: pr({ author: { login: "me" }, latestReviews }) }) }, aliases).statuses.get("o/r#1")!;
    expect(status.reviewers.map((reviewer) => [reviewer.login, reviewer.isBot])).toEqual([["kim", false], ["copilot-pull-request-reviewer", true]]);
  });

  it("counts a null alias as unseen only when GitHub reports nothing but NOT_FOUND beside it", () => {
    const data = { p0: repository(), p1: null };
    const lost = { repo: "o/r", number: 2 };
    expect(parseStatusBatch(data, aliases).unseen).toEqual([lost]);
    expect(parseStatusBatch(data, aliases, [{ type: "NOT_FOUND" }]).unseen).toEqual([lost]);
    for (const type of ["INTERNAL", "SERVICE_UNAVAILABLE", "FORBIDDEN", undefined]) {
      const result = parseStatusBatch(data, aliases, [{ type: "NOT_FOUND" }, { type }]);
      // Still missing, so the next round asks again, but not shown as a pull request this account cannot see.
      expect(result.missing, String(type)).toEqual([lost]);
      expect(result.unseen, String(type)).toEqual([]);
    }
  });

  it("summarizes CI from the jobs it was given and the count GitHub reports", () => {
    const status = parseStatusBatch({ p0: repository() }, aliases).statuses.get("o/r#1")!;
    expect(status.ci).toEqual({ state: "failing", total: 60, passed: 1, failing: 1, running: 1 });
    expect(status.ciJobs.map((job) => [job.name, job.state, job.url])).toEqual([["ci/legacy", "passed", "https://ci/1"], ["ci/slow", "running", undefined], ["cancelled", "failing", "https://x/2"]]);
  });

  it("works out which merge methods the repository allows, the default among them, and whether the account can write", () => {
    const status = parseStatusBatch({ p0: repository() }, aliases).statuses.get("o/r#1")!;
    expect(status.repository).toEqual({ mergeMethods: ["rebase"], defaultMergeMethod: "rebase", deleteBranchOnMerge: false, autoMergeAllowed: false, viewerCanWrite: false });
    const writer = parseStatusBatch({ p0: repository({ viewerPermission: "MAINTAIN", squashMergeAllowed: true, mergeCommitAllowed: true }) }, aliases).statuses.get("o/r#1")!;
    expect(writer.repository).toMatchObject({ mergeMethods: ["merge", "squash", "rebase"], defaultMergeMethod: "squash", viewerCanWrite: true });
  });

  it("keeps the authors of recent reviews and comments, tells bots apart, and leaves out a review nobody submitted yet", () => {
    const recent = pr({
      reviews: { nodes: [{ databaseId: 1, state: "CHANGES_REQUESTED", submittedAt: "2026-11-03T05:00:00Z", author: { login: "a", __typename: "User" } }, { databaseId: 2, state: "COMMENTED", submittedAt: null, author: { login: "pending" } }] },
      comments: { nodes: [{ databaseId: 3, createdAt: "2026-11-03T05:01:00Z", author: { login: "bot-app", __typename: "Bot" } }, { databaseId: 4, createdAt: "2026-11-03T05:02:00Z", author: { login: "x[bot]" } }, { databaseId: 5, createdAt: "2026-11-03T05:03:00Z", author: null }] },
    });
    const status = parseStatusBatch({ p0: repository({ pullRequest: recent }) }, aliases).statuses.get("o/r#1")!;
    expect(status.recent.map((event) => [event.id, event.author.login, event.author.isBot, event.verdict])).toEqual([
      ["review:1", "a", false, "changesRequested"],
      ["comment:3", "bot-app", true, undefined],
      ["comment:4", "x[bot]", true, undefined],
    ]);
  });

  it("leaves out a link that is not a plain web address, and keeps the ones the app may open", () => {
    const hostile = pr({
      url: "https://github.com.evil.example/o/r/pull/1",
      reviewThreads: { totalCount: 1, nodes: [] },
      commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { totalCount: 5, nodes: [
        { __typename: "StatusContext", context: "legacy", state: "FAILURE", targetUrl: "javascript:alert(1)" },
        { __typename: "StatusContext", context: "http", state: "FAILURE", targetUrl: "http://ci.example/1" },
        { __typename: "CheckRun", name: "file", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "file:///etc/passwd" },
        { __typename: "CheckRun", name: "creds", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://github.com@evil.example/x" },
        { __typename: "CheckRun", name: "external", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://ci.example.com/build/9" },
      ] } } } }] },
    });
    const status = parseStatusBatch({ p0: repository({ pullRequest: hostile }) }, aliases).statuses.get("o/r#1")!;
    // The pull request's own page stands in for a link that is not GitHub's.
    expect(status.url).toBe("https://github.com/o/r/pull/1");
    expect(status.ciJobs.map((job) => [job.name, job.url])).toEqual([["legacy", undefined], ["http", undefined], ["file", undefined], ["creds", undefined], ["external", "https://ci.example.com/build/9"]]);
  });

  it("shows a job once when a concurrency group cancelled its duplicate runs, and still fails on the run that failed", () => {
    const run = (conclusion: string, id: number) => ({ __typename: "CheckRun", name: "Pre Gate E2E", status: "COMPLETED", conclusion, detailsUrl: `https://github.com/o/r/actions/runs/${id}/job/${id}` });
    const rollup = (nodes: object[]) => pr({ commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { totalCount: nodes.length, nodes } } } }] } });
    const read = (nodes: object[]) => parseStatusBatch({ p0: repository({ pullRequest: rollup(nodes) }) }, aliases).statuses.get("o/r#1")!;
    const lint = { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS" };

    const failed = read([run("CANCELLED", 1), run("FAILURE", 2), run("CANCELLED", 3), run("CANCELLED", 4), lint]);
    expect(failed.ci).toEqual({ state: "failing", total: 2, passed: 1, failing: 1, running: 0 });
    expect(failed.ciJobs.map((job) => [job.name, job.state, job.url])).toEqual([["Pre Gate E2E", "failing", "https://github.com/o/r/actions/runs/2/job/2"], ["lint", "passed", undefined]]);

    // The surviving run passed: the cancelled duplicates are not a failure, whatever GitHub's rollup says.
    expect(read([run("CANCELLED", 1), run("SUCCESS", 2), lint]).ci).toEqual({ state: "passing", total: 2, passed: 2, failing: 0, running: 0 });
    const detail = parseDetail({ repository: { pullRequest: { reviewThreads: { totalCount: 0, nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { totalCount: 3, nodes: [run("CANCELLED", 1), run("CANCELLED", 3), run("FAILURE", 2)] } } } }] } } } }, ref, undefined)!;
    expect(detail.ciJobs.map((job) => job.url)).toEqual(["https://github.com/o/r/actions/runs/2/job/2"]);
  });

  it("keeps a review thread's link only when it is a GitHub page", () => {
    const node = (url: string) => ({ isResolved: false, isOutdated: false, path: "a.ts", line: 1, comments: { totalCount: 1, nodes: [{ author: { login: "r" }, bodyText: "x", url }] } });
    const read = (url: string) => parseDetail({ repository: { pullRequest: { reviewThreads: { totalCount: 1, nodes: [node(url)] }, commits: { nodes: [] } } } }, ref, undefined)!.threads[0]!.url;
    expect(read("https://github.com/o/r/pull/1#discussion_r1")).toBe("https://github.com/o/r/pull/1#discussion_r1");
    expect(read("javascript:alert(1)")).toBeUndefined();
    expect(read("https://example.com/o/r/pull/1")).toBeUndefined();
    expect(read("http://github.com/o/r/pull/1")).toBeUndefined();
  });
});
