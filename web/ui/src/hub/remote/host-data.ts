/** The page's data from what the Host sends (`PickyRemoteAccessController` and `PickyHostRemoteAccess` put the same words to the same codes). */
import type { RemoteAccessState, RemoteActivity } from "@src/host/remote-access-protocol";
import { t } from "../../i18n";
import { ingressName } from "./model";
import type { GatewayState, QuickTunnel, RemoteData, RemoteDevice, TailscaleState } from "./types";

function gatewayState(gateway: RemoteAccessState["gateway"]): GatewayState {
  if (gateway.kind !== "failed") return { kind: gateway.kind };
  const reason = (): string => {
    switch (gateway.reason) {
      case "portInUse": return t("settings.remote.error.portInUse", String(gateway.port ?? 0));
      case "notBuilt": return t("settings.remote.error.notBuilt");
      case "spawnFailed": return t("settings.remote.error.missingExecutable", "node");
      case "protocolMismatch": return t("settings.remote.error.protocolMismatch");
      case "exited": return t("settings.remote.error.exited", String(gateway.exitStatus ?? 1));
    }
  };
  return { kind: "failed", reason: reason() };
}

function tailscaleState({ error, ...tailscale }: RemoteAccessState["tailscale"]): TailscaleState {
  if (!error) return tailscale;
  return { ...tailscale, error: error.code === "commandFailed" ? error.message : error.code === "notInstalled" ? t("settings.remote.tailscale.error.notInstalled") : t("settings.remote.tailscale.error.generic") };
}

function quickTunnel({ state, ...tunnel }: RemoteAccessState["quickTunnel"]): QuickTunnel {
  if (state.kind !== "failed") return { ...tunnel, state };
  return { ...tunnel, state: { kind: "failed", reason: state.message ?? t("settings.remote.cloudflare.quick.error.exited", String(state.exitStatus ?? 1)) } };
}

function deviceOf({ lastIp, lastIngress, createdAt: _, ...device }: RemoteAccessState["devices"][number]): RemoteDevice {
  return lastIp === undefined ? device : { ...device, lastOrigin: [lastIngress && ingressName(lastIngress), lastIp].filter(Boolean).join(" \u00b7 ") };
}

/** Undefined where nothing runs the gateway. `roomTitles`: this computer's title for each Pickle. */
export function remoteData(access: RemoteAccessState | null, activity: RemoteActivity | null, roomTitles: Readonly<Record<string, string>>): RemoteData | undefined {
  if (!access) return undefined;
  return {
    ...access, gateway: gatewayState(access.gateway), tailscale: tailscaleState(access.tailscale), quickTunnel: quickTunnel(access.quickTunnel), devices: access.devices.map(deviceOf),
    // The phone's own dictation needs the Mac app; no Host asks for the system's leave.
    isRequestingSpeech: false,
    activity: activity ?? { entries: [], hasMore: false, isLoading: true }, roomTitles,
  };
}
