import { z } from "zod";
import { PICKLE_INPUT_ROUTES } from "../../domain/pickle-input-route.js";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";

/**
 * A Pickle's daemon asks the primary how a message sent to its working Pickle should be delivered (Hub > Plugins > Auto
 * delivery). A child sends it over the Host's session endpoint, which routes a command without a `sessionId` to the primary;
 * the answer goes to the asking connection alone. The app never sends it.
 */
export const pickleInputRoutesCommandSchemas = [
  CommandBaseSchema.extend({
    type: z.literal("classifyPickleInput"),
    /** The message as the user wrote it. The primary clips it before it reaches a model. */
    message: z.string().min(1).max(100_000),
    /** What the Pickle is doing, in plain lines the Pickle's daemon wrote from its session. */
    activity: z.string().max(20_000),
  }),
] as const;

export const pickleInputRoutesEventSchemas = [
  EventBaseSchema.extend({
    type: z.literal("pickleInputRouteResult"),
    commandId: z.string().min(1),
    ok: z.boolean(),
    /** The delivery, when `ok` and the plugin is on. */
    route: z.enum(PICKLE_INPUT_ROUTES).optional(),
    /** The plugin is off: the message goes as a plain steer. */
    skipped: z.literal("disabled").optional(),
    error: z.string().optional(),
  }),
] as const;
