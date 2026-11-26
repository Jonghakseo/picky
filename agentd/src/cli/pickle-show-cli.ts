import type { Command } from "commander";
import type { DockGroup, PickyAgentSession, PickyExtensionUiRequest, PickySessionMessage } from "../protocol.js";
import { sliceUtf16Safe } from "../domain/safe-truncate.js";
import { formatAlarmTime } from "./alarm-time.js";
import { readCallerSession } from "./caller-context.js";
import { clip, matchAck, oneLine, printResult, type CliDeps } from "./cli-deps.js";
import { AnswerInputError, answerHint, buildAnswerValue, describeQuestion } from "./pickle-answer.js";
import { pickleQueue, type PickleQueue } from "./pickle-cli.js";
import { fetchDockGroups, findPickle } from "./pickle-lookup.js";

/** `picky pickle-show` (a Pickle's state, result, and pending question) and `picky pickle-answer` (answering that question). */

const DEFAULT_MESSAGES = 20;
const MAX_MESSAGES = 200;
const MAIN_AGENT_MAX_MESSAGES = 20;
const MAIN_AGENT_FINAL_ANSWER_MAX_CHARS = 6_000;
const MAIN_AGENT_MESSAGE_MAX_CHARS = 2_000;
const CHANGED_FILES_SHOWN = 10;
const ANSWER_TIMEOUT_MS = 30_000;

export interface PickleShowMessage {
  kind: PickySessionMessage["kind"];
  createdAt: string;
  text?: string;
  questionTitle?: string;
  questionPrompt?: string;
  errorMessage?: string;
}

export interface PickleShow {
  id: string;
  title: string;
  status: PickyAgentSession["status"];
  cwd?: string;
  createdAt: string;
  updatedAt: string;
  archived: boolean;
  archivedAt?: string;
  unread: boolean;
  notifications: { main: boolean; macos: boolean };
  model?: string;
  thinkingLevel?: string;
  fastMode?: boolean;
  contextUsage?: NonNullable<PickyAgentSession["contextUsage"]>;
  dockGroup?: { id: string; name: string };
  pendingQuestion?: PickyExtensionUiRequest;
  todo?: { done: number; total: number; inProgress?: string; tasks: Array<{ content: string; status: string }> };
  queuedSteers: PickleQueue["queuedSteers"];
  queuedFollowUps: PickleQueue["queuedFollowUps"];
  scheduledMessages: PickleQueue["scheduledMessages"];
  changedFiles: Array<{ path: string; status: string }>;
  artifacts: Array<{ kind: string; title: string; url?: string; path?: string }>;
  lastSummary?: string;
  finalAnswer?: string;
  piSessionFile?: string;
  messages?: PickleShowMessage[];
  /** Only with `--messages`: false when the Pickle keeps no conversation the daemon can read. */
  messageJournalAvailable?: boolean;
}

export function buildPickleShow(session: PickyAgentSession, group: DockGroup | undefined, withMessages: boolean): PickleShow {
  const queue = pickleQueue(session);
  const todo = todoProgress(session);
  const show: PickleShow = {
    id: session.id,
    title: session.title,
    status: session.status,
    ...optionalFields({ cwd: session.cwd, archivedAt: session.archivedAt, lastSummary: session.lastSummary, finalAnswer: session.finalAnswer, piSessionFile: session.piSessionFilePath }),
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    archived: session.archived === true,
    unread: session.unread === true,
    notifications: { main: session.notifyMainOnCompletion === true, macos: session.notifyMacOSOnCompletion === true },
    ...optionalFields({ model: session.currentAssistantRun?.model, thinkingLevel: session.currentAssistantRun?.thinkingLevel }),
    ...(session.fastMode !== undefined ? { fastMode: session.fastMode } : {}),
    ...(session.contextUsage ? { contextUsage: session.contextUsage } : {}),
    ...(group ? { dockGroup: { id: group.id, name: group.name } } : {}),
    ...(session.pendingExtensionUiRequest ? { pendingQuestion: session.pendingExtensionUiRequest } : {}),
    ...(todo ? { todo } : {}),
    queuedSteers: queue.queuedSteers,
    queuedFollowUps: queue.queuedFollowUps,
    scheduledMessages: queue.scheduledMessages,
    changedFiles: (session.changedFiles ?? []).map((file) => ({ path: file.path, status: file.status })),
    artifacts: (session.artifacts ?? []).map((artifact) => ({ kind: artifact.kind, title: artifact.title, ...optionalFields({ url: artifact.url, path: artifact.path }) })),
  };
  if (withMessages) {
    show.messageJournalAvailable = session.messageJournalAvailable !== false;
    show.messages = show.messageJournalAvailable ? (session.messages ?? []).map(showMessage) : [];
  }
  return show;
}

