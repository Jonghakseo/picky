/**
 * The running-work line under the last message.
 *
 * The Mac builds `PickyConversationPresencePresentation` from live daemon
 * signals (`isWritingReply`, `isPreparingToolCall`) that the projection does
 * not carry. A desktop page has them (`RoomViewModel.streaming`). The other phases
 * come from what a remote client can see too: the session status and the tool call
 * that is still running. The one live
 * signal the gateway does relay is the retry state (`session.autoRetry`), which
 * outranks every other phase exactly as in `PickyConversationPresencePresentation.make`.
 */
import type { PickyAgentSession, PickyToolActivity } from "@src/protocol";
import type { RemoteAutoRetry } from "@src/remote/protocol";
import type { RoomAutoRetry, RoomViewModel } from "../contract";
import { t } from "../i18n";

export type PresencePhase =
  | "thinking"
  /** The model streams its reply. */
  | "writing"
  /** The model streams a tool call's arguments, before the tool starts. */
  | "preparing"
  | "readingFile"
  | "editingFile"
  | "writingFile"
  | "working"
  | "workCompleted"
  | "workFailed"
  /** Pi is waiting to re-send a failed model request. `titleArgs` are the attempt and its limit. */
  | "retrying"
  /** The request waits for the Mac to get back online; nothing is retried until then. */
  | "waitingForNetwork"
  | "waitingForInput";

export interface Presence {
  phase: PresencePhase;
  /** Values for the title's format placeholders (the retry's attempt and limit). */
  titleArgs?: number[];
  /**
   * A retry that waits for its moment: whole seconds left, rounded up so it never reads 0 while it waits. Missing once
   * the request went out, which brings the title back to "retrying". `PickyConversationPresencePresentation.secondsUntilRetry`.
   */
  retryInSeconds?: number;
  /** Human-written description of the step. Never a raw command or JSON argument. */
  detail?: string;
  /** The row's own label and tooltip, where they are not the phone's. */
  row?: { "aria-label": string; title: string };
  /** Full text behind a shortened detail, such as the path behind a file name. */
  detailHelp?: string;
  startedAt?: string;
  /** When the turn began, which picks the wording of "writing": one turn keeps one, and the next reads differently. */
  turnStartedAt?: string;
}

const WRITING_TITLE_KEYS = [
  "hud.presence.writing.choosingWords",
  "hud.presence.writing.writingBack",
  "hud.presence.writing.polishing",
  "hud.presence.writing.puttingIntoWords",
] as const;

/** `PickyConversationPresencePresentation.writingTitleKey(forTurnStartedAt:)`. */
export function writingTitleKey(turnStartedAt: string | undefined): string {
  const second = Math.floor(Date.parse(turnStartedAt ?? "") / 1000);
  const { length } = WRITING_TITLE_KEYS;
  return WRITING_TITLE_KEYS[Number.isNaN(second) ? 0 : ((second % length) + length) % length]!;
}

const PHASE_TITLE_KEYS: Record<PresencePhase, string> = {
  thinking: "hud.presence.thinking",
  writing: WRITING_TITLE_KEYS[0],
  preparing: "hud.presence.preparing",
  readingFile: "hud.presence.readingFile",
  editingFile: "hud.presence.editingFile",
  writingFile: "hud.presence.writingFile",
  working: "hud.liveStep.working",
  workCompleted: "hud.presence.workCompleted",
  workFailed: "hud.presence.workFailed",
  retrying: "hud.presence.retrying",
  waitingForNetwork: "hud.presence.waitingForNetwork",
  waitingForInput: "hud.conversation.status.waiting",
};

export function presenceTitleKey(phase: PresencePhase): string {
  return PHASE_TITLE_KEYS[phase];
}

/** The line's title as shown: the phase's catalog string with its arguments filled in. */
export function presenceTitle(presence: Pick<Presence, "phase" | "titleArgs" | "retryInSeconds" | "turnStartedAt">): string {
  if (presence.phase === "writing") return t(writingTitleKey(presence.turnStartedAt));
  if (presence.phase === "retrying" && presence.retryInSeconds !== undefined) {
    return t("hud.presence.retryingIn", ...(presence.titleArgs ?? []), presence.retryInSeconds);
  }
  return t(presenceTitleKey(presence.phase), ...(presence.titleArgs ?? []));
}

/** Whole seconds until `retryAt` (this phone's clock), rounded up; undefined once it has passed. */
function secondsUntilRetry(retryAt: number | undefined, now: number): number | undefined {
  if (retryAt === undefined) return undefined;
  const remaining = retryAt - now;
  return remaining > 0 && Number.isFinite(remaining) ? Math.ceil(remaining / 1000) : undefined;
}

/**
 * One string value out of a tool's argument preview, which is JSON that may be
 * cut off mid-way. Port of `PickyToolHistoryRenderer.recoverStringValue`.
 */
