import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";

/**
 * What the `picky` CLI asks of the desktop app's own surface: its push-to-talk, its windows, and the
 * main conversation as the app's own buttons stop or restart it. The daemon owns none of that state
 * (the voice state machine, the speech in progress, which window is open), so it carries the request
 * to the app that registered the capability and returns the app's answer.
 *
 * - `pushToTalkControl`: `picky ptt press|release`, the same as the push-to-talk shortcut.
 * - `appControl`: `picky open`, `picky stop`, `picky main-new`, and `picky telegram-*`. With no desktop
 *   app connected there is no window to open, so `open` fails; `stopMain` and `newMainConversation`
 *   have nothing on a screen to settle, so the daemon stops or resets the main agent itself
 *   (`handlers.ts`). The messenger actions need the app too: it keeps the bot token in the Keychain,
 *   asks the user to turn the channel on, and runs the gateway.
 */
const PushToTalkControlActionSchema = z.enum(["press", "release"]);
export type PickyPushToTalkControlAction = z.infer<typeof PushToTalkControlActionSchema>;

/**
 * `open`: show `target`, a `picky://` link (`picky://hub/<page>`, `picky://settings/<section>`,
 * `picky://inbox/<id>`, `picky://meeting/<id>`, `picky://pickle/<session id>`). The app decides which
 * links it knows. `stopMain`: the Stop control of the main agent (its turn, its speech, and a Pickle
 * hand-off still in flight). `newMainConversation`: the New conversation control.
 *
 * The messenger actions (`picky telegram-*`, docs/remote-messenger-plan.md decision 14) carry `messenger`:
 * `messengerStatus` reads the channel, `messengerConnect` saves a bot token (given, or read from the
 * Mac's clipboard by the app) and turns the channel on after the user confirms it on the Mac,
 * `messengerOwnerLink` makes a one-time owner link, `messengerOff` turns the channel off. Each answer
 * carries the channel's snapshot. The owner link itself never leaves the app: the Hub shows it as a QR code and, when asked, the
 * app opens it in Telegram on this Mac, so no model that runs `picky` can read it or pass it on.
 */
export const APP_CONTROL_ACTIONS = ["open", "stopMain", "newMainConversation", "messengerStatus", "messengerConnect", "messengerOwnerLink", "messengerOff"] as const;
export const MESSENGER_APP_CONTROL_ACTIONS = ["messengerStatus", "messengerConnect", "messengerOwnerLink", "messengerOff"] as const satisfies readonly AppControlAction[];
const AppControlActionSchema = z.enum(APP_CONTROL_ACTIONS);
export type AppControlAction = (typeof APP_CONTROL_ACTIONS)[number];
export type MessengerAppControlAction = (typeof MESSENGER_APP_CONTROL_ACTIONS)[number];
/** A link, not a document: long enough for a meeting id with a time, short enough to log. */
const AppControlTargetSchema = z.string().min(1).max(2_000);

const MessengerChannelSchema = z.enum(["telegram"]);
export type MessengerControlChannel = z.infer<typeof MessengerChannelSchema>;

/**
 * Which channel a messenger action is about, and for `messengerConnect` where the bot token comes from: `token` as given, or
 * `tokenFromClipboard` for the app to read the Mac's clipboard (so the token never passes through the CLI's arguments). The token
 * is never logged: the log fields project only where it came from, and a schema failure names the field, not the value.
 * `openLinkOnMac` (only on `messengerConnect` and `messengerOwnerLink`) asks the app to open the owner link in Telegram on this Mac.
 */
const MessengerControlRequestSchema = z.object({
  channel: MessengerChannelSchema,
  token: z.string().min(1).max(512).optional(),
  tokenFromClipboard: z.literal(true).optional(),
  openLinkOnMac: z.literal(true).optional(),
});
export type MessengerControlRequest = z.infer<typeof MessengerControlRequestSchema>;

/** The channel as the app sees it (the Hub's Telegram row): the setting, the Keychain, and the gateway's last report. */
export const MessengerControlSnapshotSchema = z.object({
  channel: MessengerChannelSchema,
  enabled: z.boolean(),
  tokenSaved: z.boolean(),
  state: z.enum(["off", "tokenRequired", "connecting", "awaitingOwner", "connected", "reconnecting", "failed"]),
  account: z.object({ name: z.string(), username: z.string().optional() }).optional(),
  owner: z.object({ name: z.string(), username: z.string().optional(), approvedAt: z.string() }).optional(),
  failure: z.object({ code: z.string().min(1), retryAt: z.string().optional() }).optional(),
  /**
   * A one-time link that makes whoever opens it and presses Start the owner exists until `expiresAt`. The link is not here: only
   * the Hub shows it (as a QR code), and `openedOnMac` says whether the app also opened it in Telegram on this Mac.
   */
  ownerLink: z.object({ expiresAt: z.string(), openedOnMac: z.boolean() }).optional(),
});
export type MessengerControlSnapshot = z.infer<typeof MessengerControlSnapshotSchema>;

export const appControlCommandSchemas = [
  CommandBaseSchema.extend({ type: z.literal("controlPushToTalkFromExternal"), action: PushToTalkControlActionSchema }),
  CommandBaseSchema.extend({ type: z.literal("completePushToTalkControlRequest"), requestId: z.string().min(1), errorMessage: z.string().min(1).optional() }),
  CommandBaseSchema.extend({
    type: z.literal("runAppControl"),
    action: AppControlActionSchema,
    target: AppControlTargetSchema.optional(),
    messenger: MessengerControlRequestSchema.optional(),
  }),
  CommandBaseSchema.extend({
    type: z.literal("completeAppControl"),
    requestId: z.string().min(1),
    errorCode: z.string().min(1).optional(),
    errorMessage: z.string().min(1).optional(),
    /** The answer to a messenger action. */
    messenger: MessengerControlSnapshotSchema.optional(),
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
    messenger: MessengerControlRequestSchema.optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("appControlResult"),
    commandId: z.string().min(1),
    action: AppControlActionSchema,
    /** `daemon`: no desktop app was connected, so the daemon stopped or reset the main agent itself. */
    handledBy: z.enum(["app", "daemon"]),
    /** The app's snapshot of the channel, for a messenger action. */
    messenger: MessengerControlSnapshotSchema.optional(),
  }),
] as const;
