/**
 * What the store needs from the outside world. Two implementations: the real
 * gateway (`gateway-transport.ts`) and the in-browser fixtures used by
 * `?demo=1` (`../demo/demo-transport.ts`).
 */
import type {
  RemoteClientMessage,
  RemoteDictationResponse,
  RemoteFileMetaResponse,
  RemoteMeResponse,
  RemotePairWaitResponse,
  RemotePushPreferences,
  RemotePushSubscription,
  RemoteServerMessage,
  RemoteUploadResponse,
} from "../../../src/remote/protocol";

export type ConnectionStatus = "connecting" | "open" | "offline";

export interface TransportHandlers {
  message(message: RemoteServerMessage): void;
  /**
   * `opened`, with "open": the rooms the gateway opened from the socket's address (`opening`), so they are not opened
   * again on the socket.
   */
  status(status: ConnectionStatus, reason?: "pongTimeout", opened?: readonly string[]): void;
  /**
   * What the store sends first on a new socket after `hello`: `room.open` for each room it has open. The gateway
   * transport carries them in the socket's address (`REMOTE_OPENING_PARAM`), so the rooms arrive with the socket.
   */
  opening?(): RemoteClientMessage[];
}

/** A right code the Mac is asked to confirm (`/api/pair` 202). The ticket lives in memory only: a reload starts over. */
export interface PendingPairing {
  ticket: string;
  confirmCode: string;
  expiresAt: string;
}

/** How the pairing screen follows a pending pairing; the real one is `app/pair-approval.ts`, loaded with the screen. */
export interface PairApprovalClient {
  /** Held until the Mac answers or the gateway says to ask again; `failed` when the network did not answer. */
  wait(ticket: string): Promise<RemotePairWaitResponse | { state: "failed" }>;
  /** Gives the request up. `leaving`: the page is going away, so it must still reach the gateway. */
  cancel(ticket: string, leaving?: boolean): void;
}

export type PairOutcome =
  | { ok: true }
  | { ok: false; reason: "pending"; approval: PendingPairing }
  /** `taken`: the code of the request waiting on the Mac, entered again (another device typed it first). */
  | { ok: false; reason: "invalid" | "expired" | "exhausted" | "macOffline" | "failed" | "taken" }
  /** The gateway's per-IP lockout; `retryAfterSeconds` is how long it has left, when the gateway said. */
  | { ok: false; reason: "locked"; retryAfterSeconds?: number };

export interface Transport {
  /** Opens the socket and keeps it open (reconnecting) until `stop`. */
  start(handlers: TransportHandlers): void;
  stop(): void;
  /** Dropped silently while the socket is down; the store replays what matters on reconnect. */
  send(message: RemoteClientMessage): void;
  /** Connects now instead of waiting out the backoff, replacing a socket that no longer answers. */
  reconnectNow?(): void;

  me(): Promise<RemoteMeResponse>;
  pair(code: string, deviceName: string): Promise<PairOutcome>;
  /** Only the demo's fake Mac sets this; the gateway's client arrives with the pairing screen. */
  pairApproval?: PairApprovalClient;
  unpair(): Promise<void>;
  /** Locks remote access for every device (`POST /api/lock`); `unavailable` while the Mac's app could not turn it back on. */
  lockRemote(): Promise<"locked" | "lockedUnsaved" | "unavailable" | "failed">;

  upload(file: Blob, name: string): Promise<RemoteUploadResponse>;
  uploadUrl(uploadId: string): string;
  dictate(audio: Blob): Promise<RemoteDictationResponse>;

  fileMeta(roomId: string, path: string): Promise<RemoteFileMetaResponse>;
  fileUrl(roomId: string, path: string, meta?: RemoteFileMetaResponse): string;

  pushSubscribe(subscription: RemotePushSubscription): Promise<void>;
  /** Pass the endpoint while the browser still has it; without one the gateway drops every subscription of this device. */
  pushUnsubscribe(endpoint?: string): Promise<void>;
  pushTest(): Promise<void>;
  /** This device's push choices (`whileMacInUse`: Pickle pushes also while someone uses the Mac). */
  pushPreferences(): Promise<RemotePushPreferences>;
  setPushPreferences(preferences: RemotePushPreferences): Promise<RemotePushPreferences>;
}

export class TransportError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** On a 429 from the gateway's lockout: seconds until it lifts. */
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "TransportError";
  }
}
