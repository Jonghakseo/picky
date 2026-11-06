import {
  MERGE_STATE_STATUSES,
  type Actor,
  type CiJob,
  type CiSummary,
  type MergeMethod,
  type MergeStateStatus,
  type PrRef,
  type PrState,
  type PullRequestDetail,
  type PullRequestStatus,
  type RecentEvent,
  type RepositoryFacts,
  type ReviewDecision,
  type Reviewer,
  type ReviewerVerdict,
  type ThreadDetail,
} from "./pr-types.js";
import { ciJobUrl, githubWebUrl } from "./web-url.js";

/**
 * The GraphQL the watch and the popover read (docs/github-connector-plan.md 5.7). Up to `MAX_BATCH` pull requests share one
 * request through aliases; the popover's list of threads and CI jobs is a second, single-PR query. Pure: it builds the text and
 * reads the answer, and starts nothing.
 */

/** Aliases in one request. GitHub scores such a query at one point (measured with 30 pull requests of cli/cli). */
export const MAX_BATCH = 30;
const LATEST_REVIEWS = 20;
const RECENT_EVENTS = 20;
const CI_CONTEXTS = 50;
const DETAIL_THREADS = 100;
const DETAIL_CONTEXTS = 100;
const PREVIEW_CHARS = 160;

const CONTEXT_FIELDS = `__typename
  ... on CheckRun { name status conclusion detailsUrl }
  ... on StatusContext { context state targetUrl }`;

const BATCH_FRAGMENTS = `
fragment RepoFields on Repository {
  autoMergeAllowed mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed viewerDefaultMergeMethod deleteBranchOnMerge viewerPermission
}
fragment PrFields on PullRequest {
  number state isDraft title url author { login } headRefOid headRefName baseRefName isCrossRepository reviewDecision mergeStateStatus
  autoMergeRequest { enabledBy { login } }
  latestReviews(first: ${LATEST_REVIEWS}) { nodes { state author { login __typename } commit { oid } } }
  reviews(last: ${RECENT_EVENTS}) { nodes { databaseId state submittedAt author { login __typename } } }
  comments(last: ${RECENT_EVENTS}) { nodes { databaseId createdAt author { login __typename } } }
  reviewRequests(first: ${LATEST_REVIEWS}) { nodes { requestedReviewer { ... on User { login } } } }
  reviewThreads(first: 50) { totalCount nodes { isResolved isOutdated } }
  commits(last: 1) { nodes { commit { oid statusCheckRollup { state contexts(first: ${CI_CONTEXTS}) { totalCount nodes { ${CONTEXT_FIELDS} } } } } } }
}`;

const OWNER_OR_NAME = /^[A-Za-z0-9._-]+$/;

/** `owner/name` split and checked: the text goes into a query as a literal, so nothing but plain name characters may pass. */
export function splitRepo(repo: string): { owner: string; name: string } | undefined {
  const [owner, name, ...rest] = repo.split("/");
  if (!owner || !name || rest.length > 0 || !OWNER_OR_NAME.test(owner) || !OWNER_OR_NAME.test(name)) return undefined;
  return { owner, name };
}

/** One query for up to `MAX_BATCH` pull requests; the alias of ref `i` is `p<i>`. Refs whose repository name is not plain are left out. */
export function buildStatusQuery(refs: readonly PrRef[]): { query: string; aliases: Array<{ alias: string; ref: PrRef }> } {
  const aliases: Array<{ alias: string; ref: PrRef }> = [];
  const parts: string[] = [];
  for (const ref of refs.slice(0, MAX_BATCH)) {
    const parsed = splitRepo(ref.repo);
    if (!parsed || !Number.isInteger(ref.number) || ref.number <= 0) continue;
    const alias = `p${aliases.length}`;
    aliases.push({ alias, ref });
    parts.push(`${alias}: repository(owner: ${JSON.stringify(parsed.owner)}, name: ${JSON.stringify(parsed.name)}) { ...RepoFields pullRequest(number: ${ref.number}) { ...PrFields } }`);
  }
  return { query: `query PrStatus { rateLimit { limit cost remaining resetAt } ${parts.join(" ")} }${BATCH_FRAGMENTS}`, aliases };
}

