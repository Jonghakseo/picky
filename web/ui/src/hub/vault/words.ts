/** The use log, who asked, and a sentence for each way something fails (`PickyVaultPresentation`, `PickyVaultImportPresentation`, `PickyVaultOtpSupport`). */
import { currentLocale, t } from "../../i18n";
import { nearDay } from "../statistics/calendar";
import { FORM_LIMITS } from "./form";
import type { FailureCode, ImportOutcome, ImportReview, OtpIssue, SkipReason, VaultGrant, VaultItem, VaultUse } from "./types";

export function failureText(code: FailureCode): string {
  switch (code) {
    case "vaultNameTaken": return t("vault.error.nameTaken");
    case "vaultNotFound": return t("vault.error.notFound");
    case "vaultInvalid": return t("vault.error.invalid");
    case "vaultWriteFailed": return t("vault.error.writeFailed");
    case "disconnected": return t("vault.error.disconnected");
    case "timedOut": return t("vault.error.timedOut");
    case "emptyValue": return t("vault.error.emptyValue");
    case "keyStore": return t("vault.error.keychain");
    case "noValue": return t("vault.detail.token.missing");
    default: return t("vault.error.generic");
  }
}

// MARK: Uses

function requesterName({ kind, label, task }: VaultUse["requester"]): string {
  const name = label?.trim();
  if (kind === "pickle") return name ? t("vault.requester.pickle.named", name) : t("vault.requester.pickle");
  const agent = name || "Picky";
  return task?.trim() ? t("vault.requester.task.named", agent, task.trim()) : agent;
}
/** The Pickle that is still allowed, and for a login which of its two secrets. */
export function grantText({ sessionId, sessionLabel, secret }: VaultGrant, item: VaultItem): string {
  const name = requesterName({ kind: "pickle", sessionId, ...(sessionLabel === undefined ? {} : { label: sessionLabel }) });
  return item.kind === "login" ? `${name} \u00b7 ${secret === "otp" ? t("vault.grants.secret.otp") : t("vault.grants.secret.password")}` : name;
}

/** The Host's codes as the rule that stopped a use. */
const REFUSAL_KEY: Readonly<Record<string, string>> = {
  vaultItemUnavailable: "vault.use.refused.itemUnavailable", vaultTargetNotAllowed: "vault.use.refused.targetNotAllowed", vaultNeedsUser: "vault.use.refused.needsUser", vaultApprovalExpired: "vault.use.refused.approvalExpired",
  vaultChanged: "vault.use.refused.changed", vaultAppUnavailable: "vault.use.refused.appUnavailable", vaultValueMissing: "vault.use.refused.valueMissing", vaultRequestFailed: "vault.use.refused.requestFailed",
  vaultPageMismatch: "vault.use.refused.pageMismatch", vaultBrowserUnavailable: "vault.use.refused.browserUnavailable", vaultFillFailed: "vault.use.refused.fillFailed", vaultOtpMissing: "vault.use.refused.otpMissing",
  vaultOtpExists: "vault.use.refused.otpExists", vaultOtpNoQr: "vault.use.refused.otpNoQr", vaultOtpUnsupported: "vault.use.refused.otpUnsupported",
};
const refusal = (code: string | undefined): string | undefined => (code ? t(REFUSAL_KEY[code] ?? "vault.use.refused.other") : undefined);

function typedText(secrets: NonNullable<VaultUse["secrets"]>): string {
  const [password, otp] = [secrets.includes("password"), secrets.includes("otp")];
  return password && otp ? t("vault.use.secret.passwordAndOtp") : password ? t("vault.use.secret.password") : otp ? t("vault.use.secret.otp") : t("vault.use.secret.username");
}

