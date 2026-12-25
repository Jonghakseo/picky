/**
 * What the pull request chip and its popover show for the Host's summary, a port of
 * Picky/HUD/Conversation/GitHub/PickyGithubPullRequestPresentation.swift. Every decision is a value here; the views only draw it.
 */
import type { GithubPullRequestDetail, GithubResponseStyle, GithubSession } from "../../../../client-core/src/page/protocol";
import type { SymbolName } from "@ui/icon/Icon";
import { t } from "@ui/i18n";
import { relativeTime } from "../../dock/text";

export type Summary = GithubSession["pullRequests"][number];
export type Activity = NonNullable<Summary["activity"]>;
export type MergeMethod = Summary["repository"]["defaultMergeMethod"];
export type ActionKind = "merge" | "enableAutoMerge" | "disableAutoMerge" | "updateBranch" | "addReviewer";
/** A CSS color of the tokens. */
type Color = string;

const COLOR = {
  text: "var(--ds-color-text-primary)", secondary: "var(--ds-color-text-secondary)", tertiary: "var(--ds-color-text-tertiary)", success: "var(--ds-color-success-text)",
  warning: "var(--ds-color-warning-text)", destructive: "var(--ds-color-destructive-text)", info: "var(--ds-color-info)",
} as const;

/** Keys with a plural in the catalog, both forms written out for the build that collects them. */
const counted = {
  reviews: (n: number) => t(n === 1 ? "hud.github.pr.event.count.reviews.one" : "hud.github.pr.event.count.reviews.other", n),
  comments: (n: number) => t(n === 1 ? "hud.github.pr.event.count.comments.one" : "hud.github.pr.event.count.comments.other", n),
  failures: (n: number) => t(n === 1 ? "hud.github.pr.event.count.ciFailures.one" : "hud.github.pr.event.count.ciFailures.other", n),
  approvals: (n: number) => t(n === 1 ? "hud.github.pr.event.count.approvals.one" : "hud.github.pr.event.count.approvals.other", n),
  threads: (n: number) => t(n === 1 ? "hud.github.pr.threads.chip.one" : "hud.github.pr.threads.chip.other", n),
  replies: (n: number) => t(n === 1 ? "hud.github.pr.threads.replies.one" : "hud.github.pr.threads.replies.other", n),
};

/* Which one, and which links --------------------------------------------------------------------------------------------------- */

/** An open pull request before finished ones, then the newest number. */
export function primaryPullRequest(session: Pick<GithubSession, "pullRequests"> | undefined): Summary | undefined {
  return [...(session?.pullRequests ?? [])].sort((a, b) => Number(b.state === "open") - Number(a.state === "open") || b.number - a.number)[0];
}

export const pullRequestId = ({ repo, number }: { repo: string; number: number }): string => `${repo.toLowerCase()}#${number}`;

/** A second look at addresses from GitHub's answers before the browser is called. A CI service reports its own page, so any https host will do. */
export function allowsLink(address: string | undefined, kind: "github" | "ciJob" = "github"): address is string {
  if (address === undefined || !URL.canParse(address)) return false;
  const { protocol, username, password, hostname } = new URL(address);
  if (protocol !== "https:" || username !== "" || password !== "" || hostname === "") return false;
  return kind === "ciJob" || hostname === "github.com" || hostname.endsWith(".github.com");
}

/** `PickyHUDDockGithubBadgeState.resolve`: one that is still managed wins over paused ones. */
export function managedState({ pullRequests }: Pick<GithubSession, "pullRequests">, watching: boolean): "managing" | "paused" | undefined {
  const managed = watching ? pullRequests.filter(({ state, autoManage, unreadable }) => state === "open" && autoManage && !unreadable) : [];
  return managed.length === 0 ? undefined : managed.every(({ autoManagePaused }) => autoManagePaused) ? "paused" : "managing";
}

/* The chip -------------------------------------------------------------------------------------------------------------------- */

