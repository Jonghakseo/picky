import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema, isoTimestamp } from "../../protocol-base.js";
import { MERGE_STATE_STATUSES } from "./pr-types.js";

/**
 * The GitHub connector's messages on the Host's session endpoint (docs/github-connector-plan.md, "구현 기록"). The Host answers them
 * itself and never forwards them to a daemon.
 *
 * Any client may send the commands (the CLI connects once without registering, like `picky inbox-*`). A client that names `github`
 * in `registerAppCapabilities` is also sent `githubConnectorUpdated` when it registers and after every change. It is not a
 * desktop-only event: the phone PWA can register the same capability. The Host removes the capability name before it passes the
 * registration on. The commands change what the Host does; the card state always comes back as the event.
 */

export const GITHUB_CAPABILITY = "github";

export const GithubConnectorStateSchema = z.enum([
  /** Before the first look at `gh` has finished. */
  "checking",
  /** No `gh` found: the card offers to download one. */
  "notInstalled",
  "installing",
  "installFailed",
  "signedOut",
  "signingIn",
  /** Signed in, but the token has no `repo` scope. */
  "missingScopes",
  "connected",
  /** `gh` is there but its login status could not be read (`failure.code` says why). */
  "statusFailed",
]);
export type GithubConnectorState = z.infer<typeof GithubConnectorStateSchema>;

/** Which `gh` the Host runs: from the user's `PATH` and a Homebrew folder, from another folder on `PATH`, or the one Picky downloaded. */
export const GithubToolSourceSchema = z.enum(["homebrew", "path", "picky"]);

export const GithubToolSchema = z.object({
  source: GithubToolSourceSchema,
  /** `major.minor.patch`; absent when `gh --version` could not be read. */
  version: z.string().optional(),
});

export const GithubInstallProgressSchema = z.object({
  phase: z.enum(["downloading", "verifying", "installing"]),
  receivedBytes: z.number().int().nonnegative(),
  /** Only while downloading, and only when the server said how large the file is. */
  totalBytes: z.number().int().nonnegative().optional(),
});

/** The device login in progress. `code` and `url` arrive a moment after the login starts. The URL is always on github.com. */
export const GithubLoginSessionSchema = z.object({
  purpose: z.enum(["login", "scopes"]),
  code: z.string().optional(),
  url: z.string().url().optional(),
  expiresAt: isoTimestamp,
});

export const GithubFailureCodeSchema = z.enum([
  "unsupportedPlatform",
  "downloadFailed",
  "checksumMismatch",
  "extractFailed",
  "signatureInvalid",
  "installFailed",
  "loginFailed",
  "loginTimedOut",
  "toolTooOld",
  "statusFailed",
]);

/** The last thing that went wrong. `message` is for logs and support, in English: the card writes its own text for `code`. */
export const GithubFailureSchema = z.object({
  kind: z.enum(["install", "login", "status"]),
  code: GithubFailureCodeSchema,
  message: z.string(),
});

// MARK: Followed pull requests: shared shapes

export const GithubRepoSchema = z.string().regex(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/);
export const GithubNumberSchema = z.number().int().positive();
/** The two built-in response styles' ids. A client older than the styles sends one as `mode` of `githubSetAutoManage`. */
export const GithubResponseModeSchema = z.enum(["ask", "act"]);
/** The built-in response styles' ids, the two above and "알아서 대응하고 병합". */
export const GithubBuiltInStyleIdSchema = z.enum(["ask", "act", "actAndMerge"]);
export const GithubStyleLanguageSchema = z.enum(["ko", "en"]);
export const GITHUB_STYLE_NAME_MAX = 40;
export const GITHUB_STYLE_INSTRUCTION_MAX = 2000;
export const GITHUB_NOTE_MAX = 500;
export const GithubMergeMethodSchema = z.enum(["merge", "squash", "rebase"]);
export const GithubActionKindSchema = z.enum(["merge", "enableAutoMerge", "disableAutoMerge", "updateBranch", "addReviewer"]);

