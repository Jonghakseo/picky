/** Memory cleanup in words (`PickyMemoryDreamingStatus` and the cleanup card's rows). */
import type { EventEnvelope } from "@src/protocol";
import { hubTokens } from "../../../desktop/tokens/hub";
import type { SymbolName } from "../../../icon/Icon";
import { t } from "../../../i18n";
import type { TextTone } from "../../components/cards";
import { DOT, counted, momentText } from "../../plugins/shared/text";
import type { LockKind } from "./presentation";

export type CleanupState = Extract<EventEnvelope, { type: "memoryDreamingState" }>["state"];
export type CleanupProposal = NonNullable<CleanupState["proposal"]>;
export type CleanupChange = CleanupProposal["changes"][number];
export type AppliedBatch = NonNullable<CleanupState["undo"]>;
export type CleanupRule = CleanupState["rules"][number];
type ChangeKind = CleanupChange["kind"];

/** The order of a summary. */
const KINDS: readonly ChangeKind[] = ["merge", "update", "add", "move", "delete", "redact"];
/** A kind that only a newer daemon knows reads as a rewrite. */
export const changeKind = ({ kind }: CleanupChange): ChangeKind => (KINDS.includes(kind) ? kind : "update");
export const kindTitle = (kind: ChangeKind): string => ({
  merge: t("hub.memory.dreaming.kind.merge"), update: t("hub.memory.dreaming.kind.update"), add: t("hub.memory.dreaming.kind.add"), move: t("hub.memory.dreaming.kind.move"), delete: t("hub.memory.dreaming.kind.delete"), redact: t("hub.memory.dreaming.kind.redact"),
})[kind];
export const changeSummary = (changes: readonly CleanupChange[]): string => KINDS.map((kind) => [kind, changes.filter((change) => changeKind(change) === kind).length] as const).filter(([, count]) => count > 0).map(([kind, count]) => `${kindTitle(kind)} ${count}`).join(DOT);

export const isApplicable = ({ stale, locked }: CleanupChange): boolean => !stale && locked === undefined;
/** The lock that would have stopped it. A new memory has nothing to lock, and a secret is masked whatever is locked. */
export const lockToOffer = (change: CleanupChange): LockKind | undefined => (change.removes.length === 0 ? undefined : {  merge: "edit", update: "edit", move: "move", delete: "delete", add: undefined, redact: undefined }[changeKind(change)]) as LockKind | undefined;
export const changeReason = (change: CleanupChange): string => (change.reason === "" && change.kind === "redact" ? t("hub.memory.dreaming.redact.reason") : change.reason);
/** What was measured, below what the model wrote about a memory nobody read. */
export function unusedFacts({ principle, stale, removes }: CleanupChange): string | undefined {
  const cleanup = principle === "unused" && !stale ? removes[0]?.cleanup : undefined;
  return cleanup && t("hub.memory.unused.reason", cleanup.idleDays, cleanup.indexedSessions);
}

export const batchText = ({ source, changeCount, appliedAt }: AppliedBatch): string => (source === "auto" ? t("hub.memory.dreaming.status.autoApplied", changeCount, momentText(appliedAt)) : t("hub.memory.dreaming.status.applied", changeCount, momentText(appliedAt)));

export type CleanupAction = "run" | "stop" | "review" | "retry";
export interface CleanupLine {
  kind: "neverRun" | "running" | "pending" | "applied" | "undone" | "lastRun" | "failed";
  icon?: SymbolName;
  tone: TextTone;
  text: string;
  detail?: string;
  action: CleanupAction;
  /** "What changed" and "Undo" of the batch the line, or its detail, names. */
  offersUndo: boolean;
}

