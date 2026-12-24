/**
 * The page protocol: what a desktop page (HUD, Hub, documents) and client-core say to each other. Types only, so browser code
 * imports it with `import type` and carries none of client-core. A page never folds the Host's projection and never sees the
 * Host's token; it subscribes to topics and runs commands.
 *
 * - `subscribe(topic)` answers with a `snapshot` at a revision, then a `patch` for every change. A patch applies only to the
 *   revision it names (`baseRevision`); a page that holds another one subscribes again and gets a new snapshot. Revisions grow
 *   and are not consecutive.
 * - `command(id, name, args)` answers with one `result`. The patches a command caused arrive before its result.
 * - A message larger than the budget (`MAX_PAGE_MESSAGE_BYTES` in `topics/budget.ts`) arrives as `part`s to join.
 *
 * `page/client.ts` implements the page's side of all three rules.
 */
import type { MainDelegationDecision, MainTask } from "@src/features/main-tasks/schema";
import type {
  PickyActivitySummary,
  PickyAgentSession,
  PickyArtifact,
  PickyExtensionUiRequest,
  PickyHeldInput,
  PickyMainActivity,
  PickyMainAgentMessage,
  PickyQueueItem,
  PickyQueueMode,
  PickyScheduledMessage,
  PickySessionMessage,
  PickySubagentRun,
  PickyTodoState,
  PickyToolActivity,
} from "@src/protocol";
import type { PickyReplyReference } from "@src/protocol-reply-reference";

/* Topics ------------------------------------------------------------------------------------------------------------------- */

export interface FixedTopicStates {
  connection: ConnectionState;
  dock: DockState;
  main: MainState;
  ui: UiState;
  settings: SettingsState;
}

export type SessionTopic = `session/${string}`;
/** `draft/<session id>`, or `draft/main` for the main conversation. */
export type DraftTopic = `draft/${string}`;
export type Topic = keyof FixedTopicStates | SessionTopic | DraftTopic;

export type TopicState<T extends Topic> =
  T extends keyof FixedTopicStates ? FixedTopicStates[T]
    : T extends SessionTopic ? SessionState
      : T extends DraftTopic ? DraftState
        : never;

export type HostConnectionStatus =
  /** Trying to reach the Host. */
  | "connecting"
  /** No usable connection file: no Host runs on this support folder. */
  | "hostMissing"
  /** The Host answers but its primary daemon is not ready yet. */
  | "hostStarting"
  | "unauthorized"
  /** The Host speaks another protocol version. Nothing is sent to it. */
  | "protocolMismatch"
  /** The Host is another build than this client expects; only the fixed lifecycle commands may be sent to it. */
  | "buildMismatch"
  /** The Host refused this client's registration several times in a row. It is still being retried. */
  | "registrationRejected"
  | "connected"
  | "stopped";

export interface ConnectionState {
  status: HostConnectionStatus;
  /**
   * `pending` until the Host has listed its sessions on this connection. `partial`: it could not hear from every daemon, so
   * sessions may be missing and nothing was removed.
   */
  sessions: "pending" | "partial" | "complete";
  /** Sessions were listed at least once since client-core started: an empty dock is now really empty. */
  everLoaded: boolean;
  host: { buildId?: string; runId?: string; lifetime?: "app" | "background"; protocolVersion?: string } | null;
}

export type SessionStatus = PickyAgentSession["status"];

/** One Pickle as the dock draws it. A summary: the conversation is in `session/<id>`. */
export interface DockRow {
  id: string;
  title: string;
  /** Set when the user named the Pickle; a placeholder title without it is shown in the app's language. */
  titleOrigin?: "user";
  status: SessionStatus;
  cwd?: string;
  piSessionFilePath?: string;
  createdAt: string;
  updatedAt: string;
  lastSummary?: string;
  /** The dot, after this client's own reads. */
  unread: boolean;
  pinned: boolean;
  /** A question blocks on the user. */
  pendingQuestion: boolean;
  /** Background work is held: active, pending, uncertain, or not tracked yet. */
  backgroundWork: boolean;
  backgroundAttention: number;
  todo?: { done: number; total: number };
  nextScheduledAt?: string;
}

