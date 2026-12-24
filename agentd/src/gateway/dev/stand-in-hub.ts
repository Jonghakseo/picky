/**
 * A Node stand-in for the Mac hub, used by `pnpm --dir agentd run dev:remote`
 * (docs/remote-pwa-implementation.md 5).
 *
 * It speaks the real `hub-protocol.ts` contract against a mock-runtime agentd,
 * so the gateway and the PWA can be exercised end to end without Picky.app and
 * without touching the user's running daemon.
 *
 * It talks to a real Host (`host-process.ts`) the way the app does: the gateway gets
 * the Host's session endpoint in `hub.host`, and Pickles run in child daemons the
 * Host spawns and releases on its lifecycle socket.
 */
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { HUB_PROTOCOL_VERSION, type GatewayToHubMessage, type HubRequest, type MessengerChannelStatus, type MessengerOwnerLinkAnswer } from "../../remote/hub-protocol.js";
import { PICKLE_CREATE_COMMAND_TIMEOUT_MS } from "../command-executor.js";
import { DaemonLink } from "../daemon-link.js";
import { randomId } from "../storage.js";
import { HostControl, type DevHost } from "./host-process.js";

export interface StandInHubOptions {
  gatewayUrl: string;
  hubToken: string;
  /** The running Host: its session endpoint is what the gateway connects to. */
  host: DevHost;
  /** The session endpoint URL reported to the gateway; defaults to the Host's. A test puts a proxy here. */
  gatewayHostUrl?: string;
  /** The token the Host and its daemons share. */
  daemonToken: string;
  publicUrl?: string;
  cwd: string;
  print: (line: string) => void;
  /**
   * Answers `main.*` requests instead of the daemon. The mock runtime has no main agent, so a test that needs the
   * main conversation to answer stands in for it here.
   */
  mainRequests?: (request: Extract<HubRequest, { type: "main.send" | "main.abort" | "main.answer" | "main.new" }>) => Promise<unknown>;
}

const DICTATION_DEMO_TEXT = "받아쓰기 데모 문장이에요";

export class StandInHub {
  private socket?: WebSocket;
  private readonly sessionIds = new Set<string>();
  private readonly archived = new Set<string>();
  /** The hub's own subscriber on the Host's session endpoint; the Host routes each command by session. */
  private readonly daemon: DaemonLink;
  private control?: HostControl;
  private overlayTimer?: NodeJS.Timeout;
  private localOpenWaiters: Array<(url: string) => void> = [];
  /** The last device list the gateway published. */
  devices: Array<{ id: string; name: string; local?: boolean }> = [];
  /** Every messenger status and approval result the gateway sent, oldest first. */
  readonly messengerStatuses: MessengerChannelStatus[] = [];
  readonly messengerApprovals: string[] = [];
  private ownerLinkWaiters: Array<(answer: MessengerOwnerLinkAnswer) => void> = [];

  constructor(private readonly options: StandInHubOptions) {
    this.daemon = new DaemonLink(options.host.url, options.daemonToken, {
      onSnapshot: (frame) => {
        this.sessionIds.add(frame.sessionId);
        this.noteArchived(frame.sessionId, frame.projection.archived === true);
        this.scheduleOverlay();
      },
      onTransaction: (frame) => {
        for (const mutation of frame.mutations) {
          if (mutation.type === "metaPatch" && mutation.patch.archived !== undefined) this.noteArchived(frame.sessionId, mutation.patch.archived === true);
        }
        this.scheduleOverlay();
      },
      onEvent: () => {},
      onConnectionChange: (connected) => {
        if (connected) this.options.print("stand-in hub: daemon link ready");
      },
    }, "dev-host");
  }

  async start(): Promise<void> {
    this.control = await HostControl.connect(this.options.host.url, this.options.daemonToken);
    this.daemon.start();
    this.connect();
  }

  /** The Host stops every Pickle daemon with it, so nothing is released one by one here. */
  stop(): void {
    if (this.overlayTimer) clearTimeout(this.overlayTimer);
    this.daemon.stop();
    this.control?.close();
    this.socket?.close();
  }

  /** Asks the gateway for a pairing code, like the Mac's "connect a phone" sheet. */
  startPairing(): void {
    this.send({ type: "hub.pairing.start" });
  }

  /** Sends `hub.config` again, as the app does when its address or dictation changes. */
  sendConfig(config: { publicUrl?: string }): void {
    this.send({ type: "hub.config", ...(config.publicUrl ? { publicUrl: config.publicUrl } : {}), dictation: { available: true } });
  }