export type PullRequestState = "open" | "draft" | "merged" | "closed";
export type Review = "none" | "waiting" | "approved" | "changesRequested";
export type Ci = Summary["ci"]["state"];

export const STATE_COLOR: Readonly<Record<PullRequestState, Color>> = {
  open: "var(--ds-integration-git-hub-pr-open)", draft: "var(--ds-integration-git-hub-pr-draft)", merged: "var(--ds-integration-git-hub-pr-merged)", closed: "var(--ds-integration-git-hub-pr-closed)",
};
export const REVIEW_LOOK: Readonly<Record<Review, { symbol?: SymbolName; color: Color }>> = {
  none: { color: COLOR.secondary }, waiting: { color: COLOR.secondary }, approved: { symbol: "checkmark.circle.fill", color: COLOR.success }, changesRequested: { symbol: "arrow.uturn.backward.circle.fill", color: COLOR.warning },
};
export const CI_LOOK: Readonly<Record<Ci, { symbol?: SymbolName; color: Color }>> = {
  none: { color: COLOR.tertiary }, passing: { symbol: "checkmark", color: COLOR.success }, failing: { symbol: "xmark", color: COLOR.destructive }, running: { symbol: "circle.dotted", color: COLOR.info },
};

export interface Chip {
  number: number;
  state: PullRequestState;
  /** Missing for an open one. */
  word?: string;
  review: Review;
  /** Of the people asked, how many approve: only while two or more are in it and not all do. */
  approvals?: { approved: number; total: number };
  unresolved: number;
  ci: Ci;
  isUnread: boolean;
  /** Every glyph in words, so that nothing is said by color alone. */
  label: string;
}

export const displayState = ({ state, isDraft }: Summary): PullRequestState => (state === "open" && isDraft ? "draft" : state);

export function stateWord(state: PullRequestState): string {
  return { open: t("hud.context.pr.state.open"), draft: t("hud.context.pr.state.draft"), merged: t("hud.context.pr.state.merged"), closed: t("hud.context.pr.state.closed") }[state];
}

/** Everyone asked or who reviewed, bots aside, and those whose latest review approves and who are not asked again. */
export function approvalsOf(summary: Summary): Chip["approvals"] {
  const asked = new Set(summary.requestedReviewers);
  const people = new Set(asked);
  let approved = 0;
  for (const { login, isBot, verdict } of summary.reviewers) {
    if (isBot) continue;
    people.add(login);
    if (verdict === "approved" && !asked.has(login)) approved += 1;
  }
  return people.size >= 2 && approved < people.size ? { approved, total: people.size } : undefined;
}

/** GitHub's decision, else what the latest reviews say. Someone who has not approved yet keeps it waiting, whatever the rule needs. */
export function reviewOf(summary: Summary): Review {
  const { reviewDecision, reviewers, requestedReviewers } = summary;
  const says = (verdict: string): boolean => reviewers.some((reviewer) => reviewer.verdict === verdict);
  const decided: Review = reviewDecision === "reviewRequired" ? "waiting" : reviewDecision !== "none" ? reviewDecision
    : says("changesRequested") ? "changesRequested" : says("approved") ? "approved" : requestedReviewers.length > 0 ? "waiting" : "none";
  return decided !== "changesRequested" && approvalsOf(summary) ? "waiting" : decided;
}

