import type { GhApiRunResult } from "../read-queue.js";

/**
 * A stand-in for `gh api` that answers the follow's GraphQL and REST reads from a small world of pull requests. It speaks `gh api -i`'s
 * output (status line, headers, body), so the real read queue and the real query parser sit between it and the code under test.
 */

export interface FakeReview {
  id: number;
  state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED";
  author: string;
  bot?: boolean;
  atMs: number;
  commit?: string;
}

export interface FakeComment {
  id: number;
  author: string;
  bot?: boolean;
  atMs: number;
}

export interface FakeJob {
  name: string;
  status: "COMPLETED" | "IN_PROGRESS";
  conclusion?: "SUCCESS" | "FAILURE";
}

export interface FakePr {
  repo: string;
  number: number;
  title: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  headSha: string;
  branch: string;
  /** Who opened the PR. */
  author?: string;
  reviews: FakeReview[];
  comments: FakeComment[];
  jobs: FakeJob[];
  threads: Array<{ isResolved: boolean; isOutdated?: boolean; path?: string; line?: number; author?: string; body?: string }>;
  mergeState: string;
  reviewDecision: string | null;
  autoMergeBy?: string;
  requested: string[];
  viewerPermission: string;
  autoMergeAllowed: boolean;
  visible: boolean;
  /** The head branch is in a fork. */
  fork?: boolean;
}

export function fakePr(overrides: Partial<FakePr> & Pick<FakePr, "repo" | "number">): FakePr {
  return {
    title: `PR ${overrides.number}`,
    state: "OPEN",
    headSha: "a".repeat(40),
    branch: `branch-${overrides.number}`,
    reviews: [],
    comments: [],
    jobs: [{ name: "build", status: "COMPLETED", conclusion: "SUCCESS" }],
    threads: [],
    mergeState: "CLEAN",
    reviewDecision: null,
    requested: [],
    viewerPermission: "WRITE",
    autoMergeAllowed: true,
    visible: true,
    ...overrides,
  };
}

const iso = (ms: number): string => new Date(ms).toISOString();

export class FakeGithub {
  readonly prs = new Map<string, FakePr>();
  notifications: string[] = [];
  notificationsStatus = 200;
  readonly graphqlQueries: string[] = [];
  readonly restPaths: string[] = [];
  readonly restHeaders: Array<Record<string, string>> = [];
  remaining = 4_900;
  /** GitHub answers a status read with something that is not a pull request at all (a hiccup), not with "no such pull request". */
  garbleStatus = false;
  /** GraphQL errors that come beside the data of a status read (a partial answer: the aliases GitHub could not fetch are `null`). */
  statusErrors: Array<{ type: string; message: string }> = [];

  add(pr: FakePr): FakePr {
    this.prs.set(`${pr.repo.toLowerCase()}#${pr.number}`, pr);
    return pr;
  }

  get(repo: string, number: number): FakePr {
    const pr = this.prs.get(`${repo.toLowerCase()}#${number}`);
    if (!pr) throw new Error(`no fake PR ${repo}#${number}`);
    return pr;
  }

  readonly run = async (args: readonly string[]): Promise<GhApiRunResult> => {
    const text = args.includes("graphql") ? this.graphql(args) : this.rest(args);
    return { exitCode: 0, stdout: text, stderr: "", timedOut: false, cancelled: false };
  };