  /** Like the Hub's messenger row: the token and switches the app keeps, sent to the gateway. */
  configureMessenger(config: { enabled: boolean; credential?: string; pickles?: boolean; whileMacInUse?: boolean }): void {
    this.send({
      type: "hub.messenger.config",
      channel: "telegram",
      enabled: config.enabled,
      ...(config.credential ? { credential: config.credential } : {}),
      notifications: { pickles: config.pickles ?? true, whileMacInUse: config.whileMacInUse ?? false },
    });
  }

  approveMessenger(code: string): void {
    this.send({ type: "hub.messenger.approve", channel: "telegram", code });
  }

  /** Like the Hub's "Connect in Telegram": resolves with the owner link, or why there is none. */
  requestMessengerOwnerLink(): Promise<MessengerOwnerLinkAnswer> {
    return new Promise((resolve) => {
      this.ownerLinkWaiters.push(resolve);
      this.send({ type: "hub.messenger.ownerLink", channel: "telegram" });
    });
  }

  resetMessengerOwner(): void {
    this.send({ type: "hub.messenger.resetOwner", channel: "telegram" });
  }

  /** Like "Open in browser" on the Mac: resolves with the one-time loopback link. */
  openLocalBrowser(): Promise<string> {
    return new Promise((resolve) => {
      this.localOpenWaiters.push(resolve);
      this.send({ type: "hub.localOpen.start" });
    });
  }

  /** Creates demo Pickles so the room list and a conversation are not empty. */
  async seed(prompts: readonly string[]): Promise<void> {
    for (const prompt of prompts) {
      const sessionId = await this.createPickle(this.options.cwd);
      await this.daemon.send({ type: "followUp", sessionId, text: prompt });
      this.options.print(`stand-in hub: seeded ${sessionId}`);
    }
  }

  /**
   * Ends a seeded Pickle's turn. The mock runtime never finishes one on its own,
   * so this runs manual compaction, which settles the session as completed the
   * way a real turn ends; its daemon then marks the Pickle unread.
   */
  async settle(sessionId: string): Promise<void> {
    await this.daemon.send({ type: "followUp", sessionId, text: "/compact" });
  }

  /**
   * The app learns an archive from the projection whoever made it (the phone archives through the Host), keeps the Pickle in its
   * archived list, and releases the archived Pickle's child daemon; a restore moves it back.
   */
  private noteArchived(sessionId: string, archived: boolean): void {
    if (!archived) {
      this.archived.delete(sessionId);
      return;
    }
    if (this.archived.has(sessionId)) return;
    this.archived.add(sessionId);
    void this.releaseChild(sessionId).catch((error) => this.options.print(`stand-in hub: release of ${sessionId} failed ${String(error)}`));
  }

  private connect(): void {
    const socket = new WebSocket(`${this.options.gatewayUrl}/hub`, {
      headers: { Authorization: `Bearer ${this.options.hubToken}` },
    });
    this.socket = socket;
    socket.on("open", () => this.announce());
    socket.on("message", (data) => void this.handle(data.toString()));
    socket.on("error", (error) => this.options.print(`stand-in hub: socket error ${String(error)}`));
    socket.on("close", () => this.options.print("stand-in hub: disconnected"));
  }

  private send(message: Record<string, unknown>): void {
    this.socket?.send(JSON.stringify(message));
  }

  private announce(): void {
    this.send({ type: "hub.hello", protocolVersion: HUB_PROTOCOL_VERSION, appVersion: "dev", macName: "Dev Mac" });
    this.sendHost();
    this.send({
      type: "hub.config",
      ...(this.options.publicUrl ? { publicUrl: this.options.publicUrl } : {}),
      dictation: { available: true },
    });
    this.sendOverlay();
  }

  private scheduleOverlay(): void {
    if (this.overlayTimer) return;
    this.overlayTimer = setTimeout(() => {
      this.overlayTimer = undefined;
      this.sendOverlay();
    }, 300);
    this.overlayTimer.unref?.();
  }

  private sendOverlay(): void {
    const active = [...this.sessionIds].filter((id) => !this.archived.has(id));
    this.send({
      type: "hub.overlay",
      activeSessionIds: active,
      archivedSessionIds: [...this.archived],
      groups: active.length > 0 ? [{ id: "group-dev", name: "데모", color: "blue", memberIds: active.slice(0, 1) }] : [],
      folders: { pinned: [this.options.cwd], recent: [this.options.cwd] },
    });
  }

