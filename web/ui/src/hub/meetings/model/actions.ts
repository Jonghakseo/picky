/** Action rows and the hand-off (`PickyMeetingActionRowPolicy`, `PickyMeetingHandoffSelectionPolicy`, `PickyMeetingHandoffPolicy`). */
import { t } from "../../../i18n";
import type { HandOffFolders, MeetingAction } from "../types";
import { clock } from "./format";

const PICKLE_DELETED = "The Pickle was deleted.";
const RESTARTED = "Picky restarted before the Pickle could be created.";
const FOLDER_MISSING = "Working folder does not exist: ";

/** The Host keeps a failed hand-off as `open` with a reason. */
export type ActionState = "open" | "pickleDeleted" | "failed" | "handing" | "running" | "done";
export function actionState({ status, reason }: MeetingAction): ActionState {
  if (status !== "open") return status;
  if (!reason) return "open";
  return reason === PICKLE_DELETED ? "pickleDeleted" : "failed";
}

/** A folder under the user's home starts with `~`. */
const shortFolder = (path: string): string => path.replace(/^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=[/\\]|$)/, "~");
export { shortFolder };

/** Why an action went back to open. An unknown reason of the Host is a tooltip, not the line. */
export function actionReason(action: MeetingAction): { text: string; tone: "warning" | "tertiary"; detail?: string } | undefined {
  const { reason = "" } = action;
  switch (actionState(action)) {
    case "pickleDeleted": return { text: t("meeting.action.reason.pickleDeleted"), tone: "tertiary" };
    case "failed": {
      if (reason === RESTARTED) return { text: t("meeting.action.reason.restarted"), tone: "warning" };
      const folder = reason.startsWith(FOLDER_MISSING) ? reason.slice(FOLDER_MISSING.length).trim() : "";
      if (folder !== "") return { text: t("meeting.action.reason.folderMissing", shortFolder(folder)), tone: "warning" };
      return { text: t("meeting.action.reason.failed"), tone: "warning", detail: reason };
    }
    default: return undefined;
  }
}

const OWNER_LIMIT = 20;
export function ownerTag({ owner, ownerName }: MeetingAction): string | undefined {
  if (owner === "me") return t("meeting.action.owner.me");
  if (owner === "unknown") return undefined;
  const name = [...(ownerName ?? "").trim()];
  if (name.length === 0) return t("meeting.action.owner.someone");
  return t("meeting.action.owner.named", name.length > OWNER_LIMIT ? `${name.slice(0, OWNER_LIMIT - 1).join("")}\u2026` : name.join(""));
}
export const evidenceTime = ({ evidenceMs }: MeetingAction): string | undefined => (evidenceMs === undefined ? undefined : clock(evidenceMs));

export type Trailing = { kind: "tag"; text: string; isOwner?: boolean } | { kind: "pickle"; text: string; isFinished: boolean } | { kind: "retry" };
export function trailingOf(action: MeetingAction): Trailing | undefined {
  switch (actionState(action)) {
    case "open":
    case "pickleDeleted": {
      const text = ownerTag(action);
      return text === undefined ? undefined : { kind: "tag", text, isOwner: true };
    }
    case "handing": return { kind: "tag", text: t("meeting.action.chip.handing") };
    case "running": return { kind: "pickle", text: t("meeting.action.chip.running"), isFinished: false };
    case "done": return action.pickleSessionId === undefined ? { kind: "tag", text: t("meeting.action.chip.doneMine") } : { kind: "pickle", text: t("meeting.action.chip.done"), isFinished: true };
    case "failed": return { kind: "retry" };
  }
}

/** One a Pickle has, or is about to get, stays until that ends. */
export const canRemoveAction = (action: MeetingAction): boolean => !["handing", "running"].includes(actionState(action));
export const canHandOff = (action: MeetingAction): boolean => action.status === "open";

/** The numbers that start checked: only the one asked for, else everything but what someone else does. */
export const initiallyChecked = (actions: readonly MeetingAction[], only?: number): number[] => actions.filter((action) => canHandOff(action) && (only === undefined ? action.owner !== "other" : action.number === only)).map(({ number }) => number);
export const confirmTitle = (count: number): string => (count > 0 ? t("meeting.handoff.confirm.pickles", count) : t("meeting.handoff.confirm.none"));
/** What is left of the dock's lists without the folders that are gone: they are not offered, and take no place in the limits. */
export function existingFolders({ pinned, frequent, recent }: HandOffFolders, exist: Readonly<Record<string, boolean>>): HandOffFolders {
  const isThere = (folder: string): boolean => exist[folder] !== false;
  return { pinned: pinned.filter(isThere), frequent: frequent.filter(isThere), recent: recent.filter(isThere) };
}
/** The first folder of the dock's list that is known to be there, else the first; without one the Host takes its default. */
export function initialFolder(folders: HandOffFolders | undefined, exist: Readonly<Record<string, boolean>> = {}): string | undefined {
  const all = folders ? [...folders.pinned, ...folders.recent] : [];
  return all.find((folder) => exist[folder]) ?? all[0];
}

const FREQUENT_LIMIT = 3;
const RECENT_LIMIT = { alone: 5, besidePinned: 3 } as const;
/** Each folder once (`PickyRecentPickleFolderPolicy`): pinned, at most 3 frequent, then the recent ones left. */
export function folderSections({ pinned, frequent, recent }: HandOffFolders): HandOffFolders {
  const often = frequent.filter((folder) => !pinned.includes(folder)).slice(0, FREQUENT_LIMIT);
  const left = recent.filter((folder) => !pinned.includes(folder) && !often.includes(folder));
  return { pinned, frequent: often, recent: left.slice(0, pinned.length > 0 ? RECENT_LIMIT.besidePinned : RECENT_LIMIT.alone) };
}
/** The list with `folder` moved to `to`'s place. */
export function reordered(folders: readonly string[], folder: string, to: string): string[] {
  const rest = folders.filter((one) => one !== folder);
  const at = folders.indexOf(to);
  return at < 0 || rest.length === folders.length ? [...folders] : [...rest.slice(0, at), folder, ...rest.slice(at)];
}
export function folderNames(path: string): { name: string; parent: string } {
  const trimmed = path.replace(/[/\\]+$/, "");
  const at = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return { name: trimmed.slice(at + 1) || path, parent: shortFolder(trimmed.slice(0, Math.max(at, 1))) };
}
