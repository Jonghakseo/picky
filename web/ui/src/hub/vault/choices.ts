/** What happens before an item is used, and who may use it (`PickyVaultApprovalChoice`, `PickyVaultSubjectChoice`). */
import { t } from "../../i18n";
import { plural } from "../components/counted";
import type { VaultItem, VaultItemPatch } from "./types";

type Settings = Pick<VaultItem, "approval" | "notifySeconds" | "askTimeoutSeconds">;
/** The Host's three numbers as the one menu a person sees. The number is seconds. */
export type ApprovalChoice = "direct" | "ask" | `notify:${number}` | `deny:${number}`;
export const DEFAULT_APPROVAL: ApprovalChoice = "notify:5";

export const NOTIFY_SECONDS = [3, 5, 10] as const;
export const DENY_SECONDS = [30, 60, 300] as const;
const secondsOf = (choice: ApprovalChoice): number => Number(choice.split(":")[1]);
export const isNotify = (choice: ApprovalChoice): choice is `notify:${number}` => choice.startsWith("notify:");
export const isAsk = (choice: ApprovalChoice): boolean => choice === "ask" || choice.startsWith("deny:");

/** The limit counts under "ask" only. An approval this page does not know reads as the most careful one. */
export function approvalOf({ approval, notifySeconds, askTimeoutSeconds }: Settings): ApprovalChoice {
  if (approval === "direct") return "direct";
  if (approval === "notify") return `notify:${notifySeconds}`;
  return askTimeoutSeconds === undefined ? "ask" : `deny:${askTimeoutSeconds}`;
}
/** "Ask" without a limit takes away one the item had. "Direct" leaves the numbers alone. */
export function approvalPatch(choice: ApprovalChoice): Pick<VaultItemPatch, "approval" | "notifySeconds" | "askTimeoutSeconds"> {
  if (choice === "direct") return { approval: "direct" };
  if (isNotify(choice)) return { approval: "notify", notifySeconds: secondsOf(choice) };
  return { approval: "ask", askTimeoutSeconds: choice === "ask" ? null : secondsOf(choice) };
}
/** For an item that is not there yet, which has no limit to take away. */
export function newItemApproval(choice: ApprovalChoice): Pick<Settings, "approval"> & Partial<Settings> {
  const { askTimeoutSeconds, ...rest } = approvalPatch(choice) as Pick<Settings, "approval"> & Partial<Omit<Settings, "askTimeoutSeconds">> & { askTimeoutSeconds?: number | null };
  return askTimeoutSeconds ? { ...rest, askTimeoutSeconds } : rest;
}

export function durationText(seconds: number): string {
  const minutes = seconds / 60;
  return seconds >= 60 && Number.isInteger(minutes) ? plural(minutes, "vault.duration.minutes.one", "vault.duration.minutes.other") : plural(seconds, "vault.duration.seconds.one", "vault.duration.seconds.other");
}
export function approvalTitle(choice: ApprovalChoice): string {
  if (choice === "direct") return t("vault.approval.direct");
  if (choice === "ask") return t("vault.approval.ask");
  return isNotify(choice) ? t("vault.approval.notify", durationText(secondsOf(choice))) : t("vault.approval.askThenDeny", durationText(secondsOf(choice)));
}
const withOwn = (standard: readonly number[], own: number | undefined): number[] => [...new Set(own === undefined ? standard : [...standard, own])].sort((one, other) => one - other);

/** The menu, with the item's own number when it is none of the standard ones. */
export function approvalOptions(current?: ApprovalChoice): { value: ApprovalChoice; title: string }[] {
  const own = (kind: "notify" | "deny"): number | undefined => (current?.startsWith(`${kind}:`) ? secondsOf(current) : undefined);
  const choices: ApprovalChoice[] = ["direct", ...withOwn(NOTIFY_SECONDS, own("notify")).map((seconds) => `notify:${seconds}` as const), "ask", ...withOwn(DENY_SECONDS, own("deny")).map((seconds) => `deny:${seconds}` as const)];
  return choices.map((value) => ({ value, title: approvalTitle(value) }));
}
/** The menu under "Notify, then use". */
export const notifyOptions = (seconds: number): { value: ApprovalChoice; title: string }[] => withOwn(NOTIFY_SECONDS, seconds).map((value) => ({ value: `notify:${value}` as const, title: t("vault.approval.notify.after", durationText(value)) }));
/** The menu under "Ask before use". */
export const silenceOptions = (seconds: number | undefined): { value: ApprovalChoice; title: string }[] => [
  { value: "ask", title: t("vault.approval.ask.waitForever") }, ...withOwn(DENY_SECONDS, seconds).map((value) => ({ value: `deny:${value}` as const, title: t("vault.approval.ask.denyAfter", durationText(value)) })),
];

export type Subject = VaultItem["subject"];
export const SUBJECTS: readonly Subject[] = ["main", "pickle", "both"];
/** The main agent by its role: the user's name for it is no scope. */
export const subjectOptions = (): { value: Subject; title: string }[] => [{ value: "main", title: t("vault.subject.main") }, { value: "pickle", title: t("vault.subject.pickle") }, { value: "both", title: t("vault.subject.both") }];
