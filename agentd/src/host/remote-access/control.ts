/**
 * Remote access driven by the Host, for a client that has no Mac app (Windows). A port of `Picky/Remote/PickyRemoteAccessController.swift`:
 * the end of the gateway's hub socket, what the Remote access page draws, and what its buttons do.
 *
 * `supervisor.ts` runs the gateway and `cloudflared` from the settings file as it does for the Mac's background Host; this class adds what the Mac
 * app does around them. It exists only in a Host that owns the app settings (`PICKY_HOST_APP_SETTINGS=host`), which the Mac app never
 * asks for, so the gateway never has two hubs.
 *
 * Pairing codes, one-time links and the bot token pass through here. Nothing in this folder logs a message, a state, or a command.
 */
import type { AppSettings } from "../../features/app-settings/catalog.generated.js";
import type { MessengerAppControlAction, MessengerControlRequest, MessengerControlSnapshot } from "../../features/app-control/schema.js";
import type { HostRemoteAccessState } from "../../remote/host-remote-access.js";
import { HUB_PROTOCOL_VERSION, type GatewayToHubMessage, type HubDevice, type HubRemoteLockActor, type HubRequest } from "../../remote/hub-protocol.js";
import { tailscaleDownloadUrl } from "../../platform/tailscale.js";
import type { z } from "zod";
import type { RemoteAccessAttentionEventSchema, RemoteAccessCommand, RemoteAccessErrorCode, RemoteAccessOpenEventSchema, RemoteAccessState, RemoteDictationRequest, RemoteMainInputEventSchema } from "../remote-access-protocol.js";
import type { HubTransport } from "./hub-client.js";
import { PhoneDictation } from "./phone-dictation.js";
import type { ReachabilityCheck } from "./reachability.js";
import { normalizedPublicUrl, needsGateway, type RemoteAccessSettings } from "./settings.js";
import { TailscaleEntrance } from "./tailscale-entrance.js";
import type { TailscaleRunner } from "./tailscale.js";
import { TelegramChannel, type TelegramTimeouts, type TokenStore } from "./telegram-channel.js";
import { TunnelAddress, type AddressMemory } from "./tunnel-address.js";

export type RemoteSettings = AppSettings["remoteAccess"];
type EventBody<Schema extends z.ZodType> = Omit<z.infer<Schema>, "id" | "protocolVersion" | "timestamp" | "type">;
export type RemoteAttention = EventBody<typeof RemoteAccessAttentionEventSchema>["attention"];
export type RemoteOpen = EventBody<typeof RemoteAccessOpenEventSchema>;
export type RemoteMainInput = EventBody<typeof RemoteMainInputEventSchema>;

/** One desktop connection that registered `remoteAccess`. */
export interface RemoteAccessClient {
  sendRemoteAccessSnapshot(state: RemoteAccessState, revision: number, commandId?: string): void;
  sendRemoteAccessOpen(open: RemoteOpen): void;
  sendRemoteAccessAttention(attention: RemoteAttention): void;
  sendRemoteAccessPageRequested(): void;
  sendRemoteMainInput(input: RemoteMainInput): void;
  sendRemoteDictation(request: RemoteDictationRequest): void;
}

/** The gateway and the tunnel this Host runs (`HostRemoteAccess`). */
export interface RemoteProcesses {
  readonly hubToken: string;
  state(): HostRemoteAccessState;
  /** Reads the settings file now instead of on the next round. */
  poll(): void;
  restartGateway(): void;
  restartTunnel(): void;
}

export interface HostRemoteControlOptions {
  /** `<app support>/Remote`. */
  directory: string;
  settings: RemoteSettings;
  isBackground: boolean;
  appVersion: string;
  computerName: string;
  /** The name the user gave the main agent. */
  mainAgentName: () => Promise<string | undefined>;
  changeSettings: (changes: { path: string[]; value: string | boolean }[]) => Promise<void>;
  hub: HubTransport;
  tailscale: TailscaleRunner;
  checkReachability: ReachabilityCheck;
  addressMemory: AddressMemory;
  tokens: TokenStore;
  readClipboard: () => Promise<string | undefined>;
  telegramAppInstalled: () => Promise<boolean>;
  /** Runs what a phone or a messenger asked of the main agent. Rejects with an error that may carry a `code`. */
  runRequest: (request: HubRequest, announce: (input: RemoteMainInput) => void) => Promise<unknown>;
  telegramTimeouts?: Partial<TelegramTimeouts>;
  /** How long "Open in browser" waits for its link. */
  openBrowserTimeoutMs?: number;
}

