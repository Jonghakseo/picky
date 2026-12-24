/** What the update buttons and the line beside them say (`PickyUpdateCheckStatus`, `PickyDashboardUpdateState.buttonTitleKey`). */
import type { SymbolName } from "../../icon/Icon";
import { currentLocale, t } from "../../i18n";

export type UpdateStatus =
  | { kind: "lastChecked"; at: number }
  | { kind: "checking" }
  | { kind: "upToDate" }
  | { kind: "checkFailed" }
  | { kind: "updateFailed" }
  | { kind: "available"; version: string }
  | { kind: "downloading" }
  | { kind: "ready"; version: string }
  | { kind: "installing" };
export type UpdateAction = "checkForUpdates" | "startUpdate" | "installReadyUpdate" | "openReleaseNotes";
export type UpdateTone = "neutral" | "progress" | "success" | "danger" | "action";

export interface UpdateState {
  currentVersion: string;
  /** What there is to report, `lastChecked` included. */
  status?: UpdateStatus;
  /** What the button does; without one it is disabled. */
  action?: UpdateAction;
}

const TONE: Record<UpdateStatus["kind"], UpdateTone> = {
  lastChecked: "neutral", checking: "progress", downloading: "progress", installing: "progress",
  upToDate: "success", checkFailed: "danger", updateFailed: "danger", available: "action", ready: "action",
};
export const updateTone = (status: UpdateStatus): UpdateTone => TONE[status.kind];

export function updateToneIcon(tone: UpdateTone): SymbolName | undefined {
  if (tone === "success") return "checkmark.circle.fill";
  if (tone === "danger") return "exclamationmark.circle.fill";
  return tone === "action" ? "arrow.down.circle.fill" : undefined;
}

function buttonKey(action: UpdateAction | undefined): string {
  if (action === "startUpdate") return "hub.update.button.install";
  if (action === "installReadyUpdate") return "hub.dashboard.update.install";
  return action === "openReleaseNotes" ? "hub.dashboard.update.releaseNotes" : "hub.settings.checkUpdates.action";
}

/** The button of the settings row. */
export function updateButton({ status, action }: UpdateState): { titleKey: string; isPrimary: boolean; isEnabled: boolean } {
  const failed = status !== undefined && updateTone(status) === "danger";
  return {
    titleKey: failed && action !== undefined ? "hub.common.retry" : buttonKey(action),
    isPrimary: action === "startUpdate" || action === "installReadyUpdate",
    isEnabled: action !== undefined,
  };
}

/** The key that takes the place of the narrow sidebar button's title while there is a result worth reporting. */
function sidebarStatusKey(status: UpdateStatus | undefined): string | undefined {
  switch (status?.kind) {
    case "checking": return "hub.dashboard.update.checking.button";
    case "upToDate": return "hub.sidebar.update.upToDate";
    case "checkFailed": return "hub.sidebar.update.checkFailed";
    case "updateFailed": return "hub.sidebar.update.updateFailed";
    default: return undefined;
  }
}

export function updateSidebarRow({ status, action }: UpdateState): { titleKey: string; icon: SymbolName; tone: UpdateTone; isBusy: boolean; isEnabled: boolean } {
  const reported = sidebarStatusKey(status);
  const tone = reported === undefined || status === undefined ? "neutral" : updateTone(status);
  return { titleKey: reported ?? buttonKey(action), icon: updateToneIcon(tone) ?? "arrow.down.circle", tone, isBusy: tone === "progress", isEnabled: action !== undefined };
}

/** Today's check shows its time, an earlier one its date as well. */
export function checkTime(at: number, now: number): string {
  const time: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
  const isToday = new Date(at).toDateString() === new Date(now).toDateString();
  return new Intl.DateTimeFormat(currentLocale(), isToday ? time : { year: "numeric", month: "short", day: "numeric", ...time }).format(at);
}

/** The line beside the settings button, which has room for the version. */
export function updateStatusText(status: UpdateStatus, currentVersion: string, now: number): string {
  switch (status.kind) {
    case "lastChecked": return t("hub.updateStatus.lastChecked", checkTime(status.at, now));
    case "checking": return t("hub.dashboard.update.checking.button");
    case "upToDate": return t("hub.updateStatus.upToDate", currentVersion);
    case "checkFailed": return t("hub.updateStatus.checkFailed");
    case "updateFailed": return t("hub.dashboard.update.failed.title");
    case "available": return t("hub.updateStatus.available", status.version);
    case "downloading": return t("hub.dashboard.update.downloading.button");
    case "ready": return t("hub.dashboard.update.ready.title", status.version);
    case "installing": return t("hub.dashboard.update.installing");
  }
}
