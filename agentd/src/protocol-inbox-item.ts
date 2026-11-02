import { z } from "zod";

/**
 * The inbox item a message was written about: the id and the title the user saw when they sent it.
 * Shared by the context packet (what the agent is told) and the transcript entries (what the
 * conversation shows again). Lives apart from `protocol.ts` to keep that file under its size limit.
 */
export const PickyInboxItemReferenceSchema = z.object({ id: z.string().min(1).max(128), title: z.string().max(200) });
export type PickyInboxItemReference = z.infer<typeof PickyInboxItemReferenceSchema>;
