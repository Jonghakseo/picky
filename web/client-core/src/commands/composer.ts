/** What the composer asks for: models, slash commands, suggestions, compaction, rewinding, and queued messages back in the draft. */
import { z } from "zod";
import { sectionValue } from "@src/domain/session-projection-reducer";
import { PickyAutocompleteItemSchema } from "@src/protocol";
import { sessionList } from "../fold/session-view";
import { metaOf } from "../fold/sessions";
import { HostCommandError, HostNoAnswerError } from "../host/errors";
import type { HostFrame } from "../host/host-client";
import type { CommandArgs, PickyRewindTarget, PickySlashCommand, SessionRuntimeOptions } from "../page/protocol";
import { askSession, CommandRefusal, Folder, Id, OnSession, sendMessage, sendToHost, sendToSession, sessionOrRefuse, unlessCancelled, type CommandContext, type Rows } from "./context";

/** `StaleAutocompleteGenerationError` in agentd. */
const STALE_GENERATION = "stale_autocomplete_generation";
/** The daemon echoes them for clients that match answers by the draft; here the command's id does. */
const UNUSED_DRAFT_NAMES = { draftRevision: 0, draftFingerprint: "page" };

const Cursor = z.number().int().nonnegative();
const OnText = OnSession.extend({ lines: z.array(z.string()).min(1).max(1_000), cursorLine: Cursor, cursorCol: Cursor, force: z.boolean().optional() });
const QueueKind = z.enum(["steering", "followUp", "all"]);

type ComposerCommand =
  | "session.runtimeOptions" | "models.setScope" | "session.cycleModel" | "session.cycleThinking" | "session.slashCommands"
  | "session.autocomplete.capabilities" | "session.autocomplete.query" | "session.autocomplete.apply" | "session.compact"
  | "session.rewindTargets" | "session.rewind" | "session.rewindUndo" | "session.recoverFolder" | "session.queue.toDraft";

export const COMPOSER_ROWS: Rows<ComposerCommand> = {
  "session.runtimeOptions": {
    args: OnSession,
    run: async ({ sessionId }, context, signal) => {
      const { models, allModels, globalScope, projectScope, effectiveScope, thinkingLevels, currentModel } =
        await askSession(context, { type: "listSessionRuntimeOptions", sessionId }, { reply: "sessionRuntimeOptionsSnapshot", signal }) as HostFrame & SessionRuntimeOptions;
      return { models, allModels, globalScope, projectScope, effectiveScope, thinkingLevels, currentModel };
    },
  },
  "models.setScope": {
    args: z.object({ mode: z.enum(["all", "exact"]), patterns: z.array(z.string().min(1)).max(1_000).optional(), expectedRevision: z.string().min(1) }),
    run: (args, context) => sendToHost(context, { type: "setGlobalModelScope", ...args }),
  },
  "session.cycleModel": {
    args: OnSession.extend({ direction: z.enum(["forward", "backward"]) }),
    run: (args, context) => sendToSession(context, { type: "cycleSessionModel", ...args }),
  },
  "session.cycleThinking": {
    args: OnSession,
    run: (args, context) => sendToSession(context, { type: "cycleSessionThinkingLevel", ...args }),
  },
  "session.slashCommands": {
    args: OnSession,
    run: async ({ sessionId }, context, signal) => {
      // Several pages may wait for one answer, so no page ends the question for the others.
      const loading = context.slashCommands.load(sessionId, async () => {
        const answer = await askSession(context, { type: "listSlashCommands", sessionId }, { reply: "slashCommandsSnapshot", signal: new AbortController().signal });
        return answer.commands as PickySlashCommand[];
      });
      return { commands: await unlessCancelled(loading, signal) };
    },
  },
  "session.autocomplete.capabilities": {
    args: OnSession,
    run: async ({ sessionId }, context, signal) => ({ triggerCharacters: (await capabilities(context, sessionId, signal)).triggerCharacters }),
  },
  "session.autocomplete.query": {
    args: OnText,
    run: async (args, context, signal) => {
      const query = async (): Promise<HostFrame> => {
        const generation = context.generations.get(args.sessionId) ?? (await capabilities(context, args.sessionId, signal)).generation;
        return await askSession(context, { type: "autocompleteQuery", ...args, ...UNUSED_DRAFT_NAMES, generation }, { reply: "autocompleteSuggestionsSnapshot", signal });
      };
      // The Pi session behind the Pickle changed between the two questions (P21-145).
      const answer = await query().catch((error: unknown) => {
        if (!(error instanceof HostCommandError) || error.code !== STALE_GENERATION) throw error;
        context.generations.delete(args.sessionId);
        return query();
      });
      const { generation, prefix, items } = answer as HostFrame & { generation: number; prefix?: string; items: [] };
      return { generation, items, ...(prefix === undefined ? {} : { prefix }) };
    },
  },
  "session.autocomplete.apply": {
    args: OnText.extend({ generation: z.number().int().nonnegative(), item: PickyAutocompleteItemSchema, prefix: z.string() }),
    run: async (args, context, signal) => {
      const { lines, cursorLine, cursorCol } = await askSession(context, { type: "autocompleteApply", ...args, ...UNUSED_DRAFT_NAMES }, { reply: "autocompleteCompletionApplied", signal }) as HostFrame & { lines: string[]; cursorLine: number; cursorCol: number };
      return { lines, cursorLine, cursorCol };
    },
  },
  "session.compact": {
    args: OnSession,
    run: ({ sessionId }, context) => {
      const status = metaOf(sessionOrRefuse(context, sessionId))?.status;
      // As the dock of the Mac app does it (`requestCompaction`, P21-149).
      if (status === "failed" || status === "cancelled") return sendMessage(context, { type: "steer", sessionId, text: "/compact" });
      if (status === "completed" || status === "blocked") return sendMessage(context, { type: "followUp", sessionId, text: "/compact" });
      throw new CommandRefusal("busy", "This Pickle is working. Compact it when it has finished.");
    },
  },
  "session.rewindTargets": {
    args: OnSession,
    run: async ({ sessionId }, context, signal) => {
      const answer = await askSession(context, { type: "listRewindTargets", sessionId }, { reply: "rewindTargetsSnapshot", signal });
      return { targets: answer.targets as PickyRewindTarget[] };
    },
  },
  "session.rewind": {
    args: OnSession.extend({ entryId: Id }),
    run: (args, context) => sendToSession(context, { type: "rewindSession", ...args }),
  },
  "session.rewindUndo": {
    args: OnSession,
    run: async ({ sessionId }, context) => {
      try {
        return await sendToSession(context, { type: "undoRewind", sessionId });
      } catch (error) {
        // The daemon refuses once something followed the rewind: there is nothing left to offer (P21-172).
        if (error instanceof HostCommandError) {
          context.rewindUndo.end(sessionId);
          context.touch(`session/${sessionId}`);
        }
        throw error;
      }
    },
  },
  "session.recoverFolder": {
    args: OnSession.extend({ cwd: Folder.optional() }),
    run: (args, context) => sendToSession(context, { type: "recoverWorkingDirectory", ...args }),
  },
  "session.queue.toDraft": { args: OnSession.extend({ kind: QueueKind }), run: queueToDraft },
};

