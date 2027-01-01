/**
 * The connection's state in a screen's top bar, in the bar's own free space: it comes and goes without moving the page.
 * A tap opens the details (screens/ConnectionStatus.tsx).
 */
import { signal } from "@preact/signals";
import type { JSX } from "preact";
import type { ConnectionNotice } from "../app/connection-notice";
import { t } from "../app/i18n";
import { MacOfflineIcon, Spinner } from "./icons";

export const connectionDetailsOpen = signal(false);

export const CONNECTION_TITLES: Record<ConnectionNotice, string> = {
  deviceOffline: "remote.connection.deviceOffline",
  reconnecting: "remote.connection.reconnecting",
  unreachable: "remote.connection.unreachable",
  macOffline: "remote.mac.offline.title",
};

export function ConnectionChip({ notice }: { notice: ConnectionNotice | undefined }): JSX.Element | null {
  if (!notice) return null;
  const connecting = notice === "reconnecting";
  const label = t(connecting ? "remote.connection.chip.connecting" : "remote.connection.chip.disconnected");
  return (
    <button
      class={`connection-chip tap-target${connecting ? "" : " is-away"}`}
      type="button"
      aria-label={`${label}, ${t(CONNECTION_TITLES[notice])}`}
      aria-haspopup="dialog"
      onClick={() => (connectionDetailsOpen.value = true)}
    >
      {connecting ? <Spinner /> : <MacOfflineIcon size={12} />}
      <span>{label}</span>
    </button>
  );
}
