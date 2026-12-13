/**
 * The app's remote access settings as the Host reads them (`remoteAccess` in `<app support>/Settings/settings.json`).
 *
 * The app owns the file and writes it atomically; the Host only reads it. The rules mirror the Swift decoder in
 * `Picky/App/Settings/PickyRemoteAccessSettings.swift`: a missing or unknown value falls back to the default instead of
 * failing, and a port outside 1024...65535 is the default port.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type RemoteEntrance = "tailscale" | "cloudflare" | "localOnly";
export type RemoteCloudflareMode = "quick" | "custom";

export interface RemoteAccessSettings {
  enabled: boolean;
  entrance: RemoteEntrance;
  cloudflareMode: RemoteCloudflareMode;
  cloudflareURL: string;
  port: number;
  keepAwake: boolean;
  /** `remoteAccess.telegram.enabled`: a messenger channel needs the gateway even with the web off. */
  telegramEnabled: boolean;
}

export const DEFAULT_REMOTE_PORT = 17640;

export const DEFAULT_REMOTE_ACCESS_SETTINGS: RemoteAccessSettings = {
  enabled: false,
  entrance: "tailscale",
  cloudflareMode: "quick",
  cloudflareURL: "",
  port: DEFAULT_REMOTE_PORT,
  keepAwake: false,
  telegramEnabled: false,
};

export function appSettingsPath(appSupportDir: string): string {
  return join(appSupportDir, "Settings", "settings.json");
}

export function parseRemoteAccessSettings(settingsFile: unknown): RemoteAccessSettings {
  const section = settingsFile && typeof settingsFile === "object" ? (settingsFile as { remoteAccess?: unknown }).remoteAccess : undefined;
  if (!section || typeof section !== "object") return { ...DEFAULT_REMOTE_ACCESS_SETTINGS };
  const value = section as Record<string, unknown>;
  const cloudflareURL = typeof value.cloudflareURL === "string" ? value.cloudflareURL : "";
  const entrance = value.entrance === "tailscale" || value.entrance === "cloudflare" || value.entrance === "localOnly" ? value.entrance : DEFAULT_REMOTE_ACCESS_SETTINGS.entrance;
  // A saved tunnel address means the user runs their own tunnel (`defaultCloudflareMode` in Swift).
  const cloudflareMode = value.cloudflareMode === "quick" || value.cloudflareMode === "custom" ? value.cloudflareMode : (cloudflareURL.trim() === "" ? "quick" : "custom");
  return {
    enabled: value.enabled === true,
    entrance,
    cloudflareMode,
    cloudflareURL,
    port: clampedPort(value.port),
    keepAwake: value.keepAwake === true,
    telegramEnabled: !!value.telegram && typeof value.telegram === "object" && (value.telegram as { enabled?: unknown }).enabled === true,
  };
}

/**
 * A missing file reads as remote access off: the Host never opens a port on a guess. A file that exists but cannot be
 * read or parsed (caught mid-write by another tool, damaged) is undefined, so a running Host keeps what it last read
 * instead of cutting the phone off while nobody watches.
 */
export function readRemoteAccessSettings(appSupportDir: string): RemoteAccessSettings | undefined {
  let text: string;
  try {
    text = readFileSync(appSettingsPath(appSupportDir), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...DEFAULT_REMOTE_ACCESS_SETTINGS };
    return undefined;
  }
  try {
    return parseRemoteAccessSettings(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/** What `readRemoteEntrance` finds: each switch present only when it is exactly `true`. */
export interface RemoteGatewaySettings {
  entrance?: RemoteEntrance;
  trustedNetworkPairing?: true;
  webVaultAlwaysAllow?: true;
}

/**
 * What the gateway reads for its network rules (`gateway/ingress.ts`): the entrance, which forwarding headers it may
 * believe, `trustedNetworkPairing`, whether a pairing from the user's tailnet or this Mac's own browser may skip the
 * Mac's confirmation (docs/remote-pwa-plan.md decision 25), and `webVaultAlwaysAllow`, whether the phone and web may answer
 * a Vault approval with "Always allow" (decision 15). Unlike `parseRemoteAccessSettings` nothing is defaulted: `{}`
 * when the file or the field is missing or holds a value this build does not know, and undefined when the file exists but
 * cannot be read or parsed right now (the caller keeps the entrance it had, and reads the switches as off).
 * The switches are present only when they are exactly `true`.
 */
export function readRemoteEntrance(appSupportDir: string): RemoteGatewaySettings | undefined {
  let text: string;
  try {
    text = readFileSync(appSettingsPath(appSupportDir), "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? {} : undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  const section = parsed && typeof parsed === "object" ? (parsed as { remoteAccess?: unknown }).remoteAccess : undefined;
  const fields = section && typeof section === "object"
    ? (section as { entrance?: unknown; trustedNetworkPairing?: unknown; webVaultAlwaysAllow?: unknown })
    : {};
  const entrance = fields.entrance;
  return {
    ...(entrance === "tailscale" || entrance === "cloudflare" || entrance === "localOnly" ? { entrance } : {}),
    ...(fields.trustedNetworkPairing === true ? { trustedNetworkPairing: true as const } : {}),
    ...(fields.webVaultAlwaysAllow === true ? { webVaultAlwaysAllow: true as const } : {}),
  };
}

/** Whether the gateway runs: for the web, a messenger, or both (`needsGateway` in Swift). `enabled` is the web channel. */
export function needsGateway(settings: RemoteAccessSettings): boolean {
  return settings.enabled || settings.telegramEnabled;
}

/** Whether the Host has to run `cloudflared` for these settings (`usesQuickTunnel` in Swift). */
export function usesQuickTunnel(settings: RemoteAccessSettings): boolean {
  return settings.enabled && settings.entrance === "cloudflare" && settings.cloudflareMode === "quick";
}

/** The user's own Cloudflare address as a bare https origin (`normalizedPublicURL` in Swift), or undefined. */
export function normalizedPublicUrl(raw: string): string | undefined {
  let trimmed = raw.trim();
  while (trimmed.endsWith("/")) trimmed = trimmed.slice(0, -1);
  if (!trimmed) return undefined;
  if (!trimmed.includes("://")) trimmed = `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || !url.hostname) return undefined;
  const path = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
  return `https://${url.host}${path}`;
}

function clampedPort(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1024 && value <= 65_535 ? value : DEFAULT_REMOTE_PORT;
}
