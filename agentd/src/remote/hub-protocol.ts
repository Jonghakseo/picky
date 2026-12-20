/**
 * Wire contract between the remote hub inside Picky.app (Swift) and the
 * gateway (Node). Transport: WebSocket `ws://127.0.0.1:<port>/hub` with
 * `Authorization: Bearer <PICKY_GATEWAY_HUB_TOKEN>`.
 *
 * Every message is one JSON object with a `type`. The gateway validates hub
 * messages with these schemas; the Swift side mirrors them as Codable types.
 * Example messages for both directions live in `contracts/remote/hub/` and are
 * checked by tests on both sides.
 *
 * Architecture and rules: docs/remote-pwa-implementation.md.
 */
import { z } from "zod";
import { PickyReplyReferenceSchema } from "../protocol-reply-reference.js";

/** 3: messenger channels (`hub.messenger.*`, `gateway.messenger.*`) and `main.send.contextId`. */
export const HUB_PROTOCOL_VERSION = 3;

const IdSchema = z.string().min(1).max(200);
const PathSchema = z.string().min(1).max(4096);
const LoopbackWsUrlSchema = z.string().regex(/^ws:\/\/127\.0\.0\.1:\d{2,5}\/?$/, "host url must be ws://127.0.0.1:<port>");

/** One upcoming Cron run. `schedule` is the cron expression; a one-time run has none and `once: true`. */
export const HubCronScheduleSchema = z.object({
  id: IdSchema,
  name: z.string().max(200),
  nextRunAt: z.string().datetime({ offset: true }),
  schedule: z.string().max(200).optional(),
  once: z.boolean().optional(),
});

/**
 * Messenger channels the gateway knows (docs/remote-messenger-plan.md). A new adapter adds its name here,
 * in `MessengerChannelId` (gateway/messenger/types.ts) and in the Swift mirror.
 */
export const MessengerChannelIdSchema = z.enum(["telegram"]);
export type MessengerChannelIdWire = z.infer<typeof MessengerChannelIdSchema>;

/**
 * The gateway's own context id for a main message it sends, so it can match the daemon's `quickReply` and
 * `mainTurnSettled` to the request that started the turn. The app uses it as the context packet's id.
 */
export const MAIN_CONTEXT_ID_PATTERN = /^context-[A-Za-z0-9-]{8,80}$/;

export const HubDictationAvailabilitySchema = z.discriminatedUnion("available", [
  z.object({ available: z.literal(true) }),
  z.object({ available: z.literal(false), reason: z.enum(["macPermission", "macService", "macUnavailable"]) }),
]);

/* ------------------------------------------------------------------ */
/* Hub -> gateway                                                      */
/* ------------------------------------------------------------------ */

/** Reply to `gateway.request`. Two shapes share one `type`, so it sits outside the discriminated union. */
export const HubResponseSchema = z.union([
  z.object({ type: z.literal("hub.response"), requestId: IdSchema, ok: z.literal(true), data: z.unknown().optional() }),
  z.object({
    type: z.literal("hub.response"),
    requestId: IdSchema,
    ok: z.literal(false),
    error: z.object({ code: z.string().min(1).max(60), message: z.string().max(2000) }),
  }),
]);

const HubEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hub.hello"),
    protocolVersion: z.number().int(),
    appVersion: z.string().max(100),
    macName: z.string().max(200),
    /**
     * What this app can do beyond its protocol version, so a gateway and an app from different builds (an update's
     * handover, docs/host-version-handover.md) use only what both know. `pairingApproval`: the app shows a pairing
     * request and answers it with `hub.pairing.decision`. `remoteLock`: the app shows a locked phone and web channel and
     * turns it back on with `hub.remoteLock.release`; while an app without it is connected, the gateway refuses to lock,
     * since nobody could turn it back on. Absent from an app that predates it.
     */
    features: z.array(z.string().max(60)).max(20).optional(),
  }),
  /**
   * Where the Host's session endpoint is (`ws://127.0.0.1:<hostPort>`). The Host presents every
   * daemon as one, so the gateway keeps a single link to it and never learns about children.
   * `url` is absent while the app knows no Host endpoint.
   */
  z.object({
    type: z.literal("hub.host"),
    token: z.string().min(1).max(512),
    url: LoopbackWsUrlSchema.optional(),
  }),
  /** App-owned room state the projection does not carry. Sent on change, throttled by the hub. */
  z.object({
    type: z.literal("hub.overlay"),
    /** Sessions shown in the HUD dock, in no particular order. */
    activeSessionIds: z.array(IdSchema).max(2000),
    /** Sessions in the HUD archive. */
    archivedSessionIds: z.array(IdSchema).max(5000),
    groups: z.array(z.object({ id: IdSchema, name: z.string().max(200), color: z.string().max(40), memberIds: z.array(IdSchema).max(2000) })).max(200),
    folders: z.object({
      pinned: z.array(PathSchema).max(100),
      recent: z.array(PathSchema).max(100),
      /** Folders Pickles were started in most often lately, never pinned; absent from an app that predates it. */
      frequent: z.array(PathSchema).max(100).optional(),
    }),
    /**
     * Upcoming runs of session-scoped Cron jobs, by Pickle id. The app reads Cron's jobs.json and
     * matches each job to a Pickle through its Pi session; absent from an app that predates it.
     */
    cronSchedules: z.record(IdSchema, z.array(HubCronScheduleSchema).max(20)).optional(),
  }),
  z.object({
    type: z.literal("hub.config"),
    /** https origin the phone uses (Tailscale Serve or Cloudflare), without a trailing slash. */
    publicUrl: z.string().url().max(500).optional(),
    dictation: HubDictationAvailabilitySchema,
    /**
     * Display name the user gave the main agent (room title and push title). Optional so an
     * app from before the rename still connects. A value that is not a string is dropped on its
     * own instead of rejecting the whole config; the gateway validates the name itself
     * (`mainAgentDisplayName` in domain/main-agent-name.ts) because `.max()` counts UTF-16 units,
     * not the 24 graphemes the policy allows.
     */
    mainAgentDisplayName: z.string().optional().catch(undefined),
  }),
  /** The user opened "connect a phone" on the Mac. The gateway answers with `gateway.pairing`. */
  z.object({ type: z.literal("hub.pairing.start") }),
  z.object({ type: z.literal("hub.pairing.cancel") }),
  /** The Mac's answer to `gateway.pairing.approval`: Connect (`approve: true`) or Decline. A late answer is ignored. */
  z.object({ type: z.literal("hub.pairing.decision"), requestId: IdSchema, approve: z.boolean() }),
  /**
   * "Open in browser" on the Mac. The gateway answers with `gateway.localOpen`:
   * a one-time loopback URL that signs this Mac's default browser in.
   */
  z.object({ type: z.literal("hub.localOpen.start") }),
  z.object({ type: z.literal("hub.devices.revoke"), deviceId: IdSchema }),
  z.object({ type: z.literal("hub.devices.rename"), deviceId: IdSchema, name: z.string().min(1).max(60) }),
  /**
   * One messenger channel's settings, sent on connect and on every change. `credential` is the bot token the app
   * keeps in the Keychain; the gateway holds it in memory only and never writes or logs it. Absent means none saved.
   */
  z.object({
    type: z.literal("hub.messenger.config"),
    channel: MessengerChannelIdSchema,
    enabled: z.boolean(),
    credential: z.string().min(1).max(512).optional(),
    notifications: z.object({
      /** Pickle completed, failed, or waiting for an answer. */
      pickles: z.boolean(),
      /** Also while someone uses the Mac; off means only while nobody does (the web push rule). */
      whileMacInUse: z.boolean(),
    }),
  }),
  /** The code the messenger sent the would-be owner, typed into the Hub. The gateway answers with `gateway.messenger.approval`. */
  z.object({ type: z.literal("hub.messenger.approve"), channel: MessengerChannelIdSchema, code: z.string().min(1).max(40) }),
  /** Disconnects the owner. Only the Mac can do this; the channel goes back to waiting for an owner. */
  z.object({ type: z.literal("hub.messenger.resetOwner"), channel: MessengerChannelIdSchema }),
  /**
   * The Mac asks for a one-time owner link (docs/remote-messenger-plan.md decision 13). Whoever opens it in the messenger and
   * presses Start becomes the owner. The gateway answers with `gateway.messenger.ownerLink`.
   */
  z.object({ type: z.literal("hub.messenger.ownerLink"), channel: MessengerChannelIdSchema }),
  /**
   * "Turn back on" for a phone and web channel a device or the messenger owner locked (`gateway.remoteLock`). Only the Mac
   * can send it: nothing a phone or a messenger sends reaches it. The gateway answers with `gateway.remoteLock`.
   */
  z.object({ type: z.literal("hub.remoteLock.release") }),
]);

