import { z } from "zod";
import {
  PickyCursorBubbleTextSize, PickyHUDDockSide, PickyImageSlot, PickyMeetingTalkMode, PickyPhysicalModifierKey, PickyRemoteCloudflareMode,
  PickyRemoteEntrance, PickyRemoteNotificationChannel,
} from "./swift-enums.generated.js";

/**
 * The nested values of `settings.json`, as the Mac app's Codable types write them. Each has two forms:
 *
 * - `…Schema`: the value a client reads and sends. Every field is there and valid; nothing falls back.
 * - `read…`: a stored value as the Swift decoder reads it. A field an older build did not write takes its default, and where Swift
 *   decodes with `try?` so does a field this build cannot read. Undefined: Swift's decoder would throw.
 *
 * `rule-sources.json` ties each to the Swift it follows (scripts/extract-app-settings.mjs).
 */

type Fields = Record<string, unknown>;

function fieldsOf(raw: unknown): Fields | undefined {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Fields) : undefined;
}

/** `decodeIfPresent(...) ?? fallback`: a missing or null field is the fallback, one of another type fails the whole value. */
function present<T>(schema: z.ZodType<T>, fallback: T): z.ZodType<T> {
  return z.unknown().optional().transform((raw, context) => {
    if (raw === undefined || raw === null) return fallback;
    const parsed = schema.safeParse(raw);
    if (parsed.success) return parsed.data;
    context.addIssue({ code: "custom", message: "unreadable" });
    return z.NEVER;
  });
}

/** `(try? decodeIfPresent(...)) ?? fallback`. */
function lenient<T>(schema: z.ZodType<T>, fallback: T): z.ZodType<T> {
  return z.unknown().optional().transform((raw) => {
    const parsed = schema.safeParse(raw);
    return parsed.success ? parsed.data : fallback;
  });
}

function reader<T>(schema: z.ZodType<T>): (raw: unknown) => T | undefined {
  return (raw) => {
    const parsed = schema.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
  };
}

const bool = z.boolean();

// MARK: Notifications

/** The two desktop banners. The other two fields Swift keeps here are core settings and stay out of this service. */
export const NotificationsSchema = z.object({ notifyOnFailed: bool, notifyOnWaitingForInput: bool });
export const DEFAULT_NOTIFICATIONS: z.infer<typeof NotificationsSchema> = { notifyOnFailed: true, notifyOnWaitingForInput: true };
export const readNotifications = reader(z.object({ notifyOnFailed: present(bool, true), notifyOnWaitingForInput: present(bool, true) }));

/** The core half as the file keeps it, with the global toggle of older files folded in (`notifyOnCompleted`). */
export function readNewPickleNotifications(raw: unknown): { notifyMainOnCompletionForNewPickles: boolean; notifyMacOSOnCompletionForNewPickles: boolean } {
  const fields = fieldsOf(raw) ?? {};
  const flag = (key: string): boolean | undefined => (typeof fields[key] === "boolean" ? fields[key] : undefined);
  return {
    notifyMainOnCompletionForNewPickles: flag("notifyMainOnCompletionForNewPickles") ?? false,
    notifyMacOSOnCompletionForNewPickles: flag("notifyMacOSOnCompletionForNewPickles") ?? flag("notifyOnCompleted") ?? false,
  };
}

// MARK: Cursor and bubbles

export const CursorSchema = z.object({ showPiCursor: bool, enableFollowSpringAnimation: bool, enableIdleAnimations: bool });
export const DEFAULT_CURSOR: z.infer<typeof CursorSchema> = { showPiCursor: true, enableFollowSpringAnimation: true, enableIdleAnimations: true };
export const readCursor = reader(z.object({ showPiCursor: present(bool, true), enableFollowSpringAnimation: present(bool, true), enableIdleAnimations: present(bool, true) }));