export function chipOf(summary: Summary, { watching, unread }: { watching: boolean; unread: boolean }): Chip {
  const state = displayState(summary);
  // What an account that cannot see it last read is not drawn as if it were current.
  const isCurrent = (state === "open" || state === "draft") && !summary.unreadable;
  const approvals = isCurrent ? approvalsOf(summary) : undefined;
  const chip = {
    number: summary.number, state, review: isCurrent ? reviewOf(summary) : ("none" as const), ...(state === "open" ? {} : { word: stateWord(state) }), ...(approvals ? { approvals } : {}),
    unresolved: isCurrent ? summary.threads.unresolved : 0, ci: isCurrent ? summary.ci.state : ("none" as const), isUnread: watching && unread && !summary.unreadable && summary.activity !== null,
  };
  const spoken = chip.review === "waiting" && approvals ? t("hud.github.pr.review.approvalCount.accessibility", approvals.approved, approvals.total) : reviewText(chip.review);
  const parts = [t("hud.github.pr.chip.accessibility", String(summary.number), summary.title), chip.word, spoken, chip.unresolved > 0 ? counted.threads(chip.unresolved) : undefined, ciText(chip.ci), chip.isUnread ? t("hud.github.pr.activity.new") : undefined];
  return { ...chip, label: parts.filter(Boolean).join(", ") };
}

function reviewText(review: Review, approvals?: Chip["approvals"]): string | undefined {
  if (review === "waiting") return approvals ? t("hud.github.pr.review.approvalCount", approvals.approved, approvals.total) : t("hud.github.pr.review.waiting");
  return review === "none" ? undefined : review === "approved" ? t("hud.github.pr.review.approved") : t("hud.github.pr.review.changesRequested");
}

const ciText = (ci: Ci): string | undefined => ({ none: undefined, passing: t("hud.github.pr.ci.passing"), failing: t("hud.github.pr.ci.failing"), running: t("hud.github.pr.ci.running") })[ci];

/* The popover ----------------------------------------------------------------------------------------------------------------- */

export type ActionState =
  | { kind: "idle" }
  | { kind: "working"; action: ActionKind; login?: string }
  | { kind: "failed"; action: ActionKind; message?: string }
  /** It worked and the Host had something to add: a merge that left the remote branch. */
  | { kind: "notice"; message: string };

export interface PopoverInputs {
  detail?: GithubPullRequestDetail | undefined;
  action: ActionState;
  /** Reviewers asked again from this popover. */
  askedAgain: ReadonlySet<string>;
  /** When the activity came that the user put off. */
  laterAt?: string | undefined;
  /** The Host's words; empty when it gave none. */
  handOffFailure?: string | undefined;
  manageFailure?: string | undefined;
  watching: boolean;
  styles: readonly GithubResponseStyle[];
  now: number;
  locale: string;
}

export interface Failure { title: string; detail: string }

export type EventMode = "manual" | "queued" | "asking" | "acting" | "handed" | "collapsed";
export interface EventBox { mode: EventMode; title: string; detail: string; /** What the Pickle is doing with it. */ working?: string; failure?: Failure }

export const offersHandOff = (event: EventBox | undefined): boolean => event?.mode === "manual" || event?.mode === "collapsed";

/** Five failures of one job on heads in a row: the Host stopped handing it over. */
const CI_STOPS_AT = 5;

export function eventOf(summary: Summary, { watching, laterAt, handOffFailure, now, locale }: PopoverInputs): EventBox | undefined {
  const { activity } = summary;
  if (!watching || summary.unreadable || !activity) return undefined;
  const isStopped = activity.kind === "ci" && (activity.ciAttempts ?? 0) >= CI_STOPS_AT;
  // A merged or closed one only takes comments of people, to be read.
  const goesByItself = summary.state === "open" && summary.autoManage && !summary.autoManagePaused && !isStopped;
  const mode: EventMode = activity.handling !== "none" ? activity.handling : goesByItself ? "queued" : laterAt === activity.at ? "collapsed" : "manual";
  const working = mode === "asking" ? t("hud.github.pr.event.asking") : mode === "acting" ? t("hud.github.pr.event.acting") : mode === "handed" ? t("hud.github.pr.event.handed", activity.styleName ?? summary.responseStyleName) : undefined;
  const failure = mode === "manual" || mode === "collapsed" ? handOffFailureOf(handOffFailure) : undefined;
  const actor = activity.actor ? [`@${activity.actor}`] : [];
  return {
    mode, ...(working ? { working } : {}), ...(failure ? { failure } : {}),
    title: mode === "collapsed" ? [t("hud.github.pr.activity.new"), ...actor, ...countsOf(activity)].join(" \u00b7 ") : eventTitle(activity, summary, isStopped),
    detail: mode === "collapsed" ? "" : [...countsOf(activity), ...(activity.failingJob ? [activity.failingJob] : []), relativeTime(activity.at, now, locale)].join(" \u00b7 "),
  };
}

