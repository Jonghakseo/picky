/**
 * The `/hub` socket: one Picky.app at a time (docs/remote-pwa-implementation.md 2).
 *
 * The hub owns the Host endpoint, the HUD overlay state, pairing, and the actions
 * that only the app can run. Everything a phone asks the Mac to do travels
 * through `gateway.request` and comes back as `hub.response`.
 */
import type { WebSocket } from "ws";
import {
  HubToGatewayMessageSchema,
  type GatewayToHubMessage,
  type HubRequest,
  type HubToGatewayMessage,
} from "../remote/hub-protocol.js";
import { errorMessage, logGateway } from "./log.js";
import { randomId } from "./storage.js";

export const HUB_REQUEST_TIMEOUT_MS = 20_000;
/** The Mac has to decode, transcribe and clean up; speech can take a while. */
export const DICTATION_TIMEOUT_MS = 120_000;

/**
 * This timer starts when the request leaves the gateway, while the Mac's
 * 120 s budget starts after it decodes the audio. With equal values the
 * gateway always gives up first and the phone sees `timeout` instead of the
 * transcript the Mac was about to send.
 */
export function hubRequestTimeoutMs(request: HubRequest): number {
  return request.type === "dictation.transcribe" ? DICTATION_TIMEOUT_MS + 30_000 : HUB_REQUEST_TIMEOUT_MS;
}

export type HubOverlay = Extract<HubToGatewayMessage, { type: "hub.overlay" }>;
export type HubConfig = Extract<HubToGatewayMessage, { type: "hub.config" }>;
export type HubHello = Extract<HubToGatewayMessage, { type: "hub.hello" }>;
export type HubHost = Extract<HubToGatewayMessage, { type: "hub.host" }>;
export type HubMessengerConfig = Extract<HubToGatewayMessage, { type: "hub.messenger.config" }>;
export type HubMessengerChannel = HubMessengerConfig["channel"];

export class HubRequestError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export interface HubLinkListener {
  onHello: (hello: HubHello) => void;
  onHost: (host: HubHost) => void;
  onOverlay: (overlay: HubOverlay) => void;
  onConfig: (config: HubConfig) => void;
  onPairingStart: () => void;
  onPairingCancel: () => void;
  onPairingDecision: (requestId: string, approve: boolean) => void;
  onLocalOpen: () => void;
  onRevoke: (deviceId: string) => void;
  onRemoteLockRelease: () => void;
  onRename: (deviceId: string, name: string) => void;
  onMessengerConfig: (config: HubMessengerConfig) => void;
  onMessengerApprove: (channel: HubMessengerChannel, code: string) => void;
  onMessengerResetOwner: (channel: HubMessengerChannel) => void;
  onMessengerOwnerLink: (channel: HubMessengerChannel) => void;
  onConnectionChange: (connected: boolean) => void;
}

interface PendingHubRequest {
  resolve: (data: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class HubLink {
  private socket?: WebSocket;
  private readonly pending = new Map<string, PendingHubRequest>();
  hello?: HubHello;
  config?: HubConfig;
  overlay?: HubOverlay;

  constructor(private readonly listener: HubLinkListener) {}

  get connected(): boolean {
    return this.socket !== undefined;
  }

  /** The connected app said it can do this (`hub.hello.features`). An app that predates the list can do none of them. */
  supports(feature: string): boolean {
    return this.hello?.features?.includes(feature) === true;
  }

  /** One hub at a time: a reconnecting app replaces the previous socket. */
  attach(socket: WebSocket): void {
    this.socket?.close(4409, "replaced by a newer hub connection");
    this.socket = socket;
    // What the old socket said it can do is not this one's: until the new hello, it can do nothing (pairing waits for it).
    this.hello = undefined;
    socket.on("message", (data) => this.handleMessage(data.toString()));
    socket.on("close", () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.hello = undefined;
      this.failPending(new HubRequestError("macOffline", "Picky on the Mac disconnected."));
      logGateway("hub disconnected");
      this.listener.onConnectionChange(false);
    });
    socket.on("error", (error) => logGateway("hub socket error", { error: errorMessage(error) }));
    this.listener.onConnectionChange(true);
  }

  send(message: GatewayToHubMessage): void {
    this.socket?.send(JSON.stringify(message));
  }

  /** `deviceId` is the phone the request runs for; undefined for the gateway's own questions. */
  async request(deviceId: string | undefined, request: HubRequest, timeoutMs = hubRequestTimeoutMs(request)): Promise<unknown> {
    if (!this.socket) throw new HubRequestError("macOffline", "Picky on the Mac is not connected.");
    const requestId = `req_${randomId(8)}`;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new HubRequestError("timeout", "The Mac did not answer in time."));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(requestId, { resolve, reject, timer });
      this.send({ type: "gateway.request", requestId, ...(deviceId ? { deviceId } : {}), request });
    });
  }

  private handleMessage(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      logGateway("hub message rejected", { reason: "invalid json" });
      return;
    }
    const result = HubToGatewayMessageSchema.safeParse(parsed);
    if (!result.success) {
      logGateway("hub message rejected", { reason: "schema", type: typeof parsed === "object" && parsed && "type" in parsed ? String((parsed as { type: unknown }).type) : "unknown" });
      return;
    }
    this.dispatch(result.data);
  }

  private dispatch(message: HubToGatewayMessage): void {
    switch (message.type) {
      case "hub.hello":
        this.hello = message;
        this.listener.onHello(message);
        return;
      case "hub.host":
        this.listener.onHost(message);
        return;
      case "hub.overlay":
        this.overlay = message;
        this.listener.onOverlay(message);
        return;
      case "hub.config":
        this.config = message;
        this.listener.onConfig(message);
        return;
      case "hub.pairing.start":
        this.listener.onPairingStart();
        return;
      case "hub.pairing.cancel":
        this.listener.onPairingCancel();
        return;
      case "hub.pairing.decision":
        this.listener.onPairingDecision(message.requestId, message.approve);
        return;
      case "hub.localOpen.start":
        this.listener.onLocalOpen();
        return;
      case "hub.devices.revoke":
        this.listener.onRevoke(message.deviceId);
        return;
      case "hub.remoteLock.release":
        this.listener.onRemoteLockRelease();
        return;
      case "hub.devices.rename":
        this.listener.onRename(message.deviceId, message.name);
        return;
      case "hub.messenger.config":
        this.listener.onMessengerConfig(message);
        return;
      case "hub.messenger.approve":
        this.listener.onMessengerApprove(message.channel, message.code);
        return;
      case "hub.messenger.resetOwner":
        this.listener.onMessengerResetOwner(message.channel);
        return;
      case "hub.messenger.ownerLink":
        this.listener.onMessengerOwnerLink(message.channel);
        return;
      case "hub.response":
        this.settle(message);
        return;
    }
  }

  private settle(message: Extract<HubToGatewayMessage, { type: "hub.response" }>): void {
    const pending = this.pending.get(message.requestId);
    if (!pending) return;
    this.pending.delete(message.requestId);
    clearTimeout(pending.timer);
    if (message.ok) pending.resolve(message.data);
    else pending.reject(new HubRequestError(message.error.code, message.error.message));
  }

  private failPending(error: Error): void {
    for (const [requestId, pending] of this.pending) {
      this.pending.delete(requestId);
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }
}
