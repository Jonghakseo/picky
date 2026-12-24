/**
 * The Host's end of the gateway's `/hub` socket, for a Host that drives remote access itself. A port of
 * `Picky/Remote/PickyRemoteHubClient.swift`: loopback only, the token in a header, reconnecting.
 */
import WebSocket from "ws";
import type { GatewayToHubMessage, HubToGatewayMessage } from "../../remote/hub-protocol.js";

export const HUB_RECONNECT_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000, 10_000] as const;
/** The gateway takes one hub at a time and closes the older one with this code (`gateway/hub-link.ts`). */
const REPLACED_CLOSE_CODE = 4409;

export interface HubTransport {
  onMessage: (message: GatewayToHubMessage) => void;
  onConnectedChange: (connected: boolean) => void;
  connect(url: string, token: string): void;
  disconnect(): void;
  /** Dropped while not connected: the next connection is sent the whole state. */
  send(message: HubToGatewayMessage): void;
}

export class HubClient implements HubTransport {
  onMessage: (message: GatewayToHubMessage) => void = () => undefined;
  onConnectedChange: (connected: boolean) => void = () => undefined;
  private target?: { url: string; token: string };
  private socket?: WebSocket;
  private timer?: NodeJS.Timeout;
  private attempt = 0;
  private connected = false;

  connect(url: string, token: string): void {
    this.target = { url, token };
    this.attempt = 0;
    this.open();
  }

  disconnect(): void {
    this.target = undefined;
    this.dropSocket();
  }

  send(message: HubToGatewayMessage): void {
    if (this.connected) this.socket?.send(JSON.stringify(message));
  }

  private open(): void {
    // A reconnect still waiting would open a second socket behind this one, and the gateway keeps only the newest.
    this.dropSocket();
    if (!this.target) return;
    const socket = new WebSocket(this.target.url, { headers: { Authorization: `Bearer ${this.target.token}` } });
    this.socket = socket;
    socket.on("message", (data) => {
      if (this.socket !== socket) return;
      // The gateway speaks first. An open socket alone says nothing: a refused upgrade and a dead port look the same until then.
      this.attempt = 0;
      this.setConnected(true);
      const message = parseMessage(data.toString());
      if (message) this.onMessage(message);
    });
    // `close` follows every error and does the work.
    socket.on("error", () => undefined);
    socket.on("close", (code) => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.setConnected(false);
      // Another hub took over: fighting for the place would cut both off in turns.
      if (code !== REPLACED_CLOSE_CODE) this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    const delay = HUB_RECONNECT_DELAYS_MS[Math.min(this.attempt, HUB_RECONNECT_DELAYS_MS.length - 1)];
    this.attempt += 1;
    this.timer = setTimeout(() => this.open(), delay);
    this.timer.unref();
  }

  private dropSocket(): void {
    clearTimeout(this.timer);
    const { socket } = this;
    this.socket = undefined;
    socket?.terminate();
    this.setConnected(false);
  }

  private setConnected(connected: boolean): void {
    if (this.connected === connected) return;
    this.connected = connected;
    this.onConnectedChange(connected);
  }
}

function parseMessage(text: string): GatewayToHubMessage | undefined {
  try {
    const value = JSON.parse(text) as { type?: unknown } | null;
    return typeof value?.type === "string" ? (value as GatewayToHubMessage) : undefined;
  } catch {
    return undefined;
  }
}