export const GithubCommandSchema = z.discriminatedUnion("type", [
  /** Answers with `githubConnectorUpdated` to the asker. `refresh` looks at `gh` and its login again (and brings a Picky-owned copy up to the pinned version). */
  CommandBaseSchema.extend({ type: z.literal("githubStatus"), refresh: z.boolean().optional() }),
  /** Downloads the pinned `gh` (only when none is found, or the found one is Picky's own and older). Progress arrives as the event. */
  CommandBaseSchema.extend({ type: z.literal("githubInstall") }),
  CommandBaseSchema.extend({ type: z.literal("githubCancelInstall") }),
  /** Starts the device login. The code and URL arrive as the event. */
  CommandBaseSchema.extend({ type: z.literal("githubLogin") }),
  CommandBaseSchema.extend({ type: z.literal("githubCancelLogin") }),
  /** `gh auth refresh --scopes repo`, run like the login. */
  CommandBaseSchema.extend({ type: z.literal("githubAddScopes") }),
  /** The "PR 지켜보기" switch of the card. It is kept in the Host (`github_watch`). */
  CommandBaseSchema.extend({ type: z.literal("githubSetWatching"), enabled: z.boolean() }),
  // MARK: Followed pull requests (docs/github-connector-plan.md 11.3)
  /**
   * The sessions the client shows. The Host looks for the pull request of each one's branch and follows it (unless the user unlinked it),
   * and keeps the answers for these sessions up to date. The list replaces this connection's earlier one; it is dropped when the
   * connection closes. A PR that a Pickle's `pr_follow` named is followed whether or not any client lists its session.
   */
  CommandBaseSchema.extend({
    type: z.literal("githubTrackSessions"),
    /** A shown card requesting a freshness check, not a popover or a read receipt. */
    sessionId: z.string().min(1).optional(),
    sessionIds: z.array(z.string().min(1)).max(500),
    /**
     * The language the app shows. The built-in response styles that are not edited use it for their name and instruction, and the Host
     * keeps the last one it was told (English when it never was). A change sends the styles and the summaries again.
     */
    language: GithubStyleLanguageSchema.optional(),
  }),
  /**
   * "이 PR 자동관리", its response style, and the PR's own note. `on: true` also ends a pause the safety net made; `on` left out keeps
   * the switch and the pause as they are (the app sends a style or note change that way). Older clients always sent `on`. `styleId`
   * (a built-in or custom style) wins over the legacy `mode`. Fields left out stay as they were; `note: ""` clears the note.
   */
  CommandBaseSchema.extend({
    type: z.literal("githubSetAutoManage"),
    sessionId: z.string().min(1),
    repo: GithubRepoSchema,
    number: GithubNumberSchema,
    on: z.boolean().optional(),
    mode: GithubResponseModeSchema.optional(),
    styleId: z.string().min(1).max(100).optional(),
    note: z.string().max(GITHUB_NOTE_MAX).optional(),
  }),
  /**
   * What one session follows and how auto-management is set on each, for a client that does not register `github` (`picky
   * pr-auto-manage`). Answers with `githubFollowedPullRequests` to the asker, from what the Host keeps: nothing is read from GitHub.
   */
  CommandBaseSchema.extend({ type: z.literal("githubFollowedPullRequests"), sessionId: z.string().min(1) }),
  /** "PR과의 연결 끊기": the PR leaves the session's chip, dot, and auto-management, and auto linking skips it. */
  CommandBaseSchema.extend({ type: z.literal("githubUnlink"), sessionId: z.string().min(1), repo: GithubRepoSchema, number: GithubNumberSchema }),
  /** "다시 연결". */
  CommandBaseSchema.extend({ type: z.literal("githubRelink"), sessionId: z.string().min(1), repo: GithubRepoSchema, number: GithubNumberSchema }),
  /**
   * "Pickle에게 맡기기": the new activity goes to the Pickle now, whatever the auto switch says. `instruction` is a one-off text
   * ("직접 써서 맡기기…"): it is sent instead of a style's, and the PR's note is not added. Otherwise `styleId` names the style; with
   * neither, the PR's chosen style is used, or the default style when it chose none. Not both.
   */
  CommandBaseSchema.extend({
    type: z.literal("githubHandOff"),
    sessionId: z.string().min(1),
    repo: GithubRepoSchema,
    number: GithubNumberSchema,
    styleId: z.string().min(1).max(100).optional(),
    instruction: z.string().min(1).max(GITHUB_STYLE_INSTRUCTION_MAX).optional(),
  }),
  // MARK: Response styles (docs/github-connector-plan.md, "대응 방식")
  /**
   * Answers with `githubResponseStylesUpdated` (with `commandId`) to the asker. `language` is the same as `githubTrackSessions`'s, for a
   * client that has no session to track.
   */
  CommandBaseSchema.extend({ type: z.literal("githubResponseStyles"), language: GithubStyleLanguageSchema.optional() }),
  /**
   * Creates a custom style (no `styleId`) or changes one (a built-in's name and instruction are editable too). Names are 1 to 40
   * characters and unique without regard to case; instructions are 1 to 2000. `makeDefault` makes it the default style. Every client
   * gets `githubResponseStylesUpdated`; the asker's copy carries `commandId` and the saved style's `styleId`.
   */
  CommandBaseSchema.extend({
    type: z.literal("githubSaveResponseStyle"),
    styleId: z.string().min(1).max(100).optional(),
    name: z.string().min(1).max(GITHUB_STYLE_NAME_MAX),
    instruction: z.string().min(1).max(GITHUB_STYLE_INSTRUCTION_MAX),
    makeDefault: z.boolean().optional(),
  }),
  /** Deletes a custom style. The default style or a PR's chosen style that is deleted falls back to the default (the built-in "ask" when the default itself was deleted). A built-in is refused. */
  CommandBaseSchema.extend({ type: z.literal("githubDeleteResponseStyle"), styleId: z.string().min(1).max(100) }),
  /** "기본값으로 되돌리기": a built-in goes back to the default name and instruction. A custom style is refused. */
  CommandBaseSchema.extend({ type: z.literal("githubResetResponseStyle"), styleId: GithubBuiltInStyleIdSchema }),
  CommandBaseSchema.extend({ type: z.literal("githubSetDefaultResponseStyle"), styleId: z.string().min(1).max(100) }),
  /**
   * The exact message a hand-off would send, for the editor's preview: answers with `githubResponsePreview`. The instruction is
   * `instruction` (unsaved text; it wins) or the style `styleId`, or with neither the PR's style or the default one. With a PR (all of
   * `sessionId`, `repo`, and `number`) the header and the PR's note are the real ones; without, the header is a fixed example.
   */
  CommandBaseSchema.extend({
    type: z.literal("githubResponsePreview"),
    styleId: z.string().min(1).max(100).optional(),
    instruction: z.string().max(GITHUB_STYLE_INSTRUCTION_MAX).optional(),
    sessionId: z.string().min(1).optional(),
    repo: GithubRepoSchema.optional(),
    number: GithubNumberSchema.optional(),
  }),
  /**
   * The user opened the PR on GitHub from the popover: the new activity is cleared, except what auto-management has not handed to
   * the Pickle yet, which still goes when its batch window ends.
   */
  CommandBaseSchema.extend({ type: z.literal("githubDismissActivity"), sessionId: z.string().min(1), repo: GithubRepoSchema, number: GithubNumberSchema }),
  /**
   * The popover opened (`open: true`) or closed. While it is open the PR is read every 30 seconds; opening answers with
   * `githubPullRequestDetail` (the threads and CI jobs, read once for this PR).
   */
  CommandBaseSchema.extend({ type: z.literal("githubPullRequestDetail"), sessionId: z.string().min(1), repo: GithubRepoSchema, number: GithubNumberSchema, open: z.boolean() }),
  /** A button of the popover. The Host answers with `githubActionResult` and then the ack. */
  CommandBaseSchema.extend({
    type: z.literal("githubAction"),
    sessionId: z.string().min(1),
    repo: GithubRepoSchema,
    number: GithubNumberSchema,
    kind: GithubActionKindSchema,
    /** `merge` and `enableAutoMerge`. */
    method: GithubMergeMethodSchema.optional(),
    /** `merge` and `enableAutoMerge`: the commit the user confirmed; `gh` refuses when the head moved. */
    headSha: z.string().min(7).max(64).optional(),
    /** `merge`. */
    deleteBranch: z.boolean().optional(),
    /** `updateBranch`. */
    rebase: z.boolean().optional(),
    /** `addReviewer`. */
    login: z.string().min(1).max(100).optional(),
  }),
]);
export type GithubCommand = z.infer<typeof GithubCommandSchema>;

