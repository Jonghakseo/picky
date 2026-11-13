import { z } from "zod";

/**
 * What a pull request hand-off carried, as a short reference the conversation draws instead of the instruction the model reads
 * (docs/github-connector-plan.md 5.3). Counts only: the model-facing text never appears here, and neither does any text a reviewer
 * wrote. Shared by the context packet (the Host's hand-off command) and the transcript entries (what the conversation shows again).
 * Lives apart from `protocol.ts` to keep that file under its size limit.
 */
export const PickyGithubActivityReferenceSchema = z.object({
  repo: z.string().min(1).max(200),
  number: z.number().int().positive(),
  url: z.string().min(1).max(500),
  /** `user`: the person pressed "Pickle에게 맡기기". `autoManage`: the Host handed it over by itself. */
  trigger: z.enum(["user", "autoManage"]),
  reviews: z.number().int().positive().optional(),
  comments: z.number().int().positive().optional(),
  ciFailed: z.object({ job: z.string().max(100).optional() }).optional(),
  /** Who approved since the last hand-off (auto-management only). */
  approvedBy: z.array(z.string().max(100)).max(20).optional(),
  /** Every CI job of the head passed (auto-management only). */
  ciPassed: z.literal(true).optional(),
  /** The head conflicts with the base branch (auto-management only). */
  conflict: z.literal(true).optional(),
});
export type PickyGithubActivityReference = z.infer<typeof PickyGithubActivityReferenceSchema>;