const BubbleTextSizeSchema = z.enum(PickyCursorBubbleTextSize);
export const OverlayBubblesSchema = z.object({ showUserSpeechRecognitionBubble: bool, showPickyResponseBubble: bool, responseTextSize: BubbleTextSizeSchema });
export const DEFAULT_OVERLAY_BUBBLES: z.infer<typeof OverlayBubblesSchema> = { showUserSpeechRecognitionBubble: true, showPickyResponseBubble: true, responseTextSize: "standard" };
export const readOverlayBubbles = reader(z.object({
  showUserSpeechRecognitionBubble: present(bool, true),
  showPickyResponseBubble: present(bool, true),
  responseTextSize: lenient(BubbleTextSizeSchema, "standard"),
}));

// MARK: Text sizes

function fontScale(minimum: number, maximum: number): z.ZodType<number> {
  return z.number().transform((value) => Math.min(Math.max(Math.round(value * 10) / 10, minimum), maximum));
}

/** Multipliers in steps of 0.1; a value outside the range is moved to its end, on read and on save. */
export const FontScalesSchema = z.object({ markdownReport: fontScale(0.7, 2.5), terminal: fontScale(0.7, 2.5), app: fontScale(0.9, 1.3) });
export const DEFAULT_FONT_SCALES: z.infer<typeof FontScalesSchema> = { markdownReport: 1, terminal: 1, app: 1 };

// MARK: Shortcuts

/** `NSEvent.ModifierFlags` raw values, the format's own numbers on every platform (Command is the Windows key, Option is Alt). */
export const SHORTCUT_MODIFIERS = { shift: 131_072, control: 262_144, option: 524_288, command: 1_048_576, function: 8_388_608 } as const;

/** `deviceIndependentFlagsMask`: the low half says which side a key is on and is not kept. */
const ModifiersSchema = z.number().int().nonnegative().transform((raw) => (raw & 0xffff_0000) >>> 0);

function isSingleModifier(modifiers: number): boolean {
  return Object.values(SHORTCUT_MODIFIERS).filter((flag) => (modifiers & flag) !== 0).length === 1;
}

/** Key codes are macOS virtual key codes (`kVK_*`). A spec Swift calls invalid is refused, and read as the default. */
export const ShortcutSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("modifierCombo"), modifiers: ModifiersSchema, keyCode: z.number().int().min(0).max(65_535).optional() }),
  z.object({ kind: z.literal("doubleTapModifier"), modifiers: ModifiersSchema }),
  z.object({ kind: z.literal("physicalModifierChord"), physicalKeys: z.array(z.enum(PickyPhysicalModifierKey)) }),
]).refine((spec) => {
  if (spec.kind === "modifierCombo") return spec.modifiers !== 0 || spec.keyCode !== undefined;
  if (spec.kind === "doubleTapModifier") return isSingleModifier(spec.modifiers);
  return PickyPhysicalModifierKey.every((key) => spec.physicalKeys.includes(key));
}, { message: "Not a usable shortcut" });
export type Shortcut = z.infer<typeof ShortcutSchema>;

export const DEFAULT_SHORTCUTS: { pushToTalk: Shortcut; quickInput: Shortcut; focusPickle: Shortcut } = {
  pushToTalk: { kind: "modifierCombo", modifiers: SHORTCUT_MODIFIERS.control + SHORTCUT_MODIFIERS.option },
  quickInput: { kind: "doubleTapModifier", modifiers: SHORTCUT_MODIFIERS.control },
  focusPickle: { kind: "physicalModifierChord", physicalKeys: ["leftCommand", "rightCommand"] },
};

/** A null key code is a missing one. */
export function readShortcut(raw: unknown): Shortcut | undefined {
  const fields = fieldsOf(raw);
  return reader(ShortcutSchema)(fields?.keyCode === null ? { ...fields, keyCode: undefined } : raw);
}

// MARK: Dock, cards, and panels, by display or panel

export const DEFAULT_DOCK_ANCHOR_PERCENT = 22;
export const DockPositionSchema = z.object({ side: z.enum(PickyHUDDockSide), anchorPercent: z.number(), xOffset: z.number(), yOffset: z.number() });
export const readDockPositions = reader(z.record(z.string(), DockPositionSchema.extend({ yOffset: present(z.number(), 0) })));

function cardSide(minimum: number): z.ZodType<number> {
  return z.number().transform((value) => Math.round(Math.min(Math.max(value, minimum), 10_000)));
}
/** Whole points inside the card's absolute limits; the screen's own limit is applied where the card is drawn. */
export const CardSizeSchema = z.object({ width: cardSide(360), height: cardSide(320) });