export const GITHUB_COMMAND_TYPES: ReadonlySet<string> = new Set(GithubCommandSchema.options.map((option) => option.shape.type.value as string));

/**
 * The whole card state, to every client that registered `github`, when it registers and after every change (install progress
 * included, at most a few a second). `commandId` is set on the answer to `githubStatus`.
 */
export const GithubConnectorUpdatedEventSchema = EventBaseSchema.extend({
  type: z.literal("githubConnectorUpdated"),
  commandId: z.string().optional(),
  revision: z.number().int().nonnegative(),
  state: GithubConnectorStateSchema,
  /** The active account, when its status was read. */
  login: z.string().optional(),
  scopes: z.array(z.string()).optional(),
  tool: GithubToolSchema.optional(),
  install: GithubInstallProgressSchema.optional(),
  loginSession: GithubLoginSessionSchema.optional(),
  failure: GithubFailureSchema.optional(),
  /** Set while the Host is slowing or has stopped its own GitHub reads because of the request limit, until this time. */
  throttledUntil: isoTimestamp.optional(),
  /** Which of the two it is, whenever `throttledUntil` is set: the card says the checks are slower, or that they stopped. */
  throttleMode: z.enum(["slow", "stopped"]).optional(),
  /**
   * The active `gh` account differs from the one the watch read as before. The watch started over for the new account; the card
   * says so once. The Host keeps it in the state for an hour (`ACCOUNT_NOTICE_MS`) and drops it then.
   */
  accountChanged: z.object({ from: z.string(), to: z.string() }).optional(),
  /** The "PR 지켜보기" switch. */
  watching: z.boolean(),
});
export type GithubConnectorUpdatedEvent = z.infer<typeof GithubConnectorUpdatedEventSchema>;

