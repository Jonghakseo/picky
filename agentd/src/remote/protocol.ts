/**
 * Wire contract between the remote PWA (browser) and the Picky gateway.
 *
 * Browser code imports only types from this file (`import type`) and runtime
 * constants from `./constants.ts`: the schemas below pull in zod and the daemon
 * protocol. The gateway parses every client message with them before acting.
 * Server messages are typed only; the gateway builds them.
 *
 * Architecture and rules: docs/remote-pwa-implementation.md.
 */
import { z } from "zod";
import {
  ThinkingLevelSchema,
  type PickyAgentSession,
  type PickyExtensionUiRequest,
  type PickyMainActivity,
  type PickyScreenContextAttachment,
  type PickySessionProjectionMutation,
  type SessionStatus,
  type ThinkingLevel,
} from "../protocol.js";
import type { PickyMessagePresentation } from "../protocol-message-presentation.js";
import type { PickyInboxItemReference } from "../protocol-inbox-item.js";
import type { PickyMeetingReference } from "../protocol-meeting-reference.js";
import { PickyReplyReferenceSchema, type PickyReplyReference } from "../protocol-reply-reference.js";
import type { MainDelegationDecision, MainTaskStatus } from "../features/main-tasks/schema.js";

import { REMOTE_INBOX_LIMITS, REMOTE_LIMITS } from "./constants.js";
import { KEPT_FIELDS, MAX_KNOWN_BLOCKS, MESSAGE_BLOCK, type KeptField, type RoomKept } from "./room-digest.js";

export { MAIN_ROOM_ID, REMOTE_INBOX_LIMITS, REMOTE_LIMITS, REMOTE_PROTOCOL_VERSION } from "./constants.js";

/* ------------------------------------------------------------------ */
/* Shared value types                                                  */
/* ------------------------------------------------------------------ */

export type RemoteRoomKind = "main" | "pickle";

/** Pickle rooms use the projection status. The main room adds `idle` between turns. */
export type RemoteRoomStatus = SessionStatus | "idle";

export interface RemoteRoom {
  id: string;
  kind: RemoteRoomKind;
  title: string;
  status: RemoteRoomStatus;
  /** One line for the room list (last summary, last reply, or pending question prompt). */
  preview?: string;
  /** The newest reply of the Picky room is a failure: the phone words the preview. */
  failure?: PickyMessagePresentation;
  /** ISO timestamp of the last activity; drives "recent activity" ordering. */
  updatedAt?: string;
  unread: boolean;
  pinned: boolean;
  archived: boolean;
  /** Dock groups that contain this room (the HUD allows at most one today). */
  groupIds: string[];
  cwd?: string;
  /** True while an extension UI question waits for the user. */
  pendingQuestion: boolean;
  /** Active background (async) root tasks; drives the stop choice. */
  backgroundTasks: number;
  /** Earliest timed message waiting to be sent (ISO). Absent when none. */
  nextScheduledMessageAt?: string;
  /** The Pickle's plan progress for the row's ring. Absent while it has no plan. */
  todo?: RemoteTodoProgress;
  /** Upcoming runs of session-scoped Cron jobs, earliest first. Absent when none. */
  cronRuns?: RemoteCronRun[];
}

/** Finished and total items of a Pickle's plan (`PickyTodoProgressPresentation`: complete when every item is). */
export interface RemoteTodoProgress {
  done: number;
  total: number;
}

/** One upcoming run of a Cron job that delivers into this Pickle. */
export interface RemoteCronRun {
  id: string;
  name: string;
  /** ISO timestamp. */
  nextRunAt: string;
  /** Cron expression; absent for a one-time run. */
  schedule?: string;
  once?: boolean;
}

export interface RemoteDockGroup {
  id: string;
  name: string;
  /** Dock group color token name from the Mac (`PickyDockGroupColor` raw value). */
  color: string;
}

export interface RemoteFolders {
  pinned: string[];
  recent: string[];
  /** Most often started in lately first, never pinned. Absent when the Mac app predates it. */
  frequent?: string[];
  /**
   * The listed folders that are the top of a git checkout, where the sheet offers "Start in a New Worktree" as the Mac's picker
   * does (`PickyRecentPickleFolderPolicy.repositoryCwds`). Absent from a gateway that predates it, and when there is none.
   */
  repositories?: string[];
  /**
   * True when the lists are the Host's own (the app handed them over), so `pickle.folder.pin` can change them. Absent while the
   * gateway shows the app's copy, which the Host refuses to change, and from a gateway that predates it.
   */
  pinnable?: boolean;
}

/** `appClosed`: Picky.app is not running, so nothing on the Mac can transcribe (the Host runs without it, docs/host-background-mode.md U6). */
export type RemoteDictationUnavailableReason = "macPermission" | "macService" | "macUnavailable" | "appClosed";

export type RemoteDictationAvailability =
  | { available: true }
  | { available: false; reason: RemoteDictationUnavailableReason };

