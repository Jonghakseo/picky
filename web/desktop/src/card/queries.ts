/**
 * What the room asks about a Pickle (`RoomActions.query`), answered from client-core: Git from the Host's repository documents, the
 * tool calls from the topic itself, and what the composer and the rewind sheet need from the Pickle's runtime. The phone's gateway (agentd/src/gateway/command-executor.ts) answers the same questions.
 */
import type { PickyToolActivity } from "@src/protocol";
import type { RemoteError, RemoteQuery, RemoteToolHistory, RemoteToolHistoryEntry } from "@src/remote/protocol";
import type { CommandOutcome, CommandValue } from "../../../client-core/src/page/protocol";
import type { PageSource } from "../page/source";
import { folderSummary } from "./git";

export type QueryResult = { ok: true; data: unknown } | { ok: false; error: RemoteError };

/** A diff the page draws at once; the Host cuts the rest off (`limits` of its `diff` question). */
const DIFF_LIMITS = { maxFileBytes: 200 * 1024, maxTotalBytes: 2 * 1024 * 1024, maxFiles: 200 };

type Scope = { kind: "uncommitted" | "branch" } | { kind: "commit"; hash: string };

/** Undefined for a question client-core cannot answer. */
export function roomQuery(source: PageSource, request: RemoteQuery, pickle: { cwd: string | undefined; tools: ToolList; canRewind?: boolean }, failed: (outcome: CommandOutcome & { ok: false }) => RemoteError): Promise<QueryResult> | undefined {
  if (request.type === "session.toolHistory") return Promise.resolve({ ok: true, data: toolHistory(pickle.tools, request, pickle.cwd) });
  const asked = runtimeQuery(source, request, failed);
  if (asked && request.type === "session.slashCommands" && pickle.canRewind) return asked.then(withRewind);
  if (asked) return asked;
  const { cwd } = pickle;
  if (!cwd) return undefined;
  const document = async (folder: string, query: { kind: string; [key: string]: unknown }): Promise<QueryResult> => {
    const outcome = await source.command("repository.query", { cwd: folder, query });
    return outcome.ok ? { ok: true, data: outcome.value.document } : { ok: false, error: failed(outcome) };
  };
  /** The Host wants the facts of a probe with every question but `summary`, and the folder that probe found. */
  const inRepository = async (kind: "diff" | "commits", query: object): Promise<QueryResult> => {
    const probe = await document(cwd, { kind: "probe" });
    if (!probe.ok) return probe;
    const facts = (probe.data ?? {}) as { error?: unknown; isGitRepository?: boolean; root?: string; baseRef?: string; baseCommit?: string };
    if (facts.error) return { ok: true, data: { kind, error: facts.error } };
    if (!facts.isGitRepository || !facts.root) return { ok: true, data: { kind, error: { code: "notGitRepository" } } };
    const { baseRef, baseCommit } = facts;
    return document(facts.root, { kind, ...query, repository: { isGitRepository: true, ...(baseRef ? { baseRef } : {}), ...(baseCommit ? { baseCommit } : {}) } });
  };
  const diff = (scope: Scope): Promise<QueryResult> => inRepository("diff", { scope, limits: DIFF_LIMITS });
  switch (request.type) {
    case "session.gitSummary": return folderSummary(source, cwd).then((outcome) => (outcome.ok ? { ok: true, data: outcome.value.document } : { ok: false, error: failed(outcome) }));
    case "session.diff": return diff({ kind: request.scope });
    case "session.commitDiff": return diff({ kind: "commit", hash: request.hash });
    case "session.commits": return inRepository("commits", {});
    default: return undefined;
  }
}

/** `slashCommandsIncludingRewindTreeCommand`: only the app knows this one, and only a Pickle with a saved Pi session can go back. */
function withRewind(result: QueryResult): QueryResult {
  if (!result.ok) return result;
  const { commands } = result.data as CommandValue<"session.slashCommands">;
  if (commands.some(({ name }) => name === "tree")) return result;
  return { ok: true, data: { commands: [{ name: "tree", description: "Rewind to an earlier message", source: "builtin" }, ...commands] } };
}