export interface DockGroup {
  id: string;
  /** As stored; a blank name is shown as the localized "untitled". */
  name: string;
  /** The stored number. An unknown one is drawn as teal (0). */
  colorRaw: number;
  /** The shared default; a display may override it. */
  isCollapsed: boolean;
  /** Active members in their stored order. */
  memberIds: string[];
}

export type DockEntry = { kind: "session"; id: string } | { kind: "group"; group: DockGroup };

export interface PickleFolders {
  pinned: string[];
  recent: string[];
  frequent: string[];
}

export interface DockState {
  /** Top of the dock first. Every active Pickle is in exactly one place. */
  entries: DockEntry[];
  rows: Record<string, DockRow>;
  /** Whether the Host takes dock changes now. */
  canEdit: boolean;
  /** Archived Pickles are not rows: `archive.list` pages through them. `version` changes whenever a page read earlier is out of date. */
  archived: { count: number; version: number };
  folders: PickleFolders;
  canEditFolders: boolean;
}

export interface ArchivedRow {
  id: string;
  title: string;
  titleOrigin?: "user";
  status: SessionStatus;
  cwd?: string;
  createdAt: string;
  archivedAt?: string;
}

/**
 * With `cut`, long text and lists inside were shortened to fit the budget. `session.item` reads the whole item (`main.message` for
 * the main conversation, `session.finalAnswer` for the answer). `fullHash` names the version that was cut and changes with it,
 * also when only the part that was cut off changed: a page that shows the whole item reads it again then.
 */
export type Cut<T> = T & { cut?: true; fullBytes?: number; fullHash?: string };

/** The newest items of a longer list. */
export interface Newest<T> {
  items: Array<Cut<T>>;
  /** How many older ones exist and are not in `items`. */
  older: number;
}

export interface SessionRetry {
  attempt: number;
  maxAttempts: number;
  errorCode?: string;
  errorMessage: string;
  retryAt?: string;
  waitingForNetwork?: true;
}

type SessionMetaField =
  | "id" | "title" | "titleOrigin" | "status" | "cwd" | "piSessionFilePath" | "createdAt" | "updatedAt" | "lastSummary" | "thinkingPreview"
  | "contextUsage" | "currentAssistantRun" | "notifyMainOnCompletion" | "notifyMacOSOnCompletion" | "muteCompletionUnread" | "archived"
  | "archivedAt" | "pinned" | "lastRequest" | "asyncWorkSummary" | "fastMode" | "fastModeSupported" | "runtimeRecovery" | "promptCache";

/**
 * The open Pickle. A list that is `null` was left out by the Host: it is unknown, not empty. `incomplete` names lists that hold
 * only what arrived since then.
 */
export interface SessionView {
  meta: Pick<PickyAgentSession, SessionMetaField>;
  unread: boolean;
  finalAnswer?: Cut<{ text: string }>;
  messages: Newest<PickySessionMessage> | null;
  tools: Newest<PickyToolActivity> | null;
  subagentRuns: Newest<PickySubagentRun> | null;
  artifacts: Newest<PickyArtifact> | null;
  changedFiles: Newest<NonNullable<PickyAgentSession["changedFiles"]>[number]> | null;
  backgroundTasks: Newest<NonNullable<PickyAgentSession["asyncTasks"]>[number]> | null;
  todo: PickyTodoState | null;
  queue: {
    steers: Newest<PickyQueueItem>;
    followUps: Newest<PickyQueueItem>;
    scheduled: Newest<PickyScheduledMessage>;
    held: Newest<PickyHeldInput>;
  } | null;
  steeringMode: PickyQueueMode;
  followUpMode: PickyQueueMode;
  activity: PickyActivitySummary | null;
  /** Never cut: an answer has to name the options exactly. */
  question: PickyExtensionUiRequest | null;
  incomplete: string[];
  /** Live only: gone when the connection is. */
  presence: { writing: boolean; preparingTool: boolean; retry: SessionRetry | null };
}

/** The lists of an open Pickle, for the commands that read what the topic leaves out. The last four are those of `queue`. */
export interface SessionListItems {
  messages: PickySessionMessage;
  tools: PickyToolActivity;
  subagentRuns: PickySubagentRun;
  artifacts: PickyArtifact;
  changedFiles: NonNullable<PickyAgentSession["changedFiles"]>[number];
  backgroundTasks: NonNullable<PickyAgentSession["asyncTasks"]>[number];
  steers: PickyQueueItem;
  followUps: PickyQueueItem;
  scheduled: PickyScheduledMessage;
  held: PickyHeldInput;
}
export type SessionListName = keyof SessionListItems;
export type SessionListItem<L extends SessionListName = SessionListName> = SessionListItems[L];