export interface RemoteMacState {
  /**
   * True while the gateway reaches the Mac's Pickles: Picky.app (the hub) is connected, or the Host that started this
   * gateway is linked (background lifetime, docs/host-background-mode.md U6).
   */
  connected: boolean;
  /**
   * Whether Picky.app itself is connected. Talking with the main agent and dictation need it; Pickles do not. A gateway
   * from before U6 leaves it out, and then `connected` says both.
   */
  app?: boolean;
  name?: string;
  appVersion?: string;
  dictation: RemoteDictationAvailability;
  /**
   * The user let the phone and web answer a Vault approval with "Always allow" (a switch on the Mac, docs/remote-pwa-plan.md
   * decision 15): the card offers it, and the gateway takes it. Absent while the switch is off, and from an older gateway,
   * which refuses that answer.
   */
  vaultAlwaysAllow?: true;
}

export interface RemoteMainMessage {
  /** Stable within one gateway process: `${createdAt}#${index}`. */
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: string;
  /** Set on a reply Picky authored instead of the agent: the phone words it, and `text` holds no raw error. */
  presentation?: PickyMessagePresentation;
  /**
   * An image the main agent read (`text` is empty). The daemon's transcript is
   * text only, so the gateway records these from finished `read` activity;
   * they last as long as the gateway process.
   */
  image?: { path: string; mimeType?: string; toolName: string };
  /** Screenshots and details sent with a user message, as on the daemon's transcript entry. */
  screenContext?: PickyScreenContextAttachment;
  /** The inbox item the user message was written about. */
  inboxItem?: PickyInboxItemReference;
  /** The meeting the user message asked about. */
  meeting?: PickyMeetingReference;
  /** The earlier message the user message replied to (excerpt only). */
  replyTo?: PickyReplyReference;
}

/**
 * One Task of the main agent, trimmed for the phone.
 *
 * The daemon's `MainTask` carries the full instruction list and report; the
 * phone shows what it can act on: the state, the controls that are allowed,
 * and a short result. Sizes are bounded by `REMOTE_LIMITS` like every other
 * remote payload.
 */
export interface RemoteMainTask {
  id: string;
  title: string;
  status: MainTaskStatus;
  cwd?: string;
  /** The Task may only read; shown so a stopped Task's leftovers are easier to judge. */
  readonly: boolean;
  createdAt: string;
  updatedAt: string;
  /** The daemon decides, not the phone: these drive the Stop and Resume buttons. */
  canStop: boolean;
  canResume: boolean;
  /** How demanding the work was judged, which picks its model. Absent until chosen. */
  tier?: "fast" | "balanced" | "powerful";
  /** Start of the current revision. The phone ticks an elapsed clock from it while the Task works. */
  revisionStartedAt?: string;
  /** First instruction line, for the expanded row. */
  instructions?: string;
  /** The model and thinking level the revision runs with, once chosen. */
  selection?: { provider: string; model: string; thinking: ThinkingLevel };
  report?: {
    status: "success" | "failed" | "blocked";
    summary: string;
    artifacts: string[];
    verification: string[];
    blockers: string[];
    /** The Task stopped because continuing needs a change to production code. */
    escalation?: "production_code";
  };
  /** Why the Task ended without a report of its own. The raw error stays on the Mac. */
  failure?: PickyMessagePresentation;
  /** Set on `cancelled`: whether the worker process was confirmed to have exited. */
  cleanup?: "confirmed" | "uncertain";
  /** A Pickle took this Task over; its own result stays as it was. */
  handoffSessionId?: string;
  /** The handoff has started, though its Pickle may not exist yet (`handoffSessionId` is set once it does). */
  handoffStarted?: true;
}

/** A "hand this to a Pickle?" decision. `pending` means nothing runs until the user answers. */
export interface RemoteMainDelegation {
  id: string;
  state: MainDelegationDecision["state"];
  title: string;
  /** The question the main agent asked, in the user's language. */
  question?: string;
  instructions: string;
  cwd?: string;
  createdAt: string;
  updatedAt: string;
  /** The Task that runs this scope after the user chose Task. */
  taskId?: string;
  pickle?: { state: "creating" | "created" | "failed"; sessionId?: string; error?: string };
  canRunAsTask?: boolean;
}

export interface RemoteMainState {
  messages: RemoteMainMessage[];
  activity?: PickyMainActivity;
  pendingQuestion?: PickyExtensionUiRequest;
  /** A main turn is in progress (between submit and mainTurnSettled). */
  busy: boolean;
  /** Background Tasks of the main conversation, newest-relevant first (bounded). */
  tasks: RemoteMainTask[];
  /** Pickle delegation decisions, pending ones kept first (bounded). */
  decisions: RemoteMainDelegation[];
}

/**
 * An alarm ringing on the Mac (the Host's `alarmsUpdated`, `state: "ringing"` only), for the row on top of the room list. Only
 * what the Mac's alarm card shows: the message, its label, and when it started ringing.
 */
export interface RemoteAlarm {
  id: string;
  message: string;
  label?: string;
  firedAt: string;
}

/**
 * What this gateway can do beyond the first remote protocol, in `welcome.features`. A page shows the controls for a feature only
 * when its gateway names it, so a newer page on an older gateway (a version handover) offers nothing that would time out.
 */
export type RemoteGatewayFeature = "main.new" | "alarms" | "push.mute" | "diagnostics" | "toolHistory" | "inbox.add" | "remoteLock";

