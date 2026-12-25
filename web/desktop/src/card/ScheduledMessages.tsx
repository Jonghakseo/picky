/** The scheduled line above the composer and its list (Picky/HUD/Conversation/PickyScheduledMessagesBarView.swift). */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon, type SymbolName } from "@ui/icon/Icon";
import { t } from "@ui/i18n";
import type { CommandOutcome } from "../../../client-core/src/page/protocol";
import type { PageSource } from "../page/source";
import { opensForHeld, scheduledSummary, type ScheduledGroup, type ScheduledRow } from "./scheduled";

export interface ScheduledMessagesProps {
  source: PageSource;
  sessionId: string;
  groups: readonly ScheduledGroup[];
  maxHeight: number;
  /** Puts the message into the composer; saving there replaces it. */
  onEdit(row: ScheduledRow): void;
  openCalendar(): void;
}

export function ScheduledMessages({ source, sessionId, groups, maxHeight, onEdit, openCalendar }: ScheduledMessagesProps): JSX.Element | null {
  const summary = scheduledSummary(groups);
  const held = groups.find(({ id }) => id === "held")?.rows.length ?? 0;
  const [isOpen, setOpen] = useState(held > 0);
  const [deleting, setDeleting] = useState<string | undefined>(undefined);
  const [failure, setFailure] = useState<{ id: string; text: string } | undefined>(undefined);
  const heldBefore = useRef(held);
  useEffect(() => {
    if (opensForHeld(heldBefore.current, held)) setOpen(true);
    heldBefore.current = held;
  }, [held]);
  const isEmpty = summary === undefined;
  useEffect(() => { if (isEmpty) { setOpen(false); setDeleting(undefined); setFailure(undefined); } }, [isEmpty]);
  if (!summary) return null;

  const run = async (row: ScheduledRow, command: Promise<CommandOutcome>): Promise<void> => {
    setFailure(undefined);
    const outcome = await command;
    if (!outcome.ok) setFailure({ id: row.id, text: outcome.error.code === "heldInputImagesMissing" ? t("hud.scheduled.held.imagesMissing") : outcome.error.message });
  };
  const sendNow = (row: ScheduledRow): void => void run(row, row.kind === "timed" ? source.command("session.scheduled.sendNow", { sessionId, scheduledId: row.id }) : source.command("session.queue.sendNow", { sessionId, itemId: row.id }));
  const remove = (row: ScheduledRow): void => {
    setDeleting(undefined);
    void run(row, row.kind === "timed" ? source.command("session.scheduled.cancel", { sessionId, scheduledId: row.id }) : source.command("session.queue.remove", { sessionId, itemId: row.id }));
  };
  const tool = (symbol: SymbolName, label: string, onClick: () => void): JSX.Element => <button type="button" title={label} aria-label={label} onClick={onClick}><Icon name={symbol} size={12} /></button>;
  return (
    <div class="sm">
      {isOpen ? (
        <div class="sm-panel" style={{ maxHeight: `${maxHeight}px` }} role="group" aria-label={t("hud.scheduled.accessibilityLabel")}>
          {groups.map((group) => (
            <section key={group.id}>
              <h3>{group.title}{group.detail ? <span>{t("hud.scheduled.group.detail", group.detail)}</span> : null}</h3>
              {group.rows.map((row) => (row.id === deleting ? (
                <div key={row.id} class="sm-confirm">
                  <span>{t("hud.scheduled.delete.confirm")}</span>
                  <button type="button" onClick={() => setDeleting(undefined)}>{t("common.cancel")}</button>
                  <button type="button" class="is-danger" onClick={() => remove(row)}>{t("hud.scheduled.delete.action")}</button>
                </div>
              ) : (
                <div key={row.id} class={`sm-row${failure?.id === row.id ? " has-failed" : ""}${row.isSending ? " is-sending" : ""}`} data-scheduled={row.id} onClick={row.kind === "cron" ? openCalendar : undefined}>
                  {row.kind === "cron" ? <Icon name="clock" size={11} /> : null}
                  <span class="sm-text" title={row.text}>{row.text}</span>
                  {row.meta ? <span class="sm-meta">{row.meta}</span> : null}
                  {!row.isActionable ? null : (
                    <span class="sm-tools">
                      {row.kind === "cron" ? <button type="button" onClick={(event) => { event.stopPropagation(); openCalendar(); }}><Icon name="calendar" size={11} />{t("hud.scheduled.row.openCalendar")}</button> : (
                        <>{tool("paperplane", t("hud.scheduled.row.sendNow"), () => sendNow(row))}{tool("pencil", t("hud.scheduled.row.edit"), () => onEdit(row))}{tool("trash", t("hud.scheduled.row.delete"), () => setDeleting(row.id))}</>
                      )}
                    </span>
                  )}
                </div>
              )))}
            </section>
          ))}
          {failure ? <p class="sm-failure" role="alert">{failure.text}</p> : null}
        </div>
      ) : null}
      <button type="button" class={`sm-line${isOpen ? " is-open" : ""}`} aria-expanded={isOpen} title={isOpen ? t("hud.scheduled.collapse.help") : t("hud.scheduled.expand.help")} aria-label={`${t("hud.scheduled.accessibilityLabel")}, ${summary.spoken}`} onClick={() => setOpen(!isOpen)}>
        <Icon name={summary.symbol} size={11.5} /><span>{summary.text}</span>{summary.next ? <span class="sm-next">{summary.next}</span> : null}<span class="sm-chevron"><Icon name={isOpen ? "chevron.down" : "chevron.up"} size={10} /></span>
      </button>
    </div>
  );
}
