/**
 * The page's topics as the HUD's cards and the dock's rows say them: the Host this client starts, alarms, stored credentials about to be
 * used, and the inbox (Picky/App/DaemonHealth/PickyDaemonHealthPresentation.swift, Picky/Vault/PickyVaultNoticePresentation.swift).
 */
import { alarmCard, type AlarmCard, type ServiceAction, type ServiceNotice, type VaultNotice } from "@ui/hud-panels/model/notices";
import { t } from "@ui/i18n";
import { sourceText } from "@ui/hub/inbox/presentation";
import type { AlarmsState, HostFailure, HostServiceState, InboxState, VaultNotice as WaitingUse } from "../../../client-core/src/page/protocol";
import type { AlarmNotice, MailNotice } from "../dock/model";

/** The first restart usually takes a second: a card for it would only flash. */
const FIRST_SHOWN_RESTART = 2;

export function serviceNotice(service: HostServiceState | undefined): ServiceNotice | undefined {
  if (service?.status === "restarting" && service.attempt >= FIRST_SHOWN_RESTART) return { kind: "restarting", title: t("daemonHealth.restarting.title"), detail: t("daemonHealth.restarting.detail"), actions: [] };
  if (service?.status !== "failed") return undefined;
  const { failure } = service;
  return { kind: "failed", ...failureWords(failure), actions: failureActions(failure) };
}

function failureWords({ cause, port, restartAttempts, holder }: HostFailure): { title: string; detail: string } {
  switch (cause) {
    // Windows keeping a port for itself reads the same to a user: something else has it. There is no wording of its own yet.
    case "portInUse": case "portReserved": return { title: t("daemonHealth.portInUse.title", String(port ?? 0)), detail: t("daemonHealth.portInUse.detail") };
    case "repeatedCrash": return { title: t("daemonHealth.repeatedCrash.title"), detail: t("daemonHealth.repeatedCrash.detail", restartAttempts) };
    case "filesMissing": case "nodeUnsupported": return { title: t("daemonHealth.reinstall.title"), detail: t("daemonHealth.reinstall.detail") };
    case "hostStopped": return { title: t("daemonHealth.hostStopped.title"), detail: t("daemonHealth.hostStopped.detail") };
    case "otherHostRunning":
      return holder?.lifetime === "background" ? { title: t("daemonHealth.otherHost.title"), detail: t("daemonHealth.otherHost.detail") } : { title: t("daemonHealth.otherApp.title"), detail: t("daemonHealth.otherApp.detail") };
    case "launchFailed": return { title: t("daemonHealth.launchFailed.title"), detail: t("daemonHealth.launchFailed.detail") };
  }
}

/** The first one is the card's button; the rest are the Hub's. */
function failureActions({ cause, holder }: HostFailure): ServiceAction[] {
  if (cause === "filesMissing" || cause === "nodeUnsupported") return ["openDownloadPage", "viewLogs"];
  if (cause === "otherHostRunning" && holder?.lifetime === "background") return ["stopOtherHostAndStart", "viewLogs"];
  return cause === "repeatedCrash" || cause === "launchFailed" ? ["retry", "reportProblem", "viewLogs"] : ["retry", "viewLogs"];
}

export const DOWNLOAD_PAGE = "https://picky.day";
export const ALARM_SNOOZE_MINUTES = 5;

export const firstAlarm = (state: AlarmsState | undefined): AlarmCard | undefined => alarmCard((state?.alarms ?? []).map(({ id, message, state: held, fireAt }) => ({ id, message, state: held, fireAt })));
export const dockAlarm = (alarm: AlarmCard): AlarmNotice => ({ message: alarm.message, firedAt: alarm.fireAt, ringing: alarm.isRinging, others: alarm.others });

/** The newest arrival, and how many more came since the last one was opened. */
export function dockMail(inbox: InboxState | undefined, mainAgentName: string): (MailNotice & { itemId: string }) | undefined {
  const newest = inbox?.arrivals.at(-1);
  return newest && { itemId: newest.id, title: newest.title, source: sourceText(newest, mainAgentName), others: inbox!.arrivals.length - 1 };
}

export function vaultNotice({ id, itemName, requester, route, target, secrets, startedAt, firesAt }: WaitingUse): VaultNotice {
  // The main agent is named by its role: its own name is the user's text.
  const who = requester.kind === "pickle" ? requester.label?.trim() || t("common.pickle") : requester.task ? t("vault.notice.requester.task", requester.task) : t("vault.notice.requester.main");
  const typed = (): string => {
    const [password, otp] = [secrets!.includes("password"), secrets!.includes("otp")];
    return password && otp ? t("vault.use.secret.passwordAndOtp") : password ? t("vault.use.secret.password") : otp ? t("vault.use.secret.otp") : t("vault.use.secret.username");
  };
  const detail = route === "browser" && secrets ? t("vault.notice.detail.browser", who, target, typed()) : route === "otpEnroll" ? t("vault.notice.detail.otpEnroll", who, target) : route === "command" ? t("vault.notice.detail.command", who, target) : t("vault.notice.detail", who, target);
  return { id, itemName, detail, startedAt, firesAt };
}
