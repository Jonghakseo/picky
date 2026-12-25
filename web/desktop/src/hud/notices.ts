/**
 * The page's topics as the HUD's cards and the dock's rows say them: the Host this client starts, alarms, stored credentials about to be
 * used, and the inbox (Picky/App/DaemonHealth/PickyDaemonHealthPresentation.swift, Picky/Vault/PickyVaultNoticePresentation.swift).
 */
import { alarmCard, type AlarmCard, type ServiceNotice, type VaultNotice } from "@ui/hud-panels/model/notices";
import { t } from "@ui/i18n";
import { sourceText } from "@ui/hub/inbox/presentation";
import type { AlarmsState, HostServiceState, InboxState, VaultNotice as WaitingUse } from "../../../client-core/src/page/protocol";
import type { AlarmNotice, MailNotice } from "../dock/model";
import { serviceHealth } from "../page/service-health";

/** The dashboard's card says the same, with its technical line. The first action is the card's button; the rest are the Hub's. */
export function serviceNotice(service: HostServiceState | undefined): ServiceNotice | undefined {
  const health = serviceHealth(service);
  if (!health) return undefined;
  const { kind, title, detail, primary, secondary } = health;
  return { kind, title, detail, actions: [...(primary ? [primary] : []), ...secondary] };
}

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
