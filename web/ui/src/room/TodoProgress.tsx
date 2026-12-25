/**
 * The plan as one line under the header and, opened, its checklist.
 *
 * Source: Picky/HUD/Conversation/PickyConversationLiveStepView.swift (the line: a progress ring, "3/7", the current step) and
 * PickyTodoProgressOverlayView.swift (the checklist). The list opens over the transcript, so opening it never moves the
 * messages. It closes by itself when the plan completes, as the HUD's drawer does.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";

import type { TodoProgress as Progress } from "./policy/todo-progress";
import { todoDisplayText } from "./policy/todo-progress";
import { Checkmark, ChevronDown, ChevronUp } from "./icons";
import { t } from "./i18n";
import type { RoomDisclosure } from "./contract";

const RING_RADIUS = 9;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

export interface TodoProgressProps {
  progress: Progress;
  /** The Pickle is running, so the step in progress shows motion. */
  running: boolean;
  disclosure?: RoomDisclosure | undefined;
}

export function TodoProgress({ progress, running, disclosure }: TodoProgressProps): JSX.Element {
  const [open, setOpen] = useState(() => disclosure?.isOpen("plan", progress.isComplete) ?? false);
  const previousComplete = useRef<boolean | undefined>(undefined);

  // A plan that has just completed closes its list; one that was already complete when the room opened stays as the user left it.
  useEffect(() => {
    if (progress.isComplete && previousComplete.current === false) setOpen(false);
    previousComplete.current = progress.isComplete;
  }, [progress.isComplete]);

  const expandLabel = t(open ? "hud.todo.collapse" : "hud.todo.expand");
  return (
    <div class="todo-zone">
      <button
        class="todo-line"
        type="button"
        aria-expanded={open}
        aria-controls="todo-list"
        aria-label={t("hud.liveStep.currentPlan.accessibilityLabel", progress.countText)}
        title={expandLabel}
        onClick={() => { setOpen(!open); disclosure?.set("plan", !open, progress.isComplete); }}
      >
        <svg class="todo-ring" width="22" height="22" viewBox="0 0 22 22" aria-hidden="true" focusable="false">
          <circle class="todo-ring-track" cx="11" cy="11" r={RING_RADIUS} fill="none" stroke-width="2.8" />
          {progress.fraction > 0 ? (
            <circle
              class={`todo-ring-value${progress.isComplete ? " is-complete" : ""}`}
              cx="11"
              cy="11"
              r={RING_RADIUS}
              fill="none"
              stroke-width="2.8"
              stroke-linecap="round"
              stroke-dasharray={`${RING_LENGTH * progress.fraction} ${RING_LENGTH}`}
              transform="rotate(-90 11 11)"
            />
          ) : null}
        </svg>
        <span class={`todo-count${progress.isComplete ? " is-complete" : ""}`}>{progress.countText}</span>
        <span class="todo-active">{progress.activeText}</span>
        {open ? <ChevronUp size={11} class="todo-chevron" /> : <ChevronDown size={11} class="todo-chevron" />}
      </button>
      {open ? <TodoList progress={progress} running={running} /> : null}
    </div>
  );
}

function TodoList({ progress, running }: { progress: Progress; running: boolean }): JSX.Element {
  const focus = useRef<HTMLLIElement | null>(null);
  // The list opens on the step the plan is at; a long plan scrolls to it.
  useEffect(() => {
    focus.current?.scrollIntoView({ block: "center" });
  }, [progress.focusTaskId]);
  return (
    <ul class="todo-list" id="todo-list" aria-label={t("hud.todo.title")}>
      {progress.tasks.map((task) => (
        <li
          key={task.id}
          ref={task.id === progress.focusTaskId ? focus : undefined}
          class={`todo-row is-${task.status}`}
        >
          <span class="todo-marker" aria-hidden="true">
            {task.status === "completed" ? <Checkmark size={12} /> : <span class={`todo-dot${running && task.status === "in_progress" ? " is-live" : ""}`} />}
          </span>
          <span class="todo-text">{todoDisplayText(task)}</span>
          <span class="sr-only">{t(STATUS_KEY[task.status])}</span>
        </li>
      ))}
    </ul>
  );
}

const STATUS_KEY = {
  pending: "hud.todo.status.pending",
  in_progress: "hud.todo.status.inProgress",
  completed: "hud.todo.status.completed",
} as const;
