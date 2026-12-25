import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../protocol-base.js";

/**
 * The remote access messages of the Host's session endpoint, for a client that has no Mac app to run remote access
 * (docs/multi-platform-plan.md section 10.3). Like the settings messages (`app-settings-protocol.ts`) they belong to the Host and to no
 * daemon, `CommandEnvelopeSchema` does not list them, and a client opts in by naming `remoteAccess` in `registerAppCapabilities` (the Host
 * removes that name before it passes the registration on). Only a desktop client is served: the state holds pairing codes and one-time
 * links. A Host beside the Mac app does not serve them.
 *
 * The settings themselves (`remoteAccess` in the app settings) are changed with `changeAppSettings` and are not repeated here. Texts are
 * the client's: the Host sends codes, and words only where a program printed them. Times are milliseconds since 1970.
 *
 * Fixtures: `contracts/remote-access-protocol/*.json`, one per message.
 */

export const REMOTE_ACCESS_CAPABILITY = "remoteAccess";

const Id = z.string().min(1).max(200);
/** The reasons are the hub protocol's (`HubDictationAvailabilitySchema`). `macPermission` also means that nobody was asked yet: a phone never raises that question here. */
const RemoteDictationReadinessSchema = z.enum(["ready", "macPermission", "macService", "macUnavailable"]);
export type RemoteDictationReadiness = z.infer<typeof RemoteDictationReadinessSchema>;
const RemoteDictationOutcomeSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), text: z.string().max(100_000) }),
  z.object({ ok: z.literal(false), code: z.enum(["macPermission", "macService", "macUnavailable", "noSpeech", "failed"]), message: z.string().max(2_000) }),
]);
export type RemoteDictationOutcome = z.infer<typeof RemoteDictationOutcomeSchema>;
const command = <Type extends string>(type: Type) => CommandBaseSchema.extend({ type: z.literal(type) });

export const RemoteAccessCommandSchema = z.discriminatedUnion("type", [
  /** Answered with a snapshot; changes nothing. */
  command("getRemoteAccess"),
  /** "Try again": a new gateway now, whatever state it is in. */
  command("restartRemoteGateway"),
  /** The answer comes as `remoteAccessOpen`, to this client only. */
  command("openRemoteInBrowser"),
  /** The page was opened, or its window came to the front: looks for Tailscale and cloudflared again. */
  command("recheckRemoteTools"),
  command("recheckTailscale"),
  command("openTailscaleApp"),
  command("openTailscaleDownload"),
  command("setTailscaleServe").extend({ enabled: z.boolean() }),
  /** A new temporary address. Only ever for the user: Cloudflare refuses addresses asked for too often. */
  command("restartQuickTunnel"),
  /** Asks the same temporary address again whether it reaches Picky. */
  command("recheckQuickTunnel"),
  command("dismissQuickTunnelChange"),
  command("releaseRemoteLock"),
  command("revokeRemoteDevice").extend({ deviceId: Id }),
  command("renameRemoteDevice").extend({ deviceId: Id, name: z.string().max(200) }),
  command("startRemotePairing"),
  /** `requestId` is the request on the user's screen: an answer to one that was replaced meanwhile changes nothing. */
  command("decideRemotePairing").extend({ requestId: Id, approve: z.boolean() }),
  /** The sheet closed: a live code or request ends. After Connect the device still comes in. */
  command("closeRemotePairing"),
  command("saveTelegramToken").extend({ token: z.string().max(512) }),
  command("removeTelegramToken"),
  command("requestTelegramOwnerLink"),
  /** The link comes as `remoteAccessOpen`, to this client only. */
  command("openTelegramOwnerLink"),
  /** The code the bot showed, or its whole message. Fails with `remoteAccessNotSent` when nothing was sent, so the field keeps its text. */
  command("approveTelegramOwner").extend({ code: z.string().max(10_000) }),
  command("dismissTelegramApproval"),
  command("disconnectTelegramOwner"),
  /** The answer to `telegram.confirmation`. */
  command("answerTelegramConfirmation").extend({ confirmationId: z.number().int(), isConfirmed: z.boolean() }),
  /** The recent activity is this connection's own list: each of these answers with `remoteAccessActivity`. */
  command("reloadRemoteActivity"),
  command("loadMoreRemoteActivity"),
  command("filterRemoteActivity").extend({ deviceId: Id.optional() }),
  /** Whether this client's speech service could write a phone's recording down now. The phone's microphone button follows it. */
  command("reportRemoteDictation").extend({ readiness: RemoteDictationReadinessSchema }),
  /** The answer to `remoteDictationRequested`. A late or unknown one changes nothing. */
  command("answerRemoteDictation").extend({ requestId: Id, outcome: RemoteDictationOutcomeSchema }),
]);
export type RemoteAccessCommand = z.infer<typeof RemoteAccessCommandSchema>;

