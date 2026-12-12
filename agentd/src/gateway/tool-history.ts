/**
 * The phone's tool history (docs/remote-pwa-implementation.md 2.7, "Tool history").
 *
 * The Mac lists a Pickle's calls from the projection it holds and reads one call's saved input or output from the Pi
 * session file with `getToolHistoryDetail` (`PickyToolHistorySource.swift`). The gateway holds the same projection (only
 * log lines are left out, `daemon-pool.ts`), so it answers the list itself and relays the detail to the session's owner
 * through the Host. Neither wakes a Pickle: the list never leaves the gateway, and the Host answers the detail where the
 * session is (`getToolHistoryDetail` is `neverHeld`, `host/command-classes.ts`), from the file when no child runs.
 *
 * Both answers are cut to the phone's limits (`REMOTE_LIMITS`) and say so, so a frame never grows with the session.
 */
import type { PickyAgentSession, PickyToolActivity } from "../protocol.js";
import { REMOTE_LIMITS } from "../remote/constants.js";
import type { RemoteToolDetail, RemoteToolHistory, RemoteToolHistoryEntry } from "../remote/protocol.js";
import { sliceUtf16Safe } from "../domain/safe-truncate.js";

export interface ToolHistoryRange {
  start?: string | undefined;
  end?: string | undefined;
}

/**
 * Whether a call belongs to `[start, end)`, as `PickyToolHistoryRenderer.matches(scope:tool:)`: a call without a start time
 * is listed only when the range is open on both sides, because no turn can be told for it.
 */
export function inRange(tool: Pick<PickyToolActivity, "startedAt">, range: ToolHistoryRange): boolean {
  const start = parseTime(range.start);
  const end = parseTime(range.end);
  const started = parseTime(tool.startedAt);
  if (started === undefined) return start === undefined && end === undefined;
  if (start !== undefined && started < start) return false;
  if (end !== undefined && started >= end) return false;
  return true;
}

/**
 * The calls of the range in the order they ran, cut to the phone's limits from the oldest end. `toolsComplete` false: the
 * gateway holds only the calls that arrived since a snapshot left the list out (`SessionProjectionEntry.toolsComplete`), so
 * the answer says the rest is missing instead of letting a short or empty list read as the whole history.
 */
export function remoteToolHistory(session: Pick<PickyAgentSession, "tools" | "cwd">, range: ToolHistoryRange, toolsComplete = true): RemoteToolHistory {
  const cwd = session.cwd?.trim();
  const matching = (session.tools ?? []).filter((tool) => inRange(tool, range));
  let entries = matching.slice(-REMOTE_LIMITS.toolHistoryEntries).map(remoteEntry);
  // Older calls go first until the answer fits; the running call (the newest) is the one the reader is after.
  while (entries.length > 1 && jsonBytes(entries) > REMOTE_LIMITS.toolHistoryBytes) {
    entries = entries.slice(Math.max(1, Math.ceil(entries.length / 10)));
  }
  const omitted = matching.length - entries.length;
  return { entries, ...(omitted > 0 ? { omitted } : {}), ...(cwd ? { cwd } : {}), ...(toolsComplete ? {} : { toolsIncomplete: true as const }) };
}

function remoteEntry(tool: PickyToolActivity): RemoteToolHistoryEntry {
  // A finished call without a result preview shows its activity preview, as the Mac's list does.
  const result = tool.resultPreview ?? (tool.status !== "running" ? tool.preview : undefined);
  const args = cut(tool.argsPreview);
  const resultText = cut(result);
  const truncated = args.cut || resultText.cut || tool.resultPreviewTruncated === true;
  return {
    toolCallId: tool.toolCallId,
    name: tool.name,
    status: tool.status,
    ...(args.text !== undefined ? { argsPreview: args.text } : {}),
    ...(resultText.text !== undefined ? { resultPreview: resultText.text } : {}),
    ...(truncated ? { previewTruncated: true as const } : {}),
    ...(tool.subagentSummary ? { subagentAction: tool.subagentSummary.action, subagentAgents: tool.subagentSummary.agents.slice(0, 20) } : {}),
    ...(tool.startedAt ? { startedAt: tool.startedAt } : {}),
    ...(tool.endedAt ? { endedAt: tool.endedAt } : {}),
    ...(typeof tool.durationMs === "number" ? { durationMs: tool.durationMs } : {}),
  };
}