export const HubToGatewayMessageSchema = z.union([HubEventSchema, HubResponseSchema]);
export type HubToGatewayMessage = z.infer<typeof HubToGatewayMessageSchema>;

/* ------------------------------------------------------------------ */
/* Gateway -> hub                                                      */
/* ------------------------------------------------------------------ */

/**
 * App-owned actions the gateway asks the hub to run on behalf of a paired device. A new Pickle, an archive, and a restore are
 * not among them: the gateway sends those to the Host (docs/remote-pwa-implementation.md 2.7).
 */
export const HubRequestSchema = z.discriminatedUnion("type", [
  /**
   * Send to the main agent without screen capture. The app registers the
   * context as remote-owned first so the Mac shows no cursor bubble and does
   * not speak the reply. `text` already contains attachment paths.
   */
  z.object({
    type: z.literal("main.send"),
    text: z.string().min(1).max(100_000),
    /** Set by a messenger channel so it can tell its turn's reply from any other (`MAIN_CONTEXT_ID_PATTERN`). */
    contextId: z.string().regex(MAIN_CONTEXT_ID_PATTERN).optional(),
    /** The messenger channel that sent it, so the main agent's prompt can name it (`- Channel:`). A phone sends none. */
    channel: MessengerChannelIdSchema.optional(),
    /** The earlier message this one replies to (a phone's Reply, a Telegram reply). The app puts it on the context packet. */
    replyTo: PickyReplyReferenceSchema.optional().catch(undefined),
  }),
  z.object({ type: z.literal("main.abort") }),
  /** Starts a new main conversation, as the app's New conversation control does. Reply: ok with no data, or an error. */
  z.object({ type: z.literal("main.new") }),
  z.object({ type: z.literal("main.answer"), requestId: IdSchema, value: z.unknown() }),
  /**
   * Transcribe a recording with the Mac's current speech recognition service.
   * The hub deletes the file when done. Reply data: `{ text }`; error codes:
   * `macPermission`, `macService`, `macUnavailable`, `noSpeech`, `failed`.
   */
  z.object({ type: z.literal("dictation.transcribe"), filePath: PathSchema, mime: z.string().max(100) }),
  /**
   * Whether someone is using the Mac, asked before a Pickle push (docs/remote-pwa-implementation.md 2.8).
   * Not on behalf of a device, so the `gateway.request` carries no `deviceId`. Reply data: `HubMacPresenceSchema`.
   * Reading it must not open a permission prompt.
   */
  z.object({ type: z.literal("mac.presence") }),
]);
export type HubRequest = z.infer<typeof HubRequestSchema>;

/** Reply data of `mac.presence`. */
export const HubMacPresenceSchema = z.object({
  /** Seconds since the user's last hardware keyboard, mouse or trackpad input (pointer movement too), Picky's own device control input left out. */
  idleSeconds: z.number().finite().min(0),
  /** The screen is locked, asleep or showing the screen saver, the login window is in front, or the login session is not on the console: nobody is reading this Mac. */
  locked: z.boolean(),
});

export interface HubDevice {
  id: string;
  name: string;
  createdAt: string;
  lastSeenAt?: string;
  online: boolean;
  pushEnabled: boolean;
  /** Paired from a browser on this Mac (loopback, no tunnel in between). */
  local?: boolean;
  /** Where its last connection came from: the client address and the entrance. Absent before it connected once. */
  lastIp?: string;
  lastIngress?: "local" | "tailscale" | "cloudflare";
  /**
   * The earliest the gateway revokes it for inactivity, if the Mac stays reachable from now on (docs/remote-pwa-plan.md
   * decision 28): time with the Mac off, remote access off, or locked moves it later. The Mac marks a device close to it.
   * Absent from a gateway that predates it.
   */
  autoRevokeAt?: string;
}

/** Who locked the phone and web channel: a paired device (its name, entrance and address then) or a messenger's owner. */
export type HubRemoteLockActor =
  | { kind: "device"; deviceId: string; deviceName: string; ingress?: "local" | "tailscale" | "cloudflare"; ip: string }
  | { kind: "messenger"; channel: MessengerChannelIdWire };

export type MessengerChannelState =
  | "off"
  | "tokenRequired"
  | "connecting"
  | "awaitingOwner"
  | "connected"
  | "reconnecting"
  | "failed";