export function handOffFailureOf(reason: string | undefined): Failure | undefined {
  return reason === undefined ? undefined : { title: t("hud.github.pr.failed.handOff"), detail: reason.trim() || t("hud.github.pr.failed.handOff.unknown") };
}

function countsOf({ counts, approvers }: Activity): string[] {
  return [
    counts.reviews > 0 && counted.reviews(counts.reviews), counts.comments > 0 && counted.comments(counts.comments), counts.ciFailures > 0 && counted.failures(counts.ciFailures),
    counts.approvals > 0 && (approvers?.length ? t("hud.githubActivity.approvedBy", approvers.map((login) => `@${login}`).join(", ")) : counted.approvals(counts.approvals)),
    counts.ciPasses > 0 && t("hud.githubActivity.ciPassed"), counts.conflicts > 0 && t("hud.githubActivity.conflict"),
  ].filter((part) => part !== false);
}

function eventTitle({ kind, actor, ciAttempts }: Activity, { reviewers }: Summary, isStopped: boolean): string {
  switch (kind) {
    case "ci": return isStopped ? t("hud.github.pr.event.title.ciStopped", ciAttempts!) : t("hud.github.pr.event.title.ci");
    case "ciPassed": return t("hud.github.pr.event.title.ciPassed");
    case "conflict": return t("hud.github.pr.event.title.conflict");
    case "approval": return actor ? t("hud.github.pr.event.title.approval", actor) : t("hud.github.pr.event.title.approval.anonymous");
    case "review": {
      if (!actor) return t("hud.github.pr.event.title.review.anonymous");
      const wantsChanges = reviewers.find(({ login }) => login === actor)?.verdict === "changesRequested";
      return wantsChanges ? t("hud.github.pr.event.title.changesRequested", actor) : t("hud.github.pr.event.title.review", actor);
    }
    default: return actor ? t("hud.github.pr.event.title.comment", actor) : t("hud.github.pr.event.title.comment.anonymous");
  }
}

/* The checklist */

export interface ReviewerRow { login: string; symbol: SymbolName; color: Color; status?: string; /** A request is on its way. */ isSending: boolean; canAskAgain: boolean; hasNewCommits: boolean }

const VERDICTS = { approved: ["checkmark.circle.fill", COLOR.success], changesRequested: ["arrow.uturn.backward.circle.fill", COLOR.warning], commented: ["text.bubble", COLOR.secondary], dismissed: ["minus.circle", COLOR.secondary] } as const satisfies Record<string, readonly [SymbolName, Color]>;
const verdictText = (verdict: keyof typeof VERDICTS): string => ({ approved: t("hud.github.pr.review.approved"), changesRequested: t("hud.github.pr.review.changesRequested"), commented: t("hud.github.pr.review.commented"), dismissed: t("hud.github.pr.review.dismissed") })[verdict];

/** Reviewers, then the people asked who have not reviewed yet. */
export function reviewerRows(summary: Summary, askedAgain: ReadonlySet<string>, action: ActionState): ReviewerRow[] {
  const sending = action.kind === "working" ? action.login : undefined;
  const asked = new Set(summary.requestedReviewers);
  const pending = { symbol: "clock" as const, color: COLOR.tertiary, canAskAgain: false };
  const rows = summary.reviewers.map(({ login, verdict, reviewedBeforeHead }): ReviewerRow => {
    const base = { login, isSending: false, hasNewCommits: reviewedBeforeHead };
    if (sending === login) return { ...base, ...pending, isSending: true };
    if (askedAgain.has(login)) return { ...base, ...pending, status: t("hud.github.pr.reviews.requestedNow") };
    if (asked.has(login)) return { ...base, ...pending, status: t("hud.github.pr.reviews.requested") };
    const [symbol, color] = VERDICTS[verdict];
    return { ...base, symbol, color, status: verdictText(verdict), canAskAgain: reviewedBeforeHead && summary.viewerCanWrite };
  });
  const reviewed = new Set(summary.reviewers.map(({ login }) => login));
  return [...rows, ...summary.requestedReviewers.filter((login) => !reviewed.has(login)).map((login): ReviewerRow => ({ login, ...pending, isSending: false, hasNewCommits: false, status: t("hud.github.pr.reviews.requested") }))];
}