export const PanelFrameSchema = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });

// MARK: Remote access

const MessengerSchema = z.object({ enabled: bool, notifyPickles: bool, notifyWhileMacInUse: bool });
const DEFAULT_MESSENGER: z.infer<typeof MessengerSchema> = { enabled: false, notifyPickles: true, notifyWhileMacInUse: false };
const StoredMessengerSchema = z.object({ enabled: lenient(bool, false), notifyPickles: lenient(bool, true), notifyWhileMacInUse: lenient(bool, false) });

const DEFAULT_REMOTE_PORT = 17_640;
/** A port outside 1024...65535 is the default port, on read and on save. */
const RemotePortSchema = z.number().int().transform((port) => (port >= 1_024 && port <= 65_535 ? port : DEFAULT_REMOTE_PORT));

export const RemoteAccessSchema = z.object({
  enabled: bool,
  entrance: z.enum(PickyRemoteEntrance),
  cloudflareMode: z.enum(PickyRemoteCloudflareMode),
  cloudflareURL: z.string(),
  port: RemotePortSchema,
  keepAwake: bool,
  telegram: MessengerSchema,
  notificationChannel: z.enum(PickyRemoteNotificationChannel),
  trustedNetworkPairing: bool,
  webVaultAlwaysAllow: bool,
});
type RemoteAccess = z.infer<typeof RemoteAccessSchema>;

/** Swift gives up on the file for a wrong type in four of these. Here each falls back alone, as in the reader of the Host that runs the gateway. */
const StoredRemoteAccessSchema = z.object({
  enabled: lenient(bool, false),
  entrance: lenient(z.enum(PickyRemoteEntrance), "tailscale"),
  cloudflareMode: lenient(z.enum(PickyRemoteCloudflareMode).optional(), undefined),
  cloudflareURL: lenient(z.string(), ""),
  port: lenient(RemotePortSchema, DEFAULT_REMOTE_PORT),
  keepAwake: lenient(bool, false),
  telegram: lenient(StoredMessengerSchema, DEFAULT_MESSENGER),
  notificationChannel: lenient(z.enum(PickyRemoteNotificationChannel), "both"),
  trustedNetworkPairing: lenient(bool, false),
  webVaultAlwaysAllow: lenient(bool, false),
});

/** A file from before the mode existed: a saved tunnel address means the user runs their own tunnel. */
export function readRemoteAccess(raw: unknown): RemoteAccess | undefined {
  const stored = reader(StoredRemoteAccessSchema)(raw);
  return stored && { ...stored, cloudflareMode: stored.cloudflareMode ?? (stored.cloudflareURL.trim() === "" ? "quick" : "custom") };
}

export function defaultRemoteAccess(): RemoteAccess {
  return readRemoteAccess({})!;
}

// MARK: Inbox, virtual meeting, background Host, onboarding

export const InboxSchema = z.object({ arrivalNotices: bool });
export const DEFAULT_INBOX: z.infer<typeof InboxSchema> = { arrivalNotices: true };
export const readInbox = reader(z.object({ arrivalNotices: lenient(bool, true) }));

const TalkModeSchema = z.enum(PickyMeetingTalkMode);
export const VirtualMeetingSchema = z.object({ personaID: z.string().optional(), mode: TalkModeSchema });
export const DEFAULT_VIRTUAL_MEETING: z.infer<typeof VirtualMeetingSchema> = { mode: "pushToTalk" };
export function readVirtualMeeting(raw: unknown): z.infer<typeof VirtualMeetingSchema> | undefined {
  const fields = fieldsOf(raw);
  if (!fields) return undefined;
  const mode = TalkModeSchema.safeParse(fields.mode);
  return { ...(typeof fields.personaID === "string" ? { personaID: fields.personaID } : {}), mode: mode.success ? mode.data : "pushToTalk" };
}

/**
 * The user's own choice only: `{}` until they flip the switch, and then the build decides (on). `userChose` marks a value they set, so a
 * `false` without it is no choice.
 */
