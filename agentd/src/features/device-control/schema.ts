import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema, PickyCliCallerContextSchema } from "../../protocol-base.js";
import { isAbsoluteFilePath } from "../../platform/absolute-path.js";

/**
 * Device control: a request to operate another Mac app through the Picky app's
 * executor (docs/device-control-design.md sections 8.2 to 8.4). The IR below is
 * what every surface produces and the only thing the executor accepts. The
 * daemon never touches the screen: it relays the IR to the one app socket that
 * holds the `deviceControl` capability and relays the run result back.
 *
 * `protocol.ts` spreads these into the wire unions, so the message names and
 * fields are unchanged by living here.
 */

export const DEVICE_CONTROL_MAX_STEPS = 32;
export const DEVICE_CONTROL_DEFAULT_DURATION_MS = 60_000;
export const DEVICE_CONTROL_MAX_DURATION_MS = 300_000;
/** A `confirm` step may wait for the user (the only time a run asks), so a run waits this much longer than its own work budget. */
export const DEVICE_CONTROL_APPROVAL_WAIT_MS = 120_000;

/** Neutral ARIA-style role names; the executor maps them to AX and CDP roles. */
export const DeviceControlRoleSchema = z.enum([
  "button", "textbox", "checkbox", "combobox", "link", "menuitem", "heading", "dialog", "sheet", "window",
  "statictext", "radio", "tab", "cell", "row", "image", "other",
]);

/** `w<windowId>:s<snapshotId>:<row>`; Cua prints snapshot ids as 8 hex digits ("s00000001"). */
export const DEVICE_CONTROL_REF_PATTERN = /^w\d+:s[0-9a-f]{8}:\d+$/;

const nonEmpty = z.string().min(1);
const TimeoutMs = z.number().int().positive().max(DEVICE_CONTROL_MAX_DURATION_MS);

export const DeviceControlTargetSchema = z.union([
  z.object({ ref: z.string().regex(DEVICE_CONTROL_REF_PATTERN) }).strict(),
  z.object({
    app: nonEmpty,
    window: nonEmpty.optional(),
    role: DeviceControlRoleSchema.optional(),
    name: nonEmpty.optional(),
    nameContains: nonEmpty.optional(),
    id: nonEmpty.optional(),
    index: z.number().int().positive().optional(),
  }).strict(),
]);

/** `show_alternate_ui` shows the controls a row reveals only under the pointer, without moving one. */
const ClickActionSchema = z.enum(["press", "open", "confirm", "show_menu", "show_alternate_ui"]);
const ScrollDirectionSchema = z.enum(["up", "down", "left", "right"]);
/** What a caller that asks for the removed `hover` gesture is told to do instead. */
export const DEVICE_CONTROL_NO_HOVER_MESSAGE =
  'There is no hover: Picky cannot move a pointer in another app. Show a row\'s hover-only controls with a click step and action "show_alternate_ui".';
/**
 * What a `pointer` step does at its point. There is no hover: Picky cannot move a pointer in another app; a row's
 * hover-only controls show with `click` `action: "show_alternate_ui"`, and a `hover` request is told so.
 */
export const DeviceControlPointerGestureSchema = z.enum(["click", "double_click", "right_click"], {
  error: (issue) => (issue.input === "hover" ? DEVICE_CONTROL_NO_HOVER_MESSAGE : undefined),
});
/** A `pointer` coordinate: points from the top-left of the window, or of the target element when there is one. */
const PointerCoordinate = z.number().finite().min(0).max(100_000);
/** At most this many files in one upload step. */
export const DEVICE_CONTROL_MAX_UPLOAD_FILES = 10;
/** A page title an `indicate` step carries; the sender cuts a longer one and says so (`titleCut`). */
export const DEVICE_CONTROL_MAX_TITLE_LENGTH = 1_000;
const AbsolutePath = nonEmpty.refine((path) => isAbsoluteFilePath(path), "files must be absolute paths");

