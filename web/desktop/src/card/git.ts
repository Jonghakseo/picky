/**
 * What the context line knows of the Pickle's folder: the Host's `summary` document, and the pull request of the branch where the Host
 * follows none (`PickyGitRepositoryStatus`, `PickyGitHubPullRequestStatus`, `PickyGitContextRefreshPolicy`). Answers stay with the
 * page, so a card that opens again draws its line at once and corrects it when the new answer comes.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { SessionStatus } from "../../../client-core/src/page/protocol";
import { parseGitSummary, type GitSummary } from "@ui/room/policy/git-summary";
import type { PageSource } from "../page/source";
import type { PullRequestState } from "./github/presentation";

export interface GitState {
  summary: GitSummary | null;
  webUrl?: string;
}
export interface BranchPullRequest { number: number; title: string; url: string; state: PullRequestState }

/** A Pickle's updates ask again once per this many milliseconds, and an answer younger than that is used as it is. */
export const REFRESH_BUCKET_MS = 5_000;
/** A finished Pickle left open looks again this often: someone may be working in the folder by hand. */
export const COMPLETED_REFRESH_MS = 60_000;
/** `PickyGitHubPullRequestStatus.staleAfter`: asking GitHub costs a program start. */
const PULL_REQUEST_FRESH_MS = 300_000;

interface Held<T> { value: T; at: number }
const states = new Map<string, Held<GitState>>();
const pullRequests = new Map<string, Held<BranchPullRequest | undefined>>();

export interface Git {
  state: GitState | undefined;
  /** Of the branch, by looking it up. The Host's followed one comes from the `github` topic. */
  pullRequest: BranchPullRequest | undefined;
  /** After a push or pull: whatever happened, only asking again can tell. */
  refresh(): void;
}

export function useGit(source: PageSource, cwd: string | undefined, { status, updatedAt, links }: { status: SessionStatus | undefined; updatedAt: string | undefined; links: readonly string[] }): Git {
  const [, draw] = useState(0);
  const [tick, setTick] = useState(0);
  const bucket = Math.floor(Date.parse(updatedAt ?? "") / REFRESH_BUCKET_MS) || 0;
  const artifactURLs = useRef(links);
  artifactURLs.current = links;

  useEffect(() => {
    if (!cwd) return;
    let isOver = false;
    const ask = async (): Promise<void> => {
      const held = states.get(cwd);
      if (!held || Date.now() - held.at >= REFRESH_BUCKET_MS) {
        const outcome = await source.command("repository.query", { cwd, query: { kind: "summary" } });
        // No answer says nothing about the folder: the line stays as it is.
        const summary = outcome.ok ? parseGitSummary(outcome.value.document) : null;
        if (!summary) return;
        const { remoteWebURL } = outcome.ok ? (outcome.value.document as { remoteWebURL?: string }) : {};
        states.set(cwd, { value: { summary, ...(remoteWebURL ? { webUrl: remoteWebURL } : {}) }, at: Date.now() });
        if (isOver) return;
        draw((count) => count + 1);
      }
      const { summary, webUrl } = states.get(cwd)!.value;
      const key = pullRequestKey(cwd, states.get(cwd)!.value);
      const known = pullRequests.get(key);
      if (!webUrl || !summary?.branchName || (known && Date.now() - known.at < PULL_REQUEST_FRESH_MS)) return;
      const outcome = await source.command("repository.query", { cwd, query: { kind: "pullRequest", repositoryURL: webUrl, branch: summary.branchName, artifactURLs: artifactURLs.current } });
      const document = outcome.ok ? (outcome.value.document as { pullRequest?: BranchPullRequest; error?: unknown }) : undefined;
      if (!document || document.error) return;
      pullRequests.set(key, { value: document.pullRequest, at: Date.now() });
      if (!isOver) draw((count) => count + 1);
    };
    void ask();
    return () => { isOver = true; };
  }, [cwd, bucket, tick]);
  useEffect(() => {
    if (status !== "completed") return;
    const timer = setInterval(() => setTick((count) => count + 1), COMPLETED_REFRESH_MS);
    return () => clearInterval(timer);
  }, [cwd, status]);

  const state = cwd === undefined ? undefined : states.get(cwd)?.value;
  return {
    state,
    pullRequest: cwd !== undefined && state ? pullRequests.get(pullRequestKey(cwd, state))?.value : undefined,
    refresh: () => {
      // Out of date, and still what the line shows until the answer comes.
      const held = cwd === undefined ? undefined : states.get(cwd);
      if (held) held.at = 0;
      setTick((count) => count + 1);
    },
  };
}

const pullRequestKey = (cwd: string, { webUrl, summary }: GitState): string => [cwd, webUrl, summary?.branchName].join("\n");
