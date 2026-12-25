import { t } from "@ui/i18n";
import type { HostConnectionStatus } from "../../../client-core/src/page/protocol";
import type { PageSource } from "./source";

/** Why nothing on the page is live now, or undefined while everything is. `status` is the Host's, of the `connection` topic. */
export function connectionText(source: Pick<PageSource, "linked" | "signedOut">, status: HostConnectionStatus | undefined): string | undefined {
  if (source.signedOut.value) return t("desktop.connection.signedOut");
  if (!source.linked.value || status === "connecting" || status === "hostStarting" || status === "registrationRejected") return t("desktop.connection.connecting");
  if (status === "hostMissing" || status === "stopped") return t("desktop.connection.missing");
  if (status === "protocolMismatch" || status === "buildMismatch") return t("desktop.connection.mismatch");
  return status === "unauthorized" ? t("desktop.connection.refused") : undefined;
}