/** Who asked again is still asked, and their review is still of an older commit; after that the Host's own state says it. */
export function stillAsked(asked: ReadonlySet<string>, summary: Summary): ReadonlySet<string> {
  const kept = [...asked].filter((login) => summary.requestedReviewers.includes(login) && summary.reviewers.some((reviewer) => reviewer.login === login && reviewer.reviewedBeforeHead));
  return kept.length === asked.size ? asked : new Set(kept);
}

export type ChecklistRow = "reviews" | "threads" | "ci";

export interface Checklist {
  reviews: { symbol: SymbolName; color: Color; trailing?: string; trailingColor: Color; rows: ReviewerRow[] };
  threads?: { trailing: string; short: string; rows: ThreadRow[]; more: number; placeholders: number };
  ci?: { symbol: SymbolName; color: Color; trailing: string; jobs: JobRow[]; passed?: string; placeholders: number };
  /** What somebody has to fix starts open. */
  opensAtFirst: ReadonlySet<ChecklistRow>;
}
export interface ThreadRow { location?: string; words: string; replies?: string; isOutdated: boolean; url?: string }
export interface JobRow { name: string; isFailing: boolean; url?: string; label: string; hint?: string }

export function checklistOf(summary: Summary, { detail, askedAgain, action }: PopoverInputs): Checklist {
  const review = reviewOf(summary);
  const approvals = approvalsOf(summary);
  const rows = reviewerRows(summary, askedAgain, action);
  const quiet = review === "none" || review === "waiting";
  const symbol = REVIEW_LOOK[review].symbol ?? (review === "waiting" && (approvals?.approved ?? 0) > 0 ? "checkmark.circle" : "eye");
  const words = reviewText(review, approvals) ?? (rows.length === 0 ? t("hud.github.pr.reviews.none") : undefined);
  const { threads, ci } = summary;
  const look = CI_LOOK[ci.state];
  const passed = detail?.passedCount ?? ci.passed;
  const opens = new Set<ChecklistRow>();
  if (threads.unresolved > 0) opens.add("threads");
  if (ci.state === "failing" && ci.total > 0) opens.add("ci");
  return {
    reviews: { symbol, color: REVIEW_LOOK[review].color, ...(words ? { trailing: words } : {}), trailingColor: quiet ? COLOR.secondary : REVIEW_LOOK[review].color, rows },
    ...(threads.unresolved > 0 ? {
      threads: {
        trailing: t("hud.github.pr.threads.summary", threads.unresolved, threads.total), short: String(threads.unresolved), more: detail?.moreThreads ?? 0, placeholders: detail ? 0 : Math.min(threads.unresolved, 3),
        rows: (detail?.threads ?? []).slice(0, 3).map(({ path, line, author, preview, replyCount, isOutdated, url }): ThreadRow => ({
          ...(path === undefined ? {} : { location: line === undefined ? path : `${path}:${line}` }), words: `@${author} \u00b7 ${preview}`, ...(replyCount > 0 ? { replies: counted.replies(replyCount) } : {}), isOutdated, ...(allowsLink(url) ? { url } : {}),
        })),
      },
    } : {}),
    ...(ci.state !== "none" && ci.total > 0 ? {
      ci: {
        symbol: look.symbol ?? "circle.dotted", color: look.color, placeholders: detail ? 0 : Math.min(ci.failing + ci.running, 3),
        trailing: ci.failing > 0 ? t("hud.github.pr.ci.summary.failing", ci.failing, ci.total) : ci.running > 0 ? t("hud.github.pr.ci.summary.running", ci.running, ci.total) : t("hud.github.pr.ci.summary.allPassed", ci.total),
        jobs: (detail?.ciJobs ?? []).map(({ name, state, url }): JobRow => ({
          name, isFailing: state === "failing", label: t("hud.github.pr.ci.row.accessibility", ciText(state)!, name),
          ...(allowsLink(url, "ciJob") ? { url, hint: allowsLink(url) ? t("hud.github.pr.footer.openOnGitHub") : t("hud.github.pr.ci.row.openLink") } : {}),
        })),
        ...(passed > 0 ? { passed: t("hud.github.pr.ci.passedRow", passed) } : {}),
      },
    } : {}),
    opensAtFirst: opens,
  };
}

