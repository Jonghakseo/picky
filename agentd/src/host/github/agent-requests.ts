import type { GithubAgentOperation, GithubAgentResult } from "../../domain/github-follow.js";
import type { GithubFollowService } from "./follow-service.js";

/**
 * Applies a Pickle's pull request tool call that arrived on the Host's link to the daemon hosting it (`githubRequested`). The daemon
 * names the session; the link already checked that a child only speaks for its own Pickle. A refusal is a `GithubConnectorError`,
 * whose code the daemon passes on to the tool.
 */
export async function answerAgentGithubRequest(follow: GithubFollowService, sessionId: string, operation: GithubAgentOperation): Promise<GithubAgentResult> {
  switch (operation.op) {
    case "follow": {
      const followed = await follow.followFromAgent(sessionId, { number: operation.number, ...(operation.repo === undefined ? {} : { repo: operation.repo }), ...(operation.move === undefined ? {} : { move: operation.move }) });
      return { ...followed };
    }
    case "unfollow":
      return follow.unfollowFromAgent(sessionId, { number: operation.number, ...(operation.repo === undefined ? {} : { repo: operation.repo }) });
  }
}