export const DeviceControlStepSchema = z.discriminatedUnion("op", [
  // `frames`: each row also shows where it is in the window (`@x,y wxh`, points from the window's top-left), for `pointer`.
  z.object({ op: z.literal("snapshot"), app: nonEmpty, window: nonEmpty.optional(), query: nonEmpty.optional(), max: z.number().int().positive().optional(), frames: z.boolean().optional() }).strict(),
  z.object({ op: z.literal("read"), target: DeviceControlTargetSchema }).strict(),
  z.object({ op: z.literal("wait_for"), target: DeviceControlTargetSchema, gone: z.boolean().optional(), value: z.string().optional(), timeoutMs: TimeoutMs.optional() }).strict(),
  z.object({ op: z.literal("expect"), target: DeviceControlTargetSchema, value: z.string().optional(), checked: z.boolean().optional() }).strict(),
  z.object({ op: z.literal("click"), target: DeviceControlTargetSchema, action: ClickActionSchema.optional(), timeoutMs: TimeoutMs.optional(), optional: z.boolean().optional() }).strict(),
  z.object({ op: z.literal("set"), target: DeviceControlTargetSchema, value: z.string().optional(), checked: z.boolean().optional(), timeoutMs: TimeoutMs.optional(), optional: z.boolean().optional() }).strict()
    .refine((step) => step.value !== undefined || step.checked !== undefined, "set needs a value or checked"),
  z.object({ op: z.literal("type"), target: DeviceControlTargetSchema, text: z.string(), replace: z.boolean().optional(), timeoutMs: TimeoutMs.optional(), optional: z.boolean().optional() }).strict(),
  z.object({ op: z.literal("key"), app: nonEmpty, window: nonEmpty.optional(), combo: nonEmpty }).strict(),
  z.object({ op: z.literal("menu"), app: nonEmpty, path: z.array(nonEmpty).min(1) }).strict(),
  // Launches an app. Web pages are picky chrome's (design 8.10).
  z.object({ op: z.literal("open"), app: nonEmpty }).strict(),
  z.object({ op: z.literal("confirm"), label: nonEmpty }).strict(),
  // The settings check for an action another Picky surface takes (picky chrome): the app applies the turned-off
  // setting and the block lists, and with files the upload path policy, then answers. It never asks the user
  // (design 8.10).
  z.object({ op: z.literal("authorize"), app: nonEmpty, files: z.array(AbsolutePath).min(1).max(DEVICE_CONTROL_MAX_UPLOAD_FILES).optional() }).strict(),
  // After picky chrome acted on a tab: the app marks the window showing that tab as being operated, found by the
  // tab's title (design 8.11). `titleCut`: the title is only its beginning (the Chrome engine cuts long ones), so the
  // app looks for a window whose title starts with it. Same checks as authorize; it touches no app and only draws.
  z.object({ op: z.literal("indicate"), app: nonEmpty, title: z.string().min(1).max(DEVICE_CONTROL_MAX_TITLE_LENGTH), titleCut: z.boolean().optional() }).strict(),
  // picky chrome is about to reach Chrome (`active: true`) or is done (`false`). While at least one command is
  // active, the app may press Allow in Chrome's own "Allow remote debugging?" dialog, after the countdown the user
  // set (design 8.10, auto-allow). Same checks as authorize; it touches no app until such a dialog shows.
  z.object({ op: z.literal("consent_watch"), app: nonEmpty, active: z.boolean() }).strict(),
  // A target scrolls the area it is in; without one, the window scrolls by pages. amount is wheel steps.
  z.object({ op: z.literal("scroll"), target: DeviceControlTargetSchema.optional(), app: nonEmpty.optional(), window: nonEmpty.optional(), direction: ScrollDirectionSchema, amount: z.number().int().min(1).max(20).optional() }).strict()
    .refine((step) => step.target !== undefined || step.app !== undefined, "scroll needs a target or an app"),
  // The fallback for what accessibility cannot reach (a popup missing from the tree, a control that ignores a click):
  // a mouse event at a position. With a target, the element's center, or x and y from its top-left; with an app, x and y
  // from the window's top-left. Sent in the background like every other input.
  z.object({ op: z.literal("pointer"), target: DeviceControlTargetSchema.optional(), app: nonEmpty.optional(), window: nonEmpty.optional(), x: PointerCoordinate.optional(), y: PointerCoordinate.optional(), gesture: DeviceControlPointerGestureSchema.optional() }).strict()
    .refine((step) => (step.target === undefined) !== (step.app === undefined), "pointer needs a target or an app, not both")
    .refine((step) => step.window === undefined || step.app !== undefined, "pointer takes window only with app")
    .refine((step) => (step.x === undefined) === (step.y === undefined), "pointer needs both x and y, or neither")
    .refine((step) => step.target !== undefined || step.x !== undefined, "pointer with an app needs x and y"),
  // Saves a picture of the window to a file the step names (`imagePath`); one image pixel is one window point.
  z.object({ op: z.literal("screenshot"), app: nonEmpty, window: nonEmpty.optional() }).strict(),
  // Chooses files (one folder) in the app's open Open panel and presses Open (design 8.13). The panel of a sandboxed app
  // takes no keys or clicks sent to the app, so the app walks it through accessibility. `timeoutMs` is how long to wait
  // for the panel to appear. Hidden paths, key stores, browser profiles, and Picky's data are refused, as for uploads.
  z.object({ op: z.literal("choose_file"), app: nonEmpty, window: nonEmpty.optional(), files: z.array(AbsolutePath).min(1).max(DEVICE_CONTROL_MAX_UPLOAD_FILES), timeoutMs: TimeoutMs.optional() }).strict(),
]);