/* What the merge waits on */

export interface StatusLine { symbol: SymbolName; color: Color; text: string; detail?: string }

export function statusLineOf(summary: Summary): StatusLine | undefined {
  // Without write access nothing about auto-merge can be changed here, and the line says what the merge waits on.
  if (summary.autoMerge && summary.viewerCanWrite) return { symbol: "arrow.triangle.merge", color: COLOR.info, text: t("hud.github.pr.autoMerge.on"), detail: t("hud.github.pr.autoMerge.by", summary.autoMerge.enabledBy) };
  const blocked = (text: string): StatusLine => ({ symbol: "hand.raised", color: COLOR.warning, text });
  switch (summary.mergeStateStatus) {
    case "CLEAN": case "HAS_HOOKS": case "UNSTABLE": return { symbol: "checkmark.seal", color: COLOR.success, text: t("hud.github.pr.merge.line.ready") };
    case "BEHIND": return { symbol: "arrow.triangle.branch", color: COLOR.warning, text: t("hud.github.pr.merge.line.behind", summary.baseRef) };
    case "DIRTY": return blocked(t("hud.github.pr.merge.line.dirty"));
    case "DRAFT": return blocked(t("hud.github.pr.merge.line.draft"));
    case "BLOCKED": {
      const [changes, failing] = [reviewOf(summary) === "changesRequested", summary.ci.failing > 0];
      if (!changes && !failing) return { symbol: "clock", color: COLOR.info, text: t("hud.github.pr.merge.line.waiting") };
      return blocked(changes && failing ? t("hud.github.pr.merge.line.changesAndCI") : changes ? t("hud.github.pr.merge.line.changes") : t("hud.github.pr.merge.line.ci"));
    }
    default: return undefined;
  }
}

export interface MergeMethods { selected: MergeMethod; allowed: MergeMethod[] }

export type MergeButton =
  | { kind: "none" }
  | { kind: "merge" | "enableAutoMerge"; methods: MergeMethods; isPrimary: boolean }
  | { kind: "disableAutoMerge" }
  | { kind: "updateBranch"; isPrimary: boolean };

export function mergeMethods({ repository }: Summary): MergeMethods {
  const allowed = (["merge", "squash", "rebase"] as const).filter((method) => repository.mergeMethods.includes(method));
  const selected = allowed.length === 0 || allowed.includes(repository.defaultMergeMethod) ? repository.defaultMergeMethod : allowed[0]!;
  return { selected, allowed: allowed.length === 0 ? [selected] : allowed };
}

