/**
 * Blocks for the Picky room's Tasks and "hand this to a Pickle?" questions,
 * drawn inside the conversation where each one started
 * (`policy/main-tasks.ts`, docs/picky-task-routing-plan.md 9).
 *
 * A Pickle room shows `BackgroundWorkFooter`; the main conversation has no
 * section above the composer: its background work reads as part of the
 * conversation, like the Mac's Recent Conversation. A question the user has
 * not answered is a card; one answered with "Pickle" becomes that Pickle's live
 * card (`PickleCard`), and any other answer stays as one line.
 */
import type { JSX } from "preact";
import { useContext, useEffect, useState } from "preact/hooks";

import type { RemoteCommand, RemoteMainDelegation, RemoteMainTask } from "@src/remote/protocol";
import { StatusGlyph } from "@ui/icons";
import type { RoomActions } from "@ui/room/contract";
import { ChevronDown, ChevronUp, NotifyError, QuestionCircle } from "./icons";
import { t } from "@ui/room/i18n";
import {
  TASK_TIER_KEY,
  decisionCreatingPickle,
  decisionFailed,
  decisionNeedsUser,
  taskDetailNoteKey,
  taskDetailSections,
  taskElapsedSince,
  taskElapsedText,
  taskNoteKey,
  taskStatusKey,
  taskTone,
  type MainTimelineBlock,
} from "@ui/room/policy/main-tasks";
import {
  PICKLE_CARD_DETAIL_KEY,
  PICKLE_CARD_STATUS_KEY,
  pickleCardModel,
  pickleCardOpensPrimary,
  pickleCardSessionId,
} from "@ui/room/policy/pickle-card";
import { PickleRoomsContext, type PickleRooms } from "./pickle-rooms";
import "./styles/main-blocks.css";

/** The room's own sender: it reports failures and haptics like every other control. */
type Send = (command: RemoteCommand) => Promise<boolean>;

export function MainBlock({ block, send, actions }: { block: MainTimelineBlock; send: Send; actions: RoomActions }): JSX.Element {
  const rooms = useContext(PickleRoomsContext);
  if (block.kind === "task") return <TaskBlock task={block.task} send={send} />;
  const decision = block.decision;
  if (decisionNeedsUser(decision) || decisionFailed(decision)) return <DecisionCard decision={decision} send={send} />;
  const pickleId = pickleCardSessionId(decision);
  const onOpenPickle = (sessionId: string) => actions.openRoom(sessionId);
  // The card needs the room list; a conversation shown without one keeps the one-line record.
  if (pickleId && rooms) return <PickleCard decision={decision} sessionId={pickleId} rooms={rooms} onOpen={onOpenPickle} />;
  return <DecisionRecord decision={decision} onOpenPickle={onOpenPickle} />;
}

/** One request at a time per block; the daemon's next broadcast is the answer. */
function useCommand(send: Send): { busy: boolean; run: (command: RemoteCommand) => void } {
  const [busy, setBusy] = useState(false);
  return {
    busy,
    run: (command) => {
      if (busy) return;
      setBusy(true);
      void send(command).finally(() => setBusy(false));
    },
  };
}