/** Why a channel is reconnecting or failed. Never carries the token or a URL that holds it. */
export type MessengerFailureCode = "unauthorized" | "conflict" | "rateLimited" | "network" | "invalidCredential" | "failed";

export interface MessengerPerson {
  name: string;
  username?: string;
}

export interface MessengerChannelStatus {
  channel: MessengerChannelIdWire;
  state: MessengerChannelState;
  /** The bot, once the messenger confirmed the token. */
  account?: MessengerPerson;
  owner?: MessengerPerson & { approvedAt: string };
  /** People the bot sent a connection code to, waiting for the Mac. The codes themselves stay in the gateway. */
  candidates: Array<MessengerPerson & { expiresAt: string }>;
  failure?: { code: MessengerFailureCode; retryAt?: string };
}

export type MessengerApprovalResult = "approved" | "wrongCode" | "expired" | "exhausted" | "noCandidate" | "unavailable";

/** A one-time owner link: `https://t.me/<bot>?start=<code>` on Telegram, valid until `expiresAt`. */
export interface MessengerOwnerLink {
  url: string;
  expiresAt: string;
}

/** Why no owner link was made: an owner is already connected, or the channel is not running with a known bot account. */
export type MessengerOwnerLinkUnavailable = "hasOwner" | "notConnected";

export type MessengerOwnerLinkAnswer = { link: MessengerOwnerLink } | { unavailable: MessengerOwnerLinkUnavailable };

export type GatewayToHubMessage =
  | { type: "gateway.hello"; protocolVersion: number; version: string; port: number }
  | { type: "gateway.pairing"; code: string; expiresAt: string; url?: string }
  /**
   * A right code, waiting for the Mac (only to an app whose `hub.hello.features` has `pairingApproval`). The code is spent;
   * the app shows this in its place until `gateway.pairing.ended`. `confirmCode` is the number the phone shows too.
   * `ingress` is absent when the gateway does not know the entrance.
   */
  | {
    type: "gateway.pairing.approval";
    requestId: string;
    deviceName: string;
    browser: string;
    ingress?: "local" | "tailscale" | "cloudflare";
    clientIp: string;
    confirmCode: string;
    expiresAt: string;
    /**
     * The same code was entered again while this request waited: someone who saw the Mac's screen may have typed it first.
     * Sent again with this set, for the request already on screen. Absent from a gateway that predates it.
     */
    contested?: true;
  }
  /**
   * `rejected`: the Mac declined. `approvalExpired`: nobody answered in time. `withdrawn`: the phone cancelled while it
   * waited. `unclaimed`: Connect was pressed but the phone never came for its device (or it could not be stored). These four
   * go only to an app that named `pairingApproval`.
   */
  | {
    type: "gateway.pairing.ended";
    reason: "paired" | "expired" | "cancelled" | "exhausted" | "rejected" | "approvalExpired" | "withdrawn" | "unclaimed";
    deviceName?: string;
  }
  | { type: "gateway.devices"; devices: HubDevice[] }
  /** One-time `http://127.0.0.1:<port>/api/local-open?token=...`, valid for a minute. */
  | { type: "gateway.localOpen"; url: string }
  /** `deviceId` names the phone the request runs for; absent for the gateway's own questions (`mac.presence`). */
  | { type: "gateway.request"; requestId: string; deviceId?: string; request: HubRequest }
  /** Sent whenever a channel's state, account, owner, or candidates change, and once after the hub connects. */
  | { type: "gateway.messenger.status"; status: MessengerChannelStatus }
  | { type: "gateway.messenger.approval"; channel: MessengerChannelIdWire; result: MessengerApprovalResult }
  /** The answer to `hub.messenger.ownerLink`. */
  | ({ type: "gateway.messenger.ownerLink"; channel: MessengerChannelIdWire } & MessengerOwnerLinkAnswer)
  /**
   * Whether the phone and web channel is locked, after `hub.hello` and on every change. `lockedAt` and `by` are absent when the
   * state file could not be read (`unreadable`); it still counts as locked until the Mac turns it back on. An app that does not
   * know this message ignores it. `unsaved`: the state in force (locked, or turned back on) is not written to disk yet, so a
   * restart would bring back the previous one; the gateway keeps trying. Absent from a gateway that predates it.
   */
  | { type: "gateway.remoteLock"; locked: boolean; lockedAt?: string; by?: HubRemoteLockActor; unreadable?: true; unsaved?: true };
