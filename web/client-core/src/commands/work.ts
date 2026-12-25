/** Stopping work, background tasks, one tool call in full, and emptying the archive. */
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { z } from "zod";
import { AsyncTaskOwnerSchema, type AsyncTaskCommandResult, type AsyncTaskOwner } from "@src/domain/async-task-contract";
import { sessionList } from "../fold/session-view";
import { metaOf } from "../fold/sessions";
import { HostCommandError } from "../host/errors";
import type { HostCommand, HostFrame } from "../host/host-client";
import type { CommandArgs, CommandFailure, CommandValue, ToolDetail } from "../page/protocol";
import { ask, askSession, CommandRefusal, Id, isArchived, Nothing, OnSession, sendMessage, sendToHost, sendToSession, sessionOrRefuse, type CommandContext, type Rows } from "./context";

type WorkCommand = "session.abort" | "session.toolDetail" | "session.task.cancel" | "session.task.detail" | "session.delete" | "session.retry" | "session.resumeCommand" | "session.readThrough" | "archive.deleteAll" | "dock.archiveGroup";

const OnTask = OnSession.extend({ owner: AsyncTaskOwnerSchema, taskId: Id });
/** The provider answers with the whole family or not at all. */
const TASK_FAMILY_LIMIT = 100;
/** `hud.error.retry.continuePrompt` of the app's catalog. */
export const CONTINUE_TEXTS = { en: "Continue.", ko: "계속해줘." } as const;

/** `failure` is `failureOf` of the command table: a list of results words each one as a result of its own. */
export function workRows(failure: (error: unknown) => CommandFailure): Rows<WorkCommand> {
  return {
    "session.abort": {
      args: OnSession.extend({ scope: z.enum(["response", "all"]).optional() }),
      run: abort,
    },
    "session.toolDetail": {
      args: OnSession.extend({ toolCallId: Id, part: z.enum(["arguments", "result"]), cursor: z.string().min(1).max(128).optional() }),
      run: toolDetail,
    },
    "session.task.cancel": {
      args: OnTask,
      run: async (args, context, signal) => {
        await runTaskCommand(context, { ...args, type: "cancelAsyncTask" }, signal);
        return null;
      },
    },
    "session.task.detail": {
      args: OnTask,
      run: async (args, context, signal) => {
        const { detail } = await runTaskCommand(context, { ...args, type: "asyncTaskDetail", limit: TASK_FAMILY_LIMIT }, signal);
        if (!detail) throw new CommandRefusal("unsupported", "This task has no details.");
        return { tasks: detail.tasks };
      },
    },
    "session.retry": {
      args: OnSession.extend({ how: z.enum(["continue", "resend"]) }),
      run: async ({ sessionId, how }, context) => {
        const lastRequest = metaOf(sessionOrRefuse(context, sessionId))?.lastRequest?.text.trim();
        if (how === "resend" && !lastRequest) throw new CommandRefusal("notFound", "There is no request to send again.");
        return await sendMessage(context, { type: "steer", sessionId, text: how === "resend" ? lastRequest! : CONTINUE_TEXTS[context.settings.language] });
      },
    },
    "session.resumeCommand": {
      args: OnSession,
      run: async ({ sessionId }, context) => {
        const meta = metaOf(sessionOrRefuse(context, sessionId));
        if (!meta?.piSessionFilePath) throw new CommandRefusal("notFound", "This Pickle has no Pi session yet.");
        return { command: resumeCommand(meta.cwd || homedir(), meta.piSessionFilePath) };
      },
    },
    "session.readThrough": {
      args: OnSession.extend({ messageId: Id }),
      run: async ({ sessionId, messageId }, context) => {
        sessionOrRefuse(context, sessionId);
        context.positions.set(sessionId, messageId);
        context.touch(`session/${sessionId}`);
        return null;
      },
    },
    "dock.archiveGroup": {
      args: z.object({ groupId: Id, mode: z.enum(["continue", "stopThenArchive"]).optional() }),
      run: ({ groupId, mode }, context) => {
        const members = context.dock.memberCount(groupId);
        return sendToHost(context, { type: "manageDockGroups", groupAction: "archiveGroup", groupId, ...(mode ? { archiveMode: mode } : {}) }, context.sessionCommandMs * Math.max(members, 1));
      },
    },
    "session.delete": {
      args: OnSession,
      run: ({ sessionId }, context) => deleteArchived(context, sessionId),
    },
    "archive.deleteAll": {
      args: Nothing,
      run: async (_args, context) => {
        const outcome: CommandValue<"archive.deleteAll"> = { deleted: 0, failed: [] };
        for (const sessionId of context.dock.archivedIds()) {
          try {
            await deleteArchived(context, sessionId);
            outcome.deleted += 1;
          } catch (error) {
            // One that was restored or deleted meanwhile is no failure of this command (P22-090).
            if (error instanceof CommandRefusal) continue;
            outcome.failed.push({ sessionId, error: failure(error) });
          }
        }
        return outcome;
      },
    },
  };
}

