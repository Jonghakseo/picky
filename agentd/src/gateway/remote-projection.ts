/**
 * What a phone receives of a session, as opposed to what the gateway holds.
 *
 * The gateway keeps the projection minus its log lines (file previews check
 * tool arguments, the room list reads metadata; nothing in the gateway reads a
 * log line, see `daemon-pool.ts`). The phone renders the conversation and needs
 * only the newest tool for its presence line (`web/src/room/policy/presence.ts`),
 * and it never reads the log lines. Those two sections are most of a long
 * Pickle's weight (one 6.7 MB session carried 5.2 MB of tools), so they are
 * trimmed before anything leaves for the phone.
 */
import type { PickyAgentSession, PickySessionProjectionMutation, PickyToolActivity } from "../protocol.js";

/** Sections the phone is told are unavailable; its reducer then treats them as empty. */
export const REMOTE_OMITTED_FIELDS = ["logs"] as const;

/** The running tools, plus the newest one so a finished step can still show briefly. */
export function remoteTools(tools: readonly PickyToolActivity[] | undefined): PickyToolActivity[] {
  if (!tools || tools.length === 0) return [];
  const last = tools.length - 1;
  return tools.filter((tool, index) => index === last || tool.status === "running");
}

export function remoteSnapshotProjection(session: PickyAgentSession): PickyAgentSession {
  return { ...session, logs: [], tools: remoteTools(session.tools) };
}

function isLogMutation(mutation: PickySessionProjectionMutation): boolean {
  return mutation.type === "logAppend" || mutation.type === "logsSet";
}

/** The mutations that change anything but the log lines: what the gateway folds and what can move the room list. */
export function nonLogMutations(mutations: readonly PickySessionProjectionMutation[]): PickySessionProjectionMutation[] {
  return mutations.filter((mutation) => !isLogMutation(mutation));
}

/**
 * Log mutations are dropped and full tool lists are trimmed. The frame itself is
 * always forwarded, even with no mutations left, so the phone's revision chain
 * stays unbroken.
 */
export function remoteTransactionMutations(mutations: readonly PickySessionProjectionMutation[]): PickySessionProjectionMutation[] {
  const kept: PickySessionProjectionMutation[] = [];
  for (const mutation of mutations) {
    if (isLogMutation(mutation)) continue;
    kept.push(mutation.type === "toolsSet" ? { ...mutation, tools: remoteTools(mutation.tools) } : mutation);
  }
  return kept;
}