/**
 * One call of a `session.toolHistory` answer: what the Mac's tool history list reads of a `PickyToolActivity`, with its
 * previews cut to `REMOTE_LIMITS.toolHistoryPreviewChars`. A preview is the daemon's own short copy, never the call's full
 * input or output (`session.toolDetail` reads those).
 */
export interface RemoteToolHistoryEntry {
  toolCallId: string;
  name: string;
  status: "running" | "succeeded" | "failed";
  argsPreview?: string;
  /** The result preview, or for a finished call without one the activity's own preview (the Mac's fallback). */
  resultPreview?: string;
  /** A preview the gateway cut further, or one the daemon already marked as cut. */
  previewTruncated?: true;
  subagentAgents?: string[];
  subagentAction?: string;
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
}

/** The answer to `session.toolHistory`: the calls of the asked range in the order they ran, the newest kept when cut. */
export interface RemoteToolHistory {
  entries: RemoteToolHistoryEntry[];
  /** Older calls of the range that did not fit (`REMOTE_LIMITS.toolHistoryEntries`, `toolHistoryBytes`). */
  omitted?: number;
  /** The Pickle's working folder, so the phone resolves a relative path the way the Mac's tool history does. */
  cwd?: string;
  /**
   * The gateway does not hold all of this Pickle's calls: its snapshot left them out (a session too large for one frame,
   * `app-session-snapshot-policy.ts`), and only calls that arrived one at a time since are held. `entries` has those; the
   * phone says the earlier history (or, with none, the history) is on the Mac rather than that there is none.
   */
  toolsIncomplete?: true;
}

/**
 * The answer to `session.toolDetail`: the daemon's `toolHistoryDetailResult` for one part of one call, as text only.
 * `truncated` when the daemon has more pages or the gateway cut the text (`REMOTE_LIMITS.toolDetailChars`); the rest is
 * read on the Mac. `pending` while a running call's part is not in the session file yet.
 */
export interface RemoteToolDetail {
  status: "ready" | "pending" | "unavailable" | "sourceChanged" | "unsupported";
  text?: string;
  truncated?: true;
  attachmentsOmitted?: true;
  /** The daemon's code (`notPersisted`, `userBash`, ...), or the gateway's `noSessionFile`. */
  reason?: string;
}

/** One kind of message the gateway sent: how many, and their size as JSON text before WebSocket compression. */
export interface RemoteSentTally {
  count: number;
  bytes: number;
  lastBytes: number;
  maxBytes: number;
}

/**
 * The gateway's own counters, answered to the `gateway.diagnostics` query for the phone's "Connection diagnostics"
 * (docs/remote-pwa-implementation.md 4). Counts, sizes and timings only: no room title, path, device name or message
 * text. Kept in memory for the gateway's life and never sent anywhere else.
 */
export interface RemoteGatewayDiagnostics {
  uptimeSeconds: number;
  memory: { rssBytes: number; heapUsedBytes: number };
  /** Session projections the gateway holds. */
  projections: number;
  rooms: number;
  /** Projection transactions from the Host. `logOnly`: the ones that changed only log lines. */
  transactions: { total: number; logOnly: number; perSecondLast10s: number; perSecondLast60s: number; peakPerSecond: number };
  roomRebuilds: { count: number; totalMs: number; lastMs: number; maxMs: number };
  /** `session.snapshot` messages to every phone since the gateway started. */
  snapshots: { count: number; lastBytes: number; maxBytes: number };
  /** File reference lists built for `/api/files/*` (one per room state, `file-reference-cache.ts`). */
  fileReferenceIndexes: number;
  /** Open phone connections; `self` is the one that asked. */
  connections: Array<{ self: boolean; connectedSeconds: number; maxBufferedBytes: number; sent: Record<string, RemoteSentTally> }>;
  /** Every phone connection since the gateway started, closed ones included. */
  sent: Record<string, RemoteSentTally>;
}

export type RemoteErrorCode =
  | "invalid"
  | "unauthorized"
  | "notFound"
  | "macOffline"
  | "rejected"
  | "timeout"
  | "rateLimited"
  | "unsupported"
  | "tooLarge"
  | "internal"
  /** The phone and web channel is locked (423 on every `/api` route): the Mac turns it back on. */
  | "remoteLocked";

export interface RemoteError {
  code: RemoteErrorCode;
  message: string;
  /**
   * The daemon's own code for a refusal it coded (`runtimeRestarting`, `runtimeUnavailable`, `delayedActionUnavailable`),
   * so the phone can say why in its own words like the Mac's composer does. `POST /api/pair` also sets it
   * to the pairing check's reason (`wrong`, `expired`, `noCode`, `exhausted`, and `codeTaken` for the spent code of the request
   * waiting on the Mac), and the gateway sets `vaultScopeMacOnly`
   * when it refuses an answer that would "always allow" a Vault item (`remote/vault-approval.ts`). Absent for every other
   * failure.
   */
  reason?: string;
  /** On `rateLimited` from the per-IP lockout: seconds until the block lifts (also sent as `Retry-After`). */
  retryAfterSeconds?: number;
}

/* ------------------------------------------------------------------ */
/* Server -> client (WebSocket /api/ws)                                */
/* ------------------------------------------------------------------ */

