/**
 * What the toast says when something the user did here did not happen: which action, and why (Picky/Sessions/PickySessionActionFailure.swift,
 * PickyRenameFailureText.swift). The phone and the Hub say so in their own place.
 */
import { t } from "@ui/i18n";
import { checkRenameTitle } from "@ui/room/policy/room-menu";
import type { CommandFailure, CommandName } from "../../../client-core/src/page/protocol";

export type FailedAction = "createPickle" | "rename" | "duplicate" | "rewind" | "undoRewind" | "archiveGroup" | "updateFolderList";
export interface ActionFailure { title: string; reason: string }

const title = (action: FailedAction): string => ({
  createPickle: t("hud.actionFailure.createPickle"), rename: t("hud.actionFailure.rename"), duplicate: t("hud.actionFailure.duplicate"), rewind: t("hud.actionFailure.rewind"),
  undoRewind: t("hud.actionFailure.undoRewind"), archiveGroup: t("hud.actionFailure.archiveGroup"), updateFolderList: t("hud.actionFailure.updateFolderList"),
})[action];

/** The commands of a page that are one of these; the others say what they changed themselves. */
export const actionOf = (command: CommandName): FailedAction | undefined => (command.startsWith("folders.") ? "updateFolderList" : undefined);

/** Codes of a Pickle whose process starts, stops, or moves: the same name can be given in a moment. */
const OWNER_BUSY: ReadonlySet<string> = new Set(["ownerUnavailable", "runtimeRestarting"]);

export function actionFailure(action: FailedAction, { code, message, uncertain }: CommandFailure): ActionFailure {
  const reason = action === "rename" ? renameReason(code, message, uncertain)
    : action === "duplicate" && code === "workingDirectoryMissing" ? t("hud.workingFolder.missing.title")
      : uncertain ? t("desktop.toast.uncertain.detail") : message;
  return { title: title(action), reason };
}

function renameReason(code: string, message: string, uncertain: boolean): string {
  if (uncertain) return t("hud.rename.error.unconfirmed");
  if (code === "invalid") return t("hud.rename.error.invalidName");
  return OWNER_BUSY.has(code) ? t("hud.rename.error.ownerUnavailable") : message;
}

/** A name the Host would refuse is not sent. */
export const refusedName = (name: string): ActionFailure | undefined => (checkRenameTitle(name).ok ? undefined : actionFailure("rename", { code: "invalid", message: "", uncertain: false }));
