import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mapPullRequestState, pullRequestListArguments, resolvePullRequest } from "./pull-request.js";

/** The cases recorded from the Swift policy that step 3a-3c deleted (`contracts/repository/pull-requests.json`); this file replays them. */
interface Recorded {
  arguments: Array<{ name: string; repositoryURL: string; branch: string; expect: string[] | null }>;
  cases: Array<{
    name: string;
    repositoryURL: string;
    branch: string;
    artifactURLs: string[];
    ghOutput: unknown;
    expect: { number: number; title: string; url: string; state: string } | null;
  }>;
}
const recorded = JSON.parse(readFileSync(join(process.cwd(), "..", "contracts", "repository", "pull-requests.json"), "utf8")) as Recorded;

describe("the arguments gh is started with", () => {
  it.each(recorded.arguments)("$name", ({ repositoryURL, branch, expect: want }) => {
    expect(pullRequestListArguments(repositoryURL, branch) ?? null).toEqual(want);
  });
});

describe("the pull request the badge shows", () => {
  it.each(recorded.cases)("$name", ({ repositoryURL, branch, artifactURLs, ghOutput, expect: want }) => {
    const output = typeof ghOutput === "string" ? ghOutput : JSON.stringify(ghOutput);
    expect(resolvePullRequest(output, repositoryURL, branch, artifactURLs) ?? null).toEqual(want);
  });

  it("is recorded for every way the selection can end", () => {
    expect(recorded.cases.length).toBeGreaterThan(40);
    expect(recorded.cases.some((entry) => entry.expect === null)).toBe(true);
    expect(new Set(recorded.cases.flatMap((entry) => (entry.expect ? [entry.expect.state] : [])))).toEqual(new Set(["draft", "open", "merged", "closed"]));
  });
});

describe("mapPullRequestState", () => {
  it("reads the state without case, and a draft only when open", () => {
    expect(mapPullRequestState("open", true)).toBe("draft");
    expect(mapPullRequestState("MERGED", true)).toBe("merged");
    expect(mapPullRequestState("anything else", false)).toBe("closed");
  });
});