/** Pi is waiting to re-send a failed model request, or waiting for the Mac's network. `PickyAutoRetryStatus`. */
export interface RemoteAutoRetry {
  attempt: number;
  maxAttempts: number;
  errorCode?: string;
  errorMessage: string;
  /**
   * Milliseconds from when the gateway sent this message until Pi sends the request again, measured on the Mac. The
   * phone counts down from when the message arrives, so its own clock may disagree with the Mac's. Missing once that
   * moment has passed, and from a daemon that does not say when it retries.
   */
  retryInMs?: number;
  /** The request waits for the Mac to get back online; `attempt` and `maxAttempts` are 0. */
  waitingForNetwork?: true;
}

export interface RemoteSessionSnapshotMessage {
  type: "session.snapshot";
  sessionId: string;
  epoch: string;
  revision: number;
  complete: boolean;
  omittedFields: string[];
  projection: PickyAgentSession;
  /**
   * Names the gateway's copy this snapshot starts (`gateway/room-backlog.ts`). A phone that sends it back in
   * `room.open.have` with the revision it reached gets `session.resumed` instead of another snapshot while the
   * gateway still holds what came after. Absent from an older gateway.
   */
  base?: string;
  /**
   * What this snapshot left out because the phone holds it as it is (`room-digest.ts`): `projection.messages` are the
   * messages after the first `kept.messages.count`, and the `kept.fields` collections are missing from `projection`.
   * The phone checks the digests against what it holds and asks for `room.resync` when they differ. Sent for a
   * `room.open` with `known`, and to phones that had the room open when the gateway replaced it (they hold what it held).
   */
  kept?: RoomKept;
}

/**
 * The answer to `room.open` with `have` the gateway could serve: everything after `baseRevision`, as one transaction
 * (possibly empty), after which the phone is current at `revision` and live frames follow.
 */
export interface RemoteSessionResumedMessage {
  type: "session.resumed";
  sessionId: string;
  epoch: string;
  base: string;
  baseRevision: number;
  revision: number;
  mutations: PickySessionProjectionMutation[];
}

export interface RemoteSessionTransactionMessage {
  type: "session.transaction";
  sessionId: string;
  epoch: string;
  baseRevision: number;
  revision: number;
  mutations: PickySessionProjectionMutation[];
}

export type RemoteServerMessage =
  | {
      type: "welcome";
      protocolVersion: number;
      device: { id: string; name: string };
      mac: RemoteMacState;
      serverTime: string;
      /** Base64url VAPID public key, present once push keys exist. */
      vapidPublicKey?: string;
      /**
       * Build id of the PWA bundle the gateway serves now (`<meta name="picky-build">` in its
       * `index.html`). A phone running another build reloads when nothing would be lost
       * (`agentd/web/src/app/app-update.ts`). Absent when the gateway has no bundle.
       */
      webBuildId?: string;
      /** Absent from an older gateway, which has none of these. */
      features?: RemoteGatewayFeature[];
      /**
       * The socket's address carried the page's first messages (`REMOTE_OPENING_PARAM`) and the gateway answers them as
       * it would on the socket, all of them. Absent from an older gateway and for an address it could not read in full:
       * the page then sends them on the socket.
       */
      opened?: true;
    }
  | { type: "mac"; mac: RemoteMacState }
  /** The alarms ringing on the Mac, after `hello` and on every change; an empty list once none rings. */
  | { type: "alarms"; alarms: RemoteAlarm[] }
  /** The rooms whose pushes this device turned off (`push.mute`), after `hello` and on every change. */
  | { type: "push.muted"; roomIds: string[] }
  | { type: "rooms"; rooms: RemoteRoom[]; groups: RemoteDockGroup[]; folders: RemoteFolders }
  /**
   * Rooms whose content changed since the last `rooms` or `rooms.update`, while ids, order, groups
   * and folders stayed the same. Only for a phone that said `roomUpdates` in its `hello`, and only
   * after that `hello` was answered with a full `rooms`; any other change arrives as a full `rooms`.
   */
  | { type: "rooms.update"; rooms: RemoteRoom[] }
  | RemoteSessionSnapshotMessage
  | RemoteSessionTransactionMessage
  | RemoteSessionResumedMessage
  | { type: "session.unavailable"; sessionId: string; reason: "notFound" | "macOffline" }
  /**
   * Live retry state of an open Pickle room (`sessionAutoRetryUpdated`): not part of the projection, so it
   * has its own message. Sent to a phone that has the room open, again when it opens the room while a retry
   * is under way, and with no `retry` once the model makes progress or the turn ends.
   */
  | { type: "session.autoRetry"; sessionId: string; retry?: RemoteAutoRetry }
  | { type: "main.state"; state: RemoteMainState }
  | { type: "main.message"; message: RemoteMainMessage }
  | { type: "main.activity"; activity?: PickyMainActivity; busy: boolean }
  | { type: "main.question"; request?: PickyExtensionUiRequest }
  | { type: "main.tasks"; tasks: RemoteMainTask[]; decisions: RemoteMainDelegation[] }
  | { type: "command.result"; commandId: string; ok: true; data?: unknown }
  | { type: "command.result"; commandId: string; ok: false; error: RemoteError }
  | { type: "query.result"; queryId: string; ok: true; data: unknown }
  | { type: "query.result"; queryId: string; ok: false; error: RemoteError }
  | { type: "pong"; t: number }
  | { type: "revoked" }
  /**
   * The phone and web channel was just locked (`CLOSE_REMOTE_LOCKED` follows). An older page ignores it and reads the close
   * as a dropped connection.
   */
  | { type: "remoteLocked" }
  | { type: "error"; error: RemoteError };

