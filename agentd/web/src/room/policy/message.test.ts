import { describe, expect, it } from "vitest";

import type { PickyAgentSession, PickySessionMessage } from "../../../../src/protocol";
import { bubbleKind, errorRecovery, errorRecoveryLabelKey, recoverableErrorId } from "./message";

function error(id: string, partial: Partial<PickySessionMessage> = {}): PickySessionMessage {
  return { id, kind: "agent_error", createdAt: "2026-11-09T01:00:00.000Z", text: "Runtime error", ...partial };
}

describe("which error may offer recovery", () => {
  const messages: PickySessionMessage[] = [
    { id: "u1", kind: "user_text", createdAt: "2026-11-09T00:59:00.000Z", text: "고쳐 줘" },
    error("e1"),
    { id: "u2", kind: "user_text", createdAt: "2026-11-09T01:01:00.000Z", text: "다시" },
    error("e2"),
    { id: "a1", kind: "agent_text", createdAt: "2026-11-09T01:02:00.000Z", text: "끝" },
  ];

  it("is the newest error of a Pickle that is still failed", () => {
    expect(recoverableErrorId(messages, "failed")).toBe("e2");
  });

  it("is none once the Pickle moved on, so a finished or running Pickle is never steered from an old error", () => {
    for (const status of ["running", "completed", "waiting_for_input", "cancelled", "queued"] as Array<PickyAgentSession["status"]>) {
      expect(recoverableErrorId(messages, status)).toBeUndefined();
    }
  });

  it("is none when there is no error", () => {
    expect(recoverableErrorId(messages.filter((message) => message.kind !== "agent_error"), "failed")).toBeUndefined();
  });
});

describe("what the recovery chip sends", () => {
  const lastRequest = { source: "followUp", text: "  로그인 흐름 점검해 줘 " } as const;

  it("continues an accepted turn with the short prompt", () => {
    const recovery = errorRecovery(error("e1", { errorMessage: "503 overloaded" }), lastRequest, "계속해 줘");
    expect(recovery).toEqual({ kind: "continue", text: "계속해 줘" });
    expect(errorRecoveryLabelKey(recovery!)).toBe("hud.error.continue");
  });

  it("resends the request that never arrived after a runtime race", () => {
    const recovery = errorRecovery(error("e1", { errorMessage: "Agent is already processing a prompt." }), lastRequest, "계속해 줘");
    expect(recovery).toEqual({ kind: "retryLastRequest", text: "로그인 흐름 점검해 줘" });
    expect(errorRecoveryLabelKey(recovery!)).toBe("hud.error.retry");
  });

  it("resends the original request when no AI account could sign in", () => {
    const refused = error("e1", { errorMessage: "No API key found", presentation: { code: "providerAuthRequired" } });
    expect(errorRecovery(refused, lastRequest, "계속해 줘")).toEqual({ kind: "retryLastRequest", text: "로그인 흐름 점검해 줘" });
    // Nothing to resend means no chip, never a "계속해 줘" the model would not understand.
    expect(errorRecovery(refused, undefined, "계속해 줘")).toBeNull();
  });
});

describe("delegations in the conversation", () => {
  it("hides a subagent invocation: the background work footer lists the same agents", () => {
    const invocation: PickySessionMessage = {
      id: "s1",
      kind: "subagent_invocation",
      createdAt: "2026-11-09T01:00:00.000Z",
      subagentInvocation: { invocationId: "inv-1", action: "run", planned: [{ agent: "worker", task: "고쳐" }] },
    };
    expect(bubbleKind(invocation)).toBe("hidden");
  });
});

describe("the lines a stopped turn leaves", () => {
  const line = (code: "turnStoppedForMessage" | "sessionCancelledByUser" | "sessionInterruptedByRestart", text: string): PickySessionMessage =>
    ({ id: code, kind: "system", createdAt: "2027-01-01T00:00:00.000Z", text, presentation: { code } });

  it("hides the one saved for a stop that delivered a message, and shows the user's stop, a restart, and a failure", () => {
    expect(bubbleKind(line("turnStoppedForMessage", "Stopped the work to deliver your message"))).toBe("hidden");
    expect(bubbleKind(line("sessionCancelledByUser", "Cancelled by user"))).toBe("systemText");
    expect(bubbleKind(line("sessionInterruptedByRestart", "Interrupted"))).toBe("systemText");
    expect(bubbleKind({ id: "failure", kind: "agent_error", createdAt: "2027-01-01T00:00:00.000Z", errorMessage: "The model is overloaded." })).toBe("error");
  });
});