const IngressSchema = z.enum(["local", "tailscale", "cloudflare"]);
const PersonSchema = z.object({ name: z.string(), username: z.string().optional() });

const GatewaySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("stopped") }),
  z.object({ kind: z.literal("starting") }),
  z.object({ kind: z.literal("running"), port: z.number().int() }),
  z.object({
    kind: z.literal("failed"),
    /** `protocolMismatch`: the gateway is of another build than this Host. */
    reason: z.enum(["portInUse", "exited", "notBuilt", "spawnFailed", "protocolMismatch"]),
    port: z.number().int().optional(),
    exitStatus: z.number().int().optional(),
  }),
]);

const PairingEndSchema = z.enum(["paired", "expired", "cancelled", "exhausted", "rejected", "approvalExpired", "withdrawn", "unclaimed"]);
const PairingSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("idle") }),
  z.object({ kind: z.literal("waiting"), session: z.object({ code: z.string(), expiresAt: z.number(), url: z.string().optional() }) }),
  z.object({
    kind: z.literal("approval"),
    request: z.object({
      requestId: z.string(),
      deviceName: z.string(),
      browser: z.string(),
      ingress: IngressSchema.optional(),
      ip: z.string(),
      /** The phone shows the same number. */
      confirmCode: z.string(),
      expiresAt: z.number(),
      /** The code was entered a second time while this request waited. */
      isContested: z.boolean(),
    }),
  }),
  z.object({ kind: z.literal("connecting"), deviceName: z.string() }),
  z.object({ kind: z.literal("ended"), reason: PairingEndSchema, deviceName: z.string().optional() }),
]);

const LockActorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("device"), name: z.string(), ingress: IngressSchema.optional(), ip: z.string() }),
  z.object({ kind: z.literal("messenger") }),
]);

export const RemoteAccessStateSchema = z.object({
  /** This Host outlives its client and keeps the gateway open. */
  isRunByBackgroundHost: z.boolean(),
  gateway: GatewaySchema,
  /** The Host can talk to the gateway: without it pairing and the owner's actions would be lost on the way. */
  isHubConnected: z.boolean(),
  /** What a phone opens; absent while the entrance has no address. */
  publicUrl: z.string().optional(),
  localUrl: z.string(),
  isOpeningBrowser: z.boolean(),
  tailscale: z.object({
    setup: z.enum(["connected", "notConnected", "notInstalled"]),
    name: z.string().optional(),
    isServing: z.boolean(),
    isBusy: z.boolean(),
    canOpenApp: z.boolean(),
    /** `message` is the program's own: it carries the link that turns certificates on. */
    error: z.discriminatedUnion("code", [
      z.object({ code: z.literal("notInstalled") }),
      z.object({ code: z.literal("noOutput") }),
      z.object({ code: z.literal("commandFailed"), message: z.string() }),
    ]).optional(),
  }),
  quickTunnel: z.object({
    state: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("stopped") }),
      z.object({ kind: z.literal("starting") }),
      z.object({ kind: z.literal("notInstalled") }),
      z.object({ kind: z.literal("running"), url: z.string() }),
      /** `message` is `cloudflared`'s own line; without one the exit status is all there is. */
      z.object({ kind: z.literal("failed"), message: z.string().optional(), exitStatus: z.number().int().optional() }),
    ]),
    /** The HTTP status of an answer at the address that was not Picky's. Absent while it reaches Picky or could not be checked. */
    strangerStatus: z.number().int().optional(),
    isRechecking: z.boolean(),
    /** Phones were paired at another address. */
    addressChanged: z.boolean(),
  }),
  devices: z.array(z.object({
    id: z.string(),
    name: z.string(),
    isLocal: z.boolean(),
    isOnline: z.boolean(),
    pushEnabled: z.boolean(),
    createdAt: z.number(),
    lastSeenAt: z.number().optional(),
    lastIp: z.string().optional(),
    lastIngress: IngressSchema.optional(),
    autoRevokeAt: z.number().optional(),
  })),
  lock: z.object({ isLocked: z.literal(true), lockedAt: z.number().optional(), by: LockActorSchema.optional(), isUnreadable: z.boolean(), isUnsaved: z.boolean() }).optional(),
  /** Turned back on, but not written down: a restart would lock it again. */
  releaseUnsaved: z.boolean(),
  isReleasing: z.boolean(),
  pairing: PairingSchema,
  /** Why a new code took a request's place. */
  pairingNotice: PairingEndSchema.optional(),
  telegram: z.object({
    hasToken: z.boolean(),
    /** The gateway's last report; absent while none is connected. */
    status: z.object({
      state: z.enum(["off", "tokenRequired", "connecting", "awaitingOwner", "connected", "reconnecting", "failed"]),
      account: PersonSchema.optional(),
      owner: PersonSchema.extend({ approvedAt: z.number() }).optional(),
      failure: z.enum(["unauthorized", "conflict", "rateLimited", "network", "invalidCredential", "failed"]).optional(),
      retryAt: z.number().optional(),
      candidates: z.array(PersonSchema),
    }).optional(),
    ownerLink: z.object({ url: z.string(), expiresAt: z.number() }).optional(),
    isRequestingLink: z.boolean(),
    linkUnavailable: z.enum(["hasOwner", "notConnected"]).optional(),
    isApproving: z.boolean(),
    approval: z.enum(["approved", "wrongCode", "expired", "exhausted", "noCandidate", "unavailable"]).optional(),
    /** `picky telegram-connect` waits for the user's answer. A new request has a new id. */
    confirmation: z.object({ id: z.number().int(), kind: z.enum(["turnOn", "replaceBot", "replaceBotAndTurnOn"]) }).optional(),
  }),
});
export type RemoteAccessState = z.infer<typeof RemoteAccessStateSchema>;