/** A refusal with the code of `RemoteAccessErrorCodeSchema`. */
export class RemoteAccessCommandError extends Error {
  constructor(readonly code: RemoteAccessErrorCode, message: string) {
    super(message);
  }
}

/** Ends of a request that made no device: a new code follows at once, with the reason above it. */
const RETRIED_ENDS: ReadonlySet<string> = new Set(["rejected", "approvalExpired", "withdrawn", "unclaimed"]);

export class HostRemoteControl {
  private readonly clients = new Set<RemoteAccessClient>();
  private settings: RemoteSettings;
  private processes?: RemoteProcesses;
  private processState: RemoteAccessState["gateway"] = { kind: "stopped" };
  /** The running gateway is of another build than this Host. */
  private isMismatched = false;
  private tunnel: RemoteAccessState["quickTunnel"]["state"] = { kind: "stopped" };
  private isHubConnected = false;
  private devices: RemoteAccessState["devices"] = [];
  private pairing: RemoteAccessState["pairing"] = { kind: "idle" };
  private pairingNotice?: RemoteAccessState["pairingNotice"];
  private lock?: RemoteAccessState["lock"];
  private releaseUnsaved = false;
  private isReleasing = false;
  /** This connection already heard the lock's state, so a later lock is news and not the state found on connecting. */
  private hasHeardLock = false;
  /** Who asked for the browser link: only that client gets it. */
  private browserRequest?: { client: RemoteAccessClient; timer: NodeJS.Timeout };
  private agentName?: string;
  private revision = 0;
  private published = "";
  private isPublishScheduled = false;
  private stopped = false;
  private readonly tailscale: TailscaleEntrance;
  private readonly address: TunnelAddress;
  private readonly telegram: TelegramChannel;
  private readonly dictation = new PhoneDictation(() => this.sendConfig());

  constructor(private readonly options: HostRemoteControlOptions) {
    this.settings = options.settings;
    const onChange = (): void => this.changed();
    this.tailscale = new TailscaleEntrance({ runner: options.tailscale, directory: options.directory, settings: () => this.settings, onChange: () => this.entranceChanged() });
    this.address = new TunnelAddress(options.checkReachability, options.addressMemory, onChange);
    this.telegram = new TelegramChannel({
      tokens: options.tokens,
      settings: () => this.settings.telegram,
      setEnabled: (enabled) => options.changeSettings([{ path: ["remoteAccess", "telegram", "enabled"], value: enabled }]),
      gateway: () => (this.gateway.kind === "running" || this.gateway.kind === "failed" ? this.gateway.kind : "other"),
      isHubConnected: () => this.isHubConnected,
      send: (message) => options.hub.send(message),
      showPage: () => {
        for (const client of this.clients) client.sendRemoteAccessPageRequested();
        return this.clients.size > 0;
      },
      readClipboard: options.readClipboard,
      openInApp: async (url) => {
        const [client] = this.clients;
        if (!client || !(await options.telegramAppInstalled())) return false;
        client.sendRemoteAccessOpen({ target: "telegram", url });
        return true;
      },
      onChange,
      ...(options.telegramTimeouts ? { timeouts: options.telegramTimeouts } : {}),
    });
    options.hub.onMessage = (message) => this.handle(message);
    options.hub.onConnectedChange = (connected) => this.hubChanged(connected);
  }

  /** Called before the Host starts the gateway and the tunnel; what they do comes through `processesChanged`. */
  start(processes: RemoteProcesses): void {
    this.processes = processes;
    // Only a Serve entry with a receipt can be cleaned up after a restart; one from anywhere else is never adopted.
    if (this.settings.enabled && this.settings.entrance === "cloudflare") void this.tailscale.releaseServe(this.settings.port);
  }

  stop(): void {
    this.stopped = true;
    this.options.hub.disconnect();
    this.address.stop();
    this.telegram.stop();
    this.dictation.stop();
    this.finishBrowserRequest();
    this.clients.clear();
  }

