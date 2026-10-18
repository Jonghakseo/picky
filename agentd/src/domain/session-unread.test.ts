import { describe, expect, it } from "vitest";
import type { SessionStatus } from "../protocol.js";
import { unreadAfterCommit } from "./session-unread.js";

const state = (status: SessionStatus, unread?: true, archived?: boolean) => ({ status, unread, archived });

describe("unreadAfterCommit", () => {
  it.each(["completed", "failed", "waiting_for_input"] as const)("marks a session unread when it moves into %s", (status) => {
    expect(unreadAfterCommit(state("running"), state(status))).toBe(true);
  });

  it("marks a move between two attention statuses, such as an answered question that then fails", () => {
    expect(unreadAfterCommit(state("waiting_for_input"), state("failed"))).toBe(true);
  });

  it("keeps a session read when an unrelated field changes while it stays settled", () => {
    expect(unreadAfterCommit(state("completed"), state("completed"))).toBeUndefined();
  });

  it("keeps the unread mark across commits that do not change the status", () => {
    expect(unreadAfterCommit(state("completed", true), state("completed", true))).toBe(true);
  });

  it("clears the mark when the session goes back to work", () => {
    expect(unreadAfterCommit(state("completed", true), state("running", true))).toBeUndefined();
    expect(unreadAfterCommit(state("waiting_for_input", true), state("queued", true))).toBeUndefined();
  });

  it("does not mark statuses the user is not asked to look at", () => {
    for (const status of ["queued", "running", "blocked", "cancelled"] as const) {
      expect(unreadAfterCommit(state("running"), state(status))).toBeUndefined();
    }
  });

  it("never leaves an archived session unread, even on the commit that settles it", () => {
    expect(unreadAfterCommit(state("completed", true), state("completed", true, true))).toBeUndefined();
    expect(unreadAfterCommit(state("running"), state("completed", undefined, true))).toBeUndefined();
  });

  it("lets a read mark stay cleared after the user reads a settled session", () => {
    expect(unreadAfterCommit(state("completed", true), state("completed"))).toBeUndefined();
  });
});
