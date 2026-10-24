// Which pull request the HUD's PR badge shows, from what `gh pr list` printed. Ported rule by rule from
// Picky/Sessions/PickyGitHubPullRequestStatus.swift (`RepositoryIdentity`, `listArguments`, `parseCandidates`, `selectCandidate`,
// `mapState`; that Swift code was deleted in step 3a-3c); contracts/repository/pull-requests.json records the Swift answers
// and this implementation passes it (docs/multi-platform-plan.md section 7, step 3a-6). Pure: it starts no process.

export type PullRequestState = "draft" | "open" | "merged" | "closed";

export interface PullRequest {
  number: number;
  title: string;
  url: string;
  state: PullRequestState;
}

/** One row of `gh pr list`, with the two fields the selection compares. */
export interface PullRequestCandidate {
  pullRequest: PullRequest;
  headRefName: string;
  /** The login that owns the head repository; absent for a deleted fork. */
  headRepositoryOwner?: string;
}

export interface RepositoryIdentity {
  host: string;
  owner: string;
  name: string;
  /** What `gh --repo` takes: `owner/name` on github.com, `host/owner/name` elsewhere. */
  selector: string;
  /** Host, owner, and name without case: two URLs name one repository when their keys are equal. */
  key: string;
}

/** A URL `URL(string:)` would take: well formed, no spaces or control characters. */
function parseUrl(text: string): URL | undefined {
  if (text === "" || /[\s\u0000-\u001f\u007f]/.test(text)) return undefined;
  try {
    return new URL(text);
  } catch {
    return undefined;
  }
}

function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** The repository a web URL names: its host and the first two path parts (`.git` dropped). Any scheme with a host counts. */
export function repositoryIdentity(webUrl: string | undefined): RepositoryIdentity | undefined {
  const url = webUrl === undefined ? undefined : parseUrl(webUrl);
  if (url === undefined) return undefined;
  const host = url.hostname.toLowerCase();
  if (host === "") return undefined;
  const parts = url.pathname
    .split("/")
    .filter((part) => part !== "")
    .map(decoded);
  if (parts.length < 2) return undefined;
  const owner = parts[0] as string;
  let name = parts[1] as string;
  if (name.toLowerCase().endsWith(".git")) name = name.slice(0, -4);
  if (owner === "" || name === "") return undefined;
  return {
    host,
    owner,
    name,
    selector: host === "github.com" ? `${owner}/${name}` : `${host}/${owner}/${name}`,
    key: `${host}/${owner}/${name}`.toLowerCase(),
  };
}

const LIST_FIELDS = "number,title,url,state,isDraft,headRefName,headRepositoryOwner";

/** The arguments `gh` is started with, or undefined when it is never started (no repository named, blank branch). */
export function pullRequestListArguments(repositoryUrl: string | undefined, branch: string | undefined): string[] | undefined {
  const repository = repositoryIdentity(repositoryUrl);
  if (repository === undefined) return undefined;
  const head = (branch ?? "").trim();
  if (head === "") return undefined;
  return ["pr", "list", "--repo", repository.selector, "--state", "all", "--head", head, "--limit", "20", "--json", LIST_FIELDS];
}

export function mapPullRequestState(rawState: string, isDraft: boolean): PullRequestState {
  switch (rawState.toUpperCase()) {
    case "OPEN":
      return isDraft ? "draft" : "open";
    case "MERGED":
      return "merged";
    default:
      return "closed";
  }
}

/**
 * The rows `gh` printed. All or nothing, like Swift's decoder: one row that lacks a field, or a head owner without a login,
 * makes the whole output unreadable (undefined). A row whose URL is not a URL is dropped and the others stay.
 */
export function parsePullRequestCandidates(output: string): PullRequestCandidate[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  const candidates: PullRequestCandidate[] = [];
  for (const row of parsed as unknown[]) {
    const candidate = readRow(row);
    if (candidate === undefined) return undefined;
    if (candidate !== "dropped") candidates.push(candidate);
  }
  return candidates;
}