/**
 * The room drops suggestions of another generation than the one it was told with the trigger characters. client-core names the daemon's
 * only with the suggestions, so the room gets a number of the page's own and the daemon's goes back with the choice.
 */
const ROOM_GENERATION = 1;
const generations = new Map<string, number>();

function runtimeQuery(source: PageSource, request: RemoteQuery, failed: (outcome: CommandOutcome & { ok: false }) => RemoteError): Promise<QueryResult> | undefined {
  const answer = async (outcome: Promise<CommandOutcome>, more: object = {}): Promise<QueryResult> => {
    const result = await outcome;
    return result.ok ? { ok: true, data: { ...result.value, ...more } } : { ok: false, error: failed(result) };
  };
  switch (request.type) {
    case "session.runtimeOptions": return answer(source.command("session.runtimeOptions", { sessionId: request.sessionId }));
    case "session.slashCommands": return answer(source.command("session.slashCommands", { sessionId: request.sessionId }));
    case "session.rewindTargets": return answer(source.command("session.rewindTargets", { sessionId: request.sessionId }));
    case "session.toolDetail": return answer(source.command("session.toolDetail", { sessionId: request.sessionId, toolCallId: request.toolCallId, part: request.part }));
    case "session.autocomplete.capabilities": return answer(source.command("session.autocomplete.capabilities", { sessionId: request.sessionId }), { generation: ROOM_GENERATION });
    case "session.autocomplete.query": {
      const asked = source.command("session.autocomplete.query", draftOf(request));
      void asked.then((outcome) => { if (outcome.ok) generations.set(request.sessionId, outcome.value.generation); });
      return answer(asked, { generation: request.generation });
    }
    case "session.autocomplete.apply":
      return answer(source.command("session.autocomplete.apply", { ...draftOf(request), generation: generations.get(request.sessionId) ?? request.generation, item: request.item, prefix: request.prefix }), { generation: request.generation });
    default: return undefined;
  }
}

function draftOf({ sessionId, lines, cursorLine, cursorCol, force }: Extract<RemoteQuery, { type: "session.autocomplete.query" | "session.autocomplete.apply" }>) {
  return { sessionId, lines, cursorLine, cursorCol, ...(force === undefined ? {} : { force }) };
}

/** The topic's tool calls; `older` counts those it left out. */
export interface ToolList {
  items: readonly PickyToolActivity[];
  older: number;
}

/** The calls that started in `[start, end)`. One without a start time belongs to no turn, so only the open range lists it. */
export function toolHistory({ items, older }: ToolList, range: { start?: string | undefined; end?: string | undefined }, cwd: string | undefined): RemoteToolHistory {
  const [start, end] = [time(range.start), time(range.end)];
  const entries = items.filter((tool) => {
    const started = time(tool.startedAt);
    if (started === undefined) return start === undefined && end === undefined;
    return (start === undefined || started >= start) && (end === undefined || started < end);
  });
  return { entries: entries.map(entry), ...(cwd ? { cwd } : {}), ...(older > 0 ? { toolsIncomplete: true as const } : {}) };
}

function time(value: string | undefined): number | undefined {
  const at = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(at) ? undefined : at;
}

function entry(tool: PickyToolActivity): RemoteToolHistoryEntry {
  const { toolCallId, name, status, argsPreview, startedAt, endedAt, durationMs, subagentSummary } = tool;
  // A finished call without a result shows its activity, as the Mac's list does.
  const resultPreview = tool.resultPreview ?? (status === "running" ? undefined : tool.preview);
  return {
    toolCallId, name, status,
    ...(argsPreview !== undefined ? { argsPreview } : {}),
    ...(resultPreview !== undefined ? { resultPreview } : {}),
    ...(tool.resultPreviewTruncated ? { previewTruncated: true as const } : {}),
    ...(subagentSummary ? { subagentAction: subagentSummary.action, subagentAgents: subagentSummary.agents } : {}),
    ...(startedAt ? { startedAt } : {}), ...(endedAt ? { endedAt } : {}), ...(typeof durationMs === "number" ? { durationMs } : {}),
  };
}
