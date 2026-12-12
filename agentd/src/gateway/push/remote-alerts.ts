/**
 * What the two remote channels, the phone's Web Push and a messenger (Telegram), decide the same way about inbox items,
 * alarms, and which of them gets a notification (docs/remote-messenger-plan.md "알림", docs/remote-pwa-plan.md "알림").
 *
 * - An alarm is told once per ring, and only while it is news: one that has rung longer than `ALARM_FORWARD_WINDOW_MS`
 *   when the gateway first hears of it rang while nobody could be told (`AlarmRingTracker`).
 * - Its line is the Mac card's (`alarmLine`).
 * - With both channels on, the user picks where Pickle notifications go (`remoteAccess.notificationChannel` in the app's
 *   settings file, which a background Host's gateway reads without the app): `alertRoutes`.
 */
import { readFileSync } from "node:fs";
import type { Alarm } from "../../features/alarms/schema.js";
import { appSettingsPath } from "../../host/remote-access/settings.js";

/** A ringing alarm older than this when the gateway first hears of it rang while nobody could be told. */
export const ALARM_FORWARD_WINDOW_MS = 2 * 60 * 1000;

/** The alarm as the Mac's card and Telegram say it: `label: message`, or the message alone. */
export function alarmLine(alarm: Pick<Alarm, "label" | "message">): string {
  return alarm.label ? `${alarm.label}: ${alarm.message}` : alarm.message;
}

/** Which alarms in a new list just started ringing. One tracker per channel, so each tells its person once. */
export class AlarmRingTracker {
  private readonly told = new Set<string>();

  fresh(alarms: readonly Alarm[], nowMs: number): Alarm[] {
    const ringing = alarms.filter((alarm) => alarm.state === "ringing" && alarm.firedAt !== undefined);
    const keys = new Set(ringing.map(ringKey));
    // A ring the list no longer shows (dismissed, snoozed) is forgotten; a later ring has a new `firedAt` anyway.
    for (const key of [...this.told]) if (!keys.has(key)) this.told.delete(key);
    return ringing.filter((alarm) => {
      const key = ringKey(alarm);
      if (this.told.has(key)) return false;
      this.told.add(key);
      return nowMs - Date.parse(alarm.firedAt ?? "") <= ALARM_FORWARD_WINDOW_MS;
    });
  }
}

function ringKey(alarm: Alarm): string {
  return `${alarm.id}@${alarm.firedAt}`;
}

/** Where Pickle notifications go while both the phone app and Telegram could take them. `both` is the default. */
export type RemoteNotificationChannel = "both" | "web" | "telegram";

/**
 * Which channels send a notification now. The setting only splits them while both would send: with one channel able to,
 * that one sends whatever the setting says. A send the chosen channel fails is not retried on the other one. Only what both
 * channels tell is routed (Pickle events, inbox items, alarms): the Picky room's questions and replies to the phone's own
 * requests reach the phone either way, because a messenger does not tell them.
 */
export function alertRoutes(
  channel: RemoteNotificationChannel,
  active: { web: boolean; messenger: boolean },
): { web: boolean; messenger: boolean } {
  if (!active.web || !active.messenger || channel === "both") return { web: true, messenger: true };
  return { web: channel === "web", messenger: channel === "telegram" };
}

/**
 * `remoteAccess.notificationChannel` from the app's settings file. A missing file or field, or a value this build does not
 * know, is `both`, which is what the gateway did before the setting existed. A file that exists but cannot be read or parsed
 * right now (caught mid-write) is undefined: the caller keeps what it had.
 */
export function readRemoteNotificationChannel(appSupportDir: string): RemoteNotificationChannel | undefined {
  let text: string;
  try {
    text = readFileSync(appSettingsPath(appSupportDir), "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "both" : undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  const section = parsed && typeof parsed === "object" ? (parsed as { remoteAccess?: unknown }).remoteAccess : undefined;
  const value = section && typeof section === "object" ? (section as { notificationChannel?: unknown }).notificationChannel : undefined;
  return value === "web" || value === "telegram" ? value : "both";
}

/** A switch in the app reaches the gateway within this long. */
export const NOTIFICATION_CHANNEL_REFRESH_MS = 5_000;

/** Reads the setting at most once per `NOTIFICATION_CHANNEL_REFRESH_MS`: notifications come in bursts. */
export class NotificationChannelReader {
  private known: RemoteNotificationChannel = "both";
  private readAt: number | undefined;

  constructor(
    private readonly read: () => RemoteNotificationChannel | undefined,
    private readonly now: () => number = () => Date.now(),
  ) {}

  static forAppSupport(appSupportDir: string): NotificationChannelReader {
    return new NotificationChannelReader(() => readRemoteNotificationChannel(appSupportDir));
  }

  current(): RemoteNotificationChannel {
    const now = this.now();
    if (this.readAt === undefined || now - this.readAt >= NOTIFICATION_CHANNEL_REFRESH_MS) {
      this.readAt = now;
      this.known = this.read() ?? this.known;
    }
    return this.known;
  }
}