  private response(status: number, body: string, extra: Record<string, string> = {}): string {
    const headers: Record<string, string> = { "x-ratelimit-limit": "5000", "x-ratelimit-remaining": String(this.remaining), "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3_000), ...extra };
    return `HTTP/2.0 ${status} X\r\n${Object.entries(headers).map(([name, value]) => `${name}: ${value}`).join("\r\n")}\r\n\r\n${body}`;
  }

  private rest(args: readonly string[]): string {
    const path = args[args.length - 1] as string;
    this.restPaths.push(path);
    const headers: Record<string, string> = {};
    for (let i = 0; i < args.length; i += 1) {
      if (args[i] === "-H") {
        const [name, ...rest] = (args[i + 1] as string).split(":");
        headers[(name as string).trim().toLowerCase()] = rest.join(":").trim();
      }
    }
    this.restHeaders.push(headers);
    if (this.notificationsStatus === 304) return this.response(304, "", { "x-poll-interval": "60" });
    const body = JSON.stringify(this.notifications.map((url) => ({ subject: { type: "PullRequest", url: `https://api.github.com/repos/${url}`.replace(/#(\d+)$/, "/pulls/$1") } })));
    return this.response(200, body, { "x-poll-interval": "60", "last-modified": "Tue, 03 Nov 2026 05:00:00 GMT" });
  }

  private graphql(args: readonly string[]): string {
    const query = (args.find((arg) => arg.startsWith("query=")) as string).slice("query=".length);
    this.graphqlQueries.push(query);
    const rateLimit = { limit: 5000, cost: 1, remaining: this.remaining, resetAt: iso(Date.now() + 3_000_000) };
    if (query.includes("query PrDetail")) {
      const value = (name: string): string => (args.find((arg) => arg.startsWith(`${name}=`)) as string).slice(name.length + 1);
      const pr = this.prs.get(`${value("owner")}/${value("name")}#${value("number")}`.toLowerCase());
      return this.response(200, JSON.stringify({ data: { rateLimit, repository: { pullRequest: pr && pr.visible ? this.detailNode(pr) : null } } }));
    }
    const data: Record<string, unknown> = { rateLimit };
    for (const match of query.matchAll(/(p\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\) \{ \.\.\.RepoFields pullRequest\(number: (\d+)\)/g)) {
      const pr = this.prs.get(`${match[2]}/${match[3]}#${match[4]}`.toLowerCase());
      data[match[1] as string] = this.garbleStatus ? { unexpected: true } : pr && pr.visible ? this.repositoryNode(pr) : null;
    }
    return this.response(200, JSON.stringify({ data, ...(this.statusErrors.length > 0 ? { errors: this.statusErrors } : {}) }));
  }

  private repositoryNode(pr: FakePr): unknown {
    return {
      autoMergeAllowed: pr.autoMergeAllowed,
      mergeCommitAllowed: true,
      squashMergeAllowed: true,
      rebaseMergeAllowed: false,
      viewerDefaultMergeMethod: "SQUASH",
      deleteBranchOnMerge: true,
      viewerPermission: pr.viewerPermission,
      pullRequest: this.prNode(pr),
    };
  }

  private actor(login: string, bot?: boolean): unknown {
    return { login, __typename: bot ? "Bot" : "User" };
  }

  private contexts(pr: FakePr): unknown[] {
    return pr.jobs.map((job) => ({ __typename: "CheckRun", name: job.name, status: job.status, conclusion: job.conclusion ?? null, detailsUrl: `https://github.com/${pr.repo}/actions/runs/1/job/${job.name}` }));
  }

  private rollup(pr: FakePr): unknown {
    if (pr.jobs.length === 0) return null;
    const failing = pr.jobs.some((job) => job.conclusion === "FAILURE");
    const running = pr.jobs.some((job) => job.status !== "COMPLETED");
    return { state: failing ? "FAILURE" : running ? "PENDING" : "SUCCESS", contexts: { totalCount: pr.jobs.length, nodes: this.contexts(pr) } };
  }

  private prNode(pr: FakePr): unknown {
    return {
      number: pr.number,
      state: pr.state,
      isDraft: false,
      title: pr.title,
      url: `https://github.com/${pr.repo}/pull/${pr.number}`,
      author: pr.author ? { login: pr.author } : null,
      headRefOid: pr.headSha,
      headRefName: pr.branch,
      baseRefName: "main",
      isCrossRepository: pr.fork === true,
      reviewDecision: pr.reviewDecision,
      mergeStateStatus: pr.mergeState,
      autoMergeRequest: pr.autoMergeBy ? { enabledBy: { login: pr.autoMergeBy } } : null,
      latestReviews: { nodes: pr.reviews.map((review) => ({ state: review.state, author: this.actor(review.author, review.bot), commit: { oid: review.commit ?? pr.headSha } })) },
      reviews: { nodes: pr.reviews.map((review) => ({ databaseId: review.id, state: review.state, submittedAt: iso(review.atMs), author: this.actor(review.author, review.bot) })) },
      comments: { nodes: pr.comments.map((comment) => ({ databaseId: comment.id, createdAt: iso(comment.atMs), author: this.actor(comment.author, comment.bot) })) },
      reviewRequests: { nodes: pr.requested.map((login) => ({ requestedReviewer: { login } })) },
      reviewThreads: { totalCount: pr.threads.length, nodes: pr.threads.map((thread) => ({ isResolved: thread.isResolved, isOutdated: thread.isOutdated ?? false })) },
      commits: { nodes: [{ commit: { oid: pr.headSha, statusCheckRollup: this.rollup(pr) } }] },
    };
  }

  private detailNode(pr: FakePr): unknown {
    return {
      reviewThreads: {
        totalCount: pr.threads.length,
        nodes: pr.threads.map((thread, index) => ({
          isResolved: thread.isResolved,
          isOutdated: thread.isOutdated ?? false,
          path: thread.path ?? null,
          line: thread.line ?? null,
          comments: { totalCount: 1, nodes: [{ author: { login: thread.author ?? "reviewer" }, bodyText: thread.body ?? `thread ${index}`, url: `https://github.com/${pr.repo}/pull/${pr.number}#discussion_r${index}` }] },
        })),
      },
      commits: { nodes: [{ commit: { statusCheckRollup: this.rollup(pr) } }] },
    };
  }
}
