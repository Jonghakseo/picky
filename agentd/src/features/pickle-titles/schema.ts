import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";

/**
 * A Pickle's daemon asks the primary to name the Pickle from the messages that start its turns (Settings > Pickle names). A child sends it over the
 * Host's session endpoint, which routes a command without a `sessionId` to the primary; the answer goes to the asking connection alone.
 * The app never sends it.
 */
export const pickleTitlesCommandSchemas = [
  CommandBaseSchema.extend({
    type: z.literal("generatePickleTitle"),
    /** The message that starts the turn, as the user wrote it. The primary clips it before it reaches a model. */
    message: z.string().min(1).max(100_000),
    /** Earlier messages of the Pickle that did not say what the work is yet, oldest first. */
    earlier: z.array(z.string().max(100_000)).max(10).optional(),
  }),
] as const;

export const pickleTitlesEventSchemas = [
  EventBaseSchema.extend({
    type: z.literal("pickleTitleResult"),
    commandId: z.string().min(1),
    ok: z.boolean(),
    /** The name, when `ok` and naming is on. */
    title: z.string().min(1).optional(),
    /** `disabled`: naming is off in Settings. `unclear`: the messages do not say the work yet; ask again with the next one. */
    skipped: z.enum(["disabled", "unclear"]).optional(),
    error: z.string().optional(),
  }),
] as const;
