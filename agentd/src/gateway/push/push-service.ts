/**
 * Push fan-out for the gateway: keys, per-device subscriptions, and pruning.
 *
 * Push is off until the hub reports a `publicUrl`, because the VAPID subject
 * has to be a URL the push service can attribute to this Mac.
 *
 * Every subscription of every device is sent to at once: one push service that
 * answers slowly (each request has its own time limit, `sender.ts`) must not
 * delay another phone's notification.
 */
import type { DeviceRecord, DeviceStore } from "../device-store.js";
import { errorMessage, logGateway } from "../log.js";
import { buildPushPayload, pushLocaleOf, type PushKind, type PushNotification } from "./push-copy.js";
import { ALARM_PUSH, INBOX_PUSH, PushSender, REPORT_PUSH, URGENT_PUSH, type PushDeliveryClass, type PushFetch } from "./sender.js";
import { loadOrCreateVapidKeys, type VapidKeyPair } from "./vapid.js";

export type { PushNotification } from "./push-copy.js";

export interface PushServiceOptions {
  dataDir: string;
  devices: DeviceStore;
  fetchImpl?: PushFetch;
  /** Tests shorten the per-request time limit. */
  requestTimeoutMs?: number;
  /** True while the phone and web channel is locked: nothing is pushed then but the notice that it locked. */
  paused?: () => boolean;
}

/** How long and how urgently each kind is delivered (`sender.ts`). */
export function pushDeliveryClass(kind: PushKind): PushDeliveryClass {
  switch (kind) {
    case "question":
    case "remoteLocked":
      return URGENT_PUSH;
    case "alarm":
      return ALARM_PUSH;
    case "inbox":
      return INBOX_PUSH;
    case "completed":
    case "failed":
    case "reply":
      return REPORT_PUSH;
  }
}

export class PushService {
  private keys?: VapidKeyPair;
  private subject?: string;

  constructor(private readonly options: PushServiceOptions) {}

  async init(): Promise<void> {
    this.keys = await loadOrCreateVapidKeys(this.options.dataDir);
  }

  get publicKey(): string | undefined {
    return this.keys?.publicKey;
  }

  get enabled(): boolean {
    return this.keys !== undefined && this.subject !== undefined;
  }

  setSubject(publicUrl: string | undefined): void {
    this.subject = publicUrl?.trim() || undefined;
  }

  /** Delivers to every subscription of these devices at once, pruning dead endpoints. */
  async notify(deviceIds: readonly string[], notification: PushNotification): Promise<number> {
    if (!this.keys || !this.subject) return 0;
    if (notification.kind !== "remoteLocked" && this.options.paused?.() === true) return 0;
    const sender = new PushSender({
      keys: this.keys,
      subject: this.subject,
      ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
      ...(this.options.requestTimeoutMs !== undefined ? { requestTimeoutMs: this.options.requestTimeoutMs } : {}),
    });
    const devices = deviceIds.map((deviceId) => this.options.devices.get(deviceId)).filter((device): device is DeviceRecord => device !== undefined);
    const counts = await Promise.all(devices.map((device) => this.notifyDevice(sender, device, notification)));
    return counts.reduce((sum, count) => sum + count, 0);
  }

  private async notifyDevice(sender: PushSender, device: DeviceRecord, notification: PushNotification): Promise<number> {
    const payload = buildPushPayload(notification, pushLocaleOf(device.locale));
    const delivery = pushDeliveryClass(notification.kind);
    const results = await Promise.all([...device.pushSubscriptions].map(async (subscription) => {
      try {
        const result = await sender.send(subscription, payload, delivery);
        if (result.ok) return 1;
        logGateway("push failed", { deviceId: device.id, status: result.status, reason: result.reason });
        if (result.gone) await this.options.devices.removeSubscription(device.id, subscription.endpoint);
      } catch (error) {
        logGateway("push error", { deviceId: device.id, error: errorMessage(error) });
      }
      return 0;
    }));
    return results.reduce<number>((sum, count) => sum + count, 0);
  }
}