export function recoverStringValue(json: string | undefined, key: string): string | undefined {
  if (!json) return undefined;
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`"${escaped}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)`).exec(json);
  if (!match || match[1] === undefined) return undefined;
  let output = "";
  let escaping = false;
  for (const character of match[1]) {
    if (escaping) {
      output += character === "n" ? "\n" : character === "r" ? "\r" : character === "t" ? "\t" : character;
      escaping = false;
    } else if (character === "\\") {
      escaping = true;
    } else {
      output += character;
    }
  }
  if (escaping) output += "\\";
  return output.length > 0 ? output : undefined;
}

function firstLine(text: string | undefined): string | undefined {
  const line = text?.split(/\r?\n/)[0]?.trim();
  return line ? line : undefined;
}

/**
 * The names in a path a tool was given. A path with a drive or a share, or with nothing but backslashes, is a Windows one; elsewhere a
 * backslash is a character of the name.
 */
export function pathNames(path: string): string[] {
  const isWindows = /^(?:[A-Za-z]:|\\\\)/.test(path) || !path.includes("/");
  return path.split(isWindows ? /[\\/]/ : "/").filter((part) => part.length > 0);
}

/** `read` of `.../skills/<name>/SKILL.md` is a skill step. `PickyToolActivityPresentation.skillName`. */
export function skillName(tool: PickyToolActivity): string | undefined {
  if (tool.name.toLowerCase() !== "read") return undefined;
  const path = recoverStringValue(tool.argsPreview, "path");
  if (!path) return undefined;
  const parts = pathNames(path.trim());
  if (parts.length < 3) return undefined;
  if (parts[parts.length - 1]?.toLowerCase() !== "skill.md" || parts[parts.length - 3]?.toLowerCase() !== "skills") return undefined;
  const name = parts[parts.length - 2] ?? "";
  return /^[A-Za-z0-9._-]+$/.test(name) ? name : undefined;
}

/** File phase for `read`, `edit`/`multiedit` and `write`; a skill read is not one. */
function fileStep(tool: PickyToolActivity): { phase: PresencePhase; name?: string; path?: string } | null {
  let phase: PresencePhase;
  switch (tool.name.toLowerCase()) {
    case "read":
      if (skillName(tool)) return null;
      phase = "readingFile";
      break;
    case "edit":
    case "multiedit":
      phase = "editingFile";
      break;
    case "write":
      phase = "writingFile";
      break;
    default:
      return null;
  }
  const path = ["path", "file_path", "filePath", "file"]
    .map((key) => firstLine(recoverStringValue(tool.argsPreview, key)))
    .find((value) => value !== undefined);
  if (!path || path.endsWith("/")) return { phase };
  const name = pathNames(path).pop();
  return name ? { phase, name, path } : { phase };
}

/**
 * Detail for other tools, as `PickyConversationPresencePresentation.detail(for:)`:
 * a skill name, a `bash`/`bash_async` title, or the delegated subagents.
 * Anything else shows only "working": a tool's argument or output preview is
 * raw JSON or command text, never a description.
 */
export function workingDetail(tool: PickyToolActivity): string | undefined {
  const skill = skillName(tool);
  if (skill) return t("hud.presence.skill", skill);
  switch (tool.name.toLowerCase()) {
    case "bash":
    case "bash_async":
      return firstLine(recoverStringValue(tool.argsPreview, "title"));
    case "subagent": {
      const agents = (tool.subagentSummary?.agents ?? []).map((agent) => firstLine(agent)).filter((agent): agent is string => !!agent);
      return agents.length > 0 ? t("hud.presence.subagent", agents.join(", ")) : undefined;
    }
    default:
      return undefined;
  }
}

export function runningTool(tools: PickyToolActivity[] | undefined): PickyToolActivity | undefined {
  if (!tools) return undefined;
  for (let index = tools.length - 1; index >= 0; index -= 1) {
    const tool = tools[index];
    if (tool && tool.status === "running") return tool;
  }
  return undefined;
}

/**
 * How long a finished "working" step reads "done" or "failed" before the line
 * returns to "thinking". `PickyConversationPresenceStabilizer.finishedWorkHold`.
 */
export const FINISHED_WORK_HOLD_MS = 5_000;

/**
 * A `bash` (enhanced-bash) result launched background work when its `details` carry a `jobId` and
 * a `status` that is absent or still `queued`/`running`: `runInBackground`, or a command that
 * outlived its timeout. A terminal status means the job ended inside the call, which reads as done.
 * An absent status still counts: the "finished while bash was waiting" result owes a completion.
 *
 * Read from the structured result, not its English text. The preview is cut at 500 characters
 * and `details` follows `content`, so a long adopted result (recent output) can lose `details`
 * and then reads as done; a status cut mid-word is matched as a prefix. Keep in step with
 * `PickyConversationPresencePresentation.launchedBackgroundJob(_:)`.
 */
export function launchedBackgroundJob(tool: PickyToolActivity): boolean {
  if (tool.name.toLowerCase() !== "bash") return false;
  const result = tool.resultJSONPreview ?? tool.resultPreview;
  const detailsAt = result?.indexOf('"details"') ?? -1;
  if (!result || detailsAt < 0) return false;
  const details = result.slice(detailsAt);
  if (!recoverStringValue(details, "jobId")) return false;
  const status = recoverStringValue(details, "status");
  return status === undefined || ["queued", "running"].some((live) => live.startsWith(status));
}