const StepsSchema = z.array(DeviceControlStepSchema).min(1).max(DEVICE_CONTROL_MAX_STEPS);
const MaxDurationMs = z.number().int().positive().max(DEVICE_CONTROL_MAX_DURATION_MS);

/** What a client may send: steps and, optionally, a time budget. The daemon adds `version` and `caller`. */
export const DeviceControlRunInputSchema = z.object({
  steps: StepsSchema,
  limits: z.object({ maxDurationMs: MaxDurationMs.default(DEVICE_CONTROL_DEFAULT_DURATION_MS) }).optional(),
});
export type DeviceControlRunInput = z.infer<typeof DeviceControlRunInputSchema>;

export const DeviceControlCallerSchema = z.object({
  surface: z.enum(["cli", "tool"]),
  /**
   * `remote`: the main agent's current turn came from the phone. Only the main agent can tell today (a phone follow-up
   * to a Pickle looks like a desktop one). The app poses a `confirm` question through the main agent's pending
   * question, which the phone renders.
   */
  origin: z.enum(["desktop", "remote", "external"]),
  sessionId: nonEmpty.optional(),
  /**
   * A Pickle session's title, as the daemon knows it. Never free text from a client: external callers carry none.
   * The app no longer words an approval card with it (Picky does not ask before acting, design 8.10); it stays on
   * the wire for the run's log and a future caller line.
   */
  label: nonEmpty.optional(),
  /**
   * The caller session's current task (agent run) number, stamped by the daemon from its runtime binding.
   * Never taken from a client; external callers carry none. The app once keyed "allow for this task" on it; nothing
   * reads it now (design 8.10).
   */
  turn: z.number().int().positive().optional(),
  /**
   * External callers only: the Picky session the calling process runs under without being its shell, as the CLI
   * read it from its environment (a subagent a Pickle started). Unvalidated; the app names the window after that
   * session only when it knows the id, and otherwise keeps the neutral external name.
   */
  parentSessionId: z.string().min(1).max(256).optional(),
});
export type DeviceControlCaller = z.infer<typeof DeviceControlCallerSchema>;

/** The IR the executor receives (design 8.3). The broker fills `caller`; a client's copy is discarded. */
export const DeviceControlRequestSchema = z.object({
  version: z.literal(1),
  caller: DeviceControlCallerSchema,
  steps: StepsSchema,
  limits: z.object({ maxDurationMs: MaxDurationMs }),
});
export type DeviceControlRequest = z.infer<typeof DeviceControlRequestSchema>;