  // MARK: Clients

  attach(client: RemoteAccessClient): void {
    if (this.clients.has(client)) return;
    this.publish();
    this.clients.add(client);
    client.sendRemoteAccessSnapshot(this.state(), this.revision);
  }

  detach(client: RemoteAccessClient): void {
    this.clients.delete(client);
    this.dictation.detach(client);
    if (this.browserRequest?.client === client) this.finishBrowserRequest();
  }

  /** Runs one command and sends the client the state after it. Rejects with a `RemoteAccessCommandError` when it was refused. */
  async handleCommand(client: RemoteAccessClient, command: RemoteAccessCommand): Promise<void> {
    try {
      await (this.actions[command.type] as (command: RemoteAccessCommand, client: RemoteAccessClient) => void | Promise<void>)(command, client);
    } finally {
      this.publish(client);
      client.sendRemoteAccessSnapshot(this.state(), this.revision, command.id);
    }
  }

  /** `picky telegram-*`. Rejects with an error that carries the command line's code. */
  controlMessenger(action: MessengerAppControlAction, request: MessengerControlRequest): Promise<MessengerControlSnapshot> {
    return this.telegram.control(action, request);
  }

  private readonly actions: { [Type in RemoteAccessCommand["type"]]: (command: Extract<RemoteAccessCommand, { type: Type }>, client: RemoteAccessClient) => void | Promise<void> } = {
    getRemoteAccess: () => undefined,
    restartRemoteGateway: () => { if (needsGateway(readable(this.settings))) this.processes?.restartGateway(); },
    openRemoteInBrowser: (_command, client) => this.openInBrowser(client),
    recheckRemoteTools: () => {
      // A running tunnel is left alone: starting it again would change the phones' address.
      if (this.settings.entrance === "tailscale") void this.tailscale.refresh();
      else if (this.settings.entrance === "cloudflare" && this.tunnel.kind === "notInstalled") this.processes?.restartTunnel();
    },
    recheckTailscale: () => void this.tailscale.refresh(),
    openTailscaleApp: () => this.tailscale.openApp(),
    openTailscaleDownload: (_command, client) => client.sendRemoteAccessOpen({ target: "tailscaleDownload", url: tailscaleDownloadUrl() }),
    setTailscaleServe: ({ enabled }) => void this.tailscale.setServe(enabled),
    restartQuickTunnel: () => this.processes?.restartTunnel(),
    recheckQuickTunnel: () => this.address.recheck(),
    dismissQuickTunnelChange: () => this.address.settleChange(),
    releaseRemoteLock: () => {
      if (!this.isHubConnected || !this.lock) return;
      this.isReleasing = true;
      this.options.hub.send({ type: "hub.remoteLock.release" });
    },
    revokeRemoteDevice: ({ deviceId }) => this.options.hub.send({ type: "hub.devices.revoke", deviceId }),
    renameRemoteDevice: ({ deviceId, name }) => {
      // The gateway refuses a longer one without a word.
      const trimmed = name.trim().slice(0, 60);
      if (trimmed !== "") this.options.hub.send({ type: "hub.devices.rename", deviceId, name: trimmed });
    },
    startRemotePairing: () => this.startPairing(),
    decideRemotePairing: ({ requestId, approve }) => this.decidePairing(requestId, approve),
    closeRemotePairing: () => this.closePairing(),
    saveTelegramToken: async ({ token }) => {
      const result = await this.telegram.saveToken(token);
      if (result === "invalid") throw new RemoteAccessCommandError("remoteAccessTokenInvalid", "That is not a Telegram bot token.");
      if (result === "refused") throw new RemoteAccessCommandError("remoteAccessSecretNotSaved", "The token could not be saved in the system's secret store.");
    },
    removeTelegramToken: async () => {
      if (!(await this.telegram.removeToken())) throw new RemoteAccessCommandError("remoteAccessSecretNotSaved", "The token could not be removed from the system's secret store.");
    },
    requestTelegramOwnerLink: () => this.telegram.requestLink(),
    openTelegramOwnerLink: (_command, client) => {
      const url = this.telegram.linkToOpen();
      if (url !== undefined) client.sendRemoteAccessOpen({ target: "telegram", url });
    },
    approveTelegramOwner: ({ code }) => {
      if (!this.telegram.approve(code)) throw new RemoteAccessCommandError("remoteAccessNotSent", "The code was not sent.");
    },
    dismissTelegramApproval: () => this.telegram.dismissApproval(),
    disconnectTelegramOwner: () => this.telegram.disconnectOwner(),
    answerTelegramConfirmation: ({ confirmationId, isConfirmed }) => this.telegram.answerConfirmation(confirmationId, isConfirmed),
    // A connection's own list (`session-relay-remote-access.ts`).
    reloadRemoteActivity: () => undefined,
    loadMoreRemoteActivity: () => undefined,
    filterRemoteActivity: () => undefined,
    reportRemoteDictation: ({ readiness }, client) => this.dictation.report(client, readiness),
    answerRemoteDictation: ({ requestId, outcome }, client) => this.dictation.answer(client, requestId, outcome),
  };

