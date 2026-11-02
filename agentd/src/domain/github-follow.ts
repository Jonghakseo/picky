import { z } from "zod";

/**
 * An agent's pull request tools (`pr_follow`, `pr_unfollow`) as the daemon and the Host see them (docs/github-connector-plan.md 5.1,
 * 11.3). The daemon names the session it hosts, so the Host needs no proof of who asks, as for the mailbox. Only Pickles have the tools.
 */
export const GithubAgentOperationSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("follow"),
    /** `owner/name`. Absent: the repository of the Pickle's folder. */
    repo: z.string().min(1).max(200).optional(),
    number: z.number().int().positive(),
    /** Take the pull request from another Pickle that follows it, which the user agreed to. */
    move: z.boolean().optional(),
  }),
  z.object({ op: z.literal("unfollow"), repo: z.string().min(1).max(200).optional(), number: z.number().int().positive() }),
]);
export type GithubAgentOperation = z.infer<typeof GithubAgentOperationSchema>;

export const GithubAgentResultSchema = z.object({
  repo: z.string(),
  number: z.number().int().positive(),
  url: z.string().optional(),
  title: z.string().optional(),
  state: z.enum(["open", "closed", "merged"]).optional(),
  /** `follow` only: this Pickle already followed it. */
  alreadyFollowing: z.boolean().optional(),
  /** `follow` only: the session that followed it before. */
  movedFrom: z.string().optional(),
});
export type GithubAgentResult = z.infer<typeof GithubAgentResultSchema>;

/** The follow as an agent's tools see it. The daemon implements it over its link to the Host; tests fake it. */
export interface GithubFollowAccess {
  follow(sessionId: string, input: { repo?: string; number: number; move?: boolean }): Promise<GithubAgentResult>;
  unfollow(sessionId: string, input: { repo?: string; number: number }): Promise<GithubAgentResult>;
}
