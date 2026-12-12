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
  RemotePushPreferences,
  RemotePushSubscription,
  RemoteServerMessage,
  RemoteUploadResponse,
} from "../../../src/remote/protocol";

export type ConnectionStatus = "connecting" | "open" | "offline";

export interface TransportHandlers {
  message(message: RemoteServerMessage): void;
  status(status: ConnectionStatus): void;
}

export type PairOutcome =
  | { ok: true }
  | { ok: false; reason: "invalid" | "expired" | "exhausted" | "macOffline" | "failed" }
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
  unpair(): Promise<void>;

  upload(file: Blob, name: string): Promise<RemoteUploadResponse>;
  uploadUrl(uploadId: string): string;
  dictate(audio: Blob): Promise<RemoteDictationResponse>;

  fileMeta(roomId: string, path: string): Promise<RemoteFileMetaResponse>;
  fileUrl(roomId: string, path: string): string;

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