  // MARK: What changed around it

  /** The settings were saved, by whichever way. */
  settingsChanged(next: RemoteSettings): void {
    const previous = this.settings;
    if (JSON.stringify(next) === JSON.stringify(previous)) return;
    this.settings = next;
    // First: a new port or web switch replaces the gateway, and nothing below may be told to the one that goes.
    this.processes?.poll();
    if (previous.entrance === "tailscale" && (next.entrance !== "tailscale" || (previous.enabled && !next.enabled))) void this.tailscale.releaseServe(previous.port);
    if (next.entrance === "tailscale" && previous.entrance !== "tailscale") void this.tailscale.refresh();
    this.updateAddress();
    void this.telegram.settingsChanged(previous.telegram);
    this.sendConfig();
    if (JSON.stringify(next.telegram) !== JSON.stringify(previous.telegram)) void this.telegram.sendConfig();
    this.changed();
  }

  /** The gateway or the tunnel this Host runs changed state. */
  processesChanged({ gateway, quickTunnel }: HostRemoteAccessState): void {
    if (this.stopped) return;
    const next = gatewayView(gateway);
    if (JSON.stringify(next) !== JSON.stringify(this.processState)) {
      const wasStopped = this.processState.kind === "stopped";
      this.processState = next;
      this.isMismatched = false;
      if (next.kind === "stopped") this.gatewayStopped();
      else if (wasStopped) void this.tailscale.refresh();
      if (next.kind === "running" && this.processes) this.options.hub.connect(`ws://127.0.0.1:${next.port}/hub`, this.processes.hubToken);
    }
    this.tunnel = tunnelView(quickTunnel);
    this.entranceChanged();
    this.telegram.noteGateway();
  }

  /** The computer slept for a while. */
  noteWake(): void {
    this.address.recheckAfterWake();
  }

  /** Reads the main agent's name again: it is a setting of the primary daemon, which tells nobody here when it changes. */
  async refreshAgentName(): Promise<void> {
    if (!this.isHubConnected) return;
    const name = await this.options.mainAgentName().catch(() => undefined);
    if (name === undefined || name === this.agentName) return;
    this.agentName = name;
    this.sendConfig();
  }

  private gatewayStopped(): void {
    this.options.hub.disconnect();
    this.devices = [];
    this.pairingNotice = undefined;
    this.settlePairing();
    this.pairing = { kind: "idle" };
    this.finishBrowserRequest();
    this.telegram.gatewayStopped();
  }

  /** The phones' address may be another one now. */
  private entranceChanged(): void {
    this.updateAddress();
    this.sendConfig();
    this.changed();
  }

  private updateAddress(): void {
    this.address.update(this.usesQuickTunnel && this.tunnel.kind === "running" ? this.tunnel.url : undefined, this.gateway.kind === "running");
  }

  private hubChanged(connected: boolean): void {
    this.isHubConnected = connected;
    if (connected) {
      this.options.hub.send({ type: "hub.hello", protocolVersion: HUB_PROTOCOL_VERSION, appVersion: this.options.appVersion, macName: this.options.computerName, features: ["pairingApproval", "remoteLock"] });
      this.sendConfig(true);
      void this.telegram.sendConfig();
      void this.refreshAgentName();
    } else {
      // A lock that nobody can lift right now is not shown as current; the next connection says what holds.
      this.lock = undefined;
      this.releaseUnsaved = false;
      this.isReleasing = false;
      this.hasHeardLock = false;
      // The gateway drops a request that nobody can answer.
      if (this.pairing.kind === "approval" || this.pairing.kind === "connecting") this.endPairing("cancelled");
    }
    this.telegram.noteGateway();
    this.changed();
  }

