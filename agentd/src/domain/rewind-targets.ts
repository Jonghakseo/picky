import { makeRewindPreview, REWIND_DETAIL_LENGTH, REWIND_PREVIEW_LENGTH, type RewindPreviewKind } from "./rewind-preview.js";

/**
 * How a reply ended. `normal` is an ordinary answer; the others carry no text of their own, so the
 * client words them ("response was cancelled").
 */
export type RewindTargetStatus = "normal" | "cancelled" | "failed" | "empty";

/**
 * One row of the rewind picker: a message the user sent, or the answer that closed a turn.
 * Picking a user message rewinds to just before it (its text goes back to the input box); picking an
 * answer keeps the conversation up to and including that turn.
 */
export interface RewindTarget {
  /** Pi entry the leaf moves to (a user message's own id; the turn's last message for an answer). */
  entryId: string;
  role: "user" | "assistant";
  /** Cleaned one-line text, at most 200 characters. */
  preview: string;
  previewKind: RewindPreviewKind;
  codeLanguage?: string;
  /** Longer cleaned text (about 400 characters) for a tooltip. Only present when it adds something. */
  detail?: string;
  imageCount: number;
  status: RewindTargetStatus;
  /** False for the newest answer: nothing follows it, so there is nothing to remove. */
  selectable: boolean;
  createdAt?: string;
}

interface Turn {
  user: RewindTarget;
  endEntry?: PiEntry;
  lastText?: string;
  lastAssistant?: PiEntry;
}

type PiEntry = Record<string, unknown>;

/**
 * Builds the picker rows from the ACTIVE branch of a Pi session (root to leaf, as
 * `SessionManager.getBranch()` returns it), not from the whole file. Entries that are not user or
 * assistant messages (rewind markers, labels, model changes, tool results) never become rows.
 */
export function buildRewindTargets(branch: readonly unknown[]): RewindTarget[] {
  const targets: RewindTarget[] = [];
  let turn: Turn | undefined;

  const finishTurn = (): void => {
    if (!turn) return;
    const answer = answerTarget(turn);
    if (answer) targets.push(answer);
    turn = undefined;
  };

  for (const raw of branch) {
    const entry = record(raw);
    if (entry.type !== "message") continue;
    const message = record(entry.message);
    const role = message.role;
    if (role === "user") {
      const text = textOf(message.content);
      const blockImages = imageBlocks(message.content);
      if (text.trim().length === 0 && blockImages === 0) continue;
      finishTurn();
      const user = userTarget(entry, text, blockImages);
      if (!user) continue;
      targets.push(user);
      turn = { user };
    } else if (role === "assistant" && turn) {
      turn.endEntry = entry;
      turn.lastAssistant = entry;
      const text = textOf(message.content).trim();
      if (text.length > 0) turn.lastText = text;
    } else if (role === "toolResult" && turn) {
      turn.endEntry = entry;
    }
  }
  finishTurn();

  const last = targets[targets.length - 1];
  if (last?.role === "assistant") last.selectable = false;
  return targets;
}

function userTarget(entry: PiEntry, text: string, blockImages: number): RewindTarget | undefined {
  const entryId = stringOf(entry.id);
  if (!entryId) return undefined;
  const detail = makeRewindPreview(text, "user", REWIND_DETAIL_LENGTH);
  const preview = makeRewindPreview(text, "user", REWIND_PREVIEW_LENGTH);
  return {
    entryId,
    role: "user",
    preview: preview.text,
    previewKind: preview.kind,
    ...(preview.codeLanguage ? { codeLanguage: preview.codeLanguage } : {}),
    ...(detail.text !== preview.text ? { detail: detail.text } : {}),
    imageCount: preview.imageCount + blockImages,
    status: "normal",
    selectable: true,
    ...createdAt(entry),
  };
}

function answerTarget(turn: Turn): RewindTarget | undefined {
  const { endEntry, lastAssistant } = turn;
  const entryId = stringOf(endEntry?.id);
  if (!endEntry || !lastAssistant || !entryId) return undefined;
  const stopReason = stringOf(record(lastAssistant.message).stopReason);
  // Tool calls only, still waiting on their results: the turn has no answer yet.
  if (turn.lastText === undefined && stopReason === "toolUse") return undefined;
  const status: RewindTargetStatus = stopReason === "aborted" ? "cancelled" : stopReason === "error" ? "failed" : turn.lastText === undefined ? "empty" : "normal";
  const text = turn.lastText ?? "";
  const detail = makeRewindPreview(text, "assistant", REWIND_DETAIL_LENGTH);
  const preview = makeRewindPreview(text, "assistant", REWIND_PREVIEW_LENGTH);
  return {
    entryId,
    role: "assistant",
    preview: preview.text,
    previewKind: preview.kind,
    ...(preview.codeLanguage ? { codeLanguage: preview.codeLanguage } : {}),
    ...(detail.text !== preview.text ? { detail: detail.text } : {}),
    imageCount: 0,
    status,
    selectable: true,
    ...createdAt(endEntry),
  };
}

function createdAt(entry: PiEntry): { createdAt?: string } {
  const timestamp = entry.timestamp;
  if (typeof timestamp === "string" && timestamp.length > 0) return { createdAt: timestamp };
  const messageTimestamp = record(entry.message).timestamp;
  if (typeof messageTimestamp === "number" && Number.isFinite(messageTimestamp)) return { createdAt: new Date(messageTimestamp).toISOString() };
  return {};
}

function record(value: unknown): PiEntry {
  return value && typeof value === "object" ? (value as PiEntry) : {};
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      const item = record(block);
      return item.type === "text" && typeof item.text === "string" ? item.text : "";
    })
    .join("");
}

function imageBlocks(content: unknown): number {
  if (!Array.isArray(content)) return 0;
  return content.filter((block) => record(block).type === "image").length;
}