export type SessionState =
  /** The Host has not listed its sessions yet, or this client is creating the Pickle. */
  | { availability: "loading" }
  /** The Host listed its sessions and this one is not among them. */
  | { availability: "missing" }
  | { availability: "ready"; session: SessionView };

/** `id` is stable while the transcript grows; it is not kept across restarts. */
export type MainMessage = PickyMainAgentMessage & { id: string };

export interface MainState {
  /** False until the transcript arrived once: an empty list means nothing before that. */
  loaded: boolean;
  messages: Newest<MainMessage>;
  activity: PickyMainActivity | null;
  /** A turn is under way. */
  busy: boolean;
  question: PickyExtensionUiRequest | null;
  tasks: MainTask[];
  decisions: MainDelegationDecision[];
  piSession: { sessionFilePath?: string; cwd?: string } | null;
}

/**
 * A Pickle finished and asked for a system notification. Only a client-core with a presenter gets these, and then no other client
 * does: the presenter says at once that it took the notice (`ui.acknowledgeNotice`), decides whether to show it, and dismisses it
 * when it is done. One nobody acknowledges in time is reported to the embedder.
 */
export interface CompletionNotice {
  completionId: string;
  sessionId: string;
  title: string;
  summary?: string;
}

export interface UiState {
  selectedSessionId: string | null;
  /** The next voice or Quick Input goes to this Pickle. `revision` tells one arming from the next. */
  armedTarget: { sessionId: string; sticky: boolean; revision: number } | null;
  /** The newest request to open or close a card. Each request has a new `revision`; `display` absent means every display. */
  cardRequest: { action: "open" | "close"; sessionId: string; display?: string; revision: number } | null;
  notices: CompletionNotice[];
}

/** The settings the primary daemon owns, by their `picky settings` names. Null until it sent them. */
export interface SettingsState {
  core: { revision: number; values: Record<string, unknown>; unsetKeys: string[] } | null;
}

export interface DraftState {
  text: string;
  /** Absolute paths. */
  attachments: string[];
  replyTo: PickyReplyReference | null;
  /** Grows with every accepted change. A change names the revision it was typed on, so two pages cannot overwrite each other. */
  editorRevision: number;
}

/* Commands ----------------------------------------------------------------------------------------------------------------- */

type OnSession<Extra = unknown> = { sessionId: string } & Extra;
type Placement = { kind: "before" | "after"; anchorId: string } | { kind: "end" };
type Done = null;

