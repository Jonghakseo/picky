/** What every command row shares: its context, how it refuses, and the ways to reach a Pickle and the Host. */
import { z } from "zod";
import type { PickyReplyReference } from "@src/protocol-reply-reference";
import { isNonSkillSlashCommand } from "@src/domain/slash-commands";
import { parseUserBashInput } from "@src/domain/user-bash-format";
import { commandClass } from "@src/host/command-classes";
import type { DocumentSide } from "../documents/side";
import type { Accounts } from "../fold/accounts";
import type { Onboarding } from "../fold/onboarding";
import { FINISH_SETUP } from "../fold/onboarding";
import type { Permissions } from "../fold/permissions";
import type { ShellCommand } from "../desktop/shell-command";
import type { Drafts } from "../drafts";
import type { Extensions } from "../extensions/side";
import type { FileAccess } from "../files";
import type { Dock } from "../fold/dock";
import type { HubRecords } from "../fold/hub-records";
import type { HubHome } from "../fold/hub-home";
import type { MeetingsSide } from "../meetings/side";
import type { MainConversation } from "../fold/main-conversation";
import type { RewindUndo } from "../fold/rewind-undo";
import { metaOf, type HeldSession, type Sessions } from "../fold/sessions";
import type { SlashCommands } from "../fold/slash-commands";
import { HostCommandError, HostNoAnswerError } from "../host/errors";
import type { HostClient, HostCommand, HostFrame } from "../host/host-client";
import type { Log } from "../log";
import type { NoticeDesk } from "../notices";
import type { NoticeBoards } from "../fold/notice-boards";
import type { CommandArgs, CommandName, CommandValue } from "../page/protocol";
import type { Presentation } from "../presentation";
import type { Settings } from "../settings";
import type { SettingsDelivery } from "../settings-delivery";
import type { ShellPort, ShellVault } from "../shell/port";
import type { DisplayStore, PositionStore } from "../stores";
import type { CardMemories } from "../card-memory";
import type { UiSelection } from "../ui-state";
import type { VoiceSide } from "../voice/voice-side";

/** Whoever starts this client's own Host. */
export interface HostService {
  retry(): void;
  stopOtherHostAndStart(): void;
}

export interface CommandContext {
  supportDir: string;
  host: Pick<HostClient, "send" | "sendForOutcome" | "request" | "openStream" | "sendUnanswered">;
  sessions: Sessions;
  dock: Dock;
  main: MainConversation;
  ui: UiSelection;
  cards: CardMemories;
  notices: NoticeDesk;
  boards: NoticeBoards;
  presentation: Presentation;
  settings: Settings;
  /** Changes of the settings, also while the Host is away. */
  delivery: SettingsDelivery;
  voice: VoiceSide;
  drafts: Drafts;
  displays: DisplayStore;
  positions: PositionStore;
  slashCommands: SlashCommands;
  rewindUndo: RewindUndo;
  /** The version of each Pickle's Pi session that its autocomplete answers for. An old one is refused and asked for again. */
  generations: Map<string, number>;
  files: FileAccess;
  hubRecords: HubRecords;
  /** Meetings, the mailbox, and the rest of what the Hub's home pages show. */
  hubHome: HubHome;
  /** What records or talks on this computer, the dock's card, and the player. */
  meetings: MeetingsSide;
  /** Both absent without a desktop shell. */
  shell?: ShellPort & Partial<ShellVault>;
  desktop?: { openLink(url: string): Promise<void>; meetingProblem(meetingId: string, text: string): void; noteHubFront(isFront: boolean): void };
  /** Absent when this client only attaches to a Host. */
  hostService?: HostService;
  shellCommand?: ShellCommand;
  isUnread(sessionId: string): boolean;
  /** Hides the dot now and tells the daemon. */
  markRead(sessionId: string): Promise<void>;
  warm(sessionId: string): void;
  /**
   * For every command about a session. The Host holds one for up to 40 s while the Pickle's child starts or its lease moves
   * (`childStartingHoldMs`), so a shorter limit would call a message unknown that is about to be delivered.
   */
  sessionCommandMs: number;
  /** This client is creating the Pickle: until its first snapshot it is on its way, not missing. */
  expectSession(sessionId: string): void;
  isExpected(sessionId: string): boolean;
  /** The Host refused to create it. */
  dropExpected(sessionId: string): void;
  /** Resolves once the Pickle is in the projection (`active`: and not archived), or with false after the time limit. */
  waitForSession(sessionId: string, timeoutMs: number, active?: boolean): Promise<boolean>;
  /** Pickles whose restore was sent and not answered. */
  restoring: Map<string, Promise<unknown>>;
  /** Pickles without tracked work whose archive was sent at that time and not answered. */
  archiving: Map<string, { at: string }>;
  /** Archived Pickles whose deletion was sent and not answered. */
  deleting: Set<string>;
  /** State this client owns changed: the next flush sends it. */
  touch(topic: "main" | "dock" | "ui" | "github" | "inbox" | "vault" | "presentation" | `display/${string}` | `session/${string}`): void;
  log: Log;
  /** Plugins, integrations, memory, and remote access. */
  extensions: Extensions;
  /** Reviews, reports, and tool histories in windows of their own. */
  documents: DocumentSide;
  accounts: Accounts;
  permissions: Permissions;
  onboarding: Onboarding;
}