export interface StatusBatchResult {
  statuses: Map<string, PullRequestStatus>;
  /** Refs the answer had no pull request for: not found, or this account cannot see them. */
  missing: PrRef[];
  /**
   * The part of `missing` that GitHub answered with an explicit `null` for the repository or the pull request: it does not exist or
   * this account cannot see it. The rest of `missing` is an answer that could not be read, which is worth another try.
   */
  unseen: PrRef[];
}

/**
 * `errors` are the answer's GraphQL errors. A `null` alias means "this account cannot see it" only when every error is NOT_FOUND (or
 * there is none): with an INTERNAL, SERVICE_UNAVAILABLE, FORBIDDEN (SAML), or timeout error beside it, the null may be that failure, so
 * the pull request stays readable and the next round asks again.
 */
export function parseStatusBatch(data: unknown, aliases: ReadonlyArray<{ alias: string; ref: PrRef }>, errors?: ReadonlyArray<{ type?: string }>): StatusBatchResult {
  const onlyNotFound = (errors ?? []).every((error) => error.type === "NOT_FOUND");
  const statuses = new Map<string, PullRequestStatus>();
  const missing: PrRef[] = [];
  const unseen: PrRef[] = [];
  const root = asRecord(data);
  for (const { alias, ref } of aliases) {
    const repository = asRecord(root?.[alias]);
    const status = repository ? readStatus(ref, repository) : undefined;
    if (status) {
      statuses.set(statusKey(ref), status);
      continue;
    }
    missing.push(ref);
    if (onlyNotFound && root !== undefined && (root[alias] === null || (repository !== undefined && repository.pullRequest === null))) unseen.push(ref);
  }
  return { statuses, missing, unseen };
}

function statusKey(ref: PrRef): string {
  return `${ref.repo.toLowerCase()}#${ref.number}`;
}

function readStatus(ref: PrRef, repository: Record<string, unknown>): PullRequestStatus | undefined {
  const pr = asRecord(repository.pullRequest);
  if (!pr) return undefined;
  const number = asNumber(pr.number);
  const headSha = asString(pr.headRefOid);
  if (number === undefined || asString(pr.url) === undefined || headSha === undefined) return undefined;
  // A page that is not on github.com is not opened: the pull request's own address stands in for it.
  const url = githubWebUrl(asString(pr.url)) ?? `https://github.com/${ref.repo}/pull/${number}`;
  const commit = asRecord(asRecord(asArray(asRecord(pr.commits)?.nodes)[0])?.commit);
  const rollup = asRecord(commit?.statusCheckRollup);
  const { ci, jobs } = readCi(rollup);
  const threads = readThreads(asRecord(pr.reviewThreads));
  const authorLogin = asString(asRecord(pr.author)?.login);
  return {
    repo: ref.repo,
    number,
    title: asString(pr.title) ?? "",
    url,
    state: readState(asString(pr.state)),
    isDraft: pr.isDraft === true,
    headRef: asString(pr.headRefName) ?? "",
    baseRef: asString(pr.baseRefName) ?? "",
    // Unknown counts as a fork: the Host then leaves the head branch alone after a merge.
    isCrossRepository: pr.isCrossRepository !== false,
    headSha,
    ...(authorLogin ? { authorLogin } : {}),
    reviewDecision: readDecision(asString(pr.reviewDecision)),
    mergeStateStatus: readMergeState(asString(pr.mergeStateStatus)),
    autoMerge: readAutoMerge(asRecord(pr.autoMergeRequest)),
    reviewers: readReviewers(asRecord(pr.latestReviews), headSha, authorLogin),
    requestedReviewers: asArray(asRecord(pr.reviewRequests)?.nodes)
      .map((node) => asString(asRecord(asRecord(node)?.requestedReviewer)?.login))
      .filter((login): login is string => login !== undefined),
    threads,
    ci,
    ciJobs: jobs,
    recent: readRecent(pr),
    repository: readRepositoryFacts(repository),
  };
}