/** Every command: its arguments and what a successful result carries. */
export interface PageCommands {
  /**
   * Can take a minute: the Host holds a command while a sleeping Pickle starts. `!` and slash commands other than skills are
   * acknowledged when they have finished, so after that minute they count as accepted.
   */
  "session.send": { args: OnSession<{ kind: "followUp" | "steer"; text: string; replyTo?: PickyReplyReference }>; result: Done };
  "session.abort": { args: OnSession<{ scope?: "response" | "all" }>; result: Done };
  "session.answer": { args: OnSession<{ requestId: string; value?: unknown }>; result: Done };
  "session.rename": { args: OnSession<{ title: string }>; result: Done };
  /** Refused with `archive_mode_required` when work is running and no `mode` was chosen. */
  "session.archive": { args: OnSession<{ mode?: "continue" | "stopThenArchive" }>; result: Done };
  "session.restore": { args: OnSession; result: Done };
  /** Archived Pickles only. */
  "session.delete": { args: OnSession; result: Done };
  "session.markRead": { args: OnSession; result: Done };
  /** Someone is about to talk to this Pickle. Sent at most every 30 s per Pickle; it cannot fail. */
  "session.warm": { args: OnSession; result: Done };
  "session.setModel": { args: OnSession<{ provider: string; modelId: string }>; result: Done };
  "session.setThinking": { args: OnSession<{ level: string }>; result: Done };
  "session.setFast": { args: OnSession<{ enabled: boolean }>; result: Done };
  "session.setNotify": { args: OnSession<{ channel: "main" | "system" | "marksUnread"; enabled: boolean }>; result: Done };
  "session.queue.remove": { args: OnSession<{ itemId: string }>; result: Done };
  /** An item that arrived cut also needs the `editToken` of `session.item`, else it is refused with `cutItem`: the edit replaces the whole text. */
  "session.queue.edit": { args: OnSession<{ itemId: string; text: string; editToken?: string }>; result: Done };
  "session.queue.sendNow": { args: OnSession<{ itemId: string }>; result: Done };
  "session.queue.clear": { args: OnSession<{ kind: "steering" | "followUp" | "all" }>; result: Done };
  "session.schedule": { args: OnSession<{ text: string; delayMs: number; replyTo?: PickyReplyReference }>; result: Done };
  "session.scheduled.cancel": { args: OnSession<{ scheduledId: string }>; result: Done };
  /** `editToken` as for `session.queue.edit`. */
  "session.scheduled.edit": { args: OnSession<{ scheduledId: string; text: string; editToken?: string }>; result: Done };
  "session.scheduled.sendNow": { args: OnSession<{ scheduledId: string }>; result: Done };
  /** Older messages, oldest first: the ones right before `before`, or the newest without it. */
  "session.messages": { args: OnSession<{ before?: string }>; result: { messages: Array<Cut<PickySessionMessage>>; older: number } };
  /** One message in full. */
  "session.message": { args: OnSession<{ messageId: string }>; result: PickySessionMessage };
  /** The whole item behind a cut one, by its `fullHash`. `notFound` when it changed or left meanwhile: the topic shows what it is now. */
  "session.item": { args: OnSession<{ list: SessionListName; fullHash: string }>; result: { item: SessionListItem; editToken: string } };
  /** Older items of a list, oldest first: `before` is the `older` of what the page holds. */
  "session.items": { args: OnSession<{ list: SessionListName; before: number }>; result: Newest<SessionListItem> };
  "session.finalAnswer": { args: OnSession; result: { text: string } };
  "archive.list": { args: { after?: string; limit?: number }; result: { rows: ArchivedRow[]; version: number; next: string | null } };
  /**
   * `firstMessage` says what became of `text`. The Pickle exists either way, so a page must not create it again. An uncertain
   * failure of the command itself means the Pickle may appear in the dock. A page that names it (`sessionId`, `session-<uuid>`)
   * can recognise it then, and can open `session/<id>` at once: it is `loading` until the Pickle is there.
   */
  "pickle.create": {
    args: { sessionId?: string; cwd?: string; text?: string; newWorktree?: boolean; dockGroupId?: string };
    result: { sessionId: string; firstMessage: "none" | "sent" | CommandFailure };
  };
  "pickle.duplicate": { args: OnSession<{ newSessionId?: string }>; result: { sessionId: string } };
  "dock.createGroup": { args: { groupId: string; name?: string; memberIds?: string[]; colorRaw?: number }; result: Done };
  "dock.renameGroup": { args: { groupId: string; name: string }; result: Done };
  "dock.setGroupColor": { args: { groupId: string; colorRaw: number }; result: Done };
  "dock.setGroupCollapsed": { args: { groupId: string; isCollapsed: boolean }; result: Done };
  "dock.removeGroup": { args: { groupId: string }; result: Done };
  "dock.addToGroup": { args: { groupId: string; sessionIds: string[] }; result: Done };
  "dock.removeFromGroups": { args: { sessionIds: string[] }; result: Done };
  "dock.moveSession": { args: OnSession<{ groupId?: string; placement: Placement }>; result: Done };
  "dock.moveGroup": { args: { groupId: string; placement: Placement }; result: Done };
  "folders.pin": { args: { cwd: string }; result: Done };
  "folders.unpin": { args: { cwd: string }; result: Done };
  "folders.reorderPinned": { args: { cwds: string[] }; result: Done };
  "folders.removeRecent": { args: { cwd: string }; result: Done };
  "folders.forgetFrequent": { args: { cwd: string }; result: Done };
  "main.send": { args: { text: string; replyTo?: PickyReplyReference }; result: { contextId: string } };
  /** One main message in full. */
  "main.message": { args: { messageId: string }; result: MainMessage };
  "main.abort": { args: Record<string, never>; result: Done };
  "main.answer": { args: { requestId: string; value?: unknown }; result: Done };
  "main.new": { args: Record<string, never>; result: Done };
  "main.controlTask": { args: { taskId: string; action: "stop" | "resume" }; result: Done };
  "main.resolveDelegation": { args: { decisionId: string; choice: "pickle" | "task" | "cancel" }; result: Done };
  /** One question to the Host's repository service. The document may itself describe a failure (`notGitRepository`, ...). */
  "repository.query": { args: { cwd: string; query: { kind: string; [key: string]: unknown } }; result: { document: unknown; fingerprint: string } };
  "repository.remote": { args: { cwd: string; action: "push" | "pull" }; result: { exitCode: number; output: string } };
  "ui.select": { args: OnSession; result: Done };
  "ui.openCard": { args: OnSession<{ display?: string }>; result: Done };
  "ui.closeCard": { args: OnSession<{ display?: string }>; result: Done };
  /** The Focus Pickle shortcut: the first unread Pickle in dock order, else the last card opened, else the first. */
  "ui.openNextUnread": { args: { display?: string }; result: { sessionId: string | null } };
  /** Repeating it clears the target, except that `sticky` first turns a one-shot target into a sticky one. */
  "ui.toggleArmed": { args: OnSession<{ sticky: boolean }>; result: Done };
  /** The armed message was sent. A sticky target, or one armed after `revision`, stays. */
  "ui.consumeArmed": { args: { revision: number }; result: Done };
  /** The presenter has the notice. Dismissing says so too. */
  "ui.acknowledgeNotice": { args: { completionId: string }; result: Done };
  "ui.dismissNotice": { args: { completionId: string }; result: Done };
  "settings.updateCore": { args: { values: Record<string, unknown> }; result: Done };
  /** Refused with `staleDraft` when another page changed the draft after `editorRevision`. */
  "draft.set": {
    args: { draftId: string; editorRevision: number; text: string; attachments?: string[]; replyTo?: PickyReplyReference | null };
    result: { editorRevision: number };
  };
  "draft.clear": { args: { draftId: string }; result: Done };
}

