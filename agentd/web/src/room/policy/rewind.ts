/**
 * What the rewind sheet shows for the daemon's rows and one selection.
 *
 * Swift source: `PickyRewindPickerPresentation` in `Picky/HUD/Conversation/PickyRewindPickerPresentation.swift`, plus the notice
 * `PickySessionListViewModel.applySessionRewound` keeps for the undo row (`Picky/PickySessionViewModel+Rewind.swift`). The daemon
 * cleans each row's text; this only words it. Rows come from `session.rewindTargets`, the daemon's `rewindTargetsSnapshot`.
 */
import type { PickyRewindTarget } from "../../../../src/protocol";
import { t } from "../i18n";

export type RewindTarget = PickyRewindTarget;

/** The daemon says "absent means selectable"; only the newest answer is `false`. */
export function isSelectable(target: RewindTarget): boolean {
  return target.selectable !== false;
}

/**
 * Reads the `{ targets }` answer. A row without an id or a role is dropped; an answer that is not a list is no rows at all,
 * which the sheet words as "nothing to rewind".
 */
export function parseRewindTargets(data: unknown): RewindTarget[] {
  const record = (data !== null && typeof data === "object" ? data : {}) as Record<string, unknown>;
  if (!Array.isArray(record.targets)) return [];
  return record.targets.flatMap((entry): RewindTarget[] => {
    const row = (entry !== null && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    if (typeof row.entryId !== "string" || row.entryId === "") return [];
    if (row.role !== "user" && row.role !== "assistant") return [];
    const kinds = ["text", "table", "code", "empty"] as const;
    const statuses = ["normal", "cancelled", "failed", "empty"] as const;
    return [
      {
        entryId: row.entryId,
        role: row.role,
        preview: typeof row.preview === "string" ? row.preview : "",
        ...(kinds.includes(row.previewKind as (typeof kinds)[number]) ? { previewKind: row.previewKind as (typeof kinds)[number] } : {}),
        ...(typeof row.codeLanguage === "string" && row.codeLanguage !== "" ? { codeLanguage: row.codeLanguage } : {}),
        ...(typeof row.detail === "string" && row.detail !== "" ? { detail: row.detail } : {}),
        ...(typeof row.imageCount === "number" && row.imageCount > 0 ? { imageCount: Math.trunc(row.imageCount) } : {}),
        ...(statuses.includes(row.status as (typeof statuses)[number]) ? { status: row.status as (typeof statuses)[number] } : {}),
        ...(row.selectable === false ? { selectable: false } : {}),
        ...(typeof row.createdAt === "string" ? { createdAt: row.createdAt } : {}),
      },
    ];
  });
}

/** What confirming would do. An answer keeps the conversation up to it; a message goes back to the input box. */
export type RewindMode = "none" | "keepAnswer" | "editMessage";

export type RewindRowState =
  /** Not removed by the current selection. */
  | "normal"
  /** The newest answer: nothing follows it, so it cannot be picked. */
  | "current"
  | "chosen"
  | "removed";

export type RewindSummary =
  | { kind: "pickToSeeRemoved" }
  | { kind: "removesMessagesAndReplies"; messageCount: number }
  | { kind: "messageReturnsReplyRemoved" }
  | { kind: "messageReturnsLaterRemoved" }
  | { kind: "messageReturns" };

export interface RewindPresentation {
  /** The selection, or `undefined` when none was made or it is not a selectable row. */
  selectedId: string | undefined;
  mode: RewindMode;
  /** One state per row, in the rows' order. */
  rowStates: RewindRowState[];
  /** The "kept up to here" divider: above a message that goes back to the input box, below an answer that stays. */
  divider: { placement: "above" | "below"; entryId: string } | undefined;
  /** Messages the user sent that leave the conversation, the chosen one included when it returns to the input box. */
  removedUserMessageCount: number;
  summary: RewindSummary;
  confirmTitleKey: "hud.rewind.confirm" | "hud.rewind.confirm.keep" | "hud.rewind.confirm.edit";
}

export function rewindPresentation(targets: readonly RewindTarget[], requestedId: string | undefined): RewindPresentation {
  // A selection that is not in the list, or not selectable, counts as none.
  const selectedIndex = requestedId === undefined ? -1 : targets.findIndex((target) => target.entryId === requestedId && isSelectable(target));
  const selected = selectedIndex >= 0 ? targets[selectedIndex] : undefined;
  const mode: RewindMode = !selected ? "none" : selected.role === "user" ? "editMessage" : "keepAnswer";

  const rowStates = targets.map((target, index): RewindRowState => {
    if (selectedIndex >= 0) {
      if (index === selectedIndex) return "chosen";
      if (index > selectedIndex) return "removed";
    }
    return isSelectable(target) ? "normal" : "current";
  });

  const first = mode === "editMessage" ? selectedIndex : selectedIndex + 1;
  const removedUserMessageCount = selected ? targets.slice(first).filter((target) => target.role === "user").length : 0;
  const after = selected ? targets.slice(selectedIndex + 1) : [];

  let summary: RewindSummary;
  switch (mode) {
    case "none":
      summary = { kind: "pickToSeeRemoved" };
      break;
    case "keepAnswer":
      summary = { kind: "removesMessagesAndReplies", messageCount: removedUserMessageCount };
      break;
    case "editMessage":
      summary = after.some((target) => target.role === "user")
        ? { kind: "messageReturnsLaterRemoved" }
        : after.length === 0
          ? { kind: "messageReturns" }
          : { kind: "messageReturnsReplyRemoved" };
      break;
  }

  return {
    selectedId: selected?.entryId,
    mode,
    rowStates,
    divider: selected ? { placement: selected.role === "user" ? "above" : "below", entryId: selected.entryId } : undefined,
    removedUserMessageCount,
    summary,
    confirmTitleKey: mode === "none" ? "hud.rewind.confirm" : mode === "keepAnswer" ? "hud.rewind.confirm.keep" : "hud.rewind.confirm.edit",
  };
}

/** The selectable row one step up or down from the selection, or the nearest end when nothing is picked. */
export function rewindSelectionMoved(targets: readonly RewindTarget[], selectedId: string | undefined, step: number): string | undefined {
  const selectable = targets.filter(isSelectable);
  if (selectable.length === 0) return undefined;
  const current = selectedId === undefined ? -1 : selectable.findIndex((target) => target.entryId === selectedId);
  if (current < 0) return (step < 0 ? selectable[selectable.length - 1] : selectable[0])?.entryId;
  return selectable[Math.min(Math.max(current + step, 0), selectable.length - 1)]?.entryId;
}

/** "Image(s)" as the row counts them. English needs its singular, which the catalog keeps only as a plural variation. */
export function rewindImageCountText(count: number): string {
  return count === 1 ? t("remote.room.rewind.images.one", count) : t("remote.room.rewind.images.other", count);
}

function emptyText(target: RewindTarget): string {
  return target.imageCount ? rewindImageCountText(target.imageCount) : t("hud.rewind.preview.empty");
}

/**
 * The row's one line of text in the user's language. The daemon sends only the cleaned text; the words for a table, a code
 * block, images, or an answer that never arrived come from the catalog.
 */
export function rewindDisplayText(target: RewindTarget): string {
  if (target.role === "assistant") {
    if (target.status === "cancelled" && target.preview === "") return t("hud.rewind.preview.cancelled");
    if (target.status === "failed" && target.preview === "") return t("hud.rewind.preview.failed");
  }
  switch (target.previewKind) {
    case "table":
      return t("hud.rewind.preview.table", target.preview);
    case "code": {
      const label = target.codeLanguage ? t("hud.rewind.preview.codeLanguage", target.codeLanguage) : t("hud.rewind.preview.code");
      return target.preview === "" ? label : `${label} · ${target.preview}`;
    }
    case "empty":
      return emptyText(target);
    default:
      return target.preview === "" ? emptyText(target) : target.preview;
  }
}

/** True when `rewindDisplayText` stands in for text that is not there, so it reads as secondary. */
export function rewindShowsPlaceholder(target: RewindTarget): boolean {
  switch (target.previewKind) {
    case "table":
    case "code":
      return false;
    case "empty":
      return true;
    default:
      return target.preview === "";
  }
}

/** An image chip belongs under the text; when images are all there is, the text itself says so. */
export function rewindShowsImageChip(target: RewindTarget): boolean {
  const imageCount = target.imageCount ?? 0;
  return imageCount > 0 && !(target.previewKind === "empty" || ((target.previewKind === undefined || target.previewKind === "text") && target.preview === ""));
}

export function rewindRoleLabel(target: RewindTarget): string {
  return t(target.role === "user" ? "hud.rewind.role.user" : "hud.rewind.role.assistant");
}

/** What the undo row remembers about the rewind that just happened (`PickyRewindUndoNotice`). */
export interface RewindUndoNotice {
  removedMessageCount: number;
  /** The message that went back to the input box; taken out of it again when the rewind is undone. */
  insertedEditorText?: string;
  /** The messages the rewind removed. `rewindUndoTail` leaves them out: their removal and an undo's restore can arrive either side of the answer. */
  removedIds?: string[];
}

/**
 * The conversation's last message as the daemon judges an undo, the rewind's removed messages aside. The daemon refuses the undo
 * once its last message changed, whoever sent the new one (the Mac's input box, voice, the CLI, Telegram), so the room keeps the
 * row only while this stays what it was right after the rewind. Thinking is skipped as `lastDurableMessageId` does: a rewind ends
 * the turn first, so the daemon's last message is never thinking, and the update that drops a stopped turn's thinking can come late.
 */
export function rewindUndoTail(messages: readonly { id: string; kind?: string }[], removedIds: readonly string[] = []): string | undefined {
  const removed = new Set(removedIds);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message && message.kind !== "agent_thinking" && !removed.has(message.id)) return message.id;
  }
  return undefined;
}

