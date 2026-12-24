/**
 * The working line under the last message: what a Pickle does now (`PickyConversationPresencePresentation`), and for how long each
 * wording stays (`PickyConversationPresenceStabilizer`). Most tools end well within a second, so the line would flicker without the holds.
 * The words themselves are the page's. `web/ui/src/room/policy/presence.ts` derives the same phases for the phone, which has no live signals.
 */
import type { PickyToolActivity } from "@src/protocol";
import type { PresenceLine } from "../page/protocol";
import { sessionList } from "./session-view";
import { metaOf, type HeldSession, type Presence } from "./sessions";

/** Every wording stays at least this long; of the changes meanwhile only the latest shows (P01-122). */
export const MINIMUM_LINE_MS = 1_500;
/** A step has to be gone this long before the line says "thinking" again (P01-123). */
export const STEP_GRACE_MS = 5_000;
/** How long a finished step reads "done" or "failed" while the model goes on (P01-117). */
export const FINISHED_STEP_MS = 5_000;

export interface LiveLine {
  readonly line: PresenceLine;
  /** The last call when it ended as a "working" step. Only on thinking, preparing, and writing. */
  readonly finished?: { readonly toolCallId: string; readonly endedAt?: number; readonly line: PresenceLine };
}

/** Return as soon as their work is launched, or end with the user's answer: never "done". */
const NEVER_DONE: ReadonlySet<string> = new Set(["bash_async", "subagent", "ask_user_question"]);
const FILE_PHASES: Readonly<Record<string, PresenceLine["phase"]>> = { read: "readingFile", edit: "editingFile", multiedit: "editingFile", write: "writingFile" };

/** Null: no line at all. */
export function liveLine(session: HeldSession, presence: Presence): LiveLine | null {
  const meta = metaOf(session);
  // The restart notice owns that moment.
  if (!meta || meta.runtimeRecovery?.phase === "restarting") return null;
  if (meta.status === "waiting_for_input") return { line: { phase: "waitingForInput" } };
  if (meta.status !== "running" && meta.status !== "queued") return null;
  const startedAt = turnStart(session);
  const since = startedAt === undefined ? {} : { startedAt };
  if (presence.retry) return { line: { ...retryLine(presence.retry), ...since } };
  // Answered; what still runs is background work, which the card shows elsewhere.
  const cycle = meta.agentCycle?.phase;
  return cycle === "idle" || cycle === "settled" ? null : stepLine(session, presence, since);
}

function retryLine({ attempt, maxAttempts, retryAt, errorCode, errorMessage, waitingForNetwork }: NonNullable<Presence["retry"]>): PresenceLine {
  if (waitingForNetwork) return { phase: "waitingForNetwork" };
  const detail = [firstLine(errorCode), firstLine(errorMessage)].filter((part) => part !== undefined).join(" · ");
  return { phase: "retrying", attempt, maxAttempts, ...(retryAt === undefined ? {} : { retryAt }), ...(detail ? { detail } : {}) };
}

function stepLine(session: HeldSession, { writing, preparingTool }: Presence, since: { startedAt?: string }): LiveLine {
  const tools = sessionList(session, "tools") ?? [];
  const active = tools.filter(({ status }) => status === "running").at(-1);
  if (active) return { line: { ...(fileStep(active) ?? workingStep(active)), ...since } };
  const last = tools.at(-1);
  const finished = last && finishedStep(last, since);
  const phase = preparingTool ? "preparing" : writing ? "writing" : "thinking";
  return { line: { phase, ...since }, ...(finished ? { finished } : {}) };
}

function turnStart(session: HeldSession): string | undefined {
  const messages = sessionList(session, "messages") ?? [];
  return (messages.filter(({ kind }) => kind === "user_text").at(-1) ?? messages[0])?.createdAt;
}

function finishedStep(tool: PickyToolActivity, since: { startedAt?: string }): LiveLine["finished"] {
  if (tool.status === "running" || fileStep(tool) || NEVER_DONE.has(tool.name.toLowerCase()) || launchedBackgroundJob(tool)) return undefined;
  const endedAt = Date.parse(tool.endedAt ?? "");
  return {
    toolCallId: tool.toolCallId,
    ...(Number.isNaN(endedAt) ? {} : { endedAt }),
    line: { ...workingStep(tool), phase: tool.status === "failed" ? "workFailed" : "workCompleted", ...since },
  };
}

function fileStep(tool: PickyToolActivity): PresenceLine | undefined {
  const phase = Object.hasOwn(FILE_PHASES, tool.name.toLowerCase()) ? FILE_PHASES[tool.name.toLowerCase()] : undefined;
  if (!phase || skillName(tool)) return undefined;
  const path = ["path", "file_path", "filePath", "file"].map((key) => firstLine(recoverString(tool.argsPreview, key))).find((value) => value !== undefined);
  const name = path === undefined || /[/\\]$/.test(path) ? undefined : pathNames(path).at(-1);
  return name === undefined ? { phase } : { phase, detail: name, path: path! };
}

/** Never a raw command, a path, or JSON: a title, a skill, or the agents a task went to. */
function workingStep(tool: PickyToolActivity): PresenceLine {
  const skill = skillName(tool);
  if (skill) return { phase: "working", skill };
  const name = tool.name.toLowerCase();
  if (name === "bash" || name === "bash_async") {
    const detail = firstLine(recoverString(tool.argsPreview, "title"));
    return { phase: "working", ...(detail ? { detail } : {}) };
  }
  const agents = name === "subagent" ? (tool.subagentSummary?.agents ?? []).flatMap((agent) => firstLine(agent) ?? []) : [];
  return { phase: "working", ...(agents.length > 0 ? { agents } : {}) };
}

