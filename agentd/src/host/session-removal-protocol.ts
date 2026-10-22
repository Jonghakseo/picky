import { z } from "zod";
import { EventBaseSchema } from "../protocol-base.js";

/**
 * Sent by the Host's session endpoint to every client that holds a projection view (registered with
 * `sessionProjectionV2`) when another client deleted a session for good, in place of closing that client's connection.
 * The deleting client has its own acknowledgement and does not get it. Nothing orders it against the session's earlier
 * projection frames on a client's socket, so the Host also stops admitting frames for a deleted session
 * (`SessionDirectory.removeSession`).
 *
 * The Host's own message, like the dock layout snapshot: no daemon sends it, and `EventEnvelopeSchema` does not list it.
 *
 * Fixture: `contracts/session-removal/session-projection-removed.event.json`.
 */
export const SessionProjectionRemovedEventSchema = EventBaseSchema.extend({
  type: z.literal("sessionProjectionRemoved"),
  sessionId: z.string().min(1),
});
export type SessionProjectionRemovedEvent = z.infer<typeof SessionProjectionRemovedEventSchema>;
