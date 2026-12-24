/**
 * Archiving a Pickle from the HUD: one question or error at a time, the words for a failure, the undo, and the archived list's
 * two-step delete. Swift: Picky/HUD/Archive/ and Picky/HUD/Conversation/PickyHUDArchivedSessionsListView.swift.
 */
import { t } from "../copy";

/** The Host's `archiveMode`: leave the work running, or stop it first. */
export type ArchiveMode = "continue" | "stopThenArchive";
export type AsyncOutcome = "accepted" | "settled" | "blocked_cleanup" | "blocked_delivery" | "stale" | "rejected" | "unsupported";

/** What the page learned from the Host. The Host's own reason is internal English, so the sentence comes from the outcome alone. */
export type ArchiveResult =
  | { ok: true }
  /** Background work is held: the user chooses. */
  | { ok: false; kind: "choiceRequired" }
  | { ok: false; kind: "outcome"; outcome: AsyncOutcome; reason?: string }
  | { ok: false; kind: "pending" | "failed"; reason?: string };

export type FailedAction = { kind: "stop" } | { kind: "archive"; stoppedFirst: boolean };

/** `PickyAsyncControlFailureCopy.messageKey`. "Archive without stopping" is suggested only where it can help. */
export function failureText(result: Extract<ArchiveResult, { ok: false }>, action: FailedAction): string {
  if (result.kind === "pending") return t("hud.asyncTasks.failure.pending");
  if (result.kind !== "outcome") return t("hud.asyncTasks.failure.generic");
  switch (result.outcome) {
    case "blocked_cleanup":
      if (action.kind === "stop") return t("hud.asyncTasks.failure.cleanup");
      // Archiving without a stop cleans nothing up; this outcome then means an unexpected failure.
      return action.stoppedFirst ? t("hud.asyncTasks.archiveError.cleanup") : t("hud.asyncTasks.failure.generic");
    case "blocked_delivery": return t("hud.asyncTasks.failure.delivery");
    case "stale": return t("hud.asyncTasks.failure.stale");
    case "rejected": return t("hud.asyncTasks.failure.rejected");
    case "unsupported": return action.kind === "archive" ? t("hud.asyncTasks.archiveError.coverage") : t("hud.asyncTasks.failure.unsupported");
    default: return t("hud.asyncTasks.failure.generic");
  }
}

export interface ArchiveError { title: string; message: string; /** The original text, for a bug report. */ details?: string }

export function archiveError(result: Extract<ArchiveResult, { ok: false }>, action: FailedAction): ArchiveError {
  const details = "reason" in result ? result.reason?.trim() : undefined;
  return { title: action.kind === "stop" ? t("hud.asyncTasks.stopError.title") : t("hud.asyncTasks.archiveError.title"), message: failureText(result, action), ...(details ? { details } : {}) };
}

/** `PickyHUDArchiveActionController`: requests wait in line behind the question or error on screen; a Pickle is asked for once. */
export class ArchiveQueue {
  choice: string | undefined;
  error: ArchiveError | undefined;
  private readonly pending = new Set<string>();
  private readonly line: string[] = [];
  private current: string | undefined;

  constructor(private readonly archive: (sessionId: string, mode: ArchiveMode | undefined) => Promise<ArchiveResult>, private readonly onArchived: (sessionId: string) => void, private readonly onChange: () => void = () => undefined) {}

  request(sessionId: string): void {
    if (this.pending.has(sessionId)) return;
    this.pending.add(sessionId);
    this.line.push(sessionId);
    void this.next();
  }

  async choose(mode: ArchiveMode): Promise<void> {
    if (this.choice === undefined) return;
    this.choice = undefined;
    this.onChange();
    await this.run(mode);
  }

  cancelChoice(): void {
    if (this.choice === undefined) return;
    this.choice = undefined;
    this.finish();
  }

  dismissError(): void {
    this.error = undefined;
    this.onChange();
    void this.next();
  }

  private async next(): Promise<void> {
    if (this.current !== undefined || this.error || this.line.length === 0) return;
    this.current = this.line.shift();
    await this.run(undefined);
  }

  private async run(mode: ArchiveMode | undefined): Promise<void> {
    const sessionId = this.current!;
    const result = await this.archive(sessionId, mode).catch((error: unknown): ArchiveResult => ({ ok: false, kind: "failed", reason: error instanceof Error ? error.message : String(error) }));
    if (result.ok) this.onArchived(sessionId);
    else if (result.kind === "choiceRequired" && mode === undefined) {
      this.choice = sessionId;
      return this.onChange();
      // After a choice, a changed owner is an error, never a new implicit approval.
    } else this.error = archiveError(result, { kind: "archive", stoppedFirst: mode === "stopThenArchive" });
    this.finish();
  }

  private finish(): void {
    if (this.current !== undefined) this.pending.delete(this.current);
    this.current = undefined;
    this.onChange();
    void this.next();
  }
}

/** The dock row's archive button waits for the pointer to rest and goes at once (`PickyHUDArchiveHoverReveal`). */
export const ARCHIVE_REVEAL_MS = 1_000;

export class HoverReveal {
  private timer: ReturnType<typeof setTimeout> | undefined;
  isRevealed = false;
  constructor(private readonly onChange: (isRevealed: boolean) => void, private readonly delayMs = ARCHIVE_REVEAL_MS) {}

  setHovering(isHovering: boolean): void {
    if (!isHovering) {
      clearTimeout(this.timer);
      this.timer = undefined;
      this.set(false);
    } else if (this.timer === undefined && !this.isRevealed) {
      this.timer = setTimeout(() => { this.timer = undefined; this.set(true); }, this.delayMs);
    }
  }

  private set(isRevealed: boolean): void {
    if (this.isRevealed === isRevealed) return;
    this.isRevealed = isRevealed;
    this.onChange(isRevealed);
  }
}

/** How long the second press on an archived row's delete button deletes. */
export const CONFIRM_DELETE_MS = 4_000;