export type CommandName = keyof PageCommands;
export type CommandArgs<N extends CommandName> = PageCommands[N]["args"];
export type CommandValue<N extends CommandName> = PageCommands[N]["result"];

export interface CommandFailure {
  /** The Host's own code when it refused, else one of `notConnected`, `noAnswer`, `invalid`, `notFound`, `archived`, `notArchived`, `staleDraft`, `cutItem`, `cancelled`, `internal`. */
  code: string;
  message: string;
  /**
   * The command left for the Host and no answer came (a timeout or a lost connection): it may have been carried out. Nothing is
   * sent again by itself; the page shows that the outcome is unknown and the topics show what really happened.
   */
  uncertain: boolean;
}

export type CommandOutcome<N extends CommandName = CommandName> = { ok: true; value: CommandValue<N> } | { ok: false; error: CommandFailure };

/* Messages ----------------------------------------------------------------------------------------------------------------- */

export type PatchPath = Array<string | number>;
/** Applied in order. An empty path is the whole state. */
export type PatchOp =
  | { op: "set"; path: PatchPath; value: unknown }
  | { op: "remove"; path: PatchPath }
  /** On an array: removes `remove` items at `index`, then inserts there. */
  | { op: "splice"; path: PatchPath; index: number; remove: number; insert: unknown[] }
  /** On a string: adds text at its end. */
  | { op: "append"; path: PatchPath; text: string };

export type PageToCore =
  /** Only on the loopback page server, and first: the key its one-time link left in this tab. `PageClient.opened` sends it. */
  | { type: "signIn"; key: string }
  | { type: "subscribe"; topic: Topic }
  | { type: "unsubscribe"; topic: Topic }
  | { type: "command"; id: string; name: CommandName; args: unknown }
  /** Stops a `repository.query` nobody waits for any more. Any other command runs to its end. */
  | { type: "cancel"; id: string };

export type CoreToPage =
  | { type: "snapshot"; topic: Topic; revision: number; state: unknown }
  | { type: "patch"; topic: Topic; baseRevision: number; revision: number; ops: PatchOp[] }
  | { type: "result"; id: string; outcome: CommandOutcome }
  /** The page sent something client-core cannot read. */
  | { type: "invalid"; message: string }
  /** A slice of the JSON text of one larger message. Parts of one `id` arrive in order, and join at `final`. */
  | { type: "part"; id: number; text: string; final: boolean };
