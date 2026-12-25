/**
 * What the context line knows of the Pickle's folder: the Host's `summary` document, and the pull request of the branch where the Host
 * follows none (`PickyGitRepositoryStatus`, `PickyGitHubPullRequestStatus`, `PickyGitContextRefreshPolicy`). Answers stay with the
 * page, so a card that opens again draws its line at once and corrects it when the new answer comes.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { CommandOutcome, SessionStatus } from "../../../client-core/src/page/protocol";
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
type SummaryAnswer = CommandOutcome<"repository.query">;
interface Known {
  states: Map<string, GitState>;
  pullRequests: Map<string, Held<BranchPullRequest | undefined>>;
  /** The last question about each folder: two that come together, or soon after, are one. */
  asked: Map<string, Held<Promise<SummaryAnswer>>>;
}
const knownBySource = new WeakMap<PageSource, Known>();
function knownOf(source: PageSource): Known {
  const known = knownBySource.get(source) ?? { states: new Map(), pullRequests: new Map(), asked: new Map() };
  knownBySource.set(source, known);
  return known;
}

/** The Host's `summary` of a folder. The shared room asks for it as well, for its own line. */
export function folderSummary(source: PageSource, cwd: string): Promise<SummaryAnswer> {
  const { asked } = knownOf(source);
  const last = asked.get(cwd);
  if (last && Date.now() - last.at < REFRESH_BUCKET_MS) return last.value;
  const value = source.command("repository.query", { cwd, query: { kind: "summary" } });
  asked.set(cwd, { value, at: Date.now() });
  // A question that failed is no answer to keep.
  void value.then((outcome) => { if (!outcome.ok && asked.get(cwd)?.value === value) asked.delete(cwd); });
  return value;
}

/** Undefined when there was no answer, which says nothing about the folder: what is known of it stays. */
async function readFolder(source: PageSource, cwd: string): Promise<unknown> {
  const outcome = await folderSummary(source, cwd);
  if (!outcome.ok) return undefined;
  const { document } = outcome.value;
  const summary = parseGitSummary(document);
  if (!summary) return undefined;
  const { remoteWebURL } = document as { remoteWebURL?: string };
  knownOf(source).states.set(cwd, { summary, ...(remoteWebURL ? { webUrl: remoteWebURL } : {}) });
  return document;
}

/** Of the folder's branch, unless it was asked a short while ago. True when there is news; without an answer the old one stays. */
async function readPullRequest(source: PageSource, cwd: string, artifactURLs: readonly string[] | undefined): Promise<boolean> {
  const { states, pullRequests } = knownOf(source);
  const state = states.get(cwd)!;
  const { summary, webUrl } = state;
  const key = pullRequestKey(cwd, state);
  const known = pullRequests.get(key);
  if (!webUrl || !summary?.branchName || (known && Date.now() - known.at < PULL_REQUEST_FRESH_MS)) return false;
  const answer = await source.command("repository.query", { cwd, query: { kind: "pullRequest", repositoryURL: webUrl, branch: summary.branchName, artifactURLs: [...(artifactURLs ?? [])] } });
  const found = answer.ok ? (answer.value.document as { pullRequest?: BranchPullRequest; error?: unknown }) : undefined;
  // Without the Pickle's links "none" is not certain: the card asks again with them.
  if (!found || found.error || (!found.pullRequest && artifactURLs === undefined)) return false;
  pullRequests.set(key, { value: found.pullRequest, at: Date.now() });
  return true;
}

/** Folders looked up ahead, one after another: each question starts Git, and the second one `gh`. */
const ahead = new WeakMap<PageSource, { seen: Set<string>; last: Promise<unknown> }>();

/** `prefetchIfNeeded`: once for each folder, before its Pickle's card is opened. `hasPullRequest`: the Host follows it already. */
export function prefetchGit(source: PageSource, cwd: string | undefined, { hasPullRequest }: { hasPullRequest: boolean }): void {
  const line = ahead.get(source) ?? { seen: new Set<string>(), last: Promise.resolve() };
  ahead.set(source, line);
  if (!cwd || line.seen.has(cwd)) return;
  line.seen.add(cwd);
  line.last = line.last.then(async () => {
    if (!knownOf(source).states.has(cwd) && (await readFolder(source, cwd)) === undefined) return void line.seen.delete(cwd);
    if (!hasPullRequest) await readPullRequest(source, cwd, undefined);
  });
}

export interface Git {
  state: GitState | undefined;
  /** Of the branch, by looking it up. The Host's followed one comes from the `github` topic. */
  pullRequest: BranchPullRequest | undefined;
  /** After a push or pull: whatever happened, only asking again can tell. */
  refresh(): void;
}

export function useGit(source: PageSource, cwd: string | undefined, { status, updatedAt, links }: { status: SessionStatus | undefined; updatedAt: string | undefined; links: readonly string[] }): Git {
  const { states, pullRequests, asked } = knownOf(source);
  const [, draw] = useState(0);
  const [tick, setTick] = useState(0);
  const bucket = Math.floor(Date.parse(updatedAt ?? "") / REFRESH_BUCKET_MS) || 0;
  /** The document the line was drawn from. */
  const drawnFrom = useRef<unknown>(undefined);
  const artifactURLs = useRef(links);
  artifactURLs.current = links;

  useEffect(() => {
    if (!cwd) return;
    let isOver = false;
    const ask = async (): Promise<void> => {
      const document = await readFolder(source, cwd);
      if (document === undefined || isOver) return;
      if (drawnFrom.current !== document) {
        drawnFrom.current = document;
        draw((count) => count + 1);
      }
      if (await readPullRequest(source, cwd, artifactURLs.current) && !isOver) draw((count) => count + 1);
    };
    void ask();
    return () => { isOver = true; };
  }, [cwd, bucket, tick]);
  useEffect(() => {
    if (status !== "completed") return;
    const timer = setInterval(() => setTick((count) => count + 1), COMPLETED_REFRESH_MS);
    return () => clearInterval(timer);
  }, [cwd, status]);

  const state = cwd === undefined ? undefined : states.get(cwd);
  return {
    state,
    pullRequest: cwd !== undefined && state ? pullRequests.get(pullRequestKey(cwd, state))?.value : undefined,
    refresh: () => {
      // Out of date, and still what the line shows until the answer comes.
      if (cwd !== undefined) asked.delete(cwd);
      setTick((count) => count + 1);
    },
  };
}

const pullRequestKey = (cwd: string, { webUrl, summary }: GitState): string => [cwd, webUrl, summary?.branchName].join("\n");