/** The entries whose value is a non-empty string. */
function optionalFields<K extends string>(values: Record<K, string | undefined>): Partial<Record<K, string>> {
  return Object.fromEntries(Object.entries(values).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "")) as Partial<Record<K, string>>;
}

function todoProgress(session: PickyAgentSession): PickleShow["todo"] {
  const tasks = session.todoState?.tasks ?? [];
  if (tasks.length === 0) return undefined;
  const current = tasks.find((task) => task.status === "in_progress");
  return {
    done: tasks.filter((task) => task.status === "completed").length,
    total: tasks.length,
    ...(current ? { inProgress: current.activeForm ?? current.content } : {}),
    tasks: tasks.map((task) => ({ content: task.content, status: task.status })),
  };
}

function showMessage(message: PickySessionMessage): PickleShowMessage {
  return {
    kind: message.kind,
    createdAt: message.createdAt,
    ...(message.text !== undefined ? { text: message.text } : {}),
    ...(message.question?.title ? { questionTitle: message.question.title } : {}),
    ...(message.question?.prompt ? { questionPrompt: message.question.prompt } : {}),
    ...(message.errorMessage ? { errorMessage: message.errorMessage } : {}),
  };
}

interface ShowFormat {
  time: (iso: string) => string;
  text: (value: string, max: number) => string;
  mainAgent: boolean;
}

/** Each line only when it has something to say. `mainAgent` cuts long text so one call stays bounded. */
export function formatPickleShow(show: PickleShow, options: { now: Date; mainAgent: boolean }): string[] {
  const format: ShowFormat = {
    time: (iso) => formatAlarmTime(iso, options.now),
    text: (value, max) => (options.mainAgent ? clip(oneLine(value), max) : value),
    mainAgent: options.mainAgent,
  };
  return [
    ...headerLines(show, format),
    ...questionLines(show, format),
    ...workLines(show, format),
    ...resultLines(show, format),
    ...conversationLines(show, format),
  ];
}

function headerLines(show: PickleShow, { time, mainAgent }: ShowFormat): string[] {
  const lines = [`${show.id}\t${show.status}\t${mainAgent ? clip(oneLine(show.title), 200) : show.title}`];
  if (show.cwd) lines.push(`cwd: ${show.cwd}`);
  if (show.dockGroup) lines.push(`group: ${show.dockGroup.name || "(untitled)"} (${show.dockGroup.id})`);
  lines.push(`created: ${time(show.createdAt)}  updated: ${time(show.updatedAt)}`);
  const run = [
    show.model ? `model: ${show.model}` : undefined,
    show.thinkingLevel ? `thinking: ${show.thinkingLevel}` : undefined,
    show.fastMode ? "fast: on" : undefined,
    typeof show.contextUsage?.percent === "number" ? `context: ${Math.round(show.contextUsage.percent)}%` : undefined,
  ].filter(Boolean);
  if (run.length > 0) lines.push(run.join("  "));
  if (show.unread) lines.push("unread");
  if (show.archived) lines.push(show.archivedAt ? `archived ${time(show.archivedAt)}` : "archived");
  if (show.notifications.main || show.notifications.macos) {
    lines.push(`completion notifications: main=${show.notifications.main ? "on" : "off"} macos=${show.notifications.macos ? "on" : "off"}`);
  }
  return lines;
}

function questionLines(show: PickleShow, { text }: ShowFormat): string[] {
  if (!show.pendingQuestion) return [];
  return ["Waiting for an answer:", ...describeQuestion(show.pendingQuestion).map((line) => `  ${text(line, 2_000)}`), `  ${answerHint(show.id, show.pendingQuestion)}`];
}

