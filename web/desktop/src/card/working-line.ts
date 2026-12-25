/**
 * The working line as client-core holds it (`presence.line`), put as the state from which the shared room derives the same words
 * (web/ui/src/room/policy/presence.ts): the room takes no line of its own. What the room is given of tools is for this line only; the
 * card draws tool calls itself.
 */
import type { PickyAgentSession, PickyToolActivity } from "@src/protocol";
import { roomAutoRetry, type RoomViewModel } from "@ui/room/contract";
import type { PresenceLine } from "../../../client-core/src/page/protocol";

type Step = Omit<PickyToolActivity, "toolCallId" | "startedAt">;
const step = (name: string, args: object, more: Partial<Step> = {}): Step => ({ name, status: "running", preview: "", argsPreview: JSON.stringify(args), ...more });

function stepOf({ phase, detail, path, skill, agents }: PresenceLine): Step | undefined {
  const file = path ?? detail;
  const target = file === undefined ? {} : { path: file };
  switch (phase) {
    case "readingFile": return step("read", target);
    case "editingFile": return step("edit", target);
    case "writingFile": return step("write", target);
    case "working": case "workCompleted": case "workFailed": {
      const working = skill !== undefined ? step("read", { path: `/skills/${skill}/SKILL.md` })
        : agents ? step("subagent", {}, { subagentSummary: { agents } as unknown as NonNullable<Step["subagentSummary"]> })
        : step("bash", detail === undefined ? {} : { title: detail });
      if (phase === "working") return working;
      // client-core says when it is over, not the room's clock.
      return { ...working, status: phase === "workFailed" ? "failed" : "succeeded", endedAt: "9999-01-01T00:00:00.000Z" };
    }
    default: return undefined;
  }
}

/** Without a line the room may still think of one from the status alone: the card then hides it (`has-no-line`). */
export function withWorkingLine(session: PickyAgentSession, line: PresenceLine | null): Pick<RoomViewModel, "session" | "autoRetry" | "streaming"> {
  if (!line) return { session: { ...session, tools: [] } };
  const { phase, startedAt, attempt = 1, maxAttempts = 1, retryAt, detail } = line;
  const now = stepOf(line);
  const since = startedAt === undefined ? {} : { startedAt };
  const at = Date.parse(retryAt ?? "");
  const retry = phase === "retrying" || phase === "waitingForNetwork"
    // The Host runs on this machine, so its clock is the page's.
    ? { ...roomAutoRetry({ attempt, maxAttempts, errorMessage: detail ?? "", ...(phase === "waitingForNetwork" ? { waitingForNetwork: true } : {}) }, 0)!, ...(Number.isNaN(at) ? {} : { retryAt: at }) }
    : undefined;
  return {
    session: { ...session, ...(startedAt === undefined ? {} : { updatedAt: startedAt }), tools: now ? [{ ...now, toolCallId: "working-line", ...since }] : [] },
    ...(retry ? { autoRetry: retry } : {}),
    streaming: { writing: phase === "writing", preparingTool: phase === "preparing" },
  };
}
