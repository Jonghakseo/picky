/**
 * Which entrance the phones come through (docs/remote-pwa-implementation.md 2.3, "Client IP").
 *
 * The app and the Host both start the gateway, and the user can switch the entrance while it runs (Tailscale Serve and
 * `cloudflared` are swapped in front of the same gateway). So the gateway does not take the entrance at launch: it reads
 * the user's choice from `Settings/settings.json` (`remoteAccess.entrance`), the file the app writes and the Host already
 * reads, at most once per `INGRESS_REFRESH_MS`. Undefined means unknown (no file, no field): the gateway then reads
 * headers as it always did.
 */
import { readRemoteEntrance, type RemoteEntrance } from "../host/remote-access/settings.js";

export type GatewayIngress = RemoteEntrance;

/** A switch in the app reaches the gateway within this long. */
export const INGRESS_REFRESH_MS = 5_000;

export class IngressReader {
  private known: GatewayIngress | undefined;
  private readAt: number | undefined;

  constructor(
    private readonly read: () => { entrance?: GatewayIngress } | undefined,
    private readonly now: () => number = () => Date.now(),
  ) {}

  static forAppSupport(appSupportDir: string): IngressReader {
    return new IngressReader(() => readRemoteEntrance(appSupportDir));
  }

  current(): GatewayIngress | undefined {
    const now = this.now();
    if (this.readAt === undefined || now - this.readAt >= INGRESS_REFRESH_MS) {
      this.readAt = now;
      // A file caught mid-write keeps the last answer rather than falling back to "unknown".
      const result = this.read();
      if (result) this.known = result.entrance;
    }
    return this.known;
  }
}
