import { isAbsolute } from "node:path";
import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../protocol-base.js";
import type { RepositoryQuery } from "./repository/repository-types.js";

/**
 * The repository query messages of the Host's session endpoint (docs/multi-platform-plan.md section 7, step 3a-3). Like the dock
 * layout and Pickle folder messages they belong to the Host and to no daemon: the Host answers these commands itself and never
 * forwards them, `CommandEnvelopeSchema` does not list them, and a client opts in by naming `repository` in
 * `registerAppCapabilities` (the Host removes that name before it passes the registration on).
 *
 * A query names a working folder and one question (`query`, the documents of `contracts/repository/README.md`). Every question but
 * `summary`, `probe`, and `pullRequest` comes with what the client's own `probe` answered (`repository`: `isGitRepository`, `baseRef`, `baseCommit`),
 * and its folder is that probe's `root`, so the Host starts no git to find the repository again (a probe costs five git processes).
 * A `pullRequest` (step 3a-6, the PR badge) runs `gh` in the session's own folder, like `summary`; it also refuses a branch or
 * repository address that could reach `gh` as an option (`gitFailed`), and every failure of `gh` itself answers "no pull request".
 * The Host checks the folder exists (`folderMissing`) and refuses a malformed `baseRef`, `baseCommit`, or branch name (`gitFailed`),
 * because they reach git as revisions. The answer is the
 * question's JSON document, cut into `repositoryResult` parts: the parts' `body` strings joined in `part` order are the document,
 * and the final part carries its fingerprint (the sha256 of that text). A failure of the question itself (`folderMissing`,
 * `notGitRepository`, `noBranchBase`, `gitFailed`, `resultTooLarge`) is inside the document. A failure of the command is an
 * `error` event with the command's id: `repositoryNotRegistered`, `invalidCommand`, `repositoryUnavailable`.
 *
 * The command's own `id` is the correlation id (`commandId` on every result part and every error). A query that was cancelled,
 * or whose client disconnected, ends without a final part and without an error.
 *
 * `runRepositoryRemote` runs `git push` or `git pull` in the folder (step 3a-4) and answers with one `repositoryRemoteResult`:
 * git's exit code (-1 when git could not run, ran out of its 300 seconds, or was ended) and its output (stderr then stdout, trimmed;
 * it can hold remote URLs, so the Host never logs it). Unlike a query, a push or pull is never cancelled by the client:
 * `cancelRepositoryQuery` does not name it, and a client that disconnects or stops registering `repository` does not stop it,
 * because a push cut halfway is worse than a result nobody reads. Only the Host's shutdown ends it. If its client is gone the
 * result is dropped. A worker that dies under it is an `error` event (`repositoryUnavailable`) with the command's id.
 *
 * Fixtures: `contracts/repository-protocol/*.json`, one per message.
 */

export const REPOSITORY_CAPABILITY = "repository";

const NonEmptySchema = z.string().min(1);
/** Relative to nothing the client can name: the Host would read it against its own working folder. */
const FolderSchema = NonEmptySchema.refine((value) => isAbsolute(value), "the folder must be an absolute path");

const DiffScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("uncommitted") }),
  z.object({ kind: z.literal("branch") }),
  z.object({ kind: z.literal("commit"), hash: NonEmptySchema }),
  /** No `to`: through the working tree. */
  z.object({ kind: z.literal("range"), from: NonEmptySchema, to: NonEmptySchema.optional() }),
]);

const RevisionSchema = z.object({ kind: z.literal("commit"), hash: NonEmptySchema });

/** What the client's `probe` answered. The service checks the revisions before git sees them. */
const FactsSchema = z.object({ isGitRepository: z.boolean(), baseRef: NonEmptySchema.optional(), baseCommit: NonEmptySchema.optional() });

/** For a client that takes only a small answer (the phone): see `applyDiffLimits`. Every number must be a positive integer. */
const DiffLimitsSchema = z.object({
  maxFileBytes: z.number().int().positive(),
  maxTotalBytes: z.number().int().positive(),
  maxFiles: z.number().int().positive(),
});