/** For the shell a terminal of this system opens with: PowerShell on Windows, whose older version has no `&&`. */
export function resumeCommand(cwd: string, sessionFile: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") {
    const quoted = (path: string): string => `'${path.replaceAll("'", "''")}'`;
    return `Set-Location -LiteralPath ${quoted(cwd)}; if ($?) { pi --session ${quoted(sessionFile)} }`;
  }
  const quoted = (path: string): string => `'${path.replaceAll("'", `'\\''`)}'`;
  return `cd ${quoted(cwd)} && pi --session ${quoted(sessionFile)}`;
}

async function deleteArchived(context: CommandContext, sessionId: string): Promise<null> {
  if (metaOf(sessionOrRefuse(context, sessionId))?.archived !== true) throw new CommandRefusal("notArchived", "Only an archived Pickle can be deleted.");
  // The Host tells every client but the one that asked, so the acknowledgement counts whenever it comes.
  // One that was restored meanwhile stays: the Host tells when it is gone after all.
  const remove = (): void => {
    const session = context.sessions.get(sessionId);
    if (session && isArchived(session)) context.sessions.remove([sessionId]);
  };
  context.deleting.add(sessionId);
  try {
    await sendToSession(context, { type: "deleteSession", sessionId }, remove);
  } finally {
    context.deleting.delete(sessionId);
  }
  remove();
  return null;
}

/** The owner of a Pickle with background work says how the stop ended before it acknowledges the command. */
async function abort({ sessionId, scope }: CommandArgs<"session.abort">, context: CommandContext): Promise<null> {
  sessionOrRefuse(context, sessionId);
  const id = randomUUID();
  let answer: HostFrame | undefined;
  try {
    answer = await context.host.sendForOutcome({ type: "abort", sessionId, ...(scope ? { scope } : {}) }, { id, timeoutMs: context.sessionCommandMs, matches: (frame) => taskResult(frame)?.requestId === id });
  } catch (error) {
    if (error instanceof HostCommandError && error.code === "nothing_to_stop") return null;
    throw error;
  }
  if (answer) requireSettled(taskResult(answer)!);
  return null;
}

/**
 * client-core names the call and the file it was in; a page can only ask about a call it was shown. The daemon compares the file, and
 * so does this: the Pickle may have moved to another Pi session while the answer was on its way (P22-142).
 */
async function toolDetail({ sessionId, toolCallId, part, cursor }: CommandArgs<"session.toolDetail">, context: CommandContext, signal: AbortSignal): Promise<ToolDetail> {
  const file = (): string | undefined => metaOf(sessionOrRefuse(context, sessionId))?.piSessionFilePath;
  const expectedSessionFile = file();
  if (!sessionList(sessionOrRefuse(context, sessionId), "tools")?.some((tool) => tool.toolCallId === toolCallId)) throw new CommandRefusal("notFound", "This call is not in the Pickle's history.");
  if (!expectedSessionFile) return { status: "unavailable", reason: "noSessionFile" };
  const answer = await ask(context, { type: "getToolHistoryDetail", sessionId, toolCallId, expectedSessionFile, part, ...(cursor ? { cursor } : {}) }, { reply: "toolHistoryDetailResult", signal }) as HostFrame & ToolDetail;
  if (file() !== expectedSessionFile) return { status: "sourceChanged" };
  const { status, text, structuredResult, details, nextCursor, reason, attachmentsOmitted } = answer;
  return { status, text, structuredResult, details, nextCursor, reason, attachmentsOmitted };
}

/** Only for the very task the user saw: another runtime may use the same id for something else (P22-094). */
async function runTaskCommand(context: CommandContext, command: { type: string; sessionId: string; owner: AsyncTaskOwner; taskId: string; limit?: number }, signal: AbortSignal): Promise<AsyncTaskCommandResult> {
  const { sessionId, owner, taskId } = command;
  const isShown = sessionList(sessionOrRefuse(context, sessionId), "backgroundTasks")?.some((task) =>
    task.taskId === taskId && task.rootTaskId === taskId && task.parentTaskId === undefined && (Object.keys(owner) as Array<keyof AsyncTaskOwner>).every((key) => task[key] === owner[key]));
  const changed = new CommandRefusal("taskChanged", "This task is not running any more as it was shown.");
  if (!isShown || owner.sessionId !== sessionId) throw changed;
  const control = await askSession(context, { type: "getAsyncControlContext", sessionId }, { reply: "asyncControlContext", signal }) as HostFrame & {
    daemonInstanceId: string; runtimeInstanceId?: string; workRevision: number; controlGeneration: number; tracking: string; expectedProviders: string[]; readyProviders: string[];
  };
  const covered = control.tracking === "ready" && control.expectedProviders.every((provider) => control.readyProviders.includes(provider));
  if (!covered || control.runtimeInstanceId !== owner.runtimeInstanceId) throw changed;
  const id = randomUUID();
  const { daemonInstanceId, runtimeInstanceId, workRevision, controlGeneration } = control;
  const envelope: HostCommand = { type: "asyncTaskCommand", sessionId, command: { ...command, requestId: id, daemonInstanceId, runtimeInstanceId, workRevision, controlGeneration } };
  const answer = await context.host.sendForOutcome(envelope, { id, timeoutMs: context.sessionCommandMs, matches: (frame) => taskResult(frame)?.requestId === id });
  const result = answer && taskResult(answer);
  if (!result) throw new HostCommandError("The Host acknowledged the task command without a result.", "noReply");
  requireSettled(result);
  return result;
}

function taskResult(frame: HostFrame): AsyncTaskCommandResult | undefined {
  return frame.type === "asyncTaskCommandResult" ? (frame.result as AsyncTaskCommandResult) : undefined;
}

/** `accepted` is on its way: the projection shows how it ends. */
function requireSettled({ outcome, reason }: AsyncTaskCommandResult): void {
  if (outcome !== "settled" && outcome !== "accepted") throw new CommandRefusal(outcome, reason ?? "The background work was not stopped.");
}