function TaskBlock({ task, send }: { task: RemoteMainTask; send: Send }): JSX.Element {
  const [open, setOpen] = useState(false);
  const { busy, run } = useCommand(send);
  const sections = taskDetailSections(task);
  const detailNote = taskDetailNoteKey(task);
  const note = taskNoteKey(task);
  const elapsedSince = taskElapsedSince(task);
  const expandable = sections.length > 0 || detailNote !== null || task.readonly;
  const control = (action: "stop" | "resume") => run({ type: "main.task.control", taskId: task.id, action });
  return (
    <div class="main-task main-block">
      <div class="main-task-head">
        <button
          class="main-task-name"
          type="button"
          disabled={!expandable}
          aria-expanded={expandable ? open : undefined}
          onClick={() => setOpen((value) => !value)}
        >
          <span class="main-task-title">{task.title}</span>
          {task.tier ? <span class="main-task-tier">{t(TASK_TIER_KEY[task.tier])}</span> : null}
          {elapsedSince !== null ? <TaskElapsed since={elapsedSince} /> : null}
          {/* The state is named, not only colored. */}
          <span class={`main-task-state is-${taskTone(task)}`}>{t(taskStatusKey(task))}</span>
          {expandable ? (
            <span class="main-task-chevron" aria-hidden="true">{open ? <ChevronUp /> : <ChevronDown />}</span>
          ) : null}
        </button>
        {task.canStop ? (
          <button
            class="main-task-action"
            type="button"
            disabled={busy}
            aria-label={t("remote.room.tasks.stop.accessibility", task.title)}
            onClick={() => control("stop")}
          >
            {t("remote.room.tasks.stop")}
          </button>
        ) : null}
        {task.canResume ? (
          <button
            class="main-task-action is-primary"
            type="button"
            disabled={busy}
            aria-label={t("remote.room.tasks.resume.accessibility", task.title)}
            onClick={() => control("resume")}
          >
            {t("hub.tasks.action.resume")}
          </button>
        ) : null}
      </div>
      {/* What the status word alone would hide: an unconfirmed cleanup, why it stopped, what continuing needs. */}
      {note ? <p class="main-task-note">{t(note)}</p> : null}
      {open && expandable ? (
        <div class="main-task-detail">
          {detailNote ? <p class="main-task-line">{t(detailNote)}</p> : null}
          {sections.map((section) => (
            <div key={section.labelKey} class="main-task-section">
              <p class="main-task-caption">{t(section.labelKey)}</p>
              {section.lines.length > 0 ? (
                section.lines.map((line, index) => (
                  <p key={index} class={`main-task-line${section.monospaced ? " is-path" : ""}`}>{line}</p>
                ))
              ) : section.emptyKey ? (
                <p class="main-task-line">{t(section.emptyKey)}</p>
              ) : null}
            </div>
          ))}
          {task.readonly ? <p class="main-task-caption">{t("hub.tasks.detail.readonly")}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Ticks on its own so the running clock redraws this label, not the conversation. Every five seconds, like the
 * Mac; it is information, so Reduce Motion does not stop it.
 */
function TaskElapsed({ since }: { since: number }): JSX.Element {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(timer);
  }, [since]);
  const text = taskElapsedText(since, now);
  return (
    <span class="main-task-elapsed">
      <span aria-hidden="true">{text}</span>
      <span class="sr-only">{t("hub.tasks.elapsed", text)}</span>
    </span>
  );
}

/**
 * A question still waiting on the user, or one whose Pickle could not be made.
 * Same buttons and order as the Mac: cancel leads, the primary answer ends the
 * row. `data-question-id` lets the pinned bar above the composer find it.
 */
function DecisionCard({ decision, send }: { decision: RemoteMainDelegation; send: Send }): JSX.Element {
  const { busy, run } = useCommand(send);
  const pending = decisionNeedsUser(decision);
  const failure = decision.pickle?.state === "failed" ? decision.pickle.error : undefined;
  const choose = (choice: "pickle" | "task" | "cancel") => run({ type: "main.delegation.resolve", decisionId: decision.id, choice });
  return (
    <div class={`main-decision main-block${pending ? " is-pending" : ""}`} data-question-id={decision.id} tabIndex={-1}>
      <div class="main-decision-head">
        {pending ? <QuestionCircle class="main-decision-icon" /> : <NotifyError class="main-decision-icon is-failed" />}
        <span class="main-decision-question">
          {pending ? decision.question ?? t("remote.room.delegation.title") : t("remote.room.delegation.pickleFailed")}
        </span>
      </div>
      <p class="main-decision-work">{decision.title}</p>
      {failure ? <p class="main-decision-error">{failure}</p> : null}
      <div class="main-decision-actions">
        <button class="q-btn is-ghost" type="button" disabled={busy} onClick={() => choose("cancel")}>
          {t("hub.tasks.decision.cancel")}
        </button>
        {decision.canRunAsTask !== false ? (
          <button class="q-btn is-secondary" type="button" disabled={busy} onClick={() => choose("task")}>
            {t("hub.tasks.decision.runAsTask")}
          </button>
        ) : null}
        <button class="q-btn is-primary" type="button" disabled={busy} onClick={() => choose("pickle")}>
          {pending ? t("hub.tasks.decision.handToPickle") : t("hub.tasks.decision.retry")}
        </button>
      </div>
    </div>
  );
}

/**
 * The Pickle a "hand this to a Pickle?" answer created, as a live card: its status, its newest line once it has
 * ended or is stuck, and the way into it. It replaces the one-line record, so the conversation shows one entry for
 * that handoff. The status comes from the room list, the same entry the Pickle's own row reads.
 */
function PickleCard({
  decision,
  sessionId,
  rooms,
  onOpen,
}: {
  decision: RemoteMainDelegation;
  sessionId: string;
  rooms: PickleRooms;
  onOpen: (sessionId: string) => void;
}): JSX.Element {
  const room = rooms.value.find((candidate) => candidate.id === sessionId);
  const model = pickleCardModel(room, decision.title);
  const status = t(PICKLE_CARD_STATUS_KEY[model.phase]);
  return (
    <div class={`pickle-card main-block is-${model.phase}`} role="group" aria-label={`${t("hub.pickleCard.label")}, ${model.title}, ${status}`}>
      <div class="pickle-card-head">
        <span class="pickle-card-glyph" aria-hidden="true">
          <StatusGlyph status={room?.status ?? "queued"} size={14} />
        </span>
        <span class="pickle-card-title">{model.title}</span>
        <span class="pickle-card-status">{status}</span>
      </div>
      <p class="pickle-card-detail">{t(PICKLE_CARD_DETAIL_KEY[model.phase])}</p>
      {model.summary ? <p class="pickle-card-summary">{model.summary}</p> : null}
      {model.canOpen ? (
        <button
          class={`q-btn pickle-card-open ${pickleCardOpensPrimary(model.phase) ? "is-primary" : "is-secondary"}`}
          type="button"
          onClick={() => onOpen(sessionId)}
        >
          {t("hub.pickleCard.openPickle")}
        </button>
      ) : null}
    </div>
  );
}

/** An answered question as one line, so the conversation keeps what was decided. */
function DecisionRecord({ decision, onOpenPickle }: { decision: RemoteMainDelegation; onOpenPickle: (sessionId: string) => void }): JSX.Element {
  const sessionId = decision.state === "pickle" && decision.pickle?.state === "created" ? decision.pickle.sessionId : undefined;
  return (
    <div class="main-record">
      <span class="main-record-title">{decision.title}</span>
      <span class="main-record-dot" aria-hidden="true">·</span>
      <span class="main-record-outcome">{t(recordKey(decision))}</span>
      {sessionId ? (
        <button class="main-record-link" type="button" onClick={() => onOpenPickle(sessionId)}>
          {t("hub.tasks.decision.openPickle")}
        </button>
      ) : null}
    </div>
  );
}

/** The Mac's record wording; a Pickle still being made says so for the few seconds it takes. */
function recordKey(decision: RemoteMainDelegation): string {
  if (decisionCreatingPickle(decision)) return "hub.tasks.decision.creating";
  if (decision.state === "pickle") return "hub.tasks.decision.record.pickle";
  if (decision.state === "task") return "hub.tasks.decision.record.task";
  return "hub.tasks.decision.record.cancelled";
}