export class CommandRefusal extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

/** Before anything the user sends from this desktop. While setup is unfinished it comes to the front, and nothing is captured or sent. */
export function requireSetup({ onboarding, settings }: CommandContext): void {
  if (!onboarding.admit()) throw new CommandRefusal("setupNeeded", FINISH_SETUP[settings.language]);
}

export const SESSION_COMMAND_TIMEOUT_MS = 60_000;
/** How long a new Pickle has to show up before its first message is given up. */
export const CREATED_SESSION_TIMEOUT_MS = 15_000;
/** How long a message to a Pickle that is being restored waits for it (`PickyAsyncControlTransport`). */
const RESTORE_WAIT_MS = 30_000;
export const MAX_TEXT_CHARS = 1_000_000;

export const Id = z.string().min(1).max(500);
export const Text = z.string().min(1).max(MAX_TEXT_CHARS);
/** Replaces a whole message, so nothing but white space is a mistake, not an edit. */
export const EditedText = Text.refine((text) => text.trim() !== "", "the text is empty");
export const Folder = z.string().min(1).max(4_096);
export const OnSession = z.object({ sessionId: Id });
export const Nothing = z.strictObject({});

export type Row<N extends CommandName> = {
  args: z.ZodType<CommandArgs<N>>;
  run(args: CommandArgs<N>, context: CommandContext, signal: AbortSignal): Promise<CommandValue<N>>;
};
export type Rows<N extends CommandName> = { [K in N]: Row<K> };

export function sessionOrRefuse(context: CommandContext, sessionId: string): HeldSession {
  const session = context.sessions.get(sessionId);
  if (!session) throw new CommandRefusal("notFound", "This Pickle is not there any more.");
  return session;
}

export function isArchived(session: HeldSession): boolean {
  return metaOf(session)?.archived === true;
}

/** An archived Pickle's child is never put to sleep, so only a restore may start one. */
async function reachable(context: CommandContext, command: HostCommand & { sessionId: string }): Promise<void> {
  if (context.isExpected(command.sessionId)) await context.waitForSession(command.sessionId, CREATED_SESSION_TIMEOUT_MS);
  const restores = command.type === "setPickleArchived";
  const restoring = context.restoring.get(command.sessionId);
  // The Host's news of the restore may come after its answer. One that failed leaves the Pickle archived.
  if (restoring && !restores) await Promise.race([context.waitForSession(command.sessionId, RESTORE_WAIT_MS, true), restoring.then(() => new Promise(() => {}), () => {})]);
  const session = sessionOrRefuse(context, command.sessionId);
  if (isArchived(session) && commandClass(command) === "runtime" && !restores) throw new CommandRefusal("archived", "This Pickle is archived. Restore it first.");
}

export async function sendToSession(context: CommandContext, command: HostCommand & { sessionId: string }, onLateAck?: () => void): Promise<null> {
  await reachable(context, command);
  await context.host.send(command, { timeoutMs: context.sessionCommandMs, ...(onLateAck ? { onLateAck } : {}) });
  return null;
}

/**
 * A slash command other than a skill, and a `!` command, are acknowledged only when they have finished
 * (`PickyComposerAcknowledgementPolicy`): silence means that they run. A lost connection stays unknown.
 */
export async function sendMessage(context: CommandContext, command: HostCommand & { sessionId: string; text: string }): Promise<null> {
  try {
    return await sendToSession(context, command);
  } catch (error) {
    const runsFirst = parseUserBashInput(command.text) !== undefined || isNonSkillSlashCommand(command.text);
    if (runsFirst && error instanceof HostNoAnswerError && error.reason === "timeout") return null;
    throw error;
  }
}

export async function sendToHost(context: CommandContext, command: HostCommand, timeoutMs?: number): Promise<null> {
  await context.host.send(command, timeoutMs === undefined ? {} : { timeoutMs });
  return null;
}

export interface AskOptions {
  signal: AbortSignal;
  /** The event that answers; it carries the command's id. */
  reply: string;
  timeoutMs?: number;
}

/**
 * Asks something that changes nothing. A page that no longer waits ends it at once, and an answer that never comes is a plain
 * failure: nothing can have happened, so the page may ask again.
 */
export async function ask(context: CommandContext, command: HostCommand, { signal, reply, timeoutMs }: AskOptions): Promise<HostFrame> {
  const asked = context.host.request(command, { ...(timeoutMs === undefined ? {} : { timeoutMs }) }).catch((error: unknown) => {
    throw error instanceof HostNoAnswerError ? new CommandRefusal("noAnswer", error.message) : error;
  });
  const frame = await unlessCancelled(asked, signal);
  if (frame.type !== reply) throw new HostCommandError(`The Host answered ${command.type} with ${frame.type}.`, "noReply");
  return frame;
}

/** `ask` about a Pickle, with the time its sleeping child may need. */
export async function askSession(context: CommandContext, command: HostCommand & { sessionId: string }, options: Omit<AskOptions, "timeoutMs">): Promise<HostFrame> {
  await unlessCancelled(reachable(context, command), options.signal);
  return await ask(context, command, { ...options, timeoutMs: context.sessionCommandMs });
}

export function unlessCancelled<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new CommandRefusal("cancelled", "The question was cancelled."));
    if (signal.aborted) onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

export type ReplyTo = PickyReplyReference | undefined;