  private sentConfig = "";
  private sendConfig(isNewConnection = false): void {
    if (!this.isHubConnected) return;
    const { publicUrl } = this;
    const config = {
      type: "hub.config" as const,
      ...(publicUrl === undefined ? {} : { publicUrl }),
      dictation: this.dictation.availability(),
      ...(this.agentName === undefined ? {} : { mainAgentDisplayName: this.agentName }),
    };
    const text = JSON.stringify(config);
    if (text === this.sentConfig && !isNewConnection) return;
    this.sentConfig = text;
    this.options.hub.send(config);
  }

  // MARK: What the gateway says

  private handle(message: GatewayToHubMessage): void {
    switch (message.type) {
      case "gateway.hello":
        // Said once here instead of failing one request after the other later.
        this.isMismatched = message.protocolVersion !== HUB_PROTOCOL_VERSION;
        break;
      case "gateway.pairing":
        this.pairing = { kind: "waiting", session: { code: message.code, expiresAt: Date.parse(message.expiresAt), ...(message.url ? { url: message.url } : {}) } };
        break;
      case "gateway.pairing.approval": return this.showRequest(message);
      case "gateway.pairing.ended":
        this.endPairing(message.reason, message.deviceName);
        break;
      case "gateway.devices":
        this.devices = message.devices.map(deviceView);
        break;
      case "gateway.localOpen": {
        // Only a link this computer asked for, and only to itself: a stray message must never open a browser.
        const { browserRequest } = this;
        this.finishBrowserRequest();
        if (/^http:\/\/127\.0\.0\.1[:/]/.test(message.url)) browserRequest?.client.sendRemoteAccessOpen({ target: "browser", url: message.url });
        break;
      }
      case "gateway.remoteLock": return this.followLock(message);
      case "gateway.request": return void this.answer(message.requestId, message.request);
      case "gateway.messenger.status":
      case "gateway.messenger.ownerLink":
      case "gateway.messenger.approval": return this.telegram.handle(message);
    }
    this.changed();
  }

  private async answer(requestId: string, request: HubRequest): Promise<void> {
    const announce = (input: RemoteMainInput): void => {
      for (const client of this.clients) client.sendRemoteMainInput(input);
    };
    try {
      const data = await (request.type === "dictation.transcribe" ? this.dictation.transcribe(request) : this.options.runRequest(request, announce));
      this.options.hub.send({ type: "hub.response", requestId, ok: true, ...(data === undefined ? {} : { data }) });
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      const message = error instanceof Error ? error.message : String(error);
      this.options.hub.send({ type: "hub.response", requestId, ok: false, error: { code: typeof code === "string" && code !== "" ? code.slice(0, 60) : "failed", message: message.slice(0, 2_000) } });
    }
  }

  private followLock({ locked, lockedAt, by, unreadable, unsaved }: Extract<GatewayToHubMessage, { type: "gateway.remoteLock" }>): void {
    const isNews = this.hasHeardLock && !this.lock;
    this.hasHeardLock = true;
    this.isReleasing = false;
    if (!locked) {
      if (this.lock) this.notify({ kind: "unlocked" });
      this.lock = undefined;
      this.releaseUnsaved = unsaved === true;
      return this.changed();
    }
    const actor = by && lockActor(by);
    this.releaseUnsaved = false;
    this.lock = { isLocked: true, ...(lockedAt ? { lockedAt: Date.parse(lockedAt) } : {}), ...(actor ? { by: actor } : {}), isUnreadable: unreadable === true, isUnsaved: unsaved === true };
    // A locked gateway takes no new device.
    if (this.pairing.kind === "waiting" || this.pairing.kind === "approval") this.endPairing("cancelled");
    if (isNews) this.notify({ kind: "locked", ...(actor ? { by: actor } : {}) });
    this.changed();
  }

  // MARK: Pairing