/**
 * Reads the `session.rewind` answer (`{ removedMessageCount?, undoAvailable?, editorText?, removedIds? }`). `editorText` is what goes back to
 * the input box; the notice is `undefined` when the daemon does not offer an undo, as on the Mac, where the row then stays away.
 * Without a count from the daemon the sheet's own count of removed user messages stands in; one message at least.
 */
export function parseRewindOutcome(data: unknown, fallbackCount: number): { editorText?: string; notice?: RewindUndoNotice } {
  const record = (data !== null && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const editorText = typeof record.editorText === "string" && record.editorText.trim() !== "" ? record.editorText.trim() : undefined;
  if (record.undoAvailable !== true) return editorText ? { editorText } : {};
  const count = typeof record.removedMessageCount === "number" ? record.removedMessageCount : fallbackCount;
  const removedIds = Array.isArray(record.removedIds) ? record.removedIds.filter((id): id is string => typeof id === "string") : [];
  return {
    ...(editorText ? { editorText } : {}),
    notice: {
      removedMessageCount: Math.max(Math.trunc(count), 1),
      ...(editorText ? { insertedEditorText: editorText } : {}),
      ...(removedIds.length > 0 ? { removedIds } : {}),
    },
  };
}

/** The undo row's sentence. English needs its singular, which the catalog keeps only as a plural variation. */
export function rewindUndoTitle(count: number): string {
  return count === 1 ? t("remote.room.rewind.undo.title.one", count) : t("remote.room.rewind.undo.title.other", count);
}

/** The sheet's summary under the list, in the user's language. */
export function rewindSummaryText(summary: RewindSummary): string {
  switch (summary.kind) {
    case "pickToSeeRemoved":
      return t("hud.rewind.summary.none");
    case "removesMessagesAndReplies":
      return summary.messageCount === 1
        ? t("remote.room.rewind.summary.keep.one", summary.messageCount)
        : t("remote.room.rewind.summary.keep.other", summary.messageCount);
    case "messageReturnsReplyRemoved":
      return t("hud.rewind.summary.edit.reply");
    case "messageReturnsLaterRemoved":
      return t("hud.rewind.summary.edit.later");
    case "messageReturns":
      return t("hud.rewind.summary.edit.only");
  }
}

const RELATIVE_UNITS: ReadonlyArray<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
  ["second", 1],
];

/** A row's age in the abbreviated style the sheet uses ("5 min. ago"); `undefined` for a time that does not parse. */
export function rewindRelativeTime(createdAt: string | undefined, now: number, locale: string): string | undefined {
  const at = createdAt ? Date.parse(createdAt) : Number.NaN;
  if (Number.isNaN(at)) return undefined;
  const seconds = Math.round((at - now) / 1000);
  const [unit, size] = RELATIVE_UNITS.find(([, length]) => Math.abs(seconds) >= length) ?? ["second", 1];
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "narrow" }).format(Math.trunc(seconds / size), unit);
}