/* ------------------------------------------------------------------ */
/* Client -> server (WebSocket /api/ws), validated by the gateway      */
/* ------------------------------------------------------------------ */

const IdSchema = z.string().min(1).max(200);
const DigestSchema = z.string().min(1).max(16);
const RoomKnownSchema = z.object({
  count: z.number().int().nonnegative().max(MAX_KNOWN_BLOCKS * MESSAGE_BLOCK),
  blocks: z.array(DigestSchema).max(MAX_KNOWN_BLOCKS),
  fields: z.object(Object.fromEntries(KEPT_FIELDS.map((field) => [field, DigestSchema.optional()])) as Record<KeptField, z.ZodOptional<typeof DigestSchema>>),
});
const TextSchema = z.string().min(1).max(REMOTE_LIMITS.textChars);
/**
 * Text of a message that may carry uploads. A message of images only has no text of its own (the Mac sends the attachment paths
 * alone), so the empty string passes here and the gateway refuses a message that has neither text nor uploads.
 */
const MessageTextSchema = z.string().max(REMOTE_LIMITS.textChars);
const UploadIdsSchema = z.array(z.string().regex(/^[A-Za-z0-9_-]{8,64}$/)).max(REMOTE_LIMITS.uploadsPerMessage).optional();
/** The message a send replies to. A malformed one is dropped rather than refusing the message. */
const ReplyToSchema = PickyReplyReferenceSchema.optional().catch(undefined);

