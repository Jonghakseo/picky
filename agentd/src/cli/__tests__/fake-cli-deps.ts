import { Command } from "commander";
import { expect } from "vitest";
import { CommandEnvelopeSchema, PROTOCOL_VERSION, type EventEnvelope, type PickyAgentSession } from "../../protocol.js";
import { GithubCommandSchema } from "../../host/github/protocol.js";
import { InboxCommandSchema } from "../../host/inbox-protocol.js";
import { LOCAL_CALENDAR_COMMAND_TYPES, LocalCalendarCommandSchema } from "../../host/local-calendar-protocol.js";
import { MeetingCommandSchema } from "../../host/meeting-protocol.js";
import type { CliCommandFrame, CliDeps, CliWaitForReplyOptions } from "../cli-deps.js";
import { PickyCliServerError } from "../ws-client.js";

/**
 * Runs `register*Commands` in process against a fake daemon. Every frame the CLI sends must pass the real command schema (the
 * daemon's, or the Host's for inbox and meeting commands). A handler answers a frame with events (each given the command's id as
 * `commandId` and `requestId` unless it names its own), or with a `PickyCliServerError` the daemon would send as `error`.
 */

export type FakeAnswer = Record<string, unknown> | Array<Record<string, unknown>> | PickyCliServerError;
export type FakeHandler = (frame: CliCommandFrame) => FakeAnswer;

export interface FakeRun {
  frames: CliCommandFrame[];
  out: string;
  /** The lines written with `note`, to standard error. */
  notes: string[];
  failure?: { message: string; code: number };
  error?: Error;
  /** The options of each send, in order. */
  sendOptions: Array<{ timeoutMs?: number | null } | undefined>;
}

const HOST_COMMANDS: Record<string, { safeParse(value: unknown): { success: boolean } }> = {
  listInboxItems: InboxCommandSchema,
  listMeetings: MeetingCommandSchema,
  githubFollowedPullRequests: GithubCommandSchema,
  githubResponseStyles: GithubCommandSchema,
  githubSetAutoManage: GithubCommandSchema,
  ...Object.fromEntries([...LOCAL_CALENDAR_COMMAND_TYPES].map((type) => [type, LocalCalendarCommandSchema])),
};

let nextId = 0;

function expectValidFrame(frame: CliCommandFrame): void {
  const schema = HOST_COMMANDS[frame.type] ?? CommandEnvelopeSchema;
  expect(schema.safeParse({ id: "c1", protocolVersion: PROTOCOL_VERSION, ...frame }).success, JSON.stringify(frame)).toBe(true);
}

function events(answer: FakeAnswer, commandId: string): EventEnvelope[] {
  if (answer instanceof PickyCliServerError) throw answer;
  const list = Array.isArray(answer) ? answer : [answer];
  return list.map((event): Record<string, unknown> => ({ id: "e1", protocolVersion: PROTOCOL_VERSION, timestamp: new Date().toISOString(), commandId, requestId: commandId, ...event })).filter(isCannedEvent);
}

/** Canned answers are written by the tests; the matchers under test read them as the daemon's (or the Host's) events. */
function isCannedEvent(value: Record<string, unknown>): value is Record<string, unknown> & EventEnvelope {
  return typeof value.type === "string";
}

export interface FakeOptions {
  mainAgent?: boolean;
  env?: NodeJS.ProcessEnv;
  stdin?: string;
  /** A fixed time, or a clock read on every call. */
  now?: Date | (() => Date);
  connection?: { appVersion?: string; startedAt?: string };
}

export async function runFakeCli(register: (program: Command, deps: CliDeps) => void, argv: string[], handlers: Record<string, FakeHandler>, options: FakeOptions = {}): Promise<FakeRun> {
  const run: FakeRun = { frames: [], out: "", notes: [], sendOptions: [] };
  const answerFor = (frame: CliCommandFrame): { commandId: string; list: EventEnvelope[] } => {
    expectValidFrame(frame);
    run.frames.push(frame);
    const handler = handlers[frame.type];
    if (!handler) throw new Error(`no fake answer for ${frame.type}`);
    const commandId = `c${++nextId}`;
    return { commandId, list: events(handler(frame), commandId) };
  };
  const deps: CliDeps = {
    send: async (frame, matchEvent, sendOptions) => {
      run.sendOptions.push(sendOptions);
      const { commandId, list } = answerFor(frame);
      for (const event of list) {
        const matched = matchEvent(event, commandId);
        if (matched) return matched;
      }
      throw new Error(`no event answered ${frame.type}`);
    },
    sendAndWaitForReply: async <Ack>(frame: CliCommandFrame, waitOptions: CliWaitForReplyOptions<Ack>) => {
      const { commandId, list } = answerFor(frame);
      let ack: Ack | null = null;
      for (const event of list) {
        ack = waitOptions.matchAck(event, commandId);
        if (ack) break;
      }
      if (!ack) throw new Error(`no ack for ${frame.type}`);
      const immediate = waitOptions.replyFromAck?.(ack) ?? null;
      if (immediate !== null) return { ack, replyText: immediate };
      const followUp = waitOptions.afterAck?.(ack);
      const later = followUp ? answerFor(followUp).list : [];
      for (const event of later) {
        const reply = waitOptions.matchReply(event, ack);
        if (reply !== null) return { ack, replyText: reply };
      }
      throw new Error("no reply");
    },
    connection: async () => ({ url: "ws://fake", token: "t", port: 1, appSupportDir: "/support", ...options.connection }),
    isMainAgent: () => options.mainAgent === true,
    run: async (action) => action(),
    fail: (message, code) => {
      run.failure = { message, code };
      throw new Error(`exit ${code}: ${message}`);
    },
    readStdin: async () => options.stdin ?? "",
    env: options.env ?? {},
    now: () => (typeof options.now === "function" ? options.now() : options.now ?? new Date()),
    write: (text) => {
      run.out += text;
    },
    note: (line) => {
      run.notes.push(line);
    },
  };
  const program = new Command().exitOverride();
  register(program, deps);
  try {
    await program.parseAsync(["node", "picky", ...argv]);
  } catch (error) {
    run.error = error as Error;
  }
  return run;
}

export function session(overrides: Partial<PickyAgentSession> & { id: string }): PickyAgentSession {
  return {
    revision: 0,
    title: overrides.id,
    status: "running",
    createdAt: "2026-11-20T09:00:00.000Z",
    updatedAt: "2026-11-20T09:00:00.000Z",
    logs: [],
    tools: [],
    subagentRuns: [],
    artifacts: [],
    changedFiles: [],
    messages: [],
    queuedSteers: [],
    queuedFollowUps: [],
    scheduledMessages: [],
    steeringMode: "one-at-a-time",
    followUpMode: "one-at-a-time",
    activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
    ...overrides,
  };
}

/** A daemon that holds these sessions: `listPickles` lists them, `getPickle` reads one or says it does not know it. */
export function sessionHandlers(sessions: PickyAgentSession[]): Record<string, FakeHandler> {
  return {
    listPickles: () => ({ type: "pickleSessionsSnapshot", sessions }),
    getPickle: (frame) => {
      const found = sessions.find((candidate) => candidate.id === frame.sessionId);
      if (!found) return new PickyCliServerError("unknown", `Pickle session not found: ${String(frame.sessionId)}`);
      return { type: "pickleSessionUpdated", session: found };
    },
    listDockGroups: () => ({ type: "dockGroupsSnapshot", groups: [] }),
  };
}