function readState(value: string | undefined): PrState {
  if (value === "MERGED") return "merged";
  return value === "CLOSED" ? "closed" : "open";
}

const DECISIONS: Readonly<Record<string, ReviewDecision>> = { APPROVED: "approved", CHANGES_REQUESTED: "changesRequested", REVIEW_REQUIRED: "reviewRequired" };

function readDecision(value: string | undefined): ReviewDecision {
  return DECISIONS[value ?? ""] ?? "none";
}

function readMergeState(value: string | undefined): MergeStateStatus {
  return (MERGE_STATE_STATUSES as readonly string[]).includes(value ?? "") ? (value as MergeStateStatus) : "UNKNOWN";
}

function readAutoMerge(request: Record<string, unknown> | undefined): { enabledBy: string } | null {
  if (!request) return null;
  return { enabledBy: asString(asRecord(request.enabledBy)?.login) ?? "" };
}

const VERDICTS: Readonly<Record<string, ReviewerVerdict>> = { APPROVED: "approved", CHANGES_REQUESTED: "changesRequested", COMMENTED: "commented", DISMISSED: "dismissed" };

function readVerdict(value: string | undefined): ReviewerVerdict | undefined {
  return VERDICTS[value ?? ""];
}

function readActor(value: unknown): Actor | undefined {
  const actor = asRecord(value);
  const login = asString(actor?.login);
  if (!login) return undefined;
  return { login, isBot: actor?.__typename === "Bot" || login.endsWith("[bot]") };
}

/** The author's own replies in review threads come back as "commented" reviews; they are not a reviewer of their own PR. */
function readReviewers(latest: Record<string, unknown> | undefined, headSha: string, authorLogin: string | undefined): Reviewer[] {
  const reviewers: Reviewer[] = [];
  for (const node of asArray(latest?.nodes)) {
    const review = asRecord(node);
    const author = readActor(review?.author);
    const verdict = readVerdict(asString(review?.state));
    if (!author || !verdict || author.login === authorLogin) continue;
    // `gh pr view` leaves the commit empty; GraphQL has it. A review with no commit is not claimed to be old.
    const reviewed = asString(asRecord(review?.commit)?.oid);
    reviewers.push({ login: author.login, verdict, reviewedBeforeHead: reviewed !== undefined && reviewed !== "" && reviewed !== headSha, isBot: author.isBot });
  }
  return reviewers;
}

function readThreads(threads: Record<string, unknown> | undefined): { unresolved: number; total: number } {
  const total = asNumber(threads?.totalCount) ?? 0;
  const nodes = asArray(threads?.nodes).map(asRecord);
  // Only the first 50 threads are read in the batch: when there are more, the unresolved ones among the rest are not counted.
  const unresolved = nodes.filter((node) => node?.isResolved === false).length;
  return { unresolved, total: Math.max(total, nodes.length) };
}

function readRecent(pr: Record<string, unknown>): RecentEvent[] {
  const reviews = asArray(asRecord(pr.reviews)?.nodes).map(readReviewEvent);
  const comments = asArray(asRecord(pr.comments)?.nodes).map(readCommentEvent);
  return [...reviews, ...comments].filter((event): event is RecentEvent => event !== undefined).sort((a, b) => a.atMs - b.atMs);
}

function readReviewEvent(node: unknown): RecentEvent | undefined {
  const review = asRecord(node);
  const id = asNumber(review?.databaseId);
  const author = readActor(review?.author);
  const verdict = readVerdict(asString(review?.state));
  const atMs = Date.parse(asString(review?.submittedAt) ?? "");
  // A pending review is the author's draft and has no submission time.
  if (id === undefined || !author || !verdict || !Number.isFinite(atMs)) return undefined;
  return { id: `review:${id}`, kind: "review", author, atMs, verdict };
}

