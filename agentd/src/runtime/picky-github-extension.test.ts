import { describe, expect, it } from "vitest";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { parsePullRequestReference, type GithubAgentResult, type GithubFollowAccess } from "../domain/github-follow.js";
import { createPickyGithubTools } from "./picky-github-extension.js";

class FakeAccess implements GithubFollowAccess {
  calls: Array<[string, string, object]> = [];
  result: GithubAgentResult = { repo: "orbitlab/picky", number: 812, title: "Follow PRs", state: "open", alreadyFollowing: false };
  error: Error | undefined;
  async follow(sessionId: string, input: { repo?: string; number: number; move?: boolean }) {
    this.calls.push(["follow", sessionId, input]);
    if (this.error) throw this.error;
    return this.result;
  }
  async unfollow(sessionId: string, input: { repo?: string; number: number }) {
    this.calls.push(["unfollow", sessionId, input]);
    if (this.error) throw this.error;
    return this.result;
  }
}

async function run(tool: ToolDefinition, params: object): Promise<string> {
  const result = await tool.execute("call-1", params as never, undefined, undefined, {} as never);
  return result.content.map((part) => ("text" in part ? part.text : "")).join("");
}

describe("reading what the model names", () => {
  it.each([
    ["https://github.com/orbitlab/picky/pull/812", { repo: "orbitlab/picky", number: 812 }],
    ["https://github.com/orbitlab/picky/pull/812/files?w=1#diff", { repo: "orbitlab/picky", number: 812 }],
    ["orbitlab/picky#812", { repo: "orbitlab/picky", number: 812 }],
    ["#812", { number: 812 }],
    [" 812 ", { number: 812 }],
  ])("%s", (text, expected) => {
    expect(parsePullRequestReference(text)).toEqual(expected);
  });

  it("refuses text that names no pull request, so nothing odd reaches the Host", () => {
    for (const text of ["", "latest", "orbitlab/picky", "https://example.com/o/r/pull/1", "0 && rm", "-1"]) expect(() => parsePullRequestReference(text), text).toThrow();
  });
});

describe("pr_follow and pr_unfollow", () => {
  it("follow for the session the tool belongs to, and tell the agent what the user can expect", async () => {
    const access = new FakeAccess();
    const [follow] = createPickyGithubTools(access, "s-pay");
    const text = await run(follow!, { pr: "https://github.com/orbitlab/picky/pull/812" });
    expect(access.calls).toEqual([["follow", "s-pay", { repo: "orbitlab/picky", number: 812 }]]);
    expect(text).toContain('Now watching orbitlab/picky#812 ("Follow PRs")');
    expect(text).toContain("Auto-management is off unless the user turns it on");
  });

  it("pass move only when the agent says so, and say when the Pickle already watches or the PR was moved", async () => {
    const access = new FakeAccess();
    const [follow] = createPickyGithubTools(access, "s1");
    access.result = { repo: "o/r", number: 7, alreadyFollowing: true };
    expect(await run(follow!, { pr: "o/r#7" })).toBe("This Pickle already watches o/r#7.");
    access.result = { repo: "o/r", number: 7, alreadyFollowing: false, movedFrom: "s0" };
    expect(await run(follow!, { pr: "o/r#7", move: true })).toContain("moved from another Pickle (s0)");
    expect(access.calls.map((call) => call[2])).toEqual([{ repo: "o/r", number: 7 }, { repo: "o/r", number: 7, move: true }]);
  });

  it("let the Host's refusal reach the agent as the tool's error", async () => {
    const access = new FakeAccess();
    access.error = Object.assign(new Error("Another Pickle follows o/r#7. Ask the user."), { code: "githubFollowedElsewhere" });
    const [follow, unfollow] = createPickyGithubTools(access, "s1");
    await expect(run(follow!, { pr: "o/r#7" })).rejects.toThrow("Ask the user");
    await expect(run(unfollow!, { pr: "o/r#7" })).rejects.toThrow("Ask the user");
  });

  it("unfollow says Picky will not link the PR again by its branch", async () => {
    const access = new FakeAccess();
    const [, unfollow] = createPickyGithubTools(access, "s1");
    const text = await run(unfollow!, { pr: "#812" });
    expect(access.calls).toEqual([["unfollow", "s1", { number: 812 }]]);
    expect(text).toContain("will not link it to this Pickle again by its branch");
  });
});
