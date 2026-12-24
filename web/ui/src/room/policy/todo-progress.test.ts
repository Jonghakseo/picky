import { describe, expect, it } from "vitest";

import type { PickyTodoState } from "@src/protocol";
import { todoProgress } from "./todo-progress";

function plan(...statuses: Array<"pending" | "in_progress" | "completed">): PickyTodoState {
  return {
    updatedAt: "2026-11-09T10:00:00.000Z",
    tasks: statuses.map((status, index) => ({
      id: `t${index + 1}`,
      content: `Step ${index + 1}`,
      status,
      ...(status === "in_progress" ? { activeForm: `Doing step ${index + 1}` } : {}),
    })),
  };
}

describe("the plan's progress line", () => {
  it("has nothing to show without tasks", () => {
    expect(todoProgress(undefined)).toBeNull();
    expect(todoProgress({ tasks: [], updatedAt: "2026-11-09T10:00:00.000Z" })).toBeNull();
  });

  // parity: P03-112
  it("counts the running step and reads it in its active wording", () => {
    const progress = todoProgress(plan("completed", "completed", "in_progress", "pending"));
    expect(progress).toMatchObject({ countText: "3/4", activeText: "Doing step 3", focusTaskId: "t3", completedCount: 2, totalCount: 4, isComplete: false });
    expect(progress?.fraction).toBeCloseTo(0.5);
  });

  // parity: P03-112
  it("counts what is completed between steps and points at the next pending task", () => {
    expect(todoProgress(plan("completed", "pending", "pending"))).toMatchObject({ countText: "1/3", activeText: "Step 2", focusTaskId: "t2" });
  });

  it("marks a finished plan complete and points at its last task", () => {
    expect(todoProgress(plan("completed", "completed"))).toMatchObject({ countText: "2/2", isComplete: true, focusTaskId: "t2", fraction: 1 });
  });
});
