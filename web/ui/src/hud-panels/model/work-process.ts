/** What the work process panel lists: the current request's thinking and tool calls in time order (Picky/HUD/WorkProcess/). */
import type { PickyActivitySummary, PickySessionMessage } from "@src/protocol";
import { activityTurnRanges, currentTurnRange, type ToolHistoryRange } from "../../room/policy/tool-history-scope";
import { counted, currentLocale, t } from "../copy";
import type { ToolEntry } from "./tool-history";

export interface Thought {
  id: string;
  text: string;
  at: string;
  /** The block the model is still writing. */
  isLive: boolean;
}

/** `tools` are consecutive calls with no thinking between them. A run is known by its first call. */
export type WorkItem = { kind: "thought"; id: string; thought: Thought } | { kind: "tools"; id: string; entries: ToolEntry[] };

export interface WorkInput {
  messages: readonly PickySessionMessage[];
  /** The current request's calls. */
  entries: readonly ToolEntry[];
  isRunning: boolean;
  isWritingReply: boolean;
  isPreparingToolCall: boolean;
}

function thoughtsOf(messages: readonly PickySessionMessage[]): Thought[] {
  const { start } = currentTurnRange(messages);
  return messages.flatMap((message): Thought[] => {
    const text = message.kind === "agent_thinking" ? (message.text ?? "").trim() : "";
    if (text === "" || (start !== undefined && Date.parse(message.createdAt) < Date.parse(start))) return [];
    return [{ id: message.id, text, at: message.createdAt, isLive: false }];
  });
}

/** `retained`: thoughts seen earlier in the same request. The daemon drops them when a request ends; an open panel keeps them. */
export function workTimeline(input: WorkInput, retained: readonly Thought[] = []): WorkItem[] {
  const current = thoughtsOf(input.messages);
  const known = new Set(current.map((thought) => thought.id));
  const events = [
    ...[...retained.filter((thought) => !known.has(thought.id)), ...current].map((thought) => ({ at: Date.parse(thought.at), thought, entry: undefined })),
    ...input.entries.map((entry) => ({ at: entry.startedAt === undefined ? Infinity : Date.parse(entry.startedAt), thought: undefined, entry })),
  ];
  // The sort is stable and thoughts come first: at one instant a thought is before the call it led to.
  events.sort((a, b) => (a.at === b.at ? 0 : a.at - b.at));
  const items: WorkItem[] = [];
  for (const { thought, entry } of events) {
    const last = items.at(-1);
    if (thought) items.push({ kind: "thought", id: `thought:${thought.id}`, thought });
    else if (last?.kind === "tools") last.entries.push(entry);
    else items.push({ kind: "tools", id: `tools:${entry.id}`, entries: [entry] });
  }
  const last = items.at(-1);
  if (last?.kind === "thought" && input.isRunning && !input.isWritingReply && !input.isPreparingToolCall) last.thought = { ...last.thought, isLive: true };
  return items;
}

/** The timeline of an open panel over time: it keeps thoughts of the request it shows and forgets them with the next one. */
export class WorkProcess {
  private start: string | undefined;
  private retained: Thought[] = [];
  items: WorkItem[] = [];

  /** Returns whether another request began, so unfolded runs can fold again. */
  update(input: WorkInput): boolean {
    const { start } = currentTurnRange(input.messages);
    const isNew = start !== this.start;
    if (isNew) [this.start, this.retained] = [start, []];
    this.items = workTimeline(input, this.retained);
    this.retained = this.items.flatMap((item) => (item.kind === "thought" ? [{ ...item.thought, isLive: false }] : []));
    return isNew;
  }
}

/** Runs of more than this many calls fold to their first two and a count. */
const FOLD_LIMIT = 3;

/** A running call is never folded away: it stays as the run's last line. */
export function foldedRun(entries: readonly ToolEntry[], isExpanded: boolean): { leading: ToolEntry[]; hiddenCount: number; running?: ToolEntry } {
  const last = entries.at(-1);
  const running = last?.status === "running" ? { running: last } : {};
  const body = "running" in running ? entries.slice(0, -1) : [...entries];
  return isExpanded || body.length <= FOLD_LIMIT ? { leading: body, hiddenCount: 0, ...running } : { leading: body.slice(0, 2), hiddenCount: body.length - 2, ...running };
}

export function thoughtLabel(thought: Thought): string {
  if (thought.isLive) return t("hud.workProcess.thinkingLive");
  return t("hud.workProcess.thinkingAt", new Intl.DateTimeFormat(currentLocale(), { timeStyle: "medium" }).format(new Date(thought.at)));
}

export function workSummary(items: readonly WorkItem[]): string {
  const calls = items.reduce((sum, item) => sum + (item.kind === "tools" ? item.entries.length : 0), 0);
  return [t("hud.workProcess.thisRequest"), counted.thoughts(items.filter((item) => item.kind === "thought").length), counted.toolCalls(calls)].join(" \u00b7 ");
}

export const workCopyText = (items: readonly WorkItem[]): string =>
  items.map((item) => (item.kind === "thought" ? `${thoughtLabel(item.thought)}\n${item.thought.text}` : item.entries.map((entry) => `- ${entry.displayName} ${entry.title}`).join("\n"))).join("\n\n");

/* An activity chip's turn (PickyToolHistoryScopePolicy.activityTurns) ---------------------------------------------------------- */

/** The turn an activity chip sums: its range (from the room's policy), its blocks added up, and how long it took. */
export function activityTurn(messageId: string, messages: readonly PickySessionMessage[]): { range: ToolHistoryRange; summary: PickyActivitySummary; elapsedSeconds?: number } | undefined {
  const ranges = activityTurnRanges(messages);
  const range = ranges.get(messageId);
  if (!range) return undefined;
  const summary: PickyActivitySummary = { edit: 0, bash: 0, thinking: 0, other: 0, read: 0, write: 0, todo: 0, subagent: 0 };
  for (const message of messages) {
    if (ranges.get(message.id) !== range || !message.activitySnapshot) continue;
    for (const key of Object.keys(summary) as (keyof PickyActivitySummary)[]) summary[key] = (summary[key] ?? 0) + (message.activitySnapshot[key] ?? 0);
  }
  const elapsed = range.start === undefined || range.end === undefined ? undefined : Math.max(0, Math.floor((Date.parse(range.end) - Date.parse(range.start)) / 1000));
  return { range, summary, ...(elapsed === undefined ? {} : { elapsedSeconds: elapsed }) };
}