function readCommentEvent(node: unknown): RecentEvent | undefined {
  const comment = asRecord(node);
  const id = asNumber(comment?.databaseId);
  const author = readActor(comment?.author);
  const atMs = Date.parse(asString(comment?.createdAt) ?? "");
  if (id === undefined || !author || !Number.isFinite(atMs)) return undefined;
  return { id: `comment:${id}`, kind: "comment", author, atMs };
}

function readRepositoryFacts(repository: Record<string, unknown>): RepositoryFacts {
  const mergeMethods: MergeMethod[] = [];
  if (repository.mergeCommitAllowed !== false) mergeMethods.push("merge");
  if (repository.squashMergeAllowed !== false) mergeMethods.push("squash");
  if (repository.rebaseMergeAllowed !== false) mergeMethods.push("rebase");
  const preferred = asString(repository.viewerDefaultMergeMethod)?.toLowerCase();
  const defaultMergeMethod = mergeMethods.find((method) => method === preferred) ?? mergeMethods[0] ?? "merge";
  const permission = asString(repository.viewerPermission);
  return {
    mergeMethods,
    defaultMergeMethod,
    deleteBranchOnMerge: repository.deleteBranchOnMerge === true,
    autoMergeAllowed: repository.autoMergeAllowed === true,
    // READ and TRIAGE cannot merge, update a branch, or request a review; no permission field at all stays unknown (true).
    viewerCanWrite: permission === undefined ? true : ["WRITE", "MAINTAIN", "ADMIN"].includes(permission),
  };
}

const FAILING_CONCLUSIONS = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"]);

function readCi(rollup: Record<string, unknown> | undefined): { ci: CiSummary; jobs: CiJob[] } {
  if (!rollup) return { ci: { state: "none", total: 0, passed: 0, failing: 0, running: 0 }, jobs: [] };
  const contexts = asRecord(rollup.contexts);
  const { jobs, replaced } = readJobs(contexts?.nodes);
  const failing = jobs.filter((job) => job.state === "failing").length;
  const running = jobs.filter((job) => job.state === "running").length;
  const passed = jobs.filter((job) => job.state === "passed").length;
  const listedAll = jobs.length + replaced >= (asNumber(contexts?.totalCount) ?? 0);
  const total = Math.max((asNumber(contexts?.totalCount) ?? 0) - replaced, jobs.length);
  const rollupState = asString(rollup.state);
  // GitHub's rollup counts a replaced cancelled run as a failure; when every run is listed, the jobs themselves are the truer answer.
  const rollupFailing = (rollupState === "FAILURE" || rollupState === "ERROR") && !(listedAll && replaced > 0);
  let state: CiSummary["state"];
  if (rollupFailing || failing > 0) state = "failing";
  else if (rollupState === "PENDING" || rollupState === "EXPECTED" || running > 0) state = "running";
  else state = total === 0 ? "none" : "passing";
  return { ci: { state, total, passed, failing, running }, jobs };
}

/**
 * One push can start the same workflow several times (a pull request opened, labeled, and synchronized at once); a concurrency
 * group then cancels all but one, and the rollup still lists every run under the same job name. A cancelled run whose name
 * also has a run that was not cancelled was replaced, not failed, so it is left out. A cancelled run with no replacement
 * still counts as failing.
 */
function readJobs(nodes: unknown): { jobs: CiJob[]; replaced: number } {
  const read = asArray(nodes).map((node) => ({ job: readJob(node), cancelled: isCancelledCheckRun(node) }));
  const live = new Set(read.filter((entry) => entry.job && !entry.cancelled).map((entry) => entry.job!.name));
  const kept = read.filter((entry) => !(entry.cancelled && entry.job && live.has(entry.job.name)));
  return { jobs: kept.map((entry) => entry.job).filter((job): job is CiJob => job !== undefined), replaced: read.length - kept.length };
}

function isCancelledCheckRun(node: unknown): boolean {
  const context = asRecord(node);
  return context?.__typename === "CheckRun" && asString(context.conclusion) === "CANCELLED";
}