function cut(text: string | undefined): { text?: string; cut: boolean } {
  if (text === undefined) return { cut: false };
  if (text.length <= REMOTE_LIMITS.toolHistoryPreviewChars) return { text, cut: false };
  return { text: sliceUtf16Safe(text, REMOTE_LIMITS.toolHistoryPreviewChars), cut: true };
}

/** What the daemon answers to `getToolHistoryDetail` (`toolHistoryDetailResult` in `protocol.ts`), as the link hands it over. */
export type DaemonToolHistoryDetail = Readonly<Record<string, unknown>>;

const DETAIL_STATUSES: ReadonlySet<RemoteToolDetail["status"]> = new Set(["ready", "pending", "unavailable", "sourceChanged", "unsupported"]);
/** A daemon code is a short identifier; anything else (a sentence, a path) is not passed on. */
const REASON_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * The daemon's answer as the phone gets it: the text cut to `REMOTE_LIMITS.toolDetailChars`, `truncated` when it was cut
 * or the daemon has another page. The phone never follows the cursor; the whole output is on the Mac. `details` and
 * `structuredResult` (the Mac's richer views) are left out.
 */
export function remoteToolDetail(result: DaemonToolHistoryDetail): RemoteToolDetail {
  const status = DETAIL_STATUSES.has(result.status as RemoteToolDetail["status"]) ? (result.status as RemoteToolDetail["status"]) : "unavailable";
  const text = typeof result.text === "string" ? result.text : undefined;
  const shown = text !== undefined && text.length > REMOTE_LIMITS.toolDetailChars ? sliceUtf16Safe(text, REMOTE_LIMITS.toolDetailChars) : text;
  const truncated = (text !== undefined && shown !== text) || (typeof result.nextCursor === "string" && result.nextCursor !== "");
  const reason = typeof result.reason === "string" && REASON_PATTERN.test(result.reason) ? result.reason : undefined;
  return {
    status,
    ...(shown !== undefined ? { text: shown } : {}),
    ...(truncated ? { truncated: true as const } : {}),
    ...(result.attachmentsOmitted === true ? { attachmentsOmitted: true as const } : {}),
    ...(reason ? { reason } : {}),
  };
}

function parseTime(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : undefined;
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

/** How long one device's repeated list questions about one room leave no new audit line. */
export const TOOL_LIST_AUDIT_QUIET_MS = 60_000;
const TOOL_LIST_AUDIT_MAX_KEYS = 1_000;

/**
 * An open sheet on a running Pickle asks for the list again every second or two. Each question is not worth an audit line:
 * the log is rotated by size, and a sheet left open for an hour would push pairing and revocation lines out. The first list
 * question of a device about a room is logged, then none for `TOOL_LIST_AUDIT_QUIET_MS` after the last logged one. Detail
 * reads are always logged (`command-executor.ts`).
 */
export class ToolListAuditThrottle {
  private readonly lastLogged = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Whether this list question gets an audit line, and if so, remembers it. */
  shouldRecord(deviceId: string, sessionId: string): boolean {
    const key = `${deviceId}\u0000${sessionId}`;
    const at = this.now();
    const last = this.lastLogged.get(key);
    if (last !== undefined && at - last < TOOL_LIST_AUDIT_QUIET_MS) return false;
    this.lastLogged.delete(key);
    this.lastLogged.set(key, at);
    while (this.lastLogged.size > TOOL_LIST_AUDIT_MAX_KEYS) this.lastLogged.delete(this.lastLogged.keys().next().value!);
    return true;
  }
}