/** One row; undefined when it cannot be read, "dropped" when only its URL is bad. */
function readRow(row: unknown): PullRequestCandidate | "dropped" | undefined {
  if (typeof row !== "object" || row === null) return undefined;
  const { number, title, url, state, isDraft, headRefName, headRepositoryOwner } = row as Record<string, unknown>;
  if (typeof number !== "number" || !Number.isInteger(number)) return undefined;
  if (typeof title !== "string" || typeof url !== "string" || typeof state !== "string") return undefined;
  if (typeof isDraft !== "boolean" || typeof headRefName !== "string") return undefined;
  const owner = readOwner(headRepositoryOwner);
  if (owner === null) return undefined;
  if (parseUrl(url) === undefined) return "dropped";
  return {
    pullRequest: { number, title, url, state: mapPullRequestState(state, isDraft) },
    headRefName,
    ...(owner === undefined ? {} : { headRepositoryOwner: owner }),
  };
}

/** The head owner's login; undefined when there is none (null or missing); null when the value cannot be read. */
function readOwner(value: unknown): string | undefined | null {
  if (value === undefined || value === null) return undefined;
  const login = typeof value === "object" ? (value as Record<string, unknown>).login : undefined;
  return typeof login === "string" ? login : null;
}

/** An artifact link as the selection compares it: no query or fragment, no case, no slash at either end. */
function normalizedUrlKey(url: string): string {
  const end = url.search(/[?#]/);
  const text = (end === -1 ? url : url.slice(0, end)).toLowerCase();
  return text.replace(/^\/+/, "").replace(/\/+$/, "");
}

/**
 * The one pull request that belongs to the branch, in order: the only row of this branch in this repository; else the only
 * active (open or draft) row from the repository's owner; else the only row an artifact link names; else the only row from the
 * owner; else none. `gh --head` also lists other repositories' rows and every earlier pull request of a reused branch name.
 */
export function selectPullRequest(
  candidates: readonly PullRequestCandidate[],
  repository: RepositoryIdentity,
  branch: string,
  artifactUrls: readonly string[],
): PullRequest | undefined {
  const matching = candidates.filter((candidate) => candidate.headRefName === branch && repositoryIdentity(candidate.pullRequest.url)?.key === repository.key);
  if (matching.length === 1) return (matching[0] as PullRequestCandidate).pullRequest;

  const sameOwner = matching.filter((candidate) => candidate.headRepositoryOwner?.toLowerCase() === repository.owner.toLowerCase());
  const activeSameOwner = sameOwner.filter((candidate) => candidate.pullRequest.state === "open" || candidate.pullRequest.state === "draft");
  if (activeSameOwner.length === 1) return (activeSameOwner[0] as PullRequestCandidate).pullRequest;

  const artifactKeys = new Set(artifactUrls.map(normalizedUrlKey));
  const artifactMatches = matching.filter((candidate) => artifactKeys.has(normalizedUrlKey(candidate.pullRequest.url)));
  if (artifactMatches.length === 1) return (artifactMatches[0] as PullRequestCandidate).pullRequest;
  if (sameOwner.length === 1) return (sameOwner[0] as PullRequestCandidate).pullRequest;
  return undefined;
}

/** What the badge shows once `gh` printed `output` (exit 0): the selected pull request, or undefined for no badge. */
export function resolvePullRequest(output: string, repositoryUrl: string, branch: string, artifactUrls: readonly string[]): PullRequest | undefined {
  if (pullRequestListArguments(repositoryUrl, branch) === undefined) return undefined;
  const candidates = parsePullRequestCandidates(output);
  const repository = repositoryIdentity(repositoryUrl);
  if (candidates === undefined || repository === undefined) return undefined;
  return selectPullRequest(candidates, repository, branch, artifactUrls);
}