export const RepositoryQuerySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("summary") }),
  z.object({ kind: z.literal("probe") }),
  z.object({ kind: z.literal("diff"), scope: DiffScopeSchema, repository: FactsSchema, limits: DiffLimitsSchema.optional() }),
  z.object({ kind: z.literal("commits"), branch: NonEmptySchema.optional(), repository: FactsSchema }),
  z.object({ kind: z.literal("commitHashes"), branch: NonEmptySchema.optional(), repository: FactsSchema }),
  z.object({ kind: z.literal("branches"), repository: FactsSchema }),
  z.object({ kind: z.literal("workingTreeSummary"), repository: FactsSchema }),
  z.object({ kind: z.literal("files"), revision: RevisionSchema.optional(), repository: FactsSchema }),
  z.object({ kind: z.literal("file"), path: NonEmptySchema, revision: RevisionSchema.optional(), repository: FactsSchema }),
  /** The PR badge: `repositoryURL` is the chip's remote web URL and `branch` its branch. The service refuses what could reach `gh` as an option. */
  z.object({ kind: z.literal("pullRequest"), repositoryURL: NonEmptySchema, branch: NonEmptySchema, artifactURLs: z.array(z.string()) }),
]);

type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<T extends true> = T;
/** The schema accepts exactly the queries the service answers: a query added to one and not the other fails the type check. */
export type RepositoryQuerySchemaMatchesService = Assert<Equal<z.infer<typeof RepositoryQuerySchema>, RepositoryQuery>>;

export const RepositoryCommandSchema = z.discriminatedUnion("type", [
  CommandBaseSchema.extend({
    type: z.literal("queryRepository"),
    cwd: FolderSchema,
    query: RepositoryQuerySchema,
    /** Answers with the fingerprint alone: one final part with an empty body. For a change check that must not receive the document. */
    fingerprintOnly: z.boolean().optional(),
  }),
  /** Ends one of this client's queries. A query that already ended, or never existed, is not an error. It never ends a `runRepositoryRemote`. */
  CommandBaseSchema.extend({ type: z.literal("cancelRepositoryQuery"), commandId: NonEmptySchema }),
  /** `git push` or `git pull` in the folder. Answered with one `repositoryRemoteResult`; see the header for what ends it. */
  CommandBaseSchema.extend({ type: z.literal("runRepositoryRemote"), cwd: FolderSchema, action: z.enum(["push", "pull"]) }),
]);
export type RepositoryCommand = z.infer<typeof RepositoryCommandSchema>;
export type QueryRepositoryCommand = Extract<RepositoryCommand, { type: "queryRepository" }>;
export type RunRepositoryRemoteCommand = Extract<RepositoryCommand, { type: "runRepositoryRemote" }>;

/** One part of an answer, sent only to the client that asked. */
export const RepositoryResultEventSchema = EventBaseSchema.extend({
  type: z.literal("repositoryResult"),
  commandId: z.string(),
  /** From 0, in order. */
  part: z.number().int().nonnegative(),
  final: z.boolean(),
  body: z.string(),
  /** On the final part: the sha256, in hex, of the whole document text. */
  fingerprint: z.string().optional(),
});
export type RepositoryResultEvent = z.infer<typeof RepositoryResultEventSchema>;

/** The end of a `runRepositoryRemote`, sent only to the client that asked. */
export const RepositoryRemoteResultEventSchema = EventBaseSchema.extend({
  type: z.literal("repositoryRemoteResult"),
  commandId: z.string(),
  /** git's exit status (the signal's number when a signal ended it); -1 when git could not run, timed out, or was ended. */
  exitCode: z.number().int(),
  output: z.string(),
});
export type RepositoryRemoteResultEvent = z.infer<typeof RepositoryRemoteResultEventSchema>;

export const RepositoryErrorCodeSchema = z.enum(["repositoryNotRegistered", "invalidCommand", "repositoryUnavailable"]);
export type RepositoryErrorCode = z.infer<typeof RepositoryErrorCodeSchema>;

export const REPOSITORY_COMMAND_TYPES: ReadonlySet<string> = new Set(
  RepositoryCommandSchema.options.map((option) => option.shape.type.value as string),
);