export const DEVICE_CONTROL_EFFECTS = ["confirmed", "changed", "unverifiable", "suspected_noop", "partial", "refused", "observed"] as const;
export const DEVICE_CONTROL_NEXT = [
  "none", "observe_before_retry", "correct_request", "needs_takeover", "needs_approval", "needs_permission",
  "app_unavailable", "engine_unavailable", "window_busy", "user_took_over", "cancelled", "blocked_target",
  // Device control is switched off in settings (the app answers).
  "turned_off",
] as const;

export const DeviceControlStepResultSchema = z.object({
  index: z.number().int().nonnegative(),
  op: z.string().min(1),
  dispatched: z.boolean(),
  effect: z.enum(DEVICE_CONTROL_EFFECTS),
  evidence: z.enum(["verified_change", "diff_change", "delivery_accepted", "request_refused"]).optional(),
  retrySafe: z.boolean(),
  next: z.enum(DEVICE_CONTROL_NEXT).optional(),
  elapsedMs: z.number().nonnegative(),
  /** One human-readable line. */
  detail: z.string().optional(),
  /** Compact tree text with refs: for snapshot, read, and the moment a step failed. */
  snapshot: z.string().optional(),
  /** The value a `read` step returned. */
  value: z.string().optional(),
  /** The image file a `screenshot` step saved. */
  imagePath: z.string().optional(),
});
export type DeviceControlStepResult = z.infer<typeof DeviceControlStepResultSchema>;

export const DeviceControlRunResultSchema = z.object({
  status: z.enum(["completed", "stopped", "refused"]),
  steps: z.array(DeviceControlStepResultSchema),
  snapshotRefs: z.array(z.string()).optional(),
});
export type DeviceControlRunResult = z.infer<typeof DeviceControlRunResultSchema>;

export const deviceControlCommandSchemas = [
  // `callerContext` is the runtime-issued `PICKY_CLI_CONTEXT` binding, present only for a CLI run inside a Picky session.
  // Any other `caller` a client puts in `request` is not part of the schema and is discarded.
  CommandBaseSchema.extend({
    type: z.literal("runDeviceControl"),
    request: DeviceControlRunInputSchema,
    callerContext: PickyCliCallerContextSchema.optional(),
    /** See `DeviceControlCaller.parentSessionId`. Ignored when `callerContext` is present. Does not route the command. */
    parentSessionId: z.string().min(1).max(256).optional(),
  }),
  CommandBaseSchema.extend({ type: z.literal("getDeviceControlStatus") }),
  CommandBaseSchema.extend({
    type: z.literal("completeDeviceControl"),
    requestId: z.string().min(1),
    // Validated by the broker rather than the wire parser, so a malformed result ends the run as refused instead of leaving it pending.
    result: z.unknown().refine((value) => value !== undefined, "result is required"),
  }),
] as const;

export const deviceControlEventSchemas = [
  EventBaseSchema.extend({
    type: z.literal("deviceControlRequested"),
    requestId: z.string().min(1),
    request: DeviceControlRequestSchema,
  }),
  // The daemon gave up on a run (its own deadline, or the client that started it went away): the app stops it.
  EventBaseSchema.extend({
    type: z.literal("deviceControlCancelled"),
    requestId: z.string().min(1),
  }),
  // The caller session's turn ended, so no next step is coming: the app stops showing the window as waiting for one.
  EventBaseSchema.extend({
    type: z.literal("deviceControlTurnEnded"),
    sessionId: z.string().min(1),
  }),
  EventBaseSchema.extend({
    type: z.literal("deviceControlResult"),
    commandId: z.string().min(1),
    result: DeviceControlRunResultSchema,
  }),
  EventBaseSchema.extend({
    type: z.literal("deviceControlStatus"),
    commandId: z.string().min(1),
    appConnected: z.boolean(),
  }),
] as const;