async function capabilities(context: CommandContext, sessionId: string, signal: AbortSignal): Promise<{ generation: number; triggerCharacters: string[] }> {
  const answer = await askSession(context, { type: "getAutocompleteCapabilities", sessionId }, { reply: "autocompleteCapabilitiesSnapshot", signal }) as HostFrame & { generation: number; triggerCharacters: string[] };
  context.generations.set(sessionId, answer.generation);
  return answer;
}

/** The draft has the words before the queue loses them (P22-114, P22-115). */
async function queueToDraft({ sessionId, kind }: CommandArgs<"session.queue.toDraft">, context: CommandContext): Promise<null> {
  const session = sessionOrRefuse(context, sessionId);
  const steers = sessionList(session, "steers");
  const followUps = sessionList(session, "followUps");
  if (!steers || !followUps) throw new CommandRefusal("notFound", "The Host left the queue out.");
  if ([...steers, ...followUps].some((item) => (item.attachedImagesCount ?? 0) > 0)) throw new CommandRefusal("queuedImages", "A queued message carries screen images, which cannot go back to the input box.");
  const text = [...(kind === "followUp" ? [] : steers), ...(kind === "steering" ? [] : followUps)]
    .sort((left, right) => Date.parse(left.enqueuedAt) - Date.parse(right.enqueuedAt))
    .map((item) => (item.displayText ?? item.text).trim())
    .filter((line) => line !== "")
    .join("\n\n");
  if (text === "") return null;
  context.drafts.append(sessionId, text);
  try {
    return await sendToSession(context, { type: "clearQueue", sessionId, kind });
  } catch (error) {
    // Still queued for certain: the same words in both places would be sent twice.
    if (!(error instanceof HostNoAnswerError)) context.drafts.removeTrailing(sessionId, text);
    throw error;
  }
}

/** `/new` empties the conversation, a folder change moves it: both change what `/` and `@` offer. */
export function resourcesKey(session: Parameters<typeof metaOf>[0]): string {
  const meta = sectionValue(session.state.sections.meta);
  return JSON.stringify([meta?.cwd, meta?.piSessionFilePath]);
}