  private startPairing(): void {
    this.pairing = { kind: "idle" };
    this.pairingNotice = undefined;
    this.options.hub.send({ type: "hub.pairing.start" });
  }

  /** Only in answer to the code on screen, or the request on screen sent again because its code came back. */
  private showRequest(message: Extract<GatewayToHubMessage, { type: "gateway.pairing.approval" }>): void {
    const shown = this.pairing.kind === "approval" ? this.pairing.request : undefined;
    if (shown ? shown.requestId !== message.requestId : this.pairing.kind !== "waiting") return;
    const { requestId, deviceName, browser, ingress, clientIp, confirmCode, expiresAt } = message;
    const isContested = message.contested === true;
    this.pairing = { kind: "approval", request: { requestId, deviceName, browser, ...(ingress ? { ingress } : {}), ip: clientIp, confirmCode, expiresAt: Date.parse(expiresAt), isContested } };
    if (!shown || (isContested && !shown.isContested)) this.notify({ kind: "pairingRequested", deviceName, confirmCode });
    this.changed();
  }

  private decidePairing(requestId: string, approve: boolean): void {
    if (this.pairing.kind !== "approval" || this.pairing.request.requestId !== requestId) return;
    const { deviceName } = this.pairing.request;
    this.options.hub.send({ type: "hub.pairing.decision", requestId, approve });
    this.notify({ kind: "pairingSettled" });
    // A Decline stays on screen until the gateway confirms it, and a new code takes its place.
    if (approve) this.pairing = { kind: "connecting", deviceName };
  }

  private endPairing(reason: NonNullable<RemoteAccessState["pairingNotice"]>, deviceName?: string): void {
    const wasAwaitingDevice = this.pairing.kind === "approval" || this.pairing.kind === "connecting";
    this.settlePairing();
    if (wasAwaitingDevice && RETRIED_ENDS.has(reason)) {
      this.startPairing();
      this.pairingNotice = reason;
      return;
    }
    this.pairingNotice = undefined;
    this.pairing = { kind: "ended", reason, ...(deviceName === undefined ? {} : { deviceName }) };
    if (reason === "paired") this.address.settleChange();
  }

  /** Nothing stays valid behind a closed sheet. After Connect the phone is collecting its device, which the gateway finishes either way. */
  private closePairing(): void {
    if (this.pairing.kind === "idle" || this.pairing.kind === "waiting" || this.pairing.kind === "approval") this.options.hub.send({ type: "hub.pairing.cancel" });
    this.settlePairing();
    if (this.pairing.kind !== "ended") this.pairingNotice = undefined;
    this.pairing = { kind: "idle" };
  }

  private settlePairing(): void {
    if (this.pairing.kind === "approval") this.notify({ kind: "pairingSettled" });
  }

  // MARK: Open in browser

  private openInBrowser(client: RemoteAccessClient): void {
    if (this.gateway.kind !== "running" || !this.isHubConnected || this.browserRequest) return;
    const timer = setTimeout(() => {
      this.finishBrowserRequest();
      this.changed();
    }, this.options.openBrowserTimeoutMs ?? 5_000);
    timer.unref();
    this.browserRequest = { client, timer };
    this.options.hub.send({ type: "hub.localOpen.start" });
  }

  private finishBrowserRequest(): void {
    clearTimeout(this.browserRequest?.timer);
    this.browserRequest = undefined;
  }

  // MARK: The state

  private get gateway(): RemoteAccessState["gateway"] {
    return this.isMismatched ? { kind: "failed", reason: "protocolMismatch" } : this.processState;
  }

  private get usesQuickTunnel(): boolean {
    return this.settings.enabled && this.settings.entrance === "cloudflare" && this.settings.cloudflareMode === "quick";
  }

  private get publicUrl(): string | undefined {
    const { entrance, cloudflareMode, cloudflareURL } = this.settings;
    if (entrance === "localOnly") return undefined;
    if (entrance === "tailscale") {
      const host = this.tailscale.hostname();
      return host === undefined ? undefined : `https://${host}`;
    }
    if (cloudflareMode === "custom") return normalizedPublicUrl(cloudflareURL);
    return this.tunnel.kind === "running" ? this.tunnel.url : undefined;
  }

