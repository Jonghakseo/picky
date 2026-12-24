/** The context and the memo: what a folded row previews, and what happened to a memo while it was edited (`PickyHubMeetingsPresentation`). */
import { t } from "../../../i18n";
import type { MeetingMaterial, MeetingSummary } from "../types";

export type DocumentKind = "context" | "memo" | "materials";

/** Open on a meeting without notes yet, where writing them is what the tab is for. */
export const documentsStartOpen = ({ status }: MeetingSummary): boolean => status !== "ready";

/** The first readable line: no headings, no list or check marks, no bold marks. */
export function previewLine(markdown: string | undefined): string | undefined {
  for (const raw of (markdown ?? "").split(/[\r\n]+/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const words = line.replace(/^(?:- \[[ xX]\] |[-*+] )/, "").replaceAll("**", "").trim();
    if (words !== "") return words;
  }
  return undefined;
}

export function documentsPreview({ context, memo, materials }: { context?: string; memo?: string; materials: readonly MeetingMaterial[] }): string | undefined {
  const count = materials.length === 0 ? undefined : t(materials.length === 1 ? "hub.meetings.materials.count.one" : "hub.meetings.materials.count.other", materials.length);
  return [previewLine(context), previewLine(memo), count].filter(Boolean).join(" \u00b7 ") || undefined;
}

const plain = (text: string): string => text.replace(/\r\n?/g, "\n").trim();

/**
 * How the memo changed since the editor opened on `base`: not at all, by `added` lines at its end, which a save keeps, or otherwise,
 * which a save would lose. The Mac's copy of the Host's `mergeMemo` (agentd/src/domain/meeting-memo.ts), which a page cannot load;
 * a test holds the two together.
 */
export function memoChange(base: string, current: string): { kind: "none" | "conflict" } | { kind: "appended"; added: number } {
  const [before, now] = [plain(base), plain(current)];
  if (now === before) return { kind: "none" };
  const rest = now.slice(before.length);
  // A longer last line is an edit of that line, not a line added.
  if (!now.startsWith(before) || (before !== "" && !rest.startsWith("\n"))) return { kind: "conflict" };
  const added = rest.split("\n").filter((line) => line.trim() !== "").length;
  return added === 0 ? { kind: "none" } : { kind: "appended", added };
}

/** Saving the words a document already had changes nothing the notes could use. */
export const isEdited = (text: string, before: string | undefined): boolean => text.trim() !== (before ?? "").trim();