function readJob(node: unknown): CiJob | undefined {
  const context = asRecord(node);
  if (!context) return undefined;
  if (context.__typename === "StatusContext") {
    const name = asString(context.context);
    if (!name) return undefined;
    const state = asString(context.state);
    const url = ciJobUrl(asString(context.targetUrl));
    return { name, state: state === "SUCCESS" ? "passed" : state === "FAILURE" || state === "ERROR" ? "failing" : "running", ...(url ? { url } : {}) };
  }
  const name = asString(context.name);
  if (!name) return undefined;
  const url = ciJobUrl(asString(context.detailsUrl));
  const conclusion = asString(context.conclusion);
  const state = asString(context.status) !== "COMPLETED" ? "running" : conclusion !== undefined && FAILING_CONCLUSIONS.has(conclusion) ? "failing" : "passed";
  return { name, state, ...(url ? { url } : {}) };
}

// MARK: Popover detail

export const DETAIL_QUERY = `query PrDetail($owner: String!, $name: String!, $number: Int!) {
  rateLimit { limit cost remaining resetAt }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: ${DETAIL_THREADS}) { totalCount nodes { isResolved isOutdated path line comments(first: 1) { totalCount nodes { author { login } bodyText url } } } }
      commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: ${DETAIL_CONTEXTS}) { totalCount nodes { ${CONTEXT_FIELDS} } } } } } }
    }
  }
}`;

/** At most this many unresolved threads are listed; the rest is a count. */
export const DETAIL_THREAD_LIMIT = 3;

export function parseDetail(data: unknown, ref: PrRef, known: { unresolvedTotal: number; threadsTotal: number } | undefined): PullRequestDetail | undefined {
  const pr = asRecord(asRecord(asRecord(data)?.repository)?.pullRequest);
  if (!pr) return undefined;
  const threads = asRecord(pr.reviewThreads);
  const nodes = asArray(threads?.nodes).map(asRecord).filter((node): node is Record<string, unknown> => node !== undefined);
  const unresolved = nodes.filter((node) => node.isResolved === false);
  const listed: ThreadDetail[] = unresolved.slice(0, DETAIL_THREAD_LIMIT).map(readThread);
  const commit = asRecord(asRecord(asArray(asRecord(pr.commits)?.nodes)[0])?.commit);
  const { jobs } = readJobs(asRecord(asRecord(commit?.statusCheckRollup)?.contexts)?.nodes);
  return {
    repo: ref.repo,
    number: ref.number,
    threads: listed,
    // The detail read lists up to 100 threads, the batch counts the first 50: the larger count is the truer one.
    unresolvedTotal: Math.max(unresolved.length, known?.unresolvedTotal ?? 0),
    threadsTotal: Math.max(asNumber(threads?.totalCount) ?? 0, nodes.length, known?.threadsTotal ?? 0),
    ciJobs: jobs.filter((job) => job.state !== "passed"),
    passedCount: jobs.filter((job) => job.state === "passed").length,
  };
}

function readThread(node: Record<string, unknown>): ThreadDetail {
  const comments = asRecord(node.comments);
  const first = asRecord(asArray(comments?.nodes)[0]);
  const path = asString(node.path);
  const line = asNumber(node.line);
  const url = githubWebUrl(asString(first?.url));
  const body = (asString(first?.bodyText) ?? "").split(/\r?\n/).map((part) => part.trim()).find((part) => part !== "") ?? "";
  return {
    ...(path ? { path } : {}),
    ...(line === undefined ? {} : { line }),
    author: asString(asRecord(first?.author)?.login) ?? "",
    preview: body.length > PREVIEW_CHARS ? `${body.slice(0, PREVIEW_CHARS - 3)}...` : body,
    replyCount: Math.max((asNumber(comments?.totalCount) ?? 1) - 1, 0),
    ...(url ? { url } : {}),
    isOutdated: node.isOutdated === true,
  };
}

// MARK: Value readers

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
