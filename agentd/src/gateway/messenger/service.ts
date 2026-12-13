/**
 * Every messenger channel of this gateway, and their wiring to the hub and the
 * main conversation (docs/remote-messenger-plan.md).
 *
 * Adding Slack means one more entry in `ADAPTER_FACTORIES` (and in the hub
 * protocol's channel list); nothing here changes per platform.
 */
import type { InboxItemSummary } from "../../domain/inbox.js";
import type { Alarm } from "../../features/alarms/schema.js";
import type { HubRequest, MessengerApprovalResult, MessengerChannelStatus, MessengerOwnerLinkAnswer } from "../../remote/hub-protocol.js";
import type { PickyExtensionUiRequest } from "../../protocol.js";
import type { RemoteRoom } from "../../remote/protocol.js";
import type { AuditLog } from "../audit.js";
import type { MacPresence, PushEvent } from "../push/triggers.js";
import { MessengerChannel, type MessengerChannelConfig, type MessengerChannelDeps } from "./channel.js";
import { TelegramAdapter, type TelegramAdapterOptions } from "./telegram/adapter.js";
import { TELEGRAM_TOKEN_PATTERN } from "./telegram/bot-api.js";
import type { MessengerAdapter, MessengerChannelId } from "./types.js";

export type AdapterFactory = (credential: string) => MessengerAdapter | { invalid: true };

export interface MessengerServiceDeps {
  dataDir: string;
  audit: AuditLog;
  hubConnected: () => boolean;
  hostConnected: () => boolean;
  remoteLocked?: MessengerChannelDeps["remoteLocked"];
  lockRemote?: MessengerChannelDeps["lockRemote"];
  hubRequest: (deviceId: string, request: HubRequest) => Promise<unknown>;
  pendingMainQuestion: () => PickyExtensionUiRequest | undefined;
  mainAgentName: () => string;
  rooms: () => readonly RemoteRoom[];
  macPresence: () => Promise<MacPresence | undefined>;
  /** See `MessengerChannelDeps.notificationsRoutedHere`. */
  notificationsRoutedHere?: () => boolean;
  saveUpload: (bytes: Buffer, name: string | undefined, mime: string) => Promise<{ path: string }>;
  publishStatus: (status: MessengerChannelStatus) => void;
  onMainSend: () => void;
  onMainSettled: () => void;
  /** Tests swap the platform adapters (a fake Bot API, a fake clock). */
  adapterFactories?: Partial<Record<MessengerChannelId, AdapterFactory>>;
  telegram?: Omit<TelegramAdapterOptions, "token">;
  now?: () => number;
  timing?: MessengerChannelDeps["timing"];
}

export class MessengerService {
  private readonly channels = new Map<MessengerChannelId, MessengerChannel>();

  constructor(private readonly deps: MessengerServiceDeps) {
    const factories: Record<MessengerChannelId, AdapterFactory> = {
      telegram: (credential) => (TELEGRAM_TOKEN_PATTERN.test(credential) ? new TelegramAdapter({ ...deps.telegram, token: credential }) : { invalid: true }),
      ...deps.adapterFactories,
    };
    for (const [channel, createAdapter] of Object.entries(factories) as Array<[MessengerChannelId, AdapterFactory]>) {
      const channelDeps: MessengerChannelDeps = {
        channel,
        dataDir: deps.dataDir,
        audit: deps.audit,
        createAdapter,
        hubConnected: deps.hubConnected,
        hostConnected: deps.hostConnected,
        ...(deps.remoteLocked ? { remoteLocked: deps.remoteLocked } : {}),
        ...(deps.lockRemote ? { lockRemote: deps.lockRemote } : {}),
        hubRequest: deps.hubRequest,
        pendingMainQuestion: deps.pendingMainQuestion,
        mainAgentName: deps.mainAgentName,
        rooms: deps.rooms,
        macPresence: deps.macPresence,
        ...(deps.notificationsRoutedHere ? { notificationsRoutedHere: deps.notificationsRoutedHere } : {}),
        saveUpload: deps.saveUpload,
        publishStatus: deps.publishStatus,
        onMainSend: deps.onMainSend,
        onMainSettled: deps.onMainSettled,
        ...(deps.now ? { now: deps.now } : {}),
        ...(deps.timing ? { timing: deps.timing } : {}),
      };
      this.channels.set(channel, new MessengerChannel(channelDeps));
    }
  }

  channel(channel: MessengerChannelId): MessengerChannel | undefined {
    return this.channels.get(channel);
  }

  async start(): Promise<void> {
    await Promise.all([...this.channels.values()].map((channel) => channel.load()));
  }

  async stop(): Promise<void> {
    await Promise.all([...this.channels.values()].map((channel) => channel.stop()));
  }

  configure(channel: MessengerChannelId, config: MessengerChannelConfig): Promise<void> {
    return this.channels.get(channel)?.configure(config) ?? Promise.resolve();
  }

  async approve(channel: MessengerChannelId, code: string): Promise<MessengerApprovalResult> {
    return this.channels.get(channel)?.approve(code) ?? "unavailable";
  }

  async ownerLink(channel: MessengerChannelId): Promise<MessengerOwnerLinkAnswer> {
    return this.channels.get(channel)?.ownerLink() ?? { unavailable: "notConnected" };
  }

  async resetOwner(channel: MessengerChannelId): Promise<void> {
    await this.channels.get(channel)?.resetOwner();
  }

  /** Sends every channel's status again (a hub that just connected). */
  publishAll(): void {
    for (const channel of this.channels.values()) channel.publish(true);
  }

  handleMainEvent(event: { type: string; [key: string]: unknown }): void {
    for (const channel of this.channels.values()) channel.handleMainEvent(event);
  }

  connectionChanged(connected: boolean): void {
    for (const channel of this.channels.values()) channel.connectionChanged(connected);
  }

  notifyInboxArrival(item: InboxItemSummary): void {
    for (const channel of this.channels.values()) void channel.notifyInboxArrival(item);
  }

  /** A device locked the phone and web channel: each channel's owner is told. */
  notifyRemoteLocked(): void {
    for (const channel of this.channels.values()) void channel.notifyRemoteLocked();
  }

  notifyAlarms(alarms: readonly Alarm[]): void {
    for (const channel of this.channels.values()) void channel.notifyAlarms(alarms);
  }

  /** Some channel has work of its own on the way through the main conversation (`MessengerChannel.workUnderWay`). */
  workUnderWay(): boolean {
    return [...this.channels.values()].some((channel) => channel.workUnderWay);
  }

  /** Some channel would send Pickle notifications now (`MessengerChannel.sendsNotifications`). */
  sendsNotifications(): boolean {
    return [...this.channels.values()].some((channel) => channel.sendsNotifications);
  }

  notifyRoomEvents(events: readonly PushEvent[]): void {
    if (events.length === 0) return;
    for (const channel of this.channels.values()) void channel.notifyRoomEvents(events);
  }
}
