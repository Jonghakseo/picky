import { z } from "zod";

/**
 * The meeting a message asks about: the id and the title the user saw when they sent it. The context
 * packet carries it so the agent is told which meeting to read, and the main agent's message keeps it so
 * the conversation can show the meeting under the user's bubble instead of in front of their words.
 * The id goes into a shell command in the prompt, so it is limited to the characters meeting ids use.
 */
export const PickyMeetingReferenceSchema = z.object({ id: z.string().min(1).max(128).regex(/^[A-Za-z0-9_.-]+$/), title: z.string().max(200) });
export type PickyMeetingReference = z.infer<typeof PickyMeetingReferenceSchema>;
