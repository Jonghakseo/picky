import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";

/**
 * A Pickle's daemon asks the primary to name the Pickle from its first message (Settings > Pickle names). A child sends it over the
 * Host's session endpoint, which routes a command without a `sessionId` to the primary; the answer goes to the asking connection alone.
 * The app never sends it.
 */
export const pickleTitlesCommandSchemas = [
  CommandBaseSchema.extend({
    type: z.literal("generatePickleTitle"),
    /** The first message, as the user wrote it. The primary clips it before it reaches a model. */
    message: z.string().min(1).max(100_000),
  }),
] as const;

export const pickleTitlesEventSchemas = [
  EventBaseSchema.extend({
    type: z.literal("pickleTitleResult"),
    commandId: z.string().min(1),
    ok: z.boolean(),
    /** The name, when `ok` and naming is on. */
    title: z.string().min(1).optional(),
    /** Naming is off in Settings: nothing to do. */
    skipped: z.literal("disabled").optional(),
    error: z.string().optional(),
  }),
] as const;