export interface LogRow {
  who: string;
  what: string;
  result: string;
  tone: "success" | "neutral" | "warning";
}
export function logRow({ requester, route, target, secrets, approval, outcome, detail }: VaultUse): LogRow {
  const how = { direct: t("vault.use.approval.direct"), grant: t("vault.use.approval.grant"), asked: t("vault.use.approval.asked"), notified: t("vault.use.approval.notified") };
  const act = { http: undefined, browser: t("vault.use.route.browser"), otpEnroll: t("vault.use.route.otpEnroll"), command: t("vault.use.route.command") };
  const result = ((): { result: string; tone: LogRow["tone"]; note?: string | undefined } => {
    switch (outcome) {
      case "used": return { result: t("vault.use.result.used"), tone: "success", note: how[approval] };
      case "denied": return { result: t("vault.use.result.denied"), tone: "neutral", note: t("vault.use.note.denied") };
      case "timeout": return { result: t("vault.use.result.denied"), tone: "neutral", note: t("vault.use.note.timeout") };
      case "cancelled": return { result: t("vault.use.result.cancelled"), tone: "neutral", note: t("vault.use.note.cancelled") };
      case "refused": return { result: t("vault.use.result.refused"), tone: "warning", note: refusal(detail) };
      case "failed": return { result: t("vault.use.result.failed"), tone: "warning", note: refusal(detail) ?? t("vault.use.note.failed") };
      // A newer Host may know more.
      default: return { result: t("vault.use.result.unknown"), tone: "neutral" };
    }
  })();
  return { who: requesterName(requester), what: [act[route], target, route === "browser" && secrets && typedText(secrets), result.note].filter(Boolean).join(" \u00b7 "), result: result.result, tone: result.tone };
}
/** "Today 3:48 PM", or the date. */
export function logTime(at: number, now: number): string {
  const format = (options: Intl.DateTimeFormatOptions): string => new Intl.DateTimeFormat(currentLocale(), options).format(at);
  const time = format({ hour: "numeric", minute: "2-digit" });
  const near = nearDay(at, now);
  if (near) return near === "today" ? t("hub.stats.activity.today", time) : t("hub.stats.activity.yesterday", time);
  return `${format({ year: "2-digit", month: "numeric", day: "numeric" })} ${time}`;
}

// MARK: Import

/** The names a review lists of each kind. */
export const REVIEW_NAMES = 200;
export const skipText = (reason: SkipReason): string => ({
  emptyPassword: t("vault.import.skip.emptyPassword"), passwordTooLong: t("vault.import.skip.passwordTooLong"), notHTTPS: t("vault.import.skip.notHTTPS"), invalidHost: t("vault.import.skip.invalidHost"),
  usernameTooLong: t("vault.import.skip.usernameTooLong", FORM_LIMITS.username), usernameInvalid: t("vault.import.skip.usernameInvalid"),
})[reason];
/** The button names all it will do. */
export function importTitle({ added, updates }: ImportReview): string {
  if (added > 0 && updates.count > 0) return t("vault.import.confirm.newAndUpdates", added, updates.count);
  if (added > 0) return t("vault.import.confirm.new", added);
  return updates.count > 0 ? t("vault.import.confirm.updates", updates.count) : t("vault.import.confirm.empty");
}
export const importedTitle = ({ created, updated }: ImportOutcome): string => (created > 0 ? t("vault.import.done.created", created) : updated > 0 ? t("vault.import.done.updated", updated) : t("vault.import.done.none"));

// MARK: One-time passwords

export const otpIssueText = (issue: OtpIssue): string => ({
  noQR: t("vault.otp.error.noQR"), imageUnreadable: t("vault.otp.error.imageUnreadable"), dropUnreadable: t("vault.otp.error.dropUnreadable"), clipboardEmpty: t("vault.otp.error.clipboardEmpty"), screen: t("vault.otp.error.screen"),
  notAKey: t("vault.otp.error.notAKey"), notTimeBased: t("vault.otp.error.notTimeBased"), migrationExport: t("vault.otp.error.migrationExport"), unsupported: t("vault.otp.error.unsupported"), invalidSecret: t("vault.otp.error.invalidSecret"),
})[issue];
/** Whole seconds until the next code. Every period begins on a whole second of the clock. */
export const secondsLeft = (period: number, now: number): number => period - (Math.floor(now / 1_000) % period);
