import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";

/**
 * What the `picky` CLI asks of the desktop app's own surface: its push-to-talk, its windows, and the
 * main conversation as the app's own buttons stop or restart it. The daemon owns none of that state
 * (the voice state machine, the speech in progress, which window is open), so it carries the request
 * to the app that registered the capability and returns the app's answer.
 *
 * - `pushToTalkControl`: `picky ptt press|release`, the same as the push-to-talk shortcut.
 * - `appControl`: `picky open`, `picky stop`, and `picky main-new`. With no desktop app connected
 *   there is no window to open, so `open` fails; `stopMain` and `newMainConversation` have nothing on
 *   a screen to settle, so the daemon stops or resets the main agent itself (`handlers.ts`).
 */
const PushToTalkControlActionSchema = z.enum(["press", "release"]);
export type PickyPushToTalkControlAction = z.infer<typeof PushToTalkControlActionSchema>;

/**
 * `open`: show `target`, a `picky://` link (`picky://hub/<page>`, `picky://settings/<section>`,
 * `picky://inbox/<id>`, `picky://meeting/<id>`, `picky://pickle/<session id>`). The app decides which
 * links it knows. `stopMain`: the Stop control of the main agent (its turn, its speech, and a Pickle
 * hand-off still in flight). `newMainConversation`: the New conversation control.
 */
export const APP_CONTROL_ACTIONS = ["open", "stopMain", "newMainConversation"] as const;
const AppControlActionSchema = z.enum(APP_CONTROL_ACTIONS);
export type AppControlAction = (typeof APP_CONTROL_ACTIONS)[number];
/** A link, not a document: long enough for a meeting id with a time, short enough to log. */
const AppControlTargetSchema = z.string().min(1).max(2_000);

export const appControlCommandSchemas = [
  CommandBaseSchema.extend({ type: z.literal("controlPushToTalkFromExternal"), action: PushToTalkControlActionSchema }),
  CommandBaseSchema.extend({ type: z.literal("completePushToTalkControlRequest"), requestId: z.string().min(1), errorMessage: z.string().min(1).optional() }),
  CommandBaseSchema.extend({ type: z.literal("runAppControl"), action: AppControlActionSchema, target: AppControlTargetSchema.optional() }),
  CommandBaseSchema.extend({
    type: z.literal("completeAppControl"),
    requestId: z.string().min(1),
    errorCode: z.string().min(1).optional(),
    errorMessage: z.string().min(1).optional(),
  }),
] as const;

export const appControlEventSchemas = [
  EventBaseSchema.extend({
    type: z.literal("pushToTalkControlRequested"),
    requestId: z.string().min(1),
    action: PushToTalkControlActionSchema,
  }),
  EventBaseSchema.extend({
    type: z.literal("pushToTalkControlAck"),
    commandId: z.string().min(1),
    action: PushToTalkControlActionSchema,
  }),
  EventBaseSchema.extend({
    type: z.literal("appControlRequested"),
    requestId: z.string().min(1),
    action: AppControlActionSchema,
    target: AppControlTargetSchema.optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("appControlResult"),
    commandId: z.string().min(1),
    action: AppControlActionSchema,
    /** `daemon`: no desktop app was connected, so the daemon stopped or reset the main agent itself. */
    handledBy: z.enum(["app", "daemon"]),
  }),
] as const;