/** What the service keeps and sends: the event without its envelope. */
export type GithubConnectorSnapshot = Omit<GithubConnectorUpdatedEvent, "id" | "protocolVersion" | "timestamp" | "type" | "commandId">;

export const GithubErrorCodeSchema = z.enum([
  "githubBusy",
  "githubToolMissing",
  "githubInvalid",
  "githubNotSignedIn",
  "githubUnavailable",
  /** The pull request does not exist, or this account cannot see it. */
  "githubNotFound",
  /** Another Pickle follows the pull request: ask the user, then follow again with `move`. */
  "githubFollowedElsewhere",
  /** A response style with that id does not exist (it was deleted on another client). */
  "githubStyleNotFound",
  /** Another response style already has that name (names are compared without regard to case). */
  "githubStyleNameTaken",
]);
export type GithubErrorCode = z.infer<typeof GithubErrorCodeSchema>;

// MARK: Followed pull requests: events

export const GithubReviewerSchema = z.object({
  login: z.string(),
  /** The reviewer's latest review. */
  verdict: z.enum(["approved", "changesRequested", "commented", "dismissed"]),
  /** Written on a commit that is not the head now: the popover offers "다시 요청". */
  reviewedBeforeHead: z.boolean(),
  /** A GitHub App or bot account: the app does not count it among the people expected to approve. */
  isBot: z.boolean(),
});