export const BackgroundHostSchema = z.union([
  z.object({ enabled: bool, userChose: z.literal(true) }),
  z.object({ enabled: z.undefined().optional(), userChose: z.undefined().optional() }),
]);
export function readBackgroundHost(raw: unknown): z.infer<typeof BackgroundHostSchema> | undefined {
  const fields = fieldsOf(raw);
  if (!fields) return undefined;
  if (typeof fields.enabled !== "boolean" || (!fields.enabled && fields.userChose !== true)) return {};
  return { enabled: fields.enabled, userChose: true };
}

const OnboardingCompletionSchema = z.enum(["legacy", "skipped", "firstReply"]);
export const OnboardingProgressSchema = z.object({
  practiceStarted: bool,
  /** Seconds since 2001-01-01 UTC, as Swift encodes a `Date`. */
  firstReplyDate: z.number().optional(),
  /** Absent while setup is open. `legacy`: the file is older than setup. */
  completion: OnboardingCompletionSchema.optional(),
});
export type OnboardingProgress = z.infer<typeof OnboardingProgressSchema>;
export function readOnboardingProgress(raw: unknown): OnboardingProgress | undefined {
  const fields = fieldsOf(raw);
  if (!fields) return undefined;
  const completion = OnboardingCompletionSchema.safeParse(fields.completion);
  const isCompleted = fields.completion !== undefined && fields.completion !== null;
  return {
    practiceStarted: fields.practiceStarted === true,
    ...(typeof fields.firstReplyDate === "number" ? { firstReplyDate: fields.firstReplyDate } : {}),
    // A way to end setup this build does not know still ended it.
    ...(isCompleted ? { completion: completion.success ? completion.data : ("legacy" as const) } : {}),
  };
}

// MARK: Theme

const ThemeColorSchema = z.union([z.string(), z.object({ light: z.string().optional(), dark: z.string().optional() })]);
const ThemeImageSchema = z.object({ file: z.string().optional(), symbol: z.string().optional(), rendering: z.enum(["template", "original"]) });
export const ThemeDocumentSchema = z.object({
  schemaVersion: z.number().int(),
  name: z.string().optional(),
  colors: z.record(z.string(), ThemeColorSchema),
  images: z.record(z.string(), ThemeImageSchema),
});
export type ThemeDocument = z.infer<typeof ThemeDocumentSchema>;

/** A theme saved earlier, maybe by another version: what cannot be read is left out, the rest stays. Color names are not checked. */
export function readTheme(raw: unknown): ThemeDocument | undefined {
  const fields = fieldsOf(raw);
  if (!fields) return undefined;
  const colors: ThemeDocument["colors"] = {};
  for (const [key, value] of Object.entries(fieldsOf(fields.colors) ?? {})) {
    const entry = fieldsOf(value);
    const color = ThemeColorSchema.safeParse(entry ? withoutNulls(entry) : value);
    if (color.success) colors[key] = color.data;
  }
  const images: ThemeDocument["images"] = {};
  for (const [key, value] of Object.entries(fieldsOf(fields.images) ?? {})) {
    const image = (PickyImageSlot as readonly string[]).includes(key) ? readThemeImage(value) : undefined;
    if (image) images[key] = image;
  }
  return {
    schemaVersion: Number.isInteger(fields.schemaVersion) ? (fields.schemaVersion as number) : 1,
    ...(typeof fields.name === "string" ? { name: fields.name } : {}),
    colors,
    images,
  };
}

/** `PickyThemeImageSource.parse`: a file path, or exactly one of `file` and `symbol`, and no field it does not know. */
function readThemeImage(raw: unknown): z.infer<typeof ThemeImageSchema> | undefined {
  if (typeof raw === "string") return raw === "" ? undefined : { file: raw, rendering: "template" };
  const fields = fieldsOf(raw);
  if (!fields || ("file" in fields) === ("symbol" in fields)) return undefined;
  const parsed = ThemeImageSchema.extend({ file: z.string().min(1).optional(), symbol: z.string().min(1).optional() }).strict().safeParse({ rendering: "template", ...fields });
  return parsed.success ? parsed.data : undefined;
}

function withoutNulls(fields: Fields): Fields {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null));
}
