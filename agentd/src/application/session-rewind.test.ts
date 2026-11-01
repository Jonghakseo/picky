import { describe, expect, it } from "vitest";
import type { PickySessionMessage } from "../protocol.js";
import type { RewindBranchMessage } from "../runtime/types.js";
import { rewindRemovedMessageIds } from "./session-rewind.js";

const at = "2026-01-01T00:00:00.000Z";
const u = (id: string, text: string): PickySessionMessage => ({ id, kind: "user_text", createdAt: at, originatedBy: "user", text });
const a = (id: string, text: string): PickySessionMessage => ({ id, kind: "agent_text", createdAt: at, text });
const bu = (text: string): RewindBranchMessage => ({ role: "user", text });
const card = (id: string): PickySessionMessage => ({ id, kind: "system", createdAt: at, text: "Context card" });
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

  describe("when no branch message is in the journal (only branch-only entries such as a kickoff remain)", () => {
    it("removes the first user message and everything after it, keeping the cards before it", () => {
      const journal = [card("c1"), u("u1", "hi"), a("a1", "hello"), u("u2", "more")];
      expect(rewindRemovedMessageIds(journal, [bu("kickoff prompt")])).toEqual(["u1", "a1", "u2"]);
    });

    it("starts at the first agent message when no user message precedes it", () => {
      const journal = [card("c1"), a("a1", "hello"), u("u1", "more")];
      expect(rewindRemovedMessageIds(journal, [bu("kickoff prompt")])).toEqual(["a1", "u1"]);
    });

    it("skips user messages that did not come from the user or Pi", () => {
      const fromMainAgent: PickySessionMessage = { ...u("x1", "from the main agent"), originatedBy: "main_agent" };
      const journal = [fromMainAgent, u("u1", "hi")];
      expect(rewindRemovedMessageIds(journal, [bu("kickoff prompt")])).toEqual(["u1"]);
    });

    it("removes nothing when the journal holds no conversation message", () => {
      expect(rewindRemovedMessageIds([card("c1")], [bu("kickoff prompt")])).toEqual([]);
    });
  });

  it("removes nothing when some branch messages matched but the last one did not", () => {
    const journal = [card("c1"), u("u1", "hi"), a("a1", "hello")];
    expect(rewindRemovedMessageIds(journal, [bu("hi"), ba("never journaled")])).toEqual([]);
  });
});
