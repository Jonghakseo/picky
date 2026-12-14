/**
 * Remote access run by the Host (docs/host-background-mode.md, U6; docs/remote-pwa-implementation.md 3.1).
 *
 * While the Host runs in the background lifetime and the user left remote access on, the Host starts the gateway and,
 * for the Cloudflare entrance's temporary address, `cloudflared`, so a phone keeps working with Picky.app closed. The
 * app, the gateway, and the Host share these files in `<app support>/Remote/` (directory 0700, files 0600):
 *
 * - `hub-token`: the bearer token the app's hub presents on the gateway's `/hub`. The Host makes it once and keeps it,
 *   so the app can connect whenever it starts, and a restarted Host's gateway still accepts it.
 * - `host-remote-access.json` (`HostRemoteAccessState`): what the Host runs right now. The Host writes it on every
 *   change and removes it when it stops; the app reads it for the settings page, the gateway for the public address.
 * - `restart-request`: the app touches it for "try again"; the Host starts a failed gateway or tunnel again.
 * - `quick-tunnel-restart-request`: the app touches it when the temporary address does not reach Picky ("try again" on
 *   that line); the Host starts `cloudflared` again even while it runs, which brings a new address. A Host from before
 *   this file ignores it.
 *
 * The settings themselves stay the app's: the Host only reads `remoteAccess` in `Settings/settings.json`.
 */
import { join } from "node:path";

export const HOST_REMOTE_ACCESS_STATE_FILE = "host-remote-access.json";
export const HOST_REMOTE_HUB_TOKEN_FILE = "hub-token";
export const HOST_REMOTE_RESTART_REQUEST_FILE = "restart-request";
export const HOST_REMOTE_QUICK_TUNNEL_RESTART_REQUEST_FILE = "quick-tunnel-restart-request";

/**
 * The gateway as the Host runs it. `portInUse` is retried with the backoff and then once a minute, never given up (another
 * gateway may let the port go); `notBuilt` is not retried until the settings or a restart request change something.
 */
export type HostRemoteGatewayState =
  | { state: "stopped" }
  | { state: "starting"; port: number }
  | { state: "running"; port: number }
  | { state: "failed"; port: number; reason: "portInUse" | "exited" | "notBuilt" | "spawnFailed"; exitStatus?: number };

/** Mirrors `PickyQuickTunnelState` in `Picky/Remote/PickyCloudflareQuickTunnel.swift`. */
export type HostRemoteQuickTunnelState =
  | { state: "stopped" }
  | { state: "starting" }
  | { state: "running"; url: string }
  | { state: "failed"; message?: string; exitStatus?: number }
  | { state: "notInstalled" };

export interface HostRemoteAccessState {
  version: 1;
  /** The Host that wrote this. A file whose Host is gone describes nothing. */
  hostPid: number;
  updatedAt: string;
  gateway: HostRemoteGatewayState;
  quickTunnel: HostRemoteQuickTunnelState;
  /**
   * The phone's address as far as the Host knows it without the app: the temporary Cloudflare address, or the user's own
   * Cloudflare URL. Absent for Tailscale (only the app asks Tailscale) and loopback only.
   */
  publicUrl?: string;
}

export function remoteDataDir(appSupportDir: string): string {
  return join(appSupportDir, "Remote");
}

export function hostRemoteAccessStatePath(appSupportDir: string): string {
  return join(remoteDataDir(appSupportDir), HOST_REMOTE_ACCESS_STATE_FILE);
}

export function hostRemoteHubTokenPath(appSupportDir: string): string {
  return join(remoteDataDir(appSupportDir), HOST_REMOTE_HUB_TOKEN_FILE);
}

export function hostRemoteRestartRequestPath(appSupportDir: string): string {
  return join(remoteDataDir(appSupportDir), HOST_REMOTE_RESTART_REQUEST_FILE);
}

export function hostRemoteQuickTunnelRestartRequestPath(appSupportDir: string): string {
  return join(remoteDataDir(appSupportDir), HOST_REMOTE_QUICK_TUNNEL_RESTART_REQUEST_FILE);
}

/** A file written by a Host whose pid is gone, or not one this build understands, reads as undefined. */
export function parseHostRemoteAccessState(raw: unknown): HostRemoteAccessState | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Partial<HostRemoteAccessState>;
  if (value.version !== 1 || typeof value.hostPid !== "number" || !value.gateway || !value.quickTunnel) return undefined;
  return value as HostRemoteAccessState;
}
