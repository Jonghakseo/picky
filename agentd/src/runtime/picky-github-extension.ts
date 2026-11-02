import { defineTool, type InlineExtension, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { GithubAgentResult, GithubFollowAccess } from "../domain/github-follow.js";

/**
 * The pull request tools of one Pickle (docs/github-connector-plan.md 5.1). One extension belongs to one runtime handle, so the tools
 * know which session they run in and the Host needs no proof of who asks. Pickles only: the main agent has no PR to follow.
 *
 * Picky already follows the pull request of a Pickle's own branch. These tools are for a pull request the user names: somebody
 * else's, another repository's, or one the user unlinked and wants back.
 */
export const PICKY_GITHUB_EXTENSION_NAME = "picky-github";

const FOLLOW_DESCRIPTION = [
  "Follow a GitHub pull request for the user in Picky: its review state and CI show on this Pickle's PR chip, and the user can let you handle new reviews and CI failures.",
  "Use it when the user asks you to follow, watch, or track a pull request (\"follow PR #812\", \"keep an eye on this PR\"), or to connect one back after they unlinked it.",
  "Picky already follows the pull request of your own branch, so do not call it for that one.",
  "Give a pull request URL, or owner/name together with the number, or just the number for the repository of your folder.",
  "One pull request belongs to one Pickle. If another Pickle follows it, the result says so: ask the user whether to move it here, and only then call again with move set to true.",
  "It needs the user's GitHub connection; if it is missing, tell the user to connect GitHub in Hub > Integrations.",
].join(" ");

const UNFOLLOW_DESCRIPTION = [
  "Stop following a pull request in Picky: its chip, new-activity dot, and auto-management leave this Pickle, and Picky will not link it to this Pickle again by its branch.",
  "Use it when the user asks you to stop following a pull request, or says one is not this Pickle's. It changes nothing on GitHub.",
].join(" ");

const FollowParams = Type.Object({
  pr: Type.String({ description: "A pull request URL (https://github.com/owner/name/pull/812), owner/name#812, #812, or 812." }),
  move: Type.Optional(Type.Boolean({ description: "Take it from another Pickle that follows it. Only after the user agreed." })),
});

const UnfollowParams = Type.Object({
  pr: Type.String({ description: "A pull request URL, owner/name#812, #812, or 812." }),
});

export interface PullRequestReference {
  repo?: string;
  number: number;
}

/** Reads what the model passed for a pull request. Rejects text that names no pull request. */
export function parsePullRequestReference(value: string): PullRequestReference {
  const text = value.trim();
  const url = /^https?:\/\/github\.com\/([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)\/pull\/(\d+)(?:[/?#].*)?$/i.exec(text);
  if (url) return { repo: url[1] as string, number: Number(url[2]) };
  const short = /^([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)#(\d+)$/.exec(text);
  if (short) return { repo: short[1] as string, number: Number(short[2]) };
  const bare = /^#?(\d+)$/.exec(text);
  if (bare) return { number: Number(bare[1]) };
  throw new Error("Give a pull request URL, owner/name#number, or a number.");
}

export function createPickyGithubExtension(access: GithubFollowAccess, sessionId: string): InlineExtension {
  return {
    name: PICKY_GITHUB_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      for (const tool of createPickyGithubTools(access, sessionId)) pi.registerTool(tool);
    },
  };
}

export function createPickyGithubTools(access: GithubFollowAccess, sessionId: string): ToolDefinition[] {
  const follow = defineTool({
    name: "pr_follow",
    label: "Follow pull request",
    description: FOLLOW_DESCRIPTION,
    promptSnippet: "pr_follow: follow a GitHub pull request the user named, so Picky shows and watches it for this Pickle.",
    parameters: FollowParams,
    execute: async (_toolCallId, params) => {
      const input = params as { pr: string; move?: boolean };
      const reference = parsePullRequestReference(input.pr);
      const result = await access.follow(sessionId, { ...reference, ...(input.move === undefined ? {} : { move: input.move }) });
      return { content: [{ type: "text" as const, text: describeFollow(result) }], details: { repo: result.repo, number: result.number } };
    },
  });
  const unfollow = defineTool({
    name: "pr_unfollow",
    label: "Unfollow pull request",
    description: UNFOLLOW_DESCRIPTION,
    promptSnippet: "pr_unfollow: stop following a pull request in Picky for this Pickle.",
    parameters: UnfollowParams,
    execute: async (_toolCallId, params) => {
      const reference = parsePullRequestReference((params as { pr: string }).pr);
      const result = await access.unfollow(sessionId, reference);
      return { content: [{ type: "text" as const, text: `Stopped following ${result.repo}#${result.number}. Picky will not link it to this Pickle again by its branch; the user can connect it back.` }], details: { repo: result.repo, number: result.number } };
    },
  });
  return [follow, unfollow];
}

function describeFollow(result: GithubAgentResult): string {
  const subject = `${result.repo}#${result.number}${result.title ? ` ("${result.title}")` : ""}`;
  if (result.alreadyFollowing) return `This Pickle already follows ${subject}.`;
  const moved = result.movedFrom ? ` It was moved from another Pickle (${result.movedFrom}).` : "";
  return `Now following ${subject}${result.state && result.state !== "open" ? ` (${result.state})` : ""}.${moved} Its review and CI state show on this Pickle's PR chip. Auto-management is off unless the user turns it on.`;
}
