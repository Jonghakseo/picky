/**
 * Where the user's own `cloudflared` lives, for the Cloudflare entrance's temporary address that the Host runs
 * (docs/remote-pwa-implementation.md 3.1). Mirrors `PickyCloudflaredCLI` in `Picky/Remote/PickyCloudflareQuickTunnel.swift`:
 * Homebrew (Apple silicon, Intel), MacPorts, and Nix. Picky never installs it.
 */
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function cloudflaredCandidatePaths(home: string = homedir(), platform: NodeJS.Platform = process.platform): string[] {
  const nix = [join(home, ".nix-profile", "bin", "cloudflared"), "/run/current-system/sw/bin/cloudflared"];
  if (platform === "darwin") return ["/opt/homebrew/bin/cloudflared", "/usr/local/bin/cloudflared", "/opt/local/bin/cloudflared", ...nix];
  if (platform === "win32") return [];
  return ["/usr/local/bin/cloudflared", "/usr/bin/cloudflared", ...nix];
}

export function locateCloudflared(candidates: readonly string[] = cloudflaredCandidatePaths()): string | undefined {
  for (const path of candidates) {
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      // Not here; try the next one.
    }
  }
  return undefined;
}

/**
 * `--no-autoupdate`: an update would restart the process and change the address under a paired phone.
 * `--protocol http2`: a Quick Tunnel otherwise pins QUIC and never connects on networks that drop UDP 7844.
 */
export function cloudflaredQuickTunnelArguments(port: number): string[] {
  return ["tunnel", "--no-autoupdate", "--protocol", "http2", "--url", `http://127.0.0.1:${port}`];
}
