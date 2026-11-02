import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema, isoTimestamp } from "../../protocol-base.js";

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
  /** The "PR 따라가기" switch of the card. It is kept in the Host (`github_watch`). */
  CommandBaseSchema.extend({ type: z.literal("githubSetWatching"), enabled: z.boolean() }),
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
  /** The "PR 따라가기" switch. */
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
]);
export type GithubErrorCode = z.infer<typeof GithubErrorCodeSchema>;