/** The latest thing that happened; the daemon's UTC times compare as text. */
export function cleanupLine(state: CleanupState): CleanupLine {
  const { running, proposal, undo, lastRun, lastUndo, pendingCompactions, paused } = state;
  if (running) return { kind: "running", tone: "secondary", action: "stop", offersUndo: false, text: running.sessionCount > 0 ? counted("hub.memory.dreaming.status.runningCount.one", "hub.memory.dreaming.status.runningCount.other", running.sessionCount) : t("hub.memory.dreaming.status.running") };
  if (proposal && proposal.changes.length > 0) return { kind: "pending", icon: "sparkles", tone: "action", action: "review", offersUndo: false, text: counted("hub.memory.dreaming.status.pending.one", "hub.memory.dreaming.status.pending.other", proposal.changes.length), detail: changeSummary(proposal.changes) };
  const quiet = { icon: "clock", tone: "tertiary", action: "run" } as const;
  if (lastUndo && lastUndo.at >= (lastRun?.finishedAt ?? "") && lastUndo.at >= (undo?.appliedAt ?? "")) {
    return { ...quiet, kind: "undone", offersUndo: false, text: lastUndo.skipped > 0 ? counted("hub.memory.dreaming.status.undonePartial.one", "hub.memory.dreaming.status.undonePartial.other", lastUndo.skipped) : t("hub.memory.dreaming.status.undone") };
  }
  // A run that applies something ends just after its batch; one that ended otherwise is news of its own.
  const isRunLater = lastRun !== null && undo !== null && lastRun.finishedAt > undo.appliedAt && ["failed", "cancelled", "noChanges"].includes(lastRun.outcome);
  if (undo && !isRunLater) return { kind: "applied", icon: "checkmark.circle.fill", tone: "success", action: "run", offersUndo: true, text: batchText(undo) };
  const waiting = pendingCompactions > 0 ? counted("hub.memory.dreaming.status.pending.conversations.one", "hub.memory.dreaming.status.pending.conversations.other", pendingCompactions) : undefined;
  if (!lastRun) return { ...quiet, kind: "neverRun", offersUndo: false, text: t("hub.memory.dreaming.status.neverRun"), detail: waiting };
  const when = momentText(lastRun.finishedAt);
  const earlier = undo ? t("hub.memory.dreaming.status.earlier", batchText(undo)) : undefined;
  if (lastRun.outcome === "failed") {
    return { kind: "failed", icon: "exclamationmark.triangle.fill", tone: "danger", action: "retry", offersUndo: undo !== null && !paused, text: t("hub.memory.dreaming.status.failed", when, lastRun.errorMessage ?? ""), detail: paused ? t("hub.memory.dreaming.status.paused") : earlier };
  }
  const text = lastRun.outcome === "cancelled" ? t("hub.memory.dreaming.status.cancelled", when) : lastRun.outcome === "noChanges" ? t("hub.memory.dreaming.status.noChanges", when) : t("hub.memory.dreaming.status.lastRun", when);
  return { ...quiet, kind: "lastRun", offersUndo: undo !== null, text, detail: earlier ?? waiting };
}
/** Off and with nothing to answer, the card has no line. */
export const showsLine = ({ enabled, proposal, undo }: CleanupState): boolean => enabled || proposal !== null || undo !== null;

export function rulesLine({ rules, lastRun }: CleanupState, lockedMemories: number): { text: string; detail?: string; hasRules: boolean } {
  const lockedOut = lastRun?.lockedOutCount ?? 0;
  const facts = [
    lockedMemories > 0 && counted("hub.memory.dreaming.rules.lockedMemories.one", "hub.memory.dreaming.rules.lockedMemories.other", lockedMemories), lockedOut > 0 && counted("hub.memory.dreaming.rules.lockedOut.one", "hub.memory.dreaming.rules.lockedOut.other", lockedOut),
  ].filter(Boolean).join(DOT);
  const hasRules = rules.length > 0;
  return { hasRules, text: hasRules ? counted("hub.memory.dreaming.rules.count.one", "hub.memory.dreaming.rules.count.other", rules.length) : t("hub.memory.dreaming.rules.title"), detail: facts || (hasRules ? undefined : t("hub.memory.dreaming.rules.hint")) };
}

/** The daemon counts the same way and refuses longer ones. */
export const isRuleTooLong = (text: string): boolean => text.trim().length > hubTokens.memoryDreamRuleDraft.maximumLength;
export const canSaveRule = (text: string): boolean => text.trim() !== "" && !isRuleTooLong(text);
export const ruleMeta = ({ createdAt, origin }: CleanupRule): string => (origin ? t("hub.memory.dreaming.rules.meta.fromSuggestion", momentText(createdAt), origin) : t("hub.memory.dreaming.rules.meta.written", momentText(createdAt)));