/**
 * The last tool when it is a "working" step that ended less than
 * `FINISHED_WORK_HOLD_MS` ago. File tools keep their own titles; `bash_async`,
 * `subagent`, and a `bash` moved to a background job return once their background work launches, and a question
 * tool ends with the user's answer, so none of those reads as done.
 * `PickyConversationPresencePresentation.finishedWork(for:)`.
 */
function finishedWork(tools: PickyToolActivity[] | undefined, now: number): Presence | null {
  const tool = tools?.[tools.length - 1];
  if (!tool || fileStep(tool)) return null;
  if (["bash_async", "subagent", "ask_user_question"].includes(tool.name.toLowerCase())) return null;
  if (launchedBackgroundJob(tool)) return null;
  const failed = tool.status === "failed";
  if (!failed && tool.status !== "succeeded") return null;
  const ended = tool.endedAt ? Date.parse(tool.endedAt) : Number.NaN;
  if (Number.isNaN(ended) || now - ended >= FINISHED_WORK_HOLD_MS) return null;
  return { phase: failed ? "workFailed" : "workCompleted", detail: workingDetail(tool), startedAt: tool.startedAt };
}

/**
 * "429 · Usage credits are required for fast mode." The provider's own text, first line only, because it names
 * the actual cause. `PickyConversationPresencePresentation.retryDetail`.
 */
export function retryDetail(retry: Pick<RemoteAutoRetry, "errorCode" | "errorMessage">): string | undefined {
  const detail = [firstLine(retry.errorCode), firstLine(retry.errorMessage)].filter((part): part is string => part !== undefined).join(" · ");
  return detail.length > 0 ? detail : undefined;
}

/**
 * `null` while nothing is in flight: the room shows no line at all. `autoRetry` is the live retry state the
 * gateway relays; while it is set it outranks every other phase of a running Pickle.
 */
export function derivePresence(session: PickyAgentSession, now: number = Date.now(), autoRetry?: RoomAutoRetry, streaming?: RoomViewModel["streaming"]): Presence | null {
  if (session.status === "waiting_for_input") {
    return session.pendingExtensionUiRequest ? null : { phase: "waitingForInput" };
  }
  if (session.status !== "running" && session.status !== "queued") return null;
  if (autoRetry) {
    if (autoRetry.waitingForNetwork === true) return { phase: "waitingForNetwork", startedAt: session.updatedAt };
    const detail = retryDetail(autoRetry);
    const retryInSeconds = secondsUntilRetry(autoRetry.retryAt, now);
    return {
      phase: "retrying",
      titleArgs: [autoRetry.attempt, autoRetry.maxAttempts],
      ...(retryInSeconds !== undefined ? { retryInSeconds } : {}),
      ...(detail ? { detail } : {}),
      startedAt: session.updatedAt,
    };
  }
  // Background work (bash_async, subagents) keeps the session running after the
  // agent has answered. The HUD drops the line then; the work shows in the
  // background-work footer instead of as a "thinking" that never ends.
  if (!isAgentResponding(session)) return null;

  const tool = runningTool(session.tools);
  if (!tool) {
    const finished = finishedWork(session.tools, now);
    if (finished) return finished;
    if (streaming?.preparingTool) return { phase: "preparing", startedAt: session.updatedAt };
    if (streaming?.writing) return { phase: "writing", startedAt: session.updatedAt, turnStartedAt: turnStart(session) };
    return { phase: "thinking", startedAt: session.updatedAt };
  }
  const file = fileStep(tool);
  if (file) {
    return { phase: file.phase, detail: file.name, detailHelp: file.path, startedAt: tool.startedAt };
  }
  return { phase: "working", detail: workingDetail(tool), startedAt: tool.startedAt };
}

function turnStart(session: PickyAgentSession): string | undefined {
  const messages = session.messages ?? [];
  for (let index = messages.length - 1; index >= 0; index -= 1) if (messages[index]!.kind === "user_text") return messages[index]!.createdAt;
  return messages[0]?.createdAt;
}

/** `isAgentResponding` in `PickyConversationListView.presence(for:)`. */
export function isAgentResponding(session: Pick<PickyAgentSession, "agentCycle">): boolean {
  const phase = session.agentCycle?.phase;
  return phase !== "idle" && phase !== "settled";
}

/** Elapsed since `startedAt`, like the HUD's hover badge: 9:05, and 1:02:05 from an hour on. */
export function elapsedText(startedAt: string | undefined, now: number): string | null {
  if (!startedAt) return null;
  const started = Date.parse(startedAt);
  if (Number.isNaN(started)) return null;
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  const hours = Math.floor(seconds / 3600);
  const two = (value: number): string => String(value).padStart(2, "0");
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${hours > 0 ? `${hours}:${two(minutes)}` : minutes}:${two(seconds % 60)}`;
}
