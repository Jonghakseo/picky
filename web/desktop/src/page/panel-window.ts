/** What the report and the tool history window share: how the Pickle looks in the dock, and what a panel asks its page for. */
import type { PanelActions } from "@ui/hud-panels/components/parts";
import type { PageBase } from "./document";
import { cardFiles } from "../card/files";
import type { DockState, WindowState } from "../../../client-core/src/page/protocol";
import { groupAccent, groupName, NO_GROUP_ACCENT, pickleName } from "../dock/text";
import { t } from "@ui/i18n";

export interface PickleLook {
  title: string;
  groupName?: string;
  color: string;
}

export function pickleLook(sessionId: string, pickle: WindowState["pickle"] | undefined, dock: DockState | undefined): PickleLook {
  const group = dock?.entries.flatMap((entry) => (entry.kind === "group" && entry.group.memberIds.includes(sessionId) ? [entry.group] : []))[0];
  return { title: pickle ? pickleName(pickle as Parameters<typeof pickleName>[0]) : "", ...(group ? { groupName: groupName(group) } : {}), color: group ? groupAccent(group.colorRaw) : NO_GROUP_ACCENT };
}

export function panelActions(page: PageBase): PanelActions & { openPath(path: string): void } {
  const files = cardFiles(page.source, page.sessionId);
  return {
    copyText: page.copyText, openUrl: page.openUrl, readImage: files.image,
    openFile: async (path) => (await files.open(path)).ok, revealFile: async (path) => (await files.reveal(path)).ok,
    openPath: (path) => void files.open(path).then((result) => { if (!result.ok) page.say(`${result.error.code === "notFound" ? t("hud.markdownLink.fileNotFound") : t("hud.markdownLink.cannotOpen")} ${path}`); }),
  };
}
