/** What the Remote access page says and allows (`PickyHubRemoteAccessPresentation`, `PickyHubRemoteMessengerPresentation`). */
import { currentLocale, t } from "../../i18n";
import type { StatusTone } from "../components/states";
import type { ApprovalResult, Entrance, GatewayState, Ingress, MessengerFailure, PairingEnd, PairingSession, Person, RemoteData, RemoteDevice, RemoteLock, RemoteSettings, TelegramState } from "./types";

export interface StatusLine {
  tone: StatusTone;
  text: string;
  /** Offers to start the gateway again. */
  canRestart?: boolean;
}

// MARK: Settings

export const needsGateway = ({ enabled, telegram }: RemoteSettings): boolean => enabled || telegram.enabled;
/** Cloudflare's address is open to the whole internet, so a new device there is always asked about. */
export const offersTrustedNetwork = (entrance: Entrance): boolean => entrance !== "cloudflare";
/** Only while both channels would send. */
export const offersNotificationChannel = ({ enabled, telegram }: RemoteSettings): boolean => enabled && telegram.enabled && telegram.notifyPickles;

/** What a user pastes, as a plain https address: without a scheme or with a slash at the end. Undefined when it cannot be one. */
export function normalizedPublicUrl(raw: string): string | undefined {
  const text = raw.trim().replace(/\/+$/, "");
  if (text === "" || /\s/.test(text)) return undefined;
  const match = /^(?:([a-z][a-z0-9+.-]*):\/\/)?([^/?#]+)([^?#]*)/i.exec(text);
  if (!match || (match[1] !== undefined && match[1] !== "https")) return undefined;
  const host = /^(?:[^@]*@)?([^:]+)(?::(\d+))?$/.exec(match[2]!);
  return host ? `https://${host[1]}${host[2] ? `:${host[2]}` : ""}${match[3]}` : undefined;
}

export interface UrlField {
  isInvalid: boolean;
  /** Return and leaving the field save too, but nothing shows that, so an unsaved edit has a button. */
  isUnsaved: boolean;
  /** What a save stores; undefined for an address that cannot be used, which stays in the field. */
  next?: string;
}
export function urlField(draft: string, saved: string): UrlField {
  if (draft.trim() === "") return { isInvalid: false, isUnsaved: saved !== "", next: "" };
  const next = normalizedPublicUrl(draft);
  return next === undefined ? { isInvalid: true, isUnsaved: true } : { isInvalid: false, isUnsaved: next !== saved, next };
}

// MARK: Lines

function gatewayLine(gateway: GatewayState, starting: string, running: () => StatusLine): StatusLine {
  if (gateway.kind === "failed") return { tone: "error", text: gateway.reason, canRestart: true };
  return gateway.kind === "running" ? running() : { tone: "neutral", text: starting };
}

/** The top of the page: whether the access server runs, for whichever channel needs it. */
export function overallLine(settings: RemoteSettings, gateway: GatewayState): StatusLine {
  if (!needsGateway(settings)) return { tone: "neutral", text: t("settings.remote.overall.off") };
  return gatewayLine(gateway, t("settings.remote.overall.starting"), () => ({ tone: "success", text: t("settings.remote.overall.running") }));
}

const isUnreachable = (settings: RemoteSettings, { quickTunnel }: RemoteData): boolean => settings.entrance === "cloudflare" && settings.cloudflareMode === "quick" && quickTunnel.strangerStatus !== undefined;

/** Under the web switch. A gateway that failed is said once, at the top of the page. */
export function webLine(settings: RemoteSettings, data: RemoteData): StatusLine | undefined {
  if (!settings.enabled || data.gateway.kind === "failed") return undefined;
  return gatewayLine(data.gateway, t("settings.remote.status.starting"), () => {
    if (settings.entrance === "localOnly") return { tone: "success", text: t("settings.remote.status.runningLocalOnly") };
    if (!data.publicUrl) {
      const isComing = settings.entrance === "cloudflare" && settings.cloudflareMode === "quick" && (data.quickTunnel.state.kind === "starting" || data.quickTunnel.state.kind === "stopped");
      return isComing ? { tone: "neutral", text: t("settings.remote.status.waitingForAddress") } : { tone: "warning", text: t("settings.remote.status.runningWithoutAddress") };
    }
    return isUnreachable(settings, data) ? { tone: "warning", text: t("settings.remote.status.unreachable") } : { tone: "success", text: t("settings.remote.status.running", data.publicUrl) };
  });
}

/** The text under "Connect a device": how it goes, or why it cannot start. Undefined `reason` means it can. */
export function pairingAvailability(settings: RemoteSettings, data: RemoteData): { isAvailable: boolean; detailKey: string } {
  const no = (detailKey: string) => ({ isAvailable: false, detailKey });
  if (!settings.enabled || data.gateway.kind !== "running") return no("settings.remote.pair.disabledOff");
  // The request for a code would be lost on the way.
  if (!data.isHubConnected) return no("settings.remote.pair.disabledDisconnected");
  if (data.lock?.isLocked) return no("settings.remote.pair.disabledLocked");
  if (settings.entrance !== "localOnly") {
    if (!data.publicUrl) return no("settings.remote.pair.disabledEntrance");
    if (isUnreachable(settings, data)) return no("settings.remote.pair.disabledUnreachable");
  }
  return { isAvailable: true, detailKey: "settings.remote.pair.detail" };
}

// MARK: Pairing sheet

/** `XXXX-XXXX`. */
export function formattedCode(code: string): string {
  const bare = code.replaceAll("-", "").toUpperCase();
  return bare.length === 8 ? `${bare.slice(0, 4)}-${bare.slice(4)}` : bare;
}

/** What the QR code says: the gateway's own address, or the same made here. Undefined when there is none a phone could open. */
export function pairingPayload(session: PairingSession, settings: RemoteSettings, { publicUrl, localUrl }: Pick<RemoteData, "publicUrl" | "localUrl">): string | undefined {
  if (session.url?.trim()) return session.url;
  const origin = normalizedPublicUrl(publicUrl ?? "") ?? (settings.entrance === "localOnly" ? localUrl : undefined);
  const code = session.code.replaceAll("-", "").toUpperCase();
  return origin && code ? `${origin}/#pair=${code}` : undefined;
}
/** The address the written steps name. */
export const pairingAddress = (settings: RemoteSettings, { publicUrl, localUrl }: Pick<RemoteData, "publicUrl" | "localUrl">): string => (settings.entrance === "localOnly" ? localUrl : (publicUrl ?? localUrl));

export const pairingEndText = (reason: PairingEnd): string => ({
  paired: t("settings.remote.pair.pairedUnnamed"), expired: t("settings.remote.pair.expired"), exhausted: t("settings.remote.pair.exhausted"), cancelled: t("settings.remote.pair.cancelled"),
  rejected: t("settings.remote.pair.approval.rejected"), approvalExpired: t("settings.remote.pair.approval.expired"), withdrawn: t("settings.remote.pair.approval.withdrawn"), unclaimed: t("settings.remote.pair.approval.unclaimed"),
})[reason];

/** With the trusted network switch on, a device from there comes in without the question. */
export const waitingText = ({ entrance, trustedNetworkPairing }: RemoteSettings): string => (offersTrustedNetwork(entrance) && trustedNetworkPairing ? t("settings.remote.pair.waiting.trusted") : t("settings.remote.pair.waiting"));

/** Points at the switch that would have let this device in, when it could have. */
export function trustHint(ingress: Ingress | undefined, { entrance, trustedNetworkPairing }: RemoteSettings): string | undefined {
  if (!offersTrustedNetwork(entrance) || trustedNetworkPairing) return undefined;
  if (ingress === "tailscale" && entrance === "tailscale") return t("settings.remote.pair.approval.trustHint.tailscale");
  return ingress === "local" ? t("settings.remote.pair.approval.trustHint.local") : undefined;
}

export const ingressName = (ingress: Ingress): string => ({ local: t("settings.remote.pair.approval.ingress.local"), tailscale: t("settings.remote.entrance.tailscale"), cloudflare: t("settings.remote.entrance.cloudflare") })[ingress];
export const requestOrigin = (ingress: Ingress | undefined, ip: string): string => `${ingress ? ingressName(ingress) : t("settings.remote.pair.approval.ingress.unknown")} \u00b7 ${ip}`;

/** `4:59`, never below zero. */
export function countdown(until: number, now: number): string {
  const seconds = Math.max(0, Math.ceil((until - now) / 1_000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

// MARK: Devices and the lock

const DAY = 86_400_000;
/** Whole days until a quiet device is removed, at least 1, within the last two weeks. */
export function daysToRevocation({ isOnline, autoRevokeAt }: RemoteDevice, now: number): number | undefined {
  if (isOnline || autoRevokeAt === undefined || autoRevokeAt - now > 14 * DAY) return undefined;
  return Math.max(1, Math.ceil((autoRevokeAt - now) / DAY));
}

export function lastSeen(at: number | undefined, now: number): string {
  if (at === undefined) return t("settings.remote.devices.neverSeen");
  const elapsed = (at - now) / 1_000;
  const units: [Intl.RelativeTimeFormatUnit, number][] = [["year", 31_536_000], ["month", 2_592_000], ["week", 604_800], ["day", 86_400], ["hour", 3_600], ["minute", 60]];
  const [unit, length] = units.find(([, seconds]) => Math.abs(elapsed) >= seconds) ?? (["second", 1] as const);
  return t("settings.remote.devices.lastSeen", new Intl.RelativeTimeFormat(currentLocale(), { numeric: "always" }).format(Math.trunc(elapsed / length), unit));
}

export function deviceMeta(device: RemoteDevice, now: number): string {
  return [
    device.isLocal ? t("settings.remote.devices.local") : t("settings.remote.devices.remote"), device.isOnline ? t("settings.remote.devices.online") : lastSeen(device.lastSeenAt, now),
    device.pushEnabled ? t("settings.remote.devices.push.on") : t("settings.remote.devices.push.off"), device.lastOrigin,
  ].filter(Boolean).join(" \u00b7 ");
}

/** A moment, not an age: the time today, with the date before that, and the year in another year. */
export function momentText(at: number, now: number): string {
  const [date, today] = [new Date(at), new Date(now)];
  const time = new Intl.DateTimeFormat(currentLocale(), { hour: "numeric", minute: "2-digit" }).format(date);
  if (date.toDateString() === today.toDateString()) return time;
  const isThisYear = date.getFullYear() === today.getFullYear();
  return `${new Intl.DateTimeFormat(currentLocale(), { month: "short", day: "numeric", ...(isThisYear ? {} : { year: "numeric" }) }).format(date)} ${time}`;
}

/** Who locked it, when, and from where. */
export function lockDetail({ by, lockedAt, isUnreadable }: RemoteLock, now: number): string {
  if (isUnreadable || (!by && lockedAt === undefined)) return t("settings.remote.lock.detailsUnknown");
  const who = by && (by.kind === "device" ? t("settings.remote.lock.by.device", by.name) : t("settings.remote.lock.by.telegram"));
  const from = by?.kind === "device" ? [by.ingress && ingressName(by.ingress), by.ip].filter(Boolean).join(" \u00b7 ") : undefined;
  return [who, lockedAt === undefined ? undefined : momentText(lockedAt, now), from].filter(Boolean).join(" \u00b7 ");
}
export const lockBody = (telegramOn: boolean, hasDevices: boolean): string => [
  t("settings.remote.lock.body.blocked"), telegramOn ? t("settings.remote.lock.body.telegram") : undefined, hasDevices ? t("settings.remote.lock.body.devices") : t("settings.remote.lock.body.noDevices"),
].filter(Boolean).join(" ");

// MARK: Telegram

/** `@name` when there is one: it is what Telegram's search takes. */
export const handle = ({ name, username }: Person): string => (username ? `@${username}` : name);

export interface TelegramLine extends StatusLine {
  /** The bot runs and has no owner: the link and the code are of use. */
  acceptsOwner: boolean;
  /** Before there is a bot, Picky itself can do the setup. */
  suggestsPicky: boolean;
}

function failureLine(code: MessengerFailure, isFinal: boolean): StatusLine {
  if (code === "conflict") return { tone: isFinal ? "error" : "warning", text: t("settings.remote.telegram.status.conflict"), canRestart: isFinal };
  if (!isFinal) return { tone: "warning", text: code === "rateLimited" ? t("settings.remote.telegram.status.rateLimited") : t("settings.remote.telegram.status.reconnecting") };
  // A new token is the way out of these two; a restart is not.
  if (code === "unauthorized") return { tone: "error", text: t("settings.remote.telegram.status.unauthorized") };
  if (code === "invalidCredential") return { tone: "error", text: t("settings.remote.telegram.token.invalid") };
  return { tone: "error", text: t("settings.remote.telegram.status.failed"), canRestart: true };
}

export function telegramLine(isEnabled: boolean, { hasToken, status }: TelegramState, gateway: GatewayState): TelegramLine {
  const line = (part: StatusLine, more: Partial<TelegramLine> = {}): TelegramLine => ({ acceptsOwner: false, suggestsPicky: false, ...part, ...more });
  if (!isEnabled) return line({ tone: "neutral", text: t("settings.remote.telegram.status.off") }, { suggestsPicky: true });
  if (!hasToken) return line({ tone: "warning", text: t("settings.remote.telegram.status.tokenRequired") }, { suggestsPicky: true });
  const connecting = line({ tone: "neutral", text: t("settings.remote.telegram.status.connecting") });
  // The gateway's own failure is the top line's.
  if (gateway.kind !== "running" || !status) return connecting;
  switch (status.state) {
    case "awaitingOwner": return line({ tone: "warning", text: t("settings.remote.telegram.status.awaitingOwner", botHandle(status.account)) }, { acceptsOwner: true });
    case "connected": return status.owner ? line({ tone: "success", text: t("settings.remote.telegram.status.connected", handle(status.owner)) }) : connecting;
    case "reconnecting": return line(failureLine(status.failure ?? "network", false));
    case "failed": return line(failureLine(status.failure ?? "failed", true));
    default: return connecting;
  }
}
export const botHandle = (account: Person | undefined): string => (account ? handle(account) : t("settings.remote.telegram.botFallback"));

/** `PickyTelegramBotToken`: a number, a colon, and the secret. Only a value that cannot be one is refused here. */
export const isPlausibleToken = (token: string): boolean => /^\d{3,20}:[A-Za-z0-9_-]{20,100}$/.test(token);

export function approvalLine(result: ApprovalResult): StatusLine {
  const text = {
    approved: t("settings.remote.telegram.pair.result.approved"), wrongCode: t("settings.remote.telegram.pair.result.wrongCode"), expired: t("settings.remote.telegram.pair.result.expired"),
    exhausted: t("settings.remote.telegram.pair.result.exhausted"), noCandidate: t("settings.remote.telegram.pair.result.noCandidate"), unavailable: t("settings.remote.telegram.pair.result.unavailable"),
  }[result];
  return { tone: result === "approved" ? "success" : "error", text };
}