  private async handle(raw: string): Promise<void> {
    let message: GatewayToHubMessage;
    try {
      message = JSON.parse(raw) as GatewayToHubMessage;
    } catch {
      return;
    }
    if (message.type === "gateway.pairing") {
      // One line only: the startup summary in dev-stack.ts owns the readable
      // block, and this fires again whenever a new code is issued.
      this.options.print(`stand-in hub: pairing code ${message.code}${message.url ? ` (${message.url})` : ""}`);
      return;
    }
    if (message.type === "gateway.pairing.ended") {
      this.options.print(`stand-in hub: pairing ended (${message.reason}${message.deviceName ? `, ${message.deviceName}` : ""})`);
      return;
    }
    if (message.type === "gateway.devices") {
      this.devices = message.devices;
      this.options.print(`stand-in hub: ${message.devices.length} paired device(s)`);
      return;
    }
    if (message.type === "gateway.localOpen") {
      this.localOpenWaiters.shift()?.(message.url);
      this.options.print(`stand-in hub: open ${message.url}`);
      return;
    }
    if (message.type === "gateway.messenger.status") {
      this.messengerStatuses.push(message.status);
      return;
    }
    if (message.type === "gateway.messenger.approval") {
      this.messengerApprovals.push(message.result);
      return;
    }
    if (message.type === "gateway.messenger.ownerLink") {
      const { type: _type, channel: _channel, ...answer } = message;
      this.ownerLinkWaiters.shift()?.(answer as MessengerOwnerLinkAnswer);
      return;
    }
    if (message.type !== "gateway.request") return;
    await this.answer(message.requestId, message.request);
  }

  private async answer(requestId: string, request: HubRequest): Promise<void> {
    try {
      const data = await this.run(request);
      this.send({ type: "hub.response", requestId, ok: true, ...(data !== undefined ? { data } : {}) });
    } catch (error) {
      this.send({
        type: "hub.response",
        requestId,
        ok: false,
        error: { code: "failed", message: error instanceof Error ? error.message : String(error) },
      });
    }
  }

  private async run(request: HubRequest): Promise<unknown> {
    if (this.options.mainRequests && (request.type === "main.send" || request.type === "main.abort" || request.type === "main.answer" || request.type === "main.new")) {
      return this.options.mainRequests(request);
    }
    switch (request.type) {
      case "main.send":
        // The mock runtime has no main agent, so this is the daemon's plain
        // submit path with a context that carries no screen capture.
        await this.daemon.send({ type: "routeTask", context: { ...this.context(request.text), ...(request.contextId ? { id: request.contextId } : {}) } });
        return undefined;
      case "main.abort":
        await this.daemon.send({ type: "abortMainAgent" });
        return undefined;
      case "main.answer":
        await this.daemon.send({ type: "answerMainExtensionUi", requestId: request.requestId, value: request.value });
        return undefined;
      case "main.new":
        // The app's New conversation control resets the main agent's session.
        await this.daemon.send({ type: "resetMainAgent" });
        return undefined;
      case "dictation.transcribe":
        return { text: DICTATION_DEMO_TEXT };
      case "mac.presence":
        // Nobody sits at a stand-in Mac, so every push in the dev harness goes out.
        return { idleSeconds: 3600, locked: true };
    }
  }

  /**
   * Seeds a demo Pickle the way the app does: pick the id and send the creation command, which names its session. The Host
   * starts that session's child, holds the command until the child is ready, and delivers it there. The phone's own new Pickle
   * does not come here: the gateway sends it to the Host itself.
   */
  private async createPickle(cwd: string): Promise<string> {
    const sessionId = `session-${randomUUID()}`;
    await this.waitForDaemonLink();
    await this.daemon.send({ type: "createEmptyPickleSession", sessionId, context: this.context(undefined, cwd) }, PICKLE_CREATE_COMMAND_TIMEOUT_MS);
    this.sessionIds.add(sessionId);
    this.sendOverlay();
    this.options.print(`stand-in hub: ${sessionId} runs in a child daemon the Host started`);
    return sessionId;
  }

  /** Mirrors the app: ask the Host which generation of the child runs, kill it, and the Host answers once the process is gone. */
  private async releaseChild(sessionId: string): Promise<void> {
    const control = this.control;
    if (!control) return;
    const listed = await control.request({ type: "listPickleDaemons" });
    const running = (listed.children as Array<{ sessionId: string; generation: number }> | undefined)?.find((child) => child.sessionId === sessionId);
    if (!running) return;
    await control.request({ type: "releasePickleDaemon", sessionId, generation: running.generation });
    this.options.print(`stand-in hub: released the child daemon of ${sessionId}`);
  }

  private sendHost(): void {
    this.send({ type: "hub.host", token: this.options.daemonToken, url: this.options.gatewayHostUrl ?? this.options.host.url });
  }

  private async waitForDaemonLink(): Promise<void> {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (this.daemon.connected) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("the Host's session endpoint never accepted the hub's socket");
  }

  private context(transcript: string | undefined, cwd = this.options.cwd): Record<string, unknown> {
    return {
      id: `dev-${randomId(6)}`,
      source: "text",
      capturedAt: new Date().toISOString(),
      ...(transcript ? { transcript } : {}),
      cwd,
      screenshots: [],
      inkMarks: [],
      warnings: [],
    };
  }
}