function workLines(show: PickleShow, { time, text }: ShowFormat): string[] {
  const lines: string[] = [];
  if (show.todo) lines.push(`todo: ${show.todo.done}/${show.todo.total} done${show.todo.inProgress ? `; now: ${text(show.todo.inProgress, 200)}` : ""}`);
  if (show.queuedSteers.length + show.queuedFollowUps.length > 0 || show.scheduledMessages.length > 0) {
    const next = show.scheduledMessages.map((message) => message.dueAt).sort()[0];
    lines.push(`queued: ${show.queuedSteers.length} steer, ${show.queuedFollowUps.length} follow-up; scheduled: ${show.scheduledMessages.length}${next ? `, next ${time(next)}` : ""} (picky pickle-queue ${show.id})`);
  }
  if (show.changedFiles.length > 0) {
    lines.push(`changed files: ${show.changedFiles.length}`, ...show.changedFiles.slice(0, CHANGED_FILES_SHOWN).map((file) => `  ${file.status}\t${file.path}`));
    if (show.changedFiles.length > CHANGED_FILES_SHOWN) lines.push(`  and ${show.changedFiles.length - CHANGED_FILES_SHOWN} more`);
  }
  if (show.artifacts.length > 0) {
    lines.push("artifacts:", ...show.artifacts.map((artifact) => {
      const where = artifact.url ?? artifact.path;
      return `  ${artifact.kind}\t${artifact.title}${where ? `\t${where}` : ""}`;
    }));
  }
  return lines;
}

function resultLines(show: PickleShow, { text, mainAgent }: ShowFormat): string[] {
  const lines: string[] = [];
  if (show.lastSummary) lines.push(`summary: ${text(show.lastSummary, 2_000)}`);
  if (show.finalAnswer) lines.push("Final answer:", ...boundedBlock(show.finalAnswer, mainAgent ? MAIN_AGENT_FINAL_ANSWER_MAX_CHARS : undefined));
  return lines;
}

function conversationLines(show: PickleShow, { time, mainAgent }: ShowFormat): string[] {
  if (!show.messages) return [];
  if (show.messageJournalAvailable === false) return ["Conversation:", "  (the conversation is not available for this Pickle)"];
  if (show.messages.length === 0) return ["Conversation:", "  (no messages)"];
  return ["Conversation:", ...show.messages.flatMap((message) => boundedBlock(conversationLine(message, time), mainAgent ? MAIN_AGENT_MESSAGE_MAX_CHARS : undefined))];
}

function conversationLine(message: PickleShowMessage, time: (iso: string) => string): string {
  const at = `[${time(message.createdAt)}]`;
  if (message.kind === "user_text") return `${at} you: ${message.text ?? ""}`;
  if (message.kind === "agent_question") {
    const words = [message.questionTitle, message.questionPrompt].filter(Boolean).join(": ");
    return `${at} pickle asked: ${words || message.text || "(a question)"}`;
  }
  if (message.kind === "agent_error") return `${at} pickle error: ${message.errorMessage ?? message.text ?? ""}`;
  return `${at} pickle: ${message.text ?? ""}`;
}

/** The text, or its first `max` characters and a line saying how much was left out. */
function boundedBlock(value: string, max: number | undefined): string[] {
  if (max === undefined || value.length <= max) return [value];
  const shown = sliceUtf16Safe(value, max);
  return [shown, `(${value.length - shown.length} more characters left out)`];
}

/** `--messages [count]`: absent, a bare flag (20), or 1 to 200. */
export function parseMessagesOption(raw: string | boolean | undefined, mainAgent: boolean): number | undefined {
  if (raw === undefined || raw === false) return undefined;
  const count = raw === true ? DEFAULT_MESSAGES : /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  if (!Number.isInteger(count) || count < 1 || count > MAX_MESSAGES) return NaN;
  return mainAgent ? Math.min(count, MAIN_AGENT_MAX_MESSAGES) : count;
}