/**
 * Sent to a client that registered `remoteAccess`, before any session frame of its bootstrap, and again after every change. The snapshot
 * that answers a command carries that command's id, also when nothing changed, followed by the command's `ack`.
 */
export const RemoteAccessSnapshotEventSchema = EventBaseSchema.extend({
  type: z.literal("remoteAccessSnapshot"),
  commandId: z.string().optional(),
  /** Grows with every change; a restarted Host starts over. */
  revision: z.number().int().nonnegative(),
  state: RemoteAccessStateSchema,
});

/** This connection's recent activity, whole: apart from the snapshot because it is long and each window reads its own part. */
export const RemoteAccessActivityEventSchema = EventBaseSchema.extend({
  type: z.literal("remoteAccessActivity"),
  /** Newest first. `fields` is the audit log's line, which never holds a message text, a code, or a token. */
  entries: z.array(z.object({ id: z.string(), at: z.number(), action: z.string(), fields: z.record(z.string(), z.unknown()) })),
  hasMore: z.boolean(),
  isLoading: z.boolean(),
  deviceFilter: z.string().optional(),
});
export type RemoteActivity = Pick<z.infer<typeof RemoteAccessActivityEventSchema>, "entries" | "hasMore" | "isLoading" | "deviceFilter">;

/** An address for the client to open in the user's session. Those of `browser` and `telegram` work once: never log them. */
export const RemoteAccessOpenEventSchema = EventBaseSchema.extend({
  type: z.literal("remoteAccessOpen"),
  target: z.enum(["browser", "telegram", "tailscaleDownload"]),
  url: z.string(),
});

/** Something waits for the user while the page may not be in front: a sign on the app's icon and, where allowed, a banner. */
export const RemoteAccessAttentionEventSchema = EventBaseSchema.extend({
  type: z.literal("remoteAccessAttention"),
  attention: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("pairingRequested"), deviceName: z.string(), confirmCode: z.string() }),
    /** The request was answered or ended: its banner goes. */
    z.object({ kind: z.literal("pairingSettled") }),
    /** Locked while this Host was watching; a lock found on connecting is only in the snapshot. */
    z.object({ kind: z.literal("locked"), by: LockActorSchema.optional() }),
    z.object({ kind: z.literal("unlocked") }),
  ]),
});

/** `picky telegram-*` needs the user at the Remote access page. */
export const RemoteAccessPageRequestedEventSchema = EventBaseSchema.extend({ type: z.literal("remoteAccessPageRequested") });

/**
 * A phone or a messenger is about to send this to the main agent. The turn with this context id is remote: no cursor bubble, no speech, no
 * panel for it here (AGENTS.md, "Remote actions").
 */
export const RemoteMainInputEventSchema = EventBaseSchema.extend({
  type: z.literal("remoteMainInput"),
  contextId: z.string(),
  text: z.string(),
  channel: z.string().optional(),
});

/** A phone recorded something for its own message box: this client reads the file, answers with its words, and leaves the file to the Host. */
export const RemoteDictationRequestedEventSchema = EventBaseSchema.extend({
  type: z.literal("remoteDictationRequested"),
  requestId: z.string(),
  filePath: z.string(),
  mime: z.string(),
});
export type RemoteDictationRequest = Pick<z.infer<typeof RemoteDictationRequestedEventSchema>, "requestId" | "filePath" | "mime">;

export const RemoteAccessErrorCodeSchema = z.enum([
  "remoteAccessNotRegistered",
  /** Not the shape of a bot token. */
  "remoteAccessTokenInvalid",
  /** The system's secret store refused, or there is none. */
  "remoteAccessSecretNotSaved",
  "remoteAccessNotSent",
  "remoteAccessFailed",
]);
export type RemoteAccessErrorCode = z.infer<typeof RemoteAccessErrorCodeSchema>;

export const REMOTE_ACCESS_COMMAND_TYPES: ReadonlySet<string> = new Set(RemoteAccessCommandSchema.options.map((option) => option.shape.type.value as string));