/** One blue button per state: merging and updating step back while the activity box offers to hand over. */
export function mergeButtonOf(summary: Summary, action: ActionState, event: EventBox | undefined): MergeButton {
  if (!summary.viewerCanWrite) return { kind: "none" };
  if (summary.autoMerge) return { kind: "disableAutoMerge" };
  const methods = mergeMethods(summary);
  switch (summary.mergeStateStatus) {
    // A merge that failed asks for a second look before the next try.
    case "CLEAN": case "HAS_HOOKS": case "UNSTABLE": return { kind: "merge", methods, isPrimary: !(action.kind === "failed" && action.action === "merge") && !offersHandOff(event) };
    case "BEHIND": return { kind: "updateBranch", isPrimary: !offersHandOff(event) };
    case "BLOCKED": return summary.repository.autoMergeAllowed ? { kind: "enableAutoMerge", methods, isPrimary: false } : { kind: "none" };
    default: return { kind: "none" };
  }
}

export const methodLabel = (method: MergeMethod): string => ({ merge: t("hud.github.pr.merge.method.merge"), squash: t("hud.github.pr.merge.method.squash"), rebase: t("hud.github.pr.merge.method.rebase") })[method];
export const confirmTitle = (method: MergeMethod, base: string): string => ({ merge: t("hud.github.pr.merge.confirm.title.merge", base), squash: t("hud.github.pr.merge.confirm.title.squash", base), rebase: t("hud.github.pr.merge.confirm.title.rebase", base) })[method];

export function workingText(action: ActionKind): string {
  return {
    merge: t("hud.github.pr.working.merge"), enableAutoMerge: t("hud.github.pr.working.enableAutoMerge"), disableAutoMerge: t("hud.github.pr.working.disableAutoMerge"), updateBranch: t("hud.github.pr.working.updateBranch"),
    addReviewer: t("hud.github.pr.working.addReviewer"),
  }[action];
}

export function actionFailure(state: ActionState): Failure | undefined {
  if (state.kind !== "failed") return undefined;
  const title = {
    merge: t("hud.github.pr.failed.merge"), enableAutoMerge: t("hud.github.pr.failed.enableAutoMerge"), disableAutoMerge: t("hud.github.pr.failed.disableAutoMerge"), updateBranch: t("hud.github.pr.failed.updateBranch"),
    addReviewer: t("hud.github.pr.failed.addReviewer"),
  }[state.action];
  const words = state.message?.trim() ?? "";
  // `gh`'s own words, except where the head moved after the user confirmed.
  return { title, detail: /head branch was modified/i.test(words) ? t("hud.github.pr.failed.headMoved") : words || t("hud.github.pr.failed.unknown") };
}

/* Auto-management */

export interface StyleChoice { id: string; name: string; /** With "(default)". */ menuTitle: string; /** One line of the instruction. */ preview: string; instruction: string; isChosen: boolean }

/** Before the Host sent its list, or when that lacks the pull request's own style, that one is listed by its name. */
export function styleChoices({ responseStyleId, responseStyleName }: Summary, styles: readonly GithubResponseStyle[]): StyleChoice[] {
  const listed = styles.map(({ id, name, instruction, isDefault }): StyleChoice => ({ id, name, instruction, menuTitle: isDefault ? t("hud.github.pr.follow.style.defaultSuffix", name) : name, preview: instruction.trim().split(/\s+/).join(" "), isChosen: id === responseStyleId }));
  return listed.some(({ isChosen }) => isChosen) ? listed : [{ id: responseStyleId, name: responseStyleName, menuTitle: responseStyleName, preview: "", instruction: "", isChosen: true }, ...listed];
}

/** What a finished pull request still does, in one line where the switch was. */
export function finishedNote({ state, followUntil }: Summary, locale: string): string | undefined {
  if (state === "open") return undefined;
  const base = state === "merged" ? t("hud.github.pr.follow.finished.merged") : t("hud.github.pr.follow.finished.closed");
  return followUntil ? `${base} ${t("hud.github.pr.follow.finished.until", new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(new Date(followUntil)))}` : base;
}

export const checkedText = ({ checkedAt }: Summary, now: number, locale: string): string => t("hud.github.pr.footer.checked", relativeTime(checkedAt, now, locale));

/** At most `limit` UTF-16 units, never half an emoji. */
export function clamped(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const last = text.charCodeAt(limit - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? limit - 1 : limit);
}
