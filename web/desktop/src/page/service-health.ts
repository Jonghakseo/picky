/** What the pages say about the local service of this client (`PickyDaemonHealthPresentation`): the HUD's card and the dashboard's say the same. */
import { t } from "@ui/i18n";
import type { HealthAction, ServiceHealth } from "@ui/hub/dashboard/cards";
import type { HostFailure, HostServiceState } from "../../../client-core/src/page/protocol";

export const DOWNLOAD_PAGE = "https://picky.day";
/** The first restart is over within a second: telling of it would only flash a card. */
const FIRST_SHOWN_RESTART = 2;

const joined = (...parts: Array<string | undefined>): { technicalDetail?: string } => {
  const text = parts.filter((part) => part !== undefined).join(" \u00b7 ");
  return text === "" ? {} : { technicalDetail: text };
};
const optional = (key: string, value: string | number | undefined): string | undefined => (value === undefined ? undefined : t(key, String(value)));

/** Undefined while there is nothing to tell, and for a page whose client starts no service. */
export function serviceHealth(service: HostServiceState | undefined): ServiceHealth | undefined {
  if (service?.status === "restarting" && service.attempt >= FIRST_SHOWN_RESTART) return { kind: "restarting", title: t("daemonHealth.restarting.title"), detail: t("daemonHealth.restarting.detail"), secondary: [] };
  return service?.status === "failed" ? { kind: "failed", secondary: [], ...failed(service.failure) } : undefined;
}

/** "Show logs" and "Report a problem" are left out: no shell can do them yet. */
function failed({ cause, port, lastExitCode, restartAttempts, holder }: HostFailure): Pick<ServiceHealth, "title" | "detail" | "technicalDetail"> & { primary: HealthAction } {
  const attempts = restartAttempts > 0 ? t("daemonHealth.meta.attempts", restartAttempts) : undefined;
  const whose = joined(optional("daemonHealth.meta.hostBuild", holder?.buildId), optional("daemonHealth.meta.pid", holder?.pid));
  switch (cause) {
    case "portInUse": return { title: t("daemonHealth.portInUse.title", String(port ?? 0)), detail: t("daemonHealth.portInUse.detail"), ...joined(optional("daemonHealth.meta.port", port), attempts), primary: "retry" };
    case "portReserved": return { title: t("desktop.health.portReserved.title", String(port ?? 0)), detail: t("desktop.health.portReserved.detail"), ...joined(optional("daemonHealth.meta.port", port)), primary: "retry" };
    case "repeatedCrash": return { title: t("daemonHealth.repeatedCrash.title"), detail: t("daemonHealth.repeatedCrash.detail", restartAttempts), ...joined(optional("daemonHealth.meta.exitCode", lastExitCode), attempts), primary: "retry" };
    // Picky ships its own Node here, so a wrong one is a broken install as well.
    case "filesMissing": case "nodeUnsupported": return { title: t("daemonHealth.reinstall.title"), detail: t("daemonHealth.reinstall.detail"), primary: "openDownloadPage" };
    case "hostStopped": return { title: t("daemonHealth.hostStopped.title"), detail: t("daemonHealth.hostStopped.detail"), primary: "retry" };
    case "launchFailed": return { title: t("daemonHealth.launchFailed.title"), detail: t("daemonHealth.launchFailed.detail"), ...joined(attempts), primary: "retry" };
    case "otherHostRunning": return holder?.lifetime === "background"
      ? { title: t("daemonHealth.otherHost.title"), detail: t("daemonHealth.otherHost.detail"), ...whose, primary: "stopOtherHostAndStart" }
      // It ends with its own app; stopping it here would only have that app start it again.
      : { title: t("daemonHealth.otherApp.title"), detail: t("daemonHealth.otherApp.detail"), ...whose, primary: "retry" };
  }
}