export const RemoteCommandSchema = z.discriminatedUnion("type", [
  // Session commands. The gateway sends the same daemon command the HUD sends
  // to the daemon that owns the session (docs/remote-pwa-implementation.md 4.2).
  z.object({ type: z.literal("session.send"), sessionId: IdSchema, text: MessageTextSchema, kind: z.enum(["steer", "followUp"]), uploadIds: UploadIdsSchema, replyTo: ReplyToSchema }),
  /** The delayed-action extension keeps text only, so a reply is folded into the text as a quotation (`textWithReplyQuote`). */
  z.object({ type: z.literal("session.schedule"), sessionId: IdSchema, text: MessageTextSchema, delayMs: z.number().int().positive().max(REMOTE_LIMITS.scheduleMaxDelayMs), uploadIds: UploadIdsSchema, replyTo: ReplyToSchema }),
  z.object({ type: z.literal("session.abort"), sessionId: IdSchema, scope: z.enum(["response", "all"]) }),
  z.object({ type: z.literal("session.answer"), sessionId: IdSchema, requestId: IdSchema, value: z.unknown() }),
  z.object({ type: z.literal("session.queue.remove"), sessionId: IdSchema, itemId: IdSchema }),
  z.object({ type: z.literal("session.queue.edit"), sessionId: IdSchema, itemId: IdSchema, text: MessageTextSchema, uploadIds: UploadIdsSchema }),
  z.object({ type: z.literal("session.queue.sendNow"), sessionId: IdSchema, itemId: IdSchema }),
  z.object({ type: z.literal("session.queue.clear"), sessionId: IdSchema, kind: z.enum(["steering", "followUp", "all"]) }),
  z.object({ type: z.literal("session.scheduled.cancel"), sessionId: IdSchema, scheduledId: IdSchema }),
  z.object({ type: z.literal("session.scheduled.sendNow"), sessionId: IdSchema, scheduledId: IdSchema }),
  z.object({ type: z.literal("session.scheduled.edit"), sessionId: IdSchema, scheduledId: IdSchema, text: MessageTextSchema, uploadIds: UploadIdsSchema }),
  z.object({ type: z.literal("session.setModel"), sessionId: IdSchema, provider: IdSchema, modelId: IdSchema }),
  z.object({ type: z.literal("session.setThinking"), sessionId: IdSchema, thinkingLevel: ThinkingLevelSchema }),
  z.object({ type: z.literal("session.setFast"), sessionId: IdSchema, enabled: z.boolean() }),
  /**
   * `marksUnread` is the "mark as unread when complete" switch: `enabled` is what the user sees, so the daemon's
   * `setMuteCompletionUnread` (which mutes) gets the opposite.
   */
  z.object({ type: z.literal("session.setNotify"), sessionId: IdSchema, target: z.enum(["main", "macos", "marksUnread"]), enabled: z.boolean() }),
  /** The daemon checks the rules (1 to 200 characters, no line breaks); this only bounds what the gateway forwards. */
  z.object({ type: z.literal("session.rename"), sessionId: IdSchema, title: z.string().min(1).max(1000) }),
  /** A new Pickle that resumes from a snapshot of this one's Pi transcript; the gateway names it, like `pickle.create`. */
  z.object({ type: z.literal("session.duplicate"), sessionId: IdSchema }),
  /** Permanent deletion; the gateway refuses it for a Pickle it does not know to be archived. */
  z.object({ type: z.literal("session.delete"), sessionId: IdSchema }),
  // App-owned actions. The gateway forwards these to the hub inside Picky.app.
  z.object({ type: z.literal("session.markRead"), sessionId: IdSchema }),
  z.object({ type: z.literal("session.archive"), sessionId: IdSchema, archived: z.boolean() }),
  z.object({
    type: z.literal("pickle.create"),
    cwd: z.string().min(1).max(4096),
    text: TextSchema.optional(),
    uploadIds: UploadIdsSchema,
    /** The Host makes a new worktree of `cwd` (a repository) on a new branch and starts the Pickle there, as the Mac dock's row button. */
    newWorktree: z.boolean().optional(),
    /** The dock group the Pickle starts in, as the Mac's "Create Pickle in group". */
    dockGroupId: IdSchema.optional(),
  }),
  /** Pins a folder the New Pickle sheet lists, or unpins a pinned one (the Host's `pinPickleFolder` / `unpinPickleFolder`). */
  z.object({ type: z.literal("pickle.folder.pin"), cwd: z.string().min(1).max(4096), pinned: z.boolean() }),
  z.object({ type: z.literal("main.send"), text: MessageTextSchema, uploadIds: UploadIdsSchema, replyTo: ReplyToSchema }),
  z.object({ type: z.literal("main.abort") }),
  z.object({ type: z.literal("main.answer"), requestId: IdSchema, value: z.unknown() }),
  /** A new main conversation, as Telegram's `/new`: refused while a turn or a question is under way. */
  z.object({ type: z.literal("main.new") }),
  /**
   * A ringing alarm on the Mac, as its alarm card's buttons: `alarm.dismiss` is the Host's `removeAlarm`, `alarm.snooze` its
   * `snoozeAlarm` for the card's five minutes. They change the Host's alarm list, which stops the Mac's ringing too.
   */
  z.object({ type: z.literal("alarm.dismiss"), alarmId: IdSchema }),
  z.object({ type: z.literal("alarm.snooze"), alarmId: IdSchema }),
  /** This device's pushes for one room, off (`muted`) or on again. Kept by the gateway; nothing reaches the Mac. */
  z.object({ type: z.literal("push.mute"), roomId: IdSchema, muted: z.boolean() }),
  /**
   * Quick capture: an item for Picky's inbox, the Host's `addInboxItem`, with no model turn. `deliverAt` (an absolute time, at
   * most 90 days ahead) makes it a reminder; without it the item arrives now. Files are the phone's uploads, never a path. The
   * gateway checks the limits in `REMOTE_INBOX_LIMITS` (the title once its whitespace is folded) and answers `RemoteInboxAdded`.
   *
   * `requestKey` names one add the phone may send again after its answer was lost (a dropped link, a wait that ran out): the
   * phone keeps it while what was written stays the same, the time chosen included, and drops it once added. A repeat
   * within a day adds nothing and is answered with the first add's item (the Host's `requestKey`). Without it, each add is new.
   */
  z.object({
    type: z.literal("inbox.add"),
    title: z.string().min(1).max(1_000),
    body: z.string().max(REMOTE_INBOX_LIMITS.bodyChars).optional(),
    deliverAt: z.string().datetime({ offset: true }).optional(),
    uploadIds: UploadIdsSchema,
    requestKey: IdSchema.optional(),
  }),
  // Main Tasks. These go to the primary daemon, which owns Task state; the
  // phone never starts a Task itself, it only stops, resumes, or answers a
  // delegation decision the main agent already raised.
  z.object({ type: z.literal("main.task.control"), taskId: IdSchema, action: z.enum(["stop", "resume"]) }),
  z.object({ type: z.literal("main.delegation.resolve"), decisionId: IdSchema, choice: z.enum(["pickle", "task", "cancel"]) }),
  // `git push` / `git pull` in the room's own folder. The phone never names the folder: the gateway reads it from the session's
  // projection and the Host runs git (`runRepositoryRemote`). The answer is the outcome only, never git's output.
  z.object({ type: z.literal("session.gitRemote"), sessionId: IdSchema, action: z.enum(["push", "pull"]) }),
  // Message rewind (the HUD's `/tree`): go back to one of the rows `session.rewindTargets` listed, and undo that straight after.
  z.object({ type: z.literal("session.rewind"), sessionId: IdSchema, entryId: IdSchema }),
  z.object({ type: z.literal("session.rewindUndo"), sessionId: IdSchema }),
]);
export type RemoteCommand = z.infer<typeof RemoteCommandSchema>;

/** The answer to `inbox.add`: the item's id, and when it arrives (absent: it arrived now). */
export interface RemoteInboxAdded {
  itemId: string;
  deliverAt?: string;
}

/** The draft an autocomplete query reads: its lines, the caret, and the daemon's capability generation the phone last saw. */
const AutocompleteDraftShape = {
  generation: z.number().int().nonnegative(),
  lines: z.array(z.string().max(REMOTE_LIMITS.textChars)).min(1).max(1_000),
  cursorLine: z.number().int().nonnegative(),
  cursorCol: z.number().int().nonnegative(),
  force: z.boolean().optional(),
};

