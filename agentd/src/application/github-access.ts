import { HolderRequestBroker } from "./holder-request-broker.js";
import type { GithubAgentOperation, GithubAgentResult, GithubFollowAccess } from "../domain/github-follow.js";

/** The Host refused or failed an agent's pull request request. `code` is the Host's (`githubNotFound`, `githubFollowedElsewhere`, ...). */
export class GithubRequestError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export const GITHUB_UNAVAILABLE = "The Host that follows pull requests is not connected";
const GITHUB_TIMEOUT = "GitHub did not answer in time";
/** A follow reads the pull request once; a tool call should not hang longer than a read can take. */
const GITHUB_REQUEST_TIMEOUT_MS = 45_000;

/**
 * The daemon's side of the `githubRequests` link: sends an agent's request to the holder (the Host's link) and settles it with the
 * holder's `completeGithubRequest`. Never sent again when the link drops: a follow the Host already applied must not apply twice.
 */
export class GithubRequestHolder<Socket> {
  private readonly broker: HolderRequestBroker<Socket, GithubAgentResult>;

  constructor(
    findHolder: () => Socket | undefined,
    private readonly send: (holder: Socket, event: { type: "githubRequested"; requestId: string; sessionId: string; operation: GithubAgentOperation }) => void,
  ) {
    this.broker = new HolderRequestBroker({ findHolder, idPrefix: "github", label: "GitHub", unavailable: GITHUB_UNAVAILABLE, timeout: GITHUB_TIMEOUT });
  }

  request(sessionId: string, operation: GithubAgentOperation, timeoutMs = GITHUB_REQUEST_TIMEOUT_MS): Promise<GithubAgentResult> {
    return this.broker.request(Date.now() + timeoutMs, (holder, requestId) => {
      this.send(holder, { type: "githubRequested", requestId, sessionId, operation });
    });
  }

  complete(holder: Socket, command: { requestId: string; result?: GithubAgentResult; errorCode?: string; errorMessage?: string }): void {
    if (command.errorMessage || command.errorCode) {
      this.broker.settle(holder, command.requestId, { error: new GithubRequestError(command.errorCode ?? "githubUnavailable", command.errorMessage ?? "The Host refused the request.") });
      return;
    }
    if (!command.result) {
      this.broker.settle(holder, command.requestId, { error: new GithubRequestError("githubUnavailable", "The Host answered without a result.") });
      return;
    }
    this.broker.settle(holder, command.requestId, { result: command.result });
  }

  holderRegistered(holder: Socket): void { this.broker.holderRegistered(holder); }
  holderLeft(holder: Socket): void { this.broker.holderLeft(holder); }
  stop(): void { this.broker.stop(); }
}

/** The daemon's pull request access: every call is one request to the Host. */
export class DaemonGithubAccess implements GithubFollowAccess {
  constructor(private readonly request: (sessionId: string, operation: GithubAgentOperation) => Promise<GithubAgentResult>) {}

  follow(sessionId: string, input: { repo?: string; number: number; move?: boolean }): Promise<GithubAgentResult> {
    return this.request(sessionId, { op: "follow", number: input.number, ...(input.repo === undefined ? {} : { repo: input.repo }), ...(input.move === undefined ? {} : { move: input.move }) });
  }

  unfollow(sessionId: string, input: { repo?: string; number: number }): Promise<GithubAgentResult> {
    return this.request(sessionId, { op: "unfollow", number: input.number, ...(input.repo === undefined ? {} : { repo: input.repo }) });
  }
}