  state(): RemoteAccessState {
    const { publicUrl } = this;
    const strangerStatus = this.usesQuickTunnel ? this.address.strangerStatus : undefined;
    return {
      isRunByBackgroundHost: this.options.isBackground,
      gateway: this.gateway,
      isHubConnected: this.isHubConnected,
      ...(publicUrl === undefined ? {} : { publicUrl }),
      localUrl: `http://127.0.0.1:${this.settings.port}`,
      isOpeningBrowser: this.browserRequest !== undefined,
      tailscale: this.tailscale.view(),
      quickTunnel: {
        state: this.tunnel,
        ...(strangerStatus === undefined ? {} : { strangerStatus }),
        isRechecking: this.address.isRechecking,
        // Only worth saying while some phone still holds the old address.
        addressChanged: this.usesQuickTunnel && this.address.hasChanged && this.devices.length > 0,
      },
      devices: this.devices,
      ...(this.lock ? { lock: this.lock } : {}),
      releaseUnsaved: this.releaseUnsaved,
      isReleasing: this.isReleasing,
      pairing: this.pairing,
      ...(this.pairingNotice ? { pairingNotice: this.pairingNotice } : {}),
      telegram: this.telegram.view(),
    };
  }

  private notify(attention: RemoteAttention): void {
    for (const client of this.clients) client.sendRemoteAccessAttention(attention);
  }

  /** One message from the gateway changes several parts: they go out together. */
  private changed(): void {
    if (this.isPublishScheduled || this.stopped) return;
    this.isPublishScheduled = true;
    queueMicrotask(() => {
      this.isPublishScheduled = false;
      this.publish();
    });
  }

  /** `except` gets its own copy as the answer to its command. */
  private publish(except?: RemoteAccessClient): void {
    if (this.stopped) return;
    const state = this.state();
    const text = JSON.stringify(state);
    if (text === this.published) return;
    this.published = text;
    this.revision += 1;
    for (const client of [...this.clients]) if (client !== except) client.sendRemoteAccessSnapshot(state, this.revision);
  }
}

/** The part of the settings `settings.ts` has its rules for. */
const readable = (settings: RemoteSettings): RemoteAccessSettings => ({ ...settings, telegramEnabled: settings.telegram.enabled });

function gatewayView(gateway: HostRemoteAccessState["gateway"]): RemoteAccessState["gateway"] {
  switch (gateway.state) {
    case "stopped":
    case "starting": return { kind: gateway.state };
    case "running": return { kind: "running", port: gateway.port };
    case "failed": return { kind: "failed", reason: gateway.reason, port: gateway.port, ...(gateway.exitStatus === undefined ? {} : { exitStatus: gateway.exitStatus }) };
  }
}

function tunnelView(tunnel: HostRemoteAccessState["quickTunnel"]): RemoteAccessState["quickTunnel"]["state"] {
  switch (tunnel.state) {
    case "running": return { kind: "running", url: tunnel.url };
    case "failed": return { kind: "failed", ...(tunnel.message === undefined ? {} : { message: tunnel.message }), ...(tunnel.exitStatus === undefined ? {} : { exitStatus: tunnel.exitStatus }) };
    case "stopped":
    case "starting":
    case "notInstalled": return { kind: tunnel.state };
  }
}

function deviceView(device: HubDevice): RemoteAccessState["devices"][number] {
  const { id, name, createdAt, lastSeenAt, online, pushEnabled, local, lastIp, lastIngress, autoRevokeAt } = device;
  return {
    id, name, isLocal: local === true, isOnline: online, pushEnabled, createdAt: Date.parse(createdAt),
    ...(lastSeenAt ? { lastSeenAt: Date.parse(lastSeenAt) } : {}),
    ...(lastIp ? { lastIp } : {}),
    ...(lastIngress ? { lastIngress } : {}),
    ...(autoRevokeAt ? { autoRevokeAt: Date.parse(autoRevokeAt) } : {}),
  };
}

const lockActor = (by: HubRemoteLockActor): NonNullable<NonNullable<RemoteAccessState["lock"]>["by"]> =>
  (by.kind === "device" ? { kind: "device", name: by.deviceName, ...(by.ingress ? { ingress: by.ingress } : {}), ip: by.ip } : { kind: "messenger" });
