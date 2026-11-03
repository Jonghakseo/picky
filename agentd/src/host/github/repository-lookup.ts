import { repositoryIdentity } from "../../domain/repository/pull-request.js";
import type { AnswerPart, RepositoryQueryRunner } from "../repository/repository-worker-host.js";
import type { RepositoryDocument, RepositoryQuery } from "../repository/repository-types.js";
import type { PullRequestFound } from "./follow-service.js";

/**
 * The Host's own questions to its repository worker for linking a Pickle to its PR (docs/github-connector-plan.md 5.1): which
 * branch a folder is on, which repository it belongs to, and which pull request that branch has. The last one is the PR badge's
 * query, so the PR a Pickle follows is the one the chip showed before: same `gh pr list`, same selection.
 */

/** One query, answered in one piece. Rejects when the worker cannot answer it at all. */
export async function queryRepository(runner: RepositoryQueryRunner, cwd: string, query: RepositoryQuery): Promise<RepositoryDocument> {
  return new Promise<RepositoryDocument>((resolve, reject) => {
    const parts: AnswerPart[] = [];
    const handle = runner.start(
      { cwd, query, fingerprintOnly: false },
      {
        part: (part) => {
          parts.push(part);
          if (!part.final) {
            handle.next();
            return;
          }
          try {
            resolve(JSON.parse(parts.map((entry) => entry.body).join("")) as RepositoryDocument);
          } catch (error) {
            reject(error);
          }
        },
        failed: () => reject(new Error("The repository worker could not answer.")),
      },
    );
  });
}

/** The branch the folder is on. Nothing outside a repository, in a detached HEAD, or when the folder is gone. */
export async function readBranch(runner: RepositoryQueryRunner, cwd: string): Promise<string | undefined> {
  const document = await queryRepository(runner, cwd, { kind: "probe" });
  if (document.kind !== "probe" || "error" in document) return undefined;
  return document.isGitRepository ? document.branchName : undefined;
}

/** `owner/name` of the folder's `origin`, when it is on github.com. */
export async function resolveRepo(runner: RepositoryQueryRunner, cwd: string): Promise<string | undefined> {
  const document = await queryRepository(runner, cwd, { kind: "summary" });
  if (document.kind !== "summary" || "error" in document) return undefined;
  return githubRepoOf(document.remoteWebURL);
}

/**
 * The pull request of `branch` in the folder's repository, from the same lookup the HUD's PR badge makes. This `gh pr list` runs in
 * the repository worker, outside the read queue: when it failed on GitHub's request limit, `onRateLimited` tells the queue.
 */
export async function findPullRequest(runner: RepositoryQueryRunner, cwd: string, branch: string, onRateLimited?: () => void): Promise<PullRequestFound | undefined> {
  const summary = await queryRepository(runner, cwd, { kind: "summary" });
  if (summary.kind !== "summary" || "error" in summary || summary.remoteWebURL === undefined) return undefined;
  const answer = await queryRepository(runner, cwd, { kind: "pullRequest", repositoryURL: summary.remoteWebURL, branch, artifactURLs: [] });
  if (answer.kind === "pullRequest" && !("error" in answer) && answer.rateLimited) onRateLimited?.();
  if (answer.kind !== "pullRequest" || "error" in answer || !answer.pullRequest) return undefined;
  const { number, title, url, state } = answer.pullRequest;
  const repo = githubRepoOfPullRequestUrl(url) ?? githubRepoOf(summary.remoteWebURL);
  if (repo === undefined) return undefined;
  return { repo, number, title, url, state: state === "draft" || state === "open" ? "open" : state, isDraft: state === "draft" };
}

function githubRepoOf(webUrl: string | undefined): string | undefined {
  const identity = repositoryIdentity(webUrl);
  return identity?.host === "github.com" ? `${identity.owner}/${identity.name}` : undefined;
}

function githubRepoOfPullRequestUrl(url: string): string | undefined {
  const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/\d+/.exec(url);
  return match?.[1];
}

/**
 * The runner the clients' repository queries go through, unchanged, except that a PR badge answer naming an open pull request on
 * github.com is also told to `onOpenPullRequest`: the follow service links the Pickle in that folder now instead of on its next
 * round. The answer reaches the client exactly as the worker gave it; a part that cannot be read is simply not told.
 */
export function observingPullRequestAnswers(
  runner: RepositoryQueryRunner,
  onOpenPullRequest: (cwd: string, branch: string, ref: { repo: string; number: number }) => void,
): RepositoryQueryRunner {
  return {
    runRemote: (request, sink) => runner.runRemote(request, sink),
    start: (request, sink) => {
      const { query } = request;
      if (query.kind !== "pullRequest" || request.fingerprintOnly) return runner.start(request, sink);
      const bodies: string[] = [];
      return runner.start(request, {
        failed: () => sink.failed(),
        part: (part) => {
          bodies.push(part.body);
          sink.part(part);
          if (!part.final) return;
          const ref = openPullRequestOf(bodies.join(""));
          if (ref) onOpenPullRequest(request.cwd, query.branch, ref);
        },
      });
    },
  };
}

function openPullRequestOf(body: string): { repo: string; number: number } | undefined {
  let document: RepositoryDocument;
  try {
    document = JSON.parse(body) as RepositoryDocument;
  } catch {
    return undefined;
  }
  if (document.kind !== "pullRequest" || "error" in document || !document.pullRequest) return undefined;
  const { state, url, number } = document.pullRequest;
  if (state !== "open" && state !== "draft") return undefined;
  const repo = githubRepoOfPullRequestUrl(url);
  return repo === undefined ? undefined : { repo, number };
}