export const GithubActivitySchema = z.object({
  /**
   * The most important thing that came: a review, then a CI failure, then a conflict with the base branch, then a comment, then an
   * approval, then a full CI pass. Conflicts, approvals, and passes come only while auto-management runs. A client that does not know
   * a kind reads it as `comment`.
   */
  kind: z.enum(["review", "comment", "ci", "conflict", "approval", "ciPassed"]),
  /**
   * Who wrote the latest review or comment (a person, or a bot whose review came while auto-management ran), or, for `approval`, who
   * approved last.
   */
  actor: z.string().optional(),
  counts: z.object({
    reviews: z.number().int().nonnegative(),
    comments: z.number().int().nonnegative(),
    ciFailures: z.number().int().nonnegative(),
    approvals: z.number().int().nonnegative(),
    ciPasses: z.number().int().nonnegative(),
    conflicts: z.number().int().nonnegative(),
  }),
  /** Who approved, oldest first. Present only when someone did. */
  approvers: z.array(z.string()).optional(),
  failingJob: z.string().optional(),
  /** Set when the same CI job failed on more than one head in a row; 5 or more means the Host stopped handing it to the Pickle. */
  ciAttempts: z.number().int().positive().optional(),
  at: isoTimestamp,
  /**
   * What the Pickle is doing with it: nothing yet (`none`), asking the user how to respond (the unedited "ask" style), responding
   * (the unedited "act" style), or `handed`: any other style, named by `styleName`. A client that does not know `handed` reads it as `none`.
   */
  handling: z.enum(["none", "asking", "acting", "handed"]),
  /** The name of the style the hand-off used. Present only when `handling` is `handed`. */
  styleName: z.string().optional(),
});
export type GithubActivity = z.infer<typeof GithubActivitySchema>;

/** One followed pull request, with everything the chip and the popover draw. */
export const GithubPullRequestSummarySchema = z.object({
  repo: z.string(),
  number: z.number().int().positive(),
  title: z.string(),
  url: z.string().url(),
  state: z.enum(["open", "closed", "merged"]),
  isDraft: z.boolean(),
  headRef: z.string(),
  baseRef: z.string(),
  headSha: z.string(),
  reviewDecision: z.enum(["approved", "changesRequested", "reviewRequired", "none"]),
  reviewers: z.array(GithubReviewerSchema),
  requestedReviewers: z.array(z.string()),
  threads: z.object({ unresolved: z.number().int().nonnegative(), total: z.number().int().nonnegative() }),
  ci: z.object({
    state: z.enum(["passing", "failing", "running", "none"]),
    total: z.number().int().nonnegative(),
    passed: z.number().int().nonnegative(),
    failing: z.number().int().nonnegative(),
    running: z.number().int().nonnegative(),
  }),
  mergeStateStatus: z.enum(MERGE_STATE_STATUSES),
  /** Always present: `null` when auto-merge is off. */
  autoMerge: z.object({ enabledBy: z.string() }).nullable(),
  repository: z.object({
    mergeMethods: z.array(GithubMergeMethodSchema),
    defaultMergeMethod: GithubMergeMethodSchema,
    deleteBranchOnMerge: z.boolean(),
    autoMergeAllowed: z.boolean(),
  }),
  /** False only when GitHub said the account cannot write: merge, update branch, and review requests are then hidden. */
  viewerCanWrite: z.boolean(),
  origin: z.enum(["auto", "manual"]),
  autoManage: z.boolean(),
  /**
   * The response style a hand-off of this PR uses: the one the user chose for it, or the default style when it chose none or the
   * chosen one was deleted. Always a style that exists (`githubResponseStylesUpdated` lists them).
   */
  responseStyleId: z.string(),
  /** The name of that style, in the language of the app (an unedited built-in's name follows it). */
  responseStyleName: z.string(),
  /** What the user wants added to every hand-off of this PR. Present only when there is one. */
  note: z.string().optional(),
  /** The safety net stopped auto-management (more than 30 hand-offs in a day): the popover offers "다시 켜기". */
  autoManagePaused: z.boolean(),
  /** After a merge or close: human comments are still taken until this time. */
  followUntil: isoTimestamp.optional(),
  activity: GithubActivitySchema.nullable(),
  /** When the PR was last read from GitHub. */
  checkedAt: isoTimestamp,
  /**
   * The active account cannot see this pull request (GitHub answered that it does not exist for it). The values are the last ones
   * read; the Host reads it no more until the account changes. Present only when true.
   */
  unreadable: z.boolean().optional(),
});
export type GithubPullRequestSummary = z.infer<typeof GithubPullRequestSummarySchema>;