export const RemoteQuerySchema = z.discriminatedUnion("type", [
  /** The gateway's counters (`RemoteGatewayDiagnostics`); only when `welcome.features` names `diagnostics`. */
  z.object({ type: z.literal("gateway.diagnostics") }),
  z.object({ type: z.literal("session.runtimeOptions"), sessionId: IdSchema }),
  /**
   * The two scopes of the Mac's review window: the working tree against `HEAD` (untracked files included), and against the
   * merge-base with the default branch. The answer is the Host's `diff` document (contracts/repository/README.md).
   */
  z.object({ type: z.literal("session.diff"), sessionId: IdSchema, scope: z.enum(["uncommitted", "branch"]) }),
  /** Repository, branch, line counts and ahead/behind for the work panel (the HUD context line). */
  z.object({ type: z.literal("session.gitSummary"), sessionId: IdSchema }),
  /** The Pickle's slash commands (extensions, prompts, skills, built-ins), for composer autocomplete. */
  z.object({ type: z.literal("session.slashCommands"), sessionId: IdSchema }),
  /** The Host's `commits` document for the room's folder (newest first, at most 100): the commit scope of the Changes tab. */
  z.object({ type: z.literal("session.commits"), sessionId: IdSchema }),
  /** The Host's `diff` document for one commit against its first parent. `hash` is the full hash a `session.commits` answer listed. */
  z.object({ type: z.literal("session.commitDiff"), sessionId: IdSchema, hash: z.string().regex(/^[0-9a-f]{7,64}$/) }),
  /** The rows of the rewind sheet (the daemon's `rewindTargetsSnapshot`). */
  z.object({ type: z.literal("session.rewindTargets"), sessionId: IdSchema }),
  /**
   * The Pickle's tool calls that started in `[start, end)` (`PickyToolHistoryScope.dateRange`; an open end on either side),
   * answered by the gateway from the projection it holds (`RemoteToolHistory`). Only when `welcome.features` names
   * `toolHistory`.
   */
  z.object({ type: z.literal("session.toolHistory"), sessionId: IdSchema, start: z.string().max(64).optional(), end: z.string().max(64).optional() }),
  /** One part of one call as the session file saved it, relayed to the owner as `getToolHistoryDetail` (`RemoteToolDetail`). */
  z.object({ type: z.literal("session.toolDetail"), sessionId: IdSchema, toolCallId: IdSchema, part: z.enum(["arguments", "result"]) }),
  /**
   * Pi's composed autocomplete (paths, `@` file mentions, extension triggers) for the composer, relayed to the Pickle's own daemon
   * as `getAutocompleteCapabilities`, `autocompleteQuery` and `autocompleteApply`. They read the draft, never change the session.
   */
  z.object({ type: z.literal("session.autocomplete.capabilities"), sessionId: IdSchema }),
  z.object({ type: z.literal("session.autocomplete.query"), sessionId: IdSchema, ...AutocompleteDraftShape }),
  z.object({
    type: z.literal("session.autocomplete.apply"),
    sessionId: IdSchema,
    ...AutocompleteDraftShape,
    item: z.object({ value: z.string().max(4096), label: z.string().max(4096), description: z.string().max(4096).optional() }),
    prefix: z.string().max(4096),
  }),
]);
export type RemoteQuery = z.infer<typeof RemoteQuerySchema>;
/** The queries about one room, which go to the Mac. */
export type RemoteSessionQuery = Exclude<RemoteQuery, { type: "gateway.diagnostics" }>;

export const RemoteClientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    protocolVersion: z.number().int(),
    locale: z.string().max(35).optional(),
    visible: z.boolean(),
    /** The phone applies `rooms.update`; without it every room list change is a full `rooms`. */
    roomUpdates: z.boolean().optional(),
    /**
     * The phone applies `session.snapshot.kept`, so a room it has open can be replaced with a snapshot of what changed
     * (`gateway/room-subscriptions.ts`); without it such a phone gets the whole room.
     */
    kept: z.boolean().optional(),
  }),
  z.object({ type: z.literal("visibility"), visible: z.boolean() }),
  /**
   * Subscribe to a room. `MAIN_ROOM_ID` opens the main conversation. Also marks the room as viewed for push suppression.
   * `have`: the room as this phone holds it (the snapshot's `base`, and the epoch and revision it reached since), so the
   * gateway can answer with `session.resumed` instead of a snapshot. One it cannot read is dropped, not refused, so the
   * room still opens with a snapshot; an older gateway drops it the same way.
   */
  z.object({
    type: z.literal("room.open"),
    roomId: IdSchema,
    have: z.object({ epoch: IdSchema, revision: z.number().int().nonnegative(), base: IdSchema }).optional().catch(undefined),
    /** Digests of what the phone holds (`room-digest.ts`), for a snapshot of the rest when `have` cannot be served. */
    known: RoomKnownSchema.optional().catch(undefined),
  }),
  z.object({ type: z.literal("room.close"), roomId: IdSchema }),
  /** Ask for a fresh snapshot after a revision gap or epoch change. */
  z.object({ type: z.literal("room.resync"), roomId: IdSchema }),
  z.object({ type: z.literal("command"), commandId: z.string().min(8).max(100), command: RemoteCommandSchema }),
  z.object({ type: z.literal("query"), queryId: z.string().min(1).max(100), query: RemoteQuerySchema }),
  z.object({ type: z.literal("ping"), t: z.number() }),
]);
export type RemoteClientMessage = z.infer<typeof RemoteClientMessageSchema>;

