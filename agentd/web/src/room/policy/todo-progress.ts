/**
 * The Pickle's plan as one progress line and a checklist.
 *
 * Swift sources: `PickyTodoProgressPresentation` (Picky/HUD/Conversation/PickyTodoProgressPresentation.swift) and
 * `PickyConversationLiveStepPresentation` (PickyConversationLiveStepView.swift). The phone shows the progress line whenever the
 * Pickle has a plan, whatever its status; the HUD's "go to the question" button is the room's pinned question bar here.
 */
import type { PickyTodoState, PickyTodoTask } from "../../../../src/protocol";

export interface TodoProgress {
  tasks: readonly PickyTodoTask[];
  completedCount: number;
  totalCount: number;
  /** 0 to 1, for the progress ring. */
  fraction: number;
  /** The running task's active wording, else the next pending one, else the last. */
  activeText: string;
  /** The row the expanded list scrolls to. */
  focusTaskId: string;
  isComplete: boolean;
  /** "3/7": the running step while work is active, else what is completed. */
  countText: string;
  /** The running step's number (1-based), when a task is in progress. */
  activeStepNumber?: number;
}

/** A running task reads in its active form ("Writing tests") when it has one. */
export function todoDisplayText(task: PickyTodoTask): string {
  if (task.status === "in_progress" && task.activeForm && task.activeForm.trim().length > 0) return task.activeForm;
  return task.content;
}

export function todoProgress(state: PickyTodoState | undefined): TodoProgress | null {
  if (!state || state.tasks.length === 0) return null;
  const tasks = state.tasks;
  const completedCount = tasks.filter((task) => task.status === "completed").length;
  const active = tasks.find((task) => task.status === "in_progress") ?? tasks.find((task) => task.status === "pending") ?? tasks[tasks.length - 1];
  if (!active) return null;
  const activeIndex = tasks.findIndex((task) => task.status === "in_progress");
  const activeStepNumber = activeIndex >= 0 ? activeIndex + 1 : undefined;
  return {
    tasks,
    completedCount,
    totalCount: tasks.length,
    fraction: completedCount / tasks.length,
    activeText: todoDisplayText(active),
    focusTaskId: active.id,
    isComplete: completedCount === tasks.length,
    countText: `${activeStepNumber ?? completedCount}/${tasks.length}`,
    ...(activeStepNumber !== undefined ? { activeStepNumber } : {}),
  };
}