export const GithubUnlinkedPullRequestSchema = z.object({
  repo: z.string(),
  number: z.number().int().positive(),
  url: z.string().url(),
  title: z.string().optional(),
});

export const GithubSessionPullRequestsSchema = z.object({
  sessionId: z.string(),
  /** Usually one. Empty when the session follows none (the entry then tells a client to drop what it had). */
  pullRequests: z.array(GithubPullRequestSummarySchema),
  /** What the user unlinked from this session: the context details list them with "다시 연결". */
  unlinked: z.array(GithubUnlinkedPullRequestSchema),
});
export type GithubSessionPullRequests = z.infer<typeof GithubSessionPullRequestsSchema>;

/**
 * The followed pull requests of sessions, to every client that registered `github`. `full` replaces everything the client knew
 * (the first event after registering); otherwise each entry replaces its session's. `watching` repeats the card's switch: off, the
 * summaries carry no new activity and nothing is handed to a Pickle.
 */
export const GithubPullRequestsUpdatedEventSchema = EventBaseSchema.extend({
  type: z.literal("githubPullRequestsUpdated"),
  revision: z.number().int().nonnegative(),
  full: z.boolean(),
  watching: z.boolean(),
  sessions: z.array(GithubSessionPullRequestsSchema),
});
export type GithubPullRequestsUpdatedEvent = z.infer<typeof GithubPullRequestsUpdatedEventSchema>;

export const GithubThreadSchema = z.object({
  path: z.string().optional(),
  line: z.number().int().optional(),
  author: z.string(),
  /** The first line of the thread's first comment, cut to 160 characters. */
  preview: z.string(),
  replyCount: z.number().int().nonnegative(),
  /** Opens the thread on GitHub. */
  url: z.string().url().optional(),
  isOutdated: z.boolean(),
});

export const GithubCiJobSchema = z.object({
  name: z.string(),
  state: z.enum(["failing", "running"]),
  /** The job's run page. */
  url: z.string().url().optional(),
});

/** The answer to `githubPullRequestDetail` with `open: true`: what the list in the popover needs and the summary does not carry. */
export const GithubPullRequestDetailEventSchema = EventBaseSchema.extend({
  type: z.literal("githubPullRequestDetail"),
  commandId: z.string().optional(),
  sessionId: z.string(),
  repo: z.string(),
  number: z.number().int().positive(),
  /** At most 3 unresolved threads. */
  threads: z.array(GithubThreadSchema).max(3),
  unresolvedTotal: z.number().int().nonnegative(),
  threadsTotal: z.number().int().nonnegative(),
  /** How many unresolved threads are not in `threads`: "3개 더 보기". */
  moreThreads: z.number().int().nonnegative(),
  /** Jobs that fail or run; the ones that passed are only counted. */
  ciJobs: z.array(GithubCiJobSchema),
  passedCount: z.number().int().nonnegative(),
  checkedAt: isoTimestamp,
});
export type GithubPullRequestDetailEvent = z.infer<typeof GithubPullRequestDetailEventSchema>;

/**
 * The answer to `githubAction`. On failure `message` is `gh`'s own reason (or the Host's refusal), for the popover's failure box. A
 * merge that went through but left the remote head branch standing (a fork, an odd name, `gh` refused) is `ok: true` with the reason
 * in `message`.
 */
export const GithubActionResultEventSchema = EventBaseSchema.extend({
  type: z.literal("githubActionResult"),
  commandId: z.string(),
  sessionId: z.string(),
  repo: z.string(),
  number: z.number().int().positive(),
  kind: GithubActionKindSchema,
  ok: z.boolean(),
  message: z.string().optional(),
});
export type GithubActionResultEvent = z.infer<typeof GithubActionResultEventSchema>;

