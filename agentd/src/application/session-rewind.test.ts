import { describe, expect, it } from "vitest";
import type { PickySessionMessage } from "../protocol.js";
import type { RewindBranchMessage } from "../runtime/types.js";
import { rewindRemovedMessageIds } from "./session-rewind.js";

const at = "2026-01-01T00:00:00.000Z";
const u = (id: string, text: string): PickySessionMessage => ({ id, kind: "user_text", createdAt: at, originatedBy: "user", text });
const a = (id: string, text: string): PickySessionMessage => ({ id, kind: "agent_text", createdAt: at, text });
const bu = (text: string): RewindBranchMessage => ({ role: "user", text });
const ba = (text: string): RewindBranchMessage => ({ role: "assistant", text });

describe("rewindRemovedMessageIds", () => {
  const repeated = [u("u1", "continue"), a("a1", "완료"), u("u2", "continue"), a("a2", "완료")];

  it("cuts after the first answer when the conversation repeats the same texts", () => {
    expect(rewindRemovedMessageIds(repeated, [bu("continue"), ba("완료")])).toEqual(["u2", "a2"]);
  });

  it("drops the whole repeated journal when the first user message is rewound to an empty branch", () => {
    expect(rewindRemovedMessageIds(repeated, [])).toEqual(["u1", "a1", "u2", "a2"]);
  });

  it("drops the second turn when only the first user message stays", () => {
    expect(rewindRemovedMessageIds(repeated, [bu("continue")])).toEqual(["a1", "u2", "a2"]);
  });

  it("keeps everything when the newest answer is the branch end", () => {
    expect(rewindRemovedMessageIds(repeated, [bu("continue"), ba("완료"), bu("continue"), ba("완료")])).toEqual([]);
  });

  it("skips branch-only entries the journal never recorded", () => {
    const journal = [u("u1", "hi"), a("a1", "hello"), u("u2", "more"), a("a2", "again")];
    expect(rewindRemovedMessageIds(journal, [bu("kickoff prompt"), bu("hi"), ba("hello")])).toEqual(["u2", "a2"]);
  });

  it("removes nothing when the last branch message is not in the journal", () => {
    expect(rewindRemovedMessageIds(repeated, [bu("continue"), ba("never journaled")])).toEqual([]);
  });
});