export function registerPickleShowCommands(program: Command, deps: CliDeps): void {
  program
    .command("pickle-show <pickle>")
    .description("Show a Pickle's state, its pending question, and its result. <pickle> is a session id, latest, or a title.")
    .option("--messages [count]", "Also print the end of its conversation: the last [count] lines (default 20, at most 200)")
    .option("--json", "Emit { schemaVersion: 1, pickle } to stdout")
    .addHelpText("after", `
Text output, each line only when it has something to say: id, status, and
title; cwd; dock group; created and updated times; model, thinking level,
fast mode, and context use; unread; archived; completion notifications;
the question it waits on and how to answer it; todo progress; what is queued
and scheduled; changed files; artifacts; the last summary; then the final
answer in full under "Final answer:".

Examples:
  $ picky pickle-show pickle-abc
  $ picky pickle-show latest --messages
  $ picky pickle-show "Release audit" --messages 50 --json
`)
    .action(async (reference: string, options: { messages?: string | boolean; json?: boolean }) => {
      await deps.run(async () => {
        const mainAgent = deps.isMainAgent();
        if (mainAgent && options.json) deps.fail("--json is not available from the Picky main agent; read the text output", 64);
        const messages = parseMessagesOption(options.messages, mainAgent);
        if (messages !== undefined && Number.isNaN(messages)) deps.fail("--messages must be a whole number from 1 to 200", 64);
        const session = await findPickle(deps, reference, messages !== undefined ? { messages } : {});
        const group = (await fetchDockGroups(deps)).find((candidate) => candidate.memberSessionIds.includes(session.id));
        const show = buildPickleShow(session, group, messages !== undefined);
        printResult(deps, options.json, { pickle: show }, formatPickleShow(show, { now: deps.now(), mainAgent }));
      });
    });

  program
    .command("pickle-answer <pickle> [answer...]")
    .description("Answer the question a Pickle waits on. <pickle> is a session id, latest, or a title.")
    .option("-q, --question <key=value>", "Answer one question of a form with several; repeat it for each question, and repeat a key for several checkboxes", (value: string, previous: string[] = []) => [...previous, value])
    .option("--request <id>", "Answer only if this is still the question pending (the id pickle-show prints), not one asked since")
    .option("--cancel", "Dismiss the question without an answer")
    .option("--json", "Emit { schemaVersion: 1, id, requestId, answered } to stdout")
    .addHelpText("after", `
The answer depends on the question (\`picky pickle-show <pickle>\` prints it):
  confirm         yes or no
  select          one option, by its text or its number
  input, editor   the text
  form            with one question, the answer itself; with several, one
                  --question <key>=<value> per question. A choice is given by its
                  text or number; a checkbox takes the key once per choice.
An answer that does not fit prints the question with its options (exit 64).
Approvals Picky itself asks for (a Vault use, a Gmail action) are answered in
Picky, on the Pickle's card or the phone, not here. A Pickle cannot answer its
own question, and neither can a process it started (a subagent).

Examples:
  $ picky pickle-answer pickle-abc --request req-1 yes
  $ picky pickle-answer latest 2
  $ picky pickle-answer pickle-abc -q target=staging -q checks=lint -q checks=tests
  $ picky pickle-answer pickle-abc --cancel
`)
    .action(async (reference: string, answers: string[], options: { question?: string[]; request?: string; cancel?: boolean; json?: boolean }) => {
      await deps.run(async () => {
        const session = await findPickle(deps, reference);
        const request = session.pendingExtensionUiRequest;
        if (!request) deps.fail(`Pickle ${session.id} is not waiting for an answer.`, 1);
        if (request.presentation) {
          deps.fail(`Pickle ${session.id} waits for an approval Picky asks the user for (${request.presentation.code}). Answer it in Picky, on the Pickle's card or the phone; the CLI does not answer it.`, 1);
        }
        if (callerSessionId(deps.env) === session.id) deps.fail("A Pickle cannot answer its own question.", 1);
        if (options.request !== undefined && options.request !== request.id) {
          deps.fail([`Pickle ${session.id} no longer waits on ${options.request}; it asks this now:`, "", ...describeQuestion(request)].join("\n"), 1);
        }
        let built;
        try {
          built = buildAnswerValue(request, { answers, questions: options.question ?? [], cancel: options.cancel === true });
        } catch (error) {
          if (error instanceof AnswerInputError) deps.fail(error.message, 64);
          throw error;
        }
        await deps.send({ type: "answerExtensionUi", sessionId: session.id, requestId: request.id, value: built.value }, matchAck, { timeoutMs: ANSWER_TIMEOUT_MS });
        printResult(deps, options.json, { id: session.id, requestId: request.id, answered: built.value }, answeredLine(session.id, request, built.display));
      });
    });
}

/** The Pickle this call comes from: its own shell or a process it started. */
function callerSessionId(env: NodeJS.ProcessEnv): string | undefined {
  const caller = readCallerSession(env);
  return caller.inside ? caller.sessionId : undefined;
}

/** `Answered <request> of <pickle> (<question>): <answer>`, the question left out when it has no words. */
function answeredLine(sessionId: string, request: PickyExtensionUiRequest, answer: string): string {
  const words = oneLine(request.title || request.prompt || "");
  return `Answered ${request.id} of ${sessionId}${words ? ` (${clip(words, 80)})` : ""}: ${answer}`;
}
