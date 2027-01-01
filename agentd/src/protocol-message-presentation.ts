import { z } from "zod";

// The merge methods of a pull request (`MERGE_METHODS` in host/github/pr-types.ts); kept here so the protocol does not import the Host.
const GithubMergeMethodSchema = z.enum(["merge", "squash", "rebase"]);

/**
 * Semantic identity for a journal entry Picky itself authored (as opposed to Pi, an extension,
 * a tool, or the user). The app renders these through its own localization catalog, so the
 * daemon never has to pick a language. `text`/`errorMessage` keep carrying the English wording
 * for the CLI, for journals written before a code existed, and for any reader that does not know
 * the code. External strings (a shell failure, Pi's summarization error) travel verbatim in
 * `params.detail` and are never translated.
 */
export const PickyMessagePresentationSchema = z.discriminatedUnion("code", [
  z.object({ code: z.literal("sessionCancelledByUser") }),
  // Picky stopped the turn itself, to deliver a message the user sent (auto delivery). Not the user's stop. No longer written:
  // journals saved up to 0.24.6 hold it, and the Mac and the phone hide the line by this code.
  z.object({ code: z.literal("turnStoppedForMessage") }),
  z.object({ code: z.literal("agentFailedWithoutDetail") }),
  z.object({ code: z.literal("sessionCompacted") }),
  z.object({ code: z.literal("sessionCompactedAfterOverflow") }),
  z.object({
    code: z.literal("sessionCompactionFailed"),
    params: z.object({
      detail: z.string(),
      // Context usage at the time compaction gave up. `null` tokens means Pi had not reported a
      // count yet; both fields are absent when the session had no usage snapshot at all.
      contextTokens: z.number().nullable().optional(),
      contextWindowTokens: z.number().optional(),
    }),
  }),
  z.object({ code: z.literal("sessionPinnedFromIdlePi") }),
  z.object({ code: z.literal("userBashFailed"), params: z.object({ detail: z.string() }) }),
  // Pi refused the prompt before delivery because no AI account could authenticate. Pi's own text stays in errorMessage.
  z.object({ code: z.literal("providerAuthRequired") }),
  // A delivered request failed because the provider refused this stored sign-in, or it is gone. Only signing in again fixes it, and
  // the request goes on from the transcript afterwards. `accountId` is the account that was in use, so that one is signed in again.
  z.object({
    code: z.literal("providerSignInRequired"),
    params: z.object({
      provider: z.string().min(1),
      cause: z.enum(["expired", "signedOut"]),
      accountId: z.string().optional(),
      accountLabel: z.string().optional(),
    }),
  }),
  // Any other failed request. The raw text stays in errorMessage; `explanation` is one readable line of it, when there is one.
  z.object({
    code: z.literal("requestFailed"),
    params: z.object({
      reason: z.enum(["offline", "timedOut", "serverUnavailable", "rateLimited", "usageLimit", "forbidden", "modelUnavailable", "contextTooLong", "busy", "unknown"]),
      explanation: z.string().optional(),
    }),
  }),
  // A request on the Google AI Ultra plan failed in a way Picky can explain better than Pi's text, which tells the user
  // to run `/login`. `detail` quotes Pi's text verbatim (Google's own message, with a reset time when Google sent one).
  z.object({ code: z.literal("googleAiUltraNotEligible"), params: z.object({ detail: z.string() }) }),
  z.object({ code: z.literal("googleAiUltraUnavailable"), params: z.object({ detail: z.string() }) }),
  z.object({ code: z.literal("googleAiUltraSignInRequired"), params: z.object({ detail: z.string(), accountId: z.string().optional(), accountLabel: z.string().optional() }) }),
  z.object({ code: z.literal("googleAiUltraAllowanceReached"), params: z.object({ detail: z.string() }) }),
  // A daemon restart stopped this Pickle mid-work. `detail` quotes the queued input it could not
  // deliver, verbatim; absent when nothing was queued.
  z.object({ code: z.literal("sessionInterruptedByRestart"), params: z.object({ detail: z.string() }).optional() }),
  // The user continued a Pickle whose working folder was deleted. `detail` is the folder path:
  // recreated empty at the same place, or the folder the Pickle moved to.
  z.object({ code: z.literal("workingDirectoryRecreated"), params: z.object({ detail: z.string() }) }),
  z.object({ code: z.literal("workingDirectoryMoved"), params: z.object({ detail: z.string() }) }),
  // The user acted on a pull request from the chip's popover; the Host left the English line in `text`. `number` is the pull request
  // number, `method` the merge method the user chose.
  z.object({
    code: z.literal("githubPullRequestMerged"),
    // `remoteBranchDeleted`: the remote head branch went too. The local branch in the Pickle's folder is never touched.
    params: z.object({ number: z.number().int().positive(), method: GithubMergeMethodSchema, remoteBranchDeleted: z.boolean().optional() }),
  }),
  z.object({ code: z.literal("githubPullRequestAutoMergeEnabled"), params: z.object({ number: z.number().int().positive(), method: GithubMergeMethodSchema }) }),
  z.object({ code: z.literal("githubPullRequestAutoMergeDisabled"), params: z.object({ number: z.number().int().positive() }) }),
  z.object({ code: z.literal("githubPullRequestBranchUpdated"), params: z.object({ number: z.number().int().positive(), rebase: z.boolean() }) }),
  z.object({ code: z.literal("githubPullRequestReviewRequested"), params: z.object({ number: z.number().int().positive(), login: z.string().min(1) }) }),
]);
export type PickyMessagePresentation = z.infer<typeof PickyMessagePresentationSchema>;
