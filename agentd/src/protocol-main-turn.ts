import { z } from "zod";
import { EventBaseSchema } from "./protocol-base.js";

/** The base of every event a desktop client shows or speaks a main turn with. */
export const MainTurnEventSchema = EventBaseSchema.extend({
  /**
   * Set when the turn did not start at the desktop: `phone`, or the messenger it came through (`telegram`). A desktop client neither
   * shows nor speaks such a turn. Absent on every turn of the desktop itself.
   */
  remoteChannel: z.string().min(1).optional(),
});