export const GithubResponseStyleSchema = z.object({
  id: z.string(),
  name: z.string(),
  instruction: z.string(),
  /** Set on the built-in styles: `ask` ("물어보고 대응"), `act` ("알아서 대응"), and `actAndMerge` ("알아서 대응하고 병합"). They cannot be deleted. */
  builtIn: GithubBuiltInStyleIdSchema.optional(),
  /** Exactly one style is the default. */
  isDefault: z.boolean(),
  /** A built-in whose name or instruction is edited: "기본값으로 되돌리기" is offered. Present only when true. */
  edited: z.literal(true).optional(),
});

/**
 * The response styles, to every client that registered `github` when it registers and after every change, and to the asker of
 * `githubResponseStyles`, `githubSaveResponseStyle`, and the other style commands (with `commandId`; `styleId` names the style a save
 * created or changed). The built-ins come first, then the custom styles in the order they were made.
 */
export const GithubResponseStylesUpdatedEventSchema = EventBaseSchema.extend({
  type: z.literal("githubResponseStylesUpdated"),
  commandId: z.string().optional(),
  styleId: z.string().optional(),
  revision: z.number().int().nonnegative(),
  /** The language the unedited built-ins use: the one the app last told the Host, `en` when it never did. */
  language: GithubStyleLanguageSchema,
  defaultStyleId: z.string(),
  styles: z.array(GithubResponseStyleSchema),
});
export type GithubResponseStylesUpdatedEvent = z.infer<typeof GithubResponseStylesUpdatedEventSchema>;

/**
 * The answer to `githubResponsePreview`. `text` is the whole message (`context`, a blank line, `instruction`, and when there is a
 * note a blank line and `note`); the parts come apart so a client can draw the header in a quieter tone. `example` is true when the
 * header is the fixed example because no PR was named. The header is written in English, as the Host sends it.
 */
export const GithubResponsePreviewEventSchema = EventBaseSchema.extend({
  type: z.literal("githubResponsePreview"),
  commandId: z.string(),
  text: z.string(),
  context: z.string(),
  instruction: z.string(),
  note: z.string().optional(),
  example: z.boolean(),
});
export type GithubResponsePreviewEvent = z.infer<typeof GithubResponsePreviewEventSchema>;

/** One pull request a session follows, as `githubFollowedPullRequests` lists it: the auto-management settings and what names the PR. */
export const GithubFollowedPullRequestSchema = z.object({
  repo: z.string(),
  number: z.number().int().positive(),
  url: z.string().url(),
  /** The title last read from GitHub; absent before the first read. */
  title: z.string().optional(),
  state: z.enum(["open", "closed", "merged"]),
  autoManage: z.boolean(),
  /** The safety net stopped auto-management; `githubSetAutoManage` with `on: true` ends it. */
  autoManagePaused: z.boolean(),
  /** As in the summary: the chosen style, or the default when it chose none or the chosen one was deleted. */
  responseStyleId: z.string(),
  responseStyleName: z.string(),
  note: z.string().optional(),
});
export type GithubFollowedPullRequest = z.infer<typeof GithubFollowedPullRequestSchema>;

/** The answer to `githubFollowedPullRequests`. `watching` is the card's switch: off, nothing is handed to a Pickle. */
export const GithubFollowedPullRequestsEventSchema = EventBaseSchema.extend({
  type: z.literal("githubFollowedPullRequests"),
  commandId: z.string(),
  sessionId: z.string(),
  watching: z.boolean(),
  /** Oldest followed first. Empty when the session follows none. */
  pullRequests: z.array(GithubFollowedPullRequestSchema),
});
export type GithubFollowedPullRequestsEvent = z.infer<typeof GithubFollowedPullRequestsEventSchema>;

/** Every event the Host sends for the connector, by `type`. */
export const GithubEventSchema = z.discriminatedUnion("type", [
  GithubFollowedPullRequestsEventSchema,
  GithubResponseStylesUpdatedEventSchema,
  GithubResponsePreviewEventSchema,
  GithubConnectorUpdatedEventSchema,
  GithubPullRequestsUpdatedEventSchema,
  GithubPullRequestDetailEventSchema,
  GithubActionResultEventSchema,
]);