/** `read` of `…/skills/<name>/SKILL.md`. */
function skillName(tool: PickyToolActivity): string | undefined {
  if (tool.name.toLowerCase() !== "read") return undefined;
  const names = pathNames(recoverString(tool.argsPreview, "path")?.trim() ?? "");
  if (names.length < 3 || names.at(-1)!.toLowerCase() !== "skill.md" || names.at(-3)!.toLowerCase() !== "skills") return undefined;
  return /^[\w.-]+$/.test(names.at(-2)!) ? names.at(-2) : undefined;
}

/** A backslash separates names in a Windows path only. */
function pathNames(path: string): string[] {
  const isWindows = /^(?:[A-Za-z]:|\\\\)/.test(path) || !path.includes("/");
  return path.split(isWindows ? /[\\/]/ : "/").filter((part) => part !== "");
}

/** Its result names a job that still runs. The preview may end in the middle of the status. */
function launchedBackgroundJob(tool: PickyToolActivity): boolean {
  if (tool.name.toLowerCase() !== "bash") return false;
  const result = tool.resultJSONPreview ?? tool.resultPreview ?? "";
  const at = result.indexOf('"details"');
  if (at < 0 || recoverString(result.slice(at), "jobId") === undefined) return false;
  const status = recoverString(result.slice(at), "status");
  return status === undefined || ["queued", "running"].some((live) => live.startsWith(status));
}

/** One text value of JSON that may be cut off anywhere. */
function recoverString(json: string | undefined, key: string): string | undefined {
  const raw = new RegExp(`"${key}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)`, "s").exec(json ?? "")?.[1];
  return raw?.replace(/\\(.)/gs, (_, character: string) => ({ n: "\n", r: "\r", t: "\t" })[character] ?? character) || undefined;
}

function firstLine(text: string | undefined): string | undefined {
  return text?.split(/\r\n|[\n\r]/).find((line) => line !== "")?.trim() || undefined;
}

const HOLDS_THROUGH_GAPS: ReadonlySet<PresenceLine["phase"]> = new Set(["working", "preparing", "writing", "retrying", "waitingForNetwork", "readingFile", "editingFile", "writingFile"]);

/** One conversation's line over time. Milliseconds that only go forward. */
export class HeldLine {
  private shown?: { readonly line: PresenceLine; readonly key: string; readonly since: number };
  /** When the step on screen was first gone. */
  private leftStepAt?: number;
  private finished?: { readonly toolCallId: string; readonly endedAt: number };

  /** What shows at `now`, and after how long to ask again although nothing changed. */
  update({ line, finished }: LiveLine, now: number): { readonly line: PresenceLine; readonly again?: number } {
    let target = line;
    let holdLeft: number | undefined;
    if (finished) {
      if (this.finished?.toolCallId !== finished.toolCallId) this.finished = { toolCallId: finished.toolCallId, endedAt: Math.min(finished.endedAt ?? now, now) };
      const left = this.finished.endedAt + FINISHED_STEP_MS - now;
      if (left > 0) [target, holdLeft] = [finished.line, left];
    }
    const wait = this.show(target, now);
    const again = Math.min(wait ?? Infinity, holdLeft ?? Infinity);
    return { line: this.shown!.line, ...(again === Infinity ? {} : { again }) };
  }

  /** Returns how long the line on screen still stays in the way of `target`. */
  private show(target: PresenceLine, now: number): number | undefined {
    const key = JSON.stringify(target);
    const { shown } = this;
    if (shown?.key === key) {
      this.leftStepAt = undefined;
      return undefined;
    }
    // The user has to act on a question, or just did.
    if (shown && target.phase !== "waitingForInput" && shown.line.phase !== "waitingForInput") {
      let until = shown.since + MINIMUM_LINE_MS;
      if (target.phase === "thinking" && HOLDS_THROUGH_GAPS.has(shown.line.phase)) {
        this.leftStepAt ??= now;
        until = Math.max(until, this.leftStepAt + STEP_GRACE_MS);
      } else this.leftStepAt = undefined;
      if (until > now) return until - now;
    }
    this.shown = { line: target, key, since: now };
    this.leftStepAt = undefined;
    return undefined;
  }
}

/** The lines of the conversations somebody looks at. */
export class PresenceLines {
  private readonly held = new Map<string, { readonly line: HeldLine; timer?: NodeJS.Timeout }>();

  constructor(private readonly onDue: (sessionId: string) => void, private readonly now: () => number = Date.now) {}

  read(sessionId: string, live: LiveLine | null): PresenceLine | null {
    if (!live) {
      this.forget(sessionId);
      return null;
    }
    const entry = this.held.get(sessionId) ?? { line: new HeldLine() };
    this.held.set(sessionId, entry);
    clearTimeout(entry.timer);
    const { line, again } = entry.line.update(live, this.now());
    // A timer may run a moment early; asked too soon it would only set the next one.
    entry.timer = again === undefined ? undefined : setTimeout(() => this.onDue(sessionId), again + 1);
    return line;
  }

  /** Nobody looks any more, or the Pickle is gone: the next look starts with what is true then. */
  forget(sessionId: string): void {
    clearTimeout(this.held.get(sessionId)?.timer);
    this.held.delete(sessionId);
  }

  stop(): void {
    for (const sessionId of [...this.held.keys()]) this.forget(sessionId);
  }
}
