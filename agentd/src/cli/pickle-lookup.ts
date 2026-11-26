import type { DockGroup, EventEnvelope, PickyAgentSession } from "../protocol.js";
import { callerSessionId } from "./caller-context.js";
import { matchPickleSessionUpdated, type CliDeps } from "./cli-deps.js";
import { ambiguousPickleMessage, latestIsCallerMessage, pickleNotFoundMessage, resolvedReferenceNote, resolvePickleReference, type PickleReferenceResult } from "./pickle-reference.js";
import { PickyCliServerError } from "./ws-client.js";

/** Finding the Pickle a `<pickle>` argument names (`pickle-reference.ts`), through the daemon. */

type LookupDeps = Pick<CliDeps, "send" | "isMainAgent" | "fail" | "env" | "note">;
type PickleSessionsSnapshotEvent = Extract<EventEnvelope, { type: "pickleSessionsSnapshot" }>;

export async function fetchSessionSnapshot(deps: Pick<CliDeps, "send">): Promise<PickleSessionsSnapshotEvent> {
  return await deps.send({ type: "listPickles" }, (event, commandId) => (event.type === "pickleSessionsSnapshot" && event.commandId === commandId ? event : null));
}

export async function getPickleSession(deps: Pick<CliDeps, "send">, sessionId: string, options: { messages?: number; timeoutMs?: number } = {}): Promise<PickyAgentSession> {
  const event = await deps.send(
    { type: "getPickle", sessionId, ...(options.messages !== undefined ? { messages: options.messages } : {}) },
    matchPickleSessionUpdated,
    options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : undefined,
  );
  return event.session;
}

export async function fetchDockGroups(deps: Pick<CliDeps, "send">): Promise<DockGroup[]> {
  const snapshot = await deps.send({ type: "listDockGroups" }, (event) => (event.type === "dockGroupsSnapshot" ? event : null));
  return snapshot.type === "dockGroupsSnapshot" ? snapshot.groups : [];
}

/** The daemon (or the Host in front of it) does not know a Pickle by this id. */
export function isPickleNotFoundError(error: unknown): error is PickyCliServerError {
  return error instanceof PickyCliServerError && /not found|does not have a Pickle/i.test(error.message);
}

/**
 * Resolves `reference` from a list of sessions, failing with exit 1 for no match (`Pickle session not found: <arg>`, and how
 * archived Pickles are named), several (`<id>\t<title>` lines), or `latest` naming the caller's own Pickle. A Pickle named by
 * `latest` or a title is told on standard error before the command acts on it.
 */
export function pickFromList(deps: Pick<CliDeps, "fail" | "env" | "note">, reference: string, sessions: readonly PickyAgentSession[]): PickyAgentSession {
  const result = resolvePickleReference(reference, sessions, callerSessionId(deps.env));
  if (result.kind === "none") deps.fail(pickleNotFoundMessage(reference), 1);
  return foundOrFail(deps, reference, result);
}

function foundOrFail(deps: Pick<CliDeps, "fail" | "note">, reference: string, result: Exclude<PickleReferenceResult<PickyAgentSession>, { kind: "none" }>): PickyAgentSession {
  if (result.kind === "ambiguous") deps.fail(ambiguousPickleMessage(reference, result.candidates), 1);
  if (result.kind === "self") deps.fail(latestIsCallerMessage(result.session.id), 1);
  if (result.session.id !== reference) deps.note(resolvedReferenceNote(reference, result.session));
  return result.session;
}

/**
 * Finds the Pickle `reference` names. Callers other than the main agent read the whole list once and resolve from it. The main
 * agent's calls stay cheap: `getPickle` with the argument first, and the list only when the daemon does not know that id; when the
 * list has no match either, the daemon's own error stands.
 */
export async function findPickle(deps: LookupDeps, reference: string, options: { messages?: number } = {}): Promise<PickyAgentSession> {
  if (!deps.isMainAgent()) {
    const found = pickFromList(deps, reference, (await fetchSessionSnapshot(deps)).sessions);
    return options.messages === undefined ? found : await getPickleSession(deps, found.id, options);
  }
  try {
    return await getPickleSession(deps, reference, options);
  } catch (error) {
    if (!isPickleNotFoundError(error)) throw error;
    const found = await findByReferenceAfterMiss(deps, reference, error);
    return await getPickleSession(deps, found.id, options);
  }
}

/**
 * After the daemon did not know `reference` as an id: the Pickle it names as `latest` or a title, or the daemon's error again with
 * how archived Pickles are named.
 */
export async function findByReferenceAfterMiss(deps: LookupDeps, reference: string, original: PickyCliServerError): Promise<PickyAgentSession> {
  const sessions = (await fetchSessionSnapshot(deps)).sessions.filter((session) => session.id !== reference);
  const result = resolvePickleReference(reference, sessions, callerSessionId(deps.env));
  if (result.kind !== "none") return foundOrFail(deps, reference, result);
  throw new PickyCliServerError(original.code, `${original.message.replace(/\.$/, "")}. Archived Pickles are named by session id; \`picky pickle-list --archived\` lists them.`, original.commandId);
}

/** Runs `action` with `reference` as an id, and once more with the id it names when the daemon did not know it (`pickle-rename`). */
export async function withPickleIdFallback<T>(deps: LookupDeps, reference: string, action: (sessionId: string) => Promise<T>): Promise<T> {
  try {
    return await action(reference);
  } catch (error) {
    if (!isPickleNotFoundError(error)) throw error;
    const found = await findByReferenceAfterMiss(deps, reference, error);
    return await action(found.id);
  }
}