/* ------------------------------------------------------------------ */
/* REST (same origin, JSON unless noted)                               */
/* ------------------------------------------------------------------ */

/** GET /api/me */
export interface RemoteMeResponse {
  paired: boolean;
  device?: { id: string; name: string };
  macName?: string;
  /** True when the request did not arrive over https (local testing). */
  insecure: boolean;
  /**
   * The cookie this request carried belonged to a device the gateway revoked on its own, and why (`inactivity`: nobody used
   * it for 90 days the Mac was reachable). Only for that cookie; a request without one, or with any other cookie, and a device
   * removed on the Mac never get it (docs/remote-pwa-plan.md decision 28).
   */
  revoked?: "inactivity";
}

/** POST /api/pair */
export const RemotePairRequestSchema = z.object({
  code: z.string().min(4).max(32),
  deviceName: z.string().min(1).max(60),
});

/**
 * 202 from `POST /api/pair`: the code was right and the Mac is asked to confirm (docs/remote-pwa-implementation.md 2.3,
 * "Pairing approval"). No cookie yet. `ticket` reaches only `/api/pair/wait` and `/api/pair/cancel`; the phone keeps it in
 * memory, so a reload starts over. `confirmCode` is the number the Mac shows too.
 */
export interface RemotePairPendingResponse {
  paired: false;
  approval: { ticket: string; confirmCode: string; expiresAt: string };
}

/** POST /api/pair/wait, POST /api/pair/cancel */
export const RemotePairTicketSchema = z.object({ ticket: z.string().min(20).max(100) });

/**
 * POST /api/pair/wait: held until the request changes or about 25 s pass. `approved` comes with the device cookie, once;
 * `unknown`: no request has this ticket (collected, ended long ago, or the gateway restarted).
 */
export type RemotePairWaitResponse =
  | { state: "pending"; confirmCode: string; expiresAt: string }
  | { state: "approved"; device: { id: string; name: string } }
  | { state: "rejected" | "timedOut" | "cancelled" | "withdrawn" | "unclaimed" | "lapsed" | "unknown" };

/**
 * POST /api/uploads: raw body of an image, a PDF or a text file (the kind is read from the bytes, gateway/uploads.ts),
 * header `X-File-Name` percent-encoded. `mime` is what the gateway found.
 */
export interface RemoteUploadResponse {
  uploadId: string;
  name: string;
  size: number;
  mime: string;
}

export type RemoteFileKind = "text" | "markdown" | "image" | "pdf" | "html" | "svg" | "binary" | "directory";

/** GET /api/files/meta?sessionId=&path= (path as written in the conversation) */
export interface RemoteFileMetaResponse {
  kind: RemoteFileKind;
  name: string;
  /** Absolute real path on the Mac after normalization. */
  path: string;
  size: number;
  modifiedAt?: string;
  /** Text and markdown only: the first `REMOTE_LIMITS.previewTextBytes` bytes. */
  text?: string;
  truncated?: boolean;
}

/** POST /api/dictation (raw audio body, `Content-Type: audio/*`) */
export type RemoteDictationResponse =
  | { ok: true; text: string }
  | { ok: false; reason: RemoteDictationUnavailableReason | "noSpeech" | "failed" | "tooLarge" };

/** POST /api/push/subscription (body: PushSubscription.toJSON()) */
export const RemotePushSubscriptionSchema = z.object({
  endpoint: z.string().url().max(2048),
  expirationTime: z.number().nullable().optional(),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});
export type RemotePushSubscription = z.infer<typeof RemotePushSubscriptionSchema>;

/**
 * GET and POST /api/push/preferences: this device's push choices.
 * `whileMacInUse`: Pickle pushes also while someone uses the Mac (off by default).
 * `inbox`, `alarms`: a push when an inbox item arrives, when an alarm rings (on by default). A POST that leaves one out keeps
 * it as it was. An older gateway answers without them, and the page then hides their switches.
 */
export const RemotePushPreferencesSchema = z.object({ whileMacInUse: z.boolean(), inbox: z.boolean().optional(), alarms: z.boolean().optional() });
export type RemotePushPreferences = z.infer<typeof RemotePushPreferencesSchema>;

/** Payload the service worker receives in a push event (JSON). */
export interface RemotePushPayload {
  title: string;
  body: string;
  /** Room to open on click; also the notification tag so one room keeps one notification. */
  roomId: string;
  /**
   * `inbox`: an item reached Picky's inbox (opens the Picky room). `alarm`: an alarm rings on the Mac (opens the room list).
   * `remoteLocked`: another device or the messenger owner locked remote access (opens the app, which shows the lock).
   */
  kind: "question" | "completed" | "failed" | "reply" | "inbox" | "alarm" | "remoteLocked";
  /** Rooms waiting for the user, for the home screen badge. */
  badge: number;
  /** The notification's tag when it is not the room's (an inbox item, an alarm), so it does not replace the room's own. */
  tag?: string;
  /** `rooms`: a press opens the room list instead of `roomId` (an older service worker opens `roomId`). */
  open?: "rooms";
  /** The Pickle was unread when this was sent: the phone takes the notification away once it is read anywhere. */
  unread?: true;
}
