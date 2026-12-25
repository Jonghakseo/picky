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
import type { AsyncTaskOwner } from "@src/domain/async-task-contract";
import type { InboxItemSummary } from "@src/domain/inbox";
import type { VaultNotice } from "@src/domain/vault";
import type { Alarm } from "@src/features/alarms/schema";
import type { MainDelegationDecision, MainTask } from "@src/features/main-tasks/schema";
import type { GithubPullRequestDetailEvent, GithubPullRequestSummary, GithubResponseStylesUpdatedEvent, GithubSessionPullRequests } from "@src/host/github/protocol";
import type {
  EventEnvelope,
  PickyActivitySummary,
  PickyAgentSession,
  PickyArtifact,
  PickyAutocompleteItem,
  PickyExtensionUiRequest,
  PickyHeldInput,
  PickyMainActivity,
  PickyMainAgentMessage,
  PickyQueueItem,
  PickyQueueMode,
  PickyRewindTarget,
  PickyScheduledMessage,
  PickySessionMessage,
  PickySubagentRun,
  PickyTodoState,
  PickyToolActivity,
} from "@src/protocol";
import type { AppSettingsCommand, AppSettingsSnapshotEvent } from "@src/host/app-settings-protocol";
import type { PickyReplyReference } from "@src/protocol-reply-reference";
import type { RemoteFileKind } from "@src/remote/protocol";
import type { OverlayState } from "../voice/overlay-state";
import type { StatisticsPageCommands, StatisticsTopicStates } from "./protocol-statistics";
import type { VaultPageCommands, VaultPageTopicStates } from "./protocol-vault-items";
import type { AttentionCommands } from "./protocol-attention";
import type { HubHomeCommands, HubHomeTopicStates, MeetingState, MeetingTopic } from "./protocol-hub-home";
import type { DocumentCommands, WindowState, WindowTopic } from "./protocol-documents";
import type { MeetingSideCommands, MeetingSideTopicStates } from "./protocol-meetings";
import type { AccountCommands, AccountsTopicState, PermissionsState } from "./protocol-accounts";
import type { ConnectorsState, GithubConnectorState, IntegrationCommands, McpState } from "./protocol-integrations";
import type { MemoryCommands, MemoryState } from "./protocol-memory";
import type { OnboardingCommands, OnboardingState } from "./protocol-onboarding";
import type { PluginCommands, PluginsState } from "./protocol-plugins";
import type { MainActivityCard, MainAgentCommands } from "./protocol-main-agent";
import type { FolderExistCommands } from "./protocol-folder-exist";
import type { LinkIconCommands } from "./protocol-link-icon";
import type { RemoteActivityState, RemoteCommands, RemoteTopicState } from "./protocol-remote";
import type { CardCommands, CardTopicStates } from "./protocol-cards";
import type { ShellCommandCommands, ShellCommandTopicStates } from "./protocol-shell-command";

export type * from "./protocol-hub-home";
export type * from "./protocol-meetings";
export type { InboxItemSummary, OverlayState, PickyAutocompleteItem, PickyRewindTarget, VaultNotice };
export type * from "./protocol-statistics";
export type * from "./protocol-vault-items";
export type * from "./protocol-documents";
export type * from "./protocol-main-agent";
export type * from "./protocol-accounts";
export type * from "./protocol-onboarding";
export type * from "./protocol-shell-command";
export type * from "./protocol-cards";

/* Topics ------------------------------------------------------------------------------------------------------------------- */

export interface FixedTopicStates extends StatisticsTopicStates, VaultPageTopicStates, HubHomeTopicStates, MeetingSideTopicStates, ShellCommandTopicStates, CardTopicStates {
  connection: ConnectionState;
  dock: DockState;
  main: MainState;
  ui: UiState;
  settings: SettingsState;
  /** Alarms that ring, were missed, or are set. */
  alarms: AlarmsState;
  /** The pull requests of the Pickles in the dock. */
  github: GithubState;
  /** Only with a presenter: news of the mailbox. The mailbox itself is the Hub's. */
  inbox: InboxState;
  /** Only with a presenter: stored credentials about to be used. */
  vault: VaultState;
  /** For a page that speaks and draws for the main agent itself, when no native helper does (see `voice`). */
  presentation: PresentationState;
  voice: VoiceState;
  plugins: PluginsState;
  connectors: ConnectorsState;
  mcp: McpState;
  githubConnector: GithubConnectorState;
  memory: MemoryState;
  remote: RemoteTopicState;
  /** Apart from `remote`, because it is long. */
  remoteActivity: RemoteActivityState;
  accounts: AccountsTopicState;
  permissions: PermissionsState;
  onboarding: OnboardingState;
}

export type SessionTopic = `session/${string}`;
/** `draft/<session id>`, or `draft/main` for the main conversation. */
export type DraftTopic = `draft/${string}`;
/** What pages keep for one display, by the shell's name for it. It survives a restart. */
export type DisplayTopic = `display/${string}`;
/** What a turn shows on one display, by the helper's name for it. Null while the voice is off or that display is not connected. */
export type OverlayTopic = `overlay/${string}`;
export type Topic = keyof FixedTopicStates | SessionTopic | DraftTopic | DisplayTopic | OverlayTopic | MeetingTopic | WindowTopic;

export type TopicState<T extends Topic> =
  T extends keyof FixedTopicStates ? FixedTopicStates[T]
    : T extends SessionTopic ? SessionState
      : T extends DraftTopic ? DraftState
        : T extends DisplayTopic ? DisplayState
          : T extends OverlayTopic ? OverlayState | null
            : T extends MeetingTopic ? MeetingState
              : T extends WindowTopic ? WindowState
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
  /** Sessions were listed at least once since client-core started, or the Host is connected and has not listed them for four seconds. */
  everLoaded: boolean;
  /**
   * The Host this client starts itself, for the status panel. Absent when it only attaches to one. `running` says that the process
   * listens; `status` says whether it can be used.
   */
  service?: HostServiceState;
  host: { buildId?: string; runId?: string; lifetime?: "app" | "background"; protocolVersion?: string } | null;
}

export type HostFailureCause =
  /** Files of Picky are not where they belong: it has to be installed again. */
  | "filesMissing"
  | "nodeUnsupported"
  /** Another program has the port. */
  | "portInUse"
  /** Windows keeps the port for itself: no program can be quit to free it. */
  | "portReserved"
  | "launchFailed"
  | "repeatedCrash"
  /** Somebody asked it to stop. */
  | "hostStopped"
  | "otherHostRunning";

export interface HostFailure {
  cause: HostFailureCause;
  /** For a log. The pages have words of their own for each cause. */
  message: string;
  restartAttempts: number;
  lastExitCode?: number;
  port?: number;
  /** With `portInUse`, a moment later than the rest and only when the system named it: the program to quit. */
  portOwner?: { pid: number; name: string };
  /** The Node or the agentd folder is one a developer named or checked out, so `message` is for the user: no install can mend it. */
  isDevelopment?: true;
  /** Who holds the support folder. With `lifetime: "background"` the user may have it stopped (`host.stopOther`); any other ends with its own app. */
  holder?: { pid?: number; lifetime?: "app" | "background"; buildId?: string };
}

export type HostServiceState =
  | { status: "stopped" }
  | { status: "starting" }
  | { status: "running"; pid: number; port: number }
  /** Worth showing from the second attempt on. */
  | { status: "restarting"; attempt: number; delayMs: number }
  /** It is not started again by itself. */
  | { status: "failed"; failure: HostFailure };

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
  /** The next timed message. */
  nextScheduledAt?: string;
  /** Scheduled jobs that will hand their instructions to this Pickle. One whose time has passed may still be among them. */
  cronRuns?: CronRun[];
}

/** The next run of one job. `schedule` is absent for a one-time run. */
export interface CronRun {
  id: string;
  name: string;
  nextRunAt: string;
  schedule?: string;
  once?: boolean;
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
  | "archivedAt" | "pinned" | "lastRequest" | "asyncWorkSummary" | "fastMode" | "fastModeSupported" | "runtimeRecovery" | "promptCache" | "agentCycle";

/**
 * The working line, with the holds that keep it from flickering already in it: a page draws what is here and keeps no time of its own but the
 * retry's countdown and the hover's clock. Absent words are the page's: "thinking", "read the skill …", "delegated to …".
 */
export interface PresenceLine {
  phase:
    | "thinking" | "writing" | "preparing" | "readingFile" | "editingFile" | "writingFile" | "working" | "workCompleted" | "workFailed"
    | "retrying" | "waitingForNetwork" | "waitingForInput";
  /** Shown as it is: a file's name, a command's title, the provider's own words. */
  detail?: string;
  /** Behind a file's name. */
  path?: string;
  skill?: string;
  agents?: string[];
  attempt?: number;
  maxAttempts?: number;
  /** Until then "retrying" counts down. */
  retryAt?: string;
  /** When the turn began. One turn keeps one wording of "writing". */
  startedAt?: string;
}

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
  /** A rewind just removed this many messages of the user and can still be undone (`session.rewindUndo`). */
  rewindUndo?: { removedMessageCount: number };
  /** Grows when the Pickle's slash commands and autocomplete triggers may have changed: an open composer asks for them again. */
  resourcesRevision?: number;
  /** The last message this device showed to its end (`session.readThrough`), also after a restart. */
  readThrough?: string;
  /** Live only: gone when the connection is. */
  presence: { writing: boolean; preparingTool: boolean; retry: SessionRetry | null; line?: PresenceLine | null };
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
  activityCard: MainActivityCard;
  /** A turn is under way. */
  busy: boolean;
  /** This app's own questions come before the agent's; `main.answer` answers either. */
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

export interface SettingsState {
  /** The settings the primary daemon owns, by their `picky settings` names (`mainAgent.model`). Null until it sent them. */
  core: { revision: number; values: Record<string, unknown>; unsetKeys: string[] } | null;
  /**
   * The settings the Host keeps in `settings.json`, by their names there (`ttsProvider`). Null until it sent them, and for good beside
   * a Mac app, which keeps them itself. `file: "unreadable"`: these are defaults and no change is taken. A key's value is never here,
   * only whether it is set.
   */
  app: { revision: number; file: AppSettingsSnapshotEvent["file"]; values: Record<string, unknown>; secrets: AppSettingsSnapshotEvent["secrets"] } | null;
  /** Both in one record: no name is in both. `settings.change` takes the same names. */
  values: Record<string, unknown>;
  /**
   * Where the pages load the image files of `uiTheme` from, by slot. A slot whose file cannot be drawn is missing, and shows Picky's own
   * image; a `symbol` has no file.
   */
  themeImages: Record<string, string>;
  /** A change waits for the next start of Picky, which has to read it as it starts. */
  requiresRestart?: true;
  /** Changes that waited for the Host and were refused then, the newest last: the Host's value is back. `value` is what was refused; ids only grow. */
  refused?: Array<{ id: number; code: string; message: string; value?: unknown }>;
}

/** What a speech service said to a stored key. */
export type KeyCheck = { result: "connected"; milliseconds: number } | { result: "invalidKey" | "rateLimited" } | { result: "failed"; status?: number };

export interface VoiceState {
  /** Off, no key and no microphone is heard and nothing is said. */
  status: "on" | "off";
  /** `noHelper`: the native helper is not running, or starts again. `noPresenter`: this client does not show the user anything. */
  offReason: "noHelper" | "noPresenter" | null;
  /** The spoken request under way. */
  phase: "idle" | "preparing" | "recording" | "finalizing";
  /** Words for a composer. They are added to its draft. `problem` is for the user and stays until the next `voice.dictate`. */
  composer: { draftId: string; phase: VoiceState["phase"]; problem?: string } | null;
  /** What the user chose for single displays, for the next request only. The others follow the setting. */
  displayOverrides: Record<string, "included" | "excluded">;
  /** The shortcuts are asleep while the user records a new one. */
  keysPaused: boolean;
  /** Grows when a press of the talk key takes the floor: an open Quick Input closes. */
  presses: number;
}

export interface DraftState {
  text: string;
  /** Absolute paths. */
  attachments: string[];
  replyTo: PickyReplyReference | null;
  /** Grows with every accepted change. A change names the revision it was typed on, so two pages cannot overwrite each other. */
  editorRevision: number;
}

export interface AlarmsState {
  /** Soonest first. */
  alarms: Alarm[];
}

export interface InboxState {
  loaded: boolean;
  /** Arrived and not opened yet. */
  newCount: number;
  /** Items that arrived within the last seconds, newest last: the dock's row for them. It goes by itself, or with `inbox.dismissArrival`. */
  arrivals: InboxItemSummary[];
  /** How many came before the newest one while the row was up, also those that `arrivals` has no room for. */
  otherArrivals: number;
}

export interface VaultState {
  /**
   * Each waits until its `firesAt`, then the credential is used. The page that shows one says so at once with
   * `vault.acknowledgeNotice`: a use that nobody shows is refused.
   */
  notices: VaultNotice[];
}

export type GithubPullRequestDetail = Omit<GithubPullRequestDetailEvent, "id" | "protocolVersion" | "timestamp" | "type" | "commandId" | "sessionId">;
export type GithubResponseStyle = GithubResponseStylesUpdatedEvent["styles"][number];

export interface GithubSession {
  pullRequests: GithubPullRequestSummary[];
  /** What the user unlinked from this Pickle and can link again. */
  unlinked: GithubSessionPullRequests["unlinked"];
  /** News the user has not looked at: the blue dot. */
  unread: boolean;
  /** Threads and CI jobs, once `github.openDetail` asked for them. */
  detail?: GithubPullRequestDetail;
}

export interface GithubState {
  /** The "watch pull requests" switch. Off, there is no news. */
  watching: boolean;
  /** The ways a Pickle can be told to respond. */
  styles: GithubResponseStyle[];
  sessions: Record<string, GithubSession>;
}

type HostEvent<T extends EventEnvelope["type"]> = Omit<Extract<EventEnvelope, { type: T }>, "id" | "protocolVersion" | "timestamp">;
type EachHostEvent<T extends EventEnvelope["type"]> = T extends unknown ? HostEvent<T> : never;

export interface PresentationEvent {
  /** Grows by one with every event. */
  seq: number;
  event: EachHostEvent<
    | "pointerOverlayRequested" | "annotationOverlayRequested" | "mainNarrationChunk" | "mainVisualNarrationSegmentPrepared"
    | "mainVisualNarrationSegmentSentence" | "mainVisualNarrationSegmentCommitted" | "quickReply" | "mainTurnSettled">;
}

/**
 * What the main agent says and draws, in order. The page takes the events it has not seen and says how far it got with
 * `presentation.acknowledge`, which removes them. One that nobody takes within a few seconds is dropped.
 */
export interface PresentationState {
  /** A presenter is there. Without one the Host sends no such events. */
  attached: boolean;
  events: PresentationEvent[];
}

export interface DisplayState {
  /** Under names the pages choose. */
  values: Readonly<Record<string, unknown>>;
}

export type PickySlashCommand = Extract<EventEnvelope, { type: "slashCommandsSnapshot" }>["commands"][number];
export type SessionRuntimeOptions = Omit<Extract<EventEnvelope, { type: "sessionRuntimeOptionsSnapshot" }>, "id" | "protocolVersion" | "timestamp" | "type" | "sessionId" | "requestId">;
export type ToolDetail = Pick<Extract<EventEnvelope, { type: "toolHistoryDetailResult" }>, "status" | "text" | "structuredResult" | "details" | "nextCursor" | "reason" | "attachmentsOmitted">;

/** A file a conversation names. */
export interface ConversationFile {
  /** Reads the file: `file.read`, or `GET /files/<fileId>` on the loopback page server. Until client-core ends or forgets it. */
  fileId: string;
  kind: RemoteFileKind;
  name: string;
  path: string;
  size: number;
  modifiedAt?: string;
  /** For an image, from its content. */
  mime?: string;
  /** For an image whose beginning says it: how large it is drawn, turned as the camera was held. */
  pixels?: { width: number; height: number };
  /** The beginning of a text or Markdown file. */
  text?: string;
  truncated?: boolean;
}

export type ShellWindow =
  /**
   * `itemId`: an inbox item, a meeting, or on `integrations` the response style whose editor opens, `atMs` a place in that meeting's recording. `section`: of the settings, as a `picky://settings/<section>`
   * link names it. `dialog`: one that opens over whatever page is shown.
   */
  | { kind: "hub"; page?: string; itemId?: string; section?: string; atMs?: number; dialog?: "feedback" }
  /** `show`: the uncommitted changes, or the whole branch. Without it the window picks what has changes, else the files. */
  | { kind: "review"; sessionId: string; show?: "uncommitted" | "branch" }
  /** A tab for the message, or for the answer of a subagent's run. `noRoom`: it opened because there was no room beside the card. */
  | { kind: "report"; sessionId: string; messageId?: string; path?: string; run?: { invocationId: string; runId: number }; noRoom?: true }
  /** The calls that started in `[start, end)`: a turn. Without both the whole conversation. */
  | { kind: "toolHistory"; sessionId: string; toolCallId?: string; start?: string; end?: string }
  /** `at`: where the user asked for it, in the points of the helper (global, y growing upward). */
  | { kind: "quickInput"; at?: { x: number; y: number } };

/* Commands ----------------------------------------------------------------------------------------------------------------- */

type OnSession<Extra = unknown> = { sessionId: string } & Extra;
type Placement = { kind: "before" | "after"; anchorId: string } | { kind: "end" };
type OnPullRequest<Extra = unknown> = OnSession<{ repo: string; number: number } & Extra>;
/** The draft's lines and the cursor in them, in UTF-16 units. `force`: the user asked for suggestions without a trigger. */
type AutocompleteText = { lines: string[]; cursorLine: number; cursorCol: number; force?: boolean };
export type SettingChange = { path: string[]; value: unknown } | { path: string[]; remove: true };
/** The meeting or the inbox item a message is about. The agent reads it by its id; the conversation shows the title, cut to 200 characters. */
export type MessageSubject = { id: string; title: string };
type Done = null;

/** Every command: its arguments and what a successful result carries. */
export interface PageCommands extends StatisticsPageCommands, VaultPageCommands, HubHomeCommands, PluginCommands, IntegrationCommands, MemoryCommands, RemoteCommands, DocumentCommands, MeetingSideCommands, MainAgentCommands, AccountCommands, OnboardingCommands, ShellCommandCommands, LinkIconCommands, FolderExistCommands, CardCommands, AttentionCommands {
  /**
   * Can take a minute: the Host holds a command while a sleeping Pickle starts. `!` and slash commands other than skills are
   * acknowledged when they have finished, so after that minute they count as accepted. `reviewComments`: how many line comments of a
   * review the text holds, which only the review window knows; they are counted once the message was delivered. `aside`: not written in
   * a composer of the Pickle's card, so those go on sending (`CardMemory.sending`).
   */
  "session.send": { args: OnSession<{ kind: "followUp" | "steer"; text: string; attachments?: string[]; replyTo?: PickyReplyReference; inboxItem?: MessageSubject; reviewComments?: number; aside?: boolean }>; result: Done };
  /**
   * Refused with the outcome (`blocked_cleanup`, `blocked_delivery`, `stale`, ...) when background work did not stop. Nothing left to
   * stop is a success.
   */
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
  "session.cycleModel": { args: OnSession<{ direction: "forward" | "backward" }>; result: Done };
  "session.cycleThinking": { args: OnSession; result: Done };
  /** What the model picker offers. It wakes a sleeping Pickle, as every question to its runtime does. */
  "session.runtimeOptions": { args: OnSession; result: SessionRuntimeOptions };
  /** Which models every picker lists. Refused with `picky_model_scope_conflict` when it changed since `expectedRevision`. */
  "models.setScope": { args: { mode: "all" | "exact"; patterns?: string[]; expectedRevision: string }; result: Done };
  /** Kept until they change; see `resourcesRevision`. */
  "session.slashCommands": { args: OnSession; result: { commands: PickySlashCommand[] } };
  "session.autocomplete.capabilities": { args: OnSession; result: { triggerCharacters: string[] } };
  /** `cancel` it when the text or the cursor moved on. client-core knows the `generation` itself; one that is given is not used. */
  "session.autocomplete.query": { args: OnSession<AutocompleteText & { generation?: number }>; result: { generation: number; prefix?: string; items: PickyAutocompleteItem[] } };
  /** `generation`, `item` and `prefix` as the query gave them. Refused with `stale_autocomplete_generation` when the Pi session changed: ask again. */
  "session.autocomplete.apply": {
    args: OnSession<AutocompleteText & { generation: number; item: PickyAutocompleteItem; prefix: string }>;
    result: { lines: string[]; cursorLine: number; cursorCol: number };
  };
  /** Refused with `busy` while a turn runs. The compaction itself shows in the conversation. */
  "session.compact": { args: OnSession; result: Done };
  "session.rewindTargets": { args: OnSession; result: { targets: PickyRewindTarget[] } };
  /** A message that leaves the conversation goes to the end of the Pickle's draft. `rewindUndo` says whether it can be undone. */
  "session.rewind": { args: OnSession<{ entryId: string }>; result: Done };
  /** Takes the message out of the draft again unless the user changed it. */
  "session.rewindUndo": { args: OnSession; result: Done };
  /** After a send was refused with `workingDirectoryMissing`: makes the folder again, or moves the Pickle to `cwd`. */
  "session.recoverFolder": { args: OnSession<{ cwd?: string }>; result: Done };
  /** One page of a call's saved input or output; the next one with `cursor`. It wakes no Pickle. */
  "session.toolDetail": { args: OnSession<{ toolCallId: string; part: "arguments" | "result"; cursor?: string }>; result: ToolDetail };
  /** `owner` and `taskId` of a root task in `backgroundTasks`. Refused with `taskChanged` when that very task is not there any more. */
  "session.task.cancel": { args: OnSession<{ owner: AsyncTaskOwner; taskId: string }>; result: Done };
  /** The task with everything below it. */
  "session.task.detail": { args: OnSession<{ owner: AsyncTaskOwner; taskId: string }>; result: { tasks: SessionListItems["backgroundTasks"][] } };
  "session.setNotify": { args: OnSession<{ channel: "main" | "system" | "marksUnread"; enabled: boolean }>; result: Done };
  "session.queue.remove": { args: OnSession<{ itemId: string }>; result: Done };
  /** An item that arrived cut also needs the `editToken` of `session.item`, else it is refused with `cutItem`: the edit replaces the whole text. */
  "session.queue.edit": { args: OnSession<{ itemId: string; text: string; editToken?: string }>; result: Done };
  "session.queue.sendNow": { args: OnSession<{ itemId: string }>; result: Done };
  "session.queue.clear": { args: OnSession<{ kind: "steering" | "followUp" | "all" }>; result: Done };
  /**
   * Moves queued messages to the end of the draft, in full, and empties the queue. Refused with `queuedImages` when one carries
   * screen images, which a draft cannot hold.
   */
  "session.queue.toDraft": { args: OnSession<{ kind: "steering" | "followUp" | "all" }>; result: Done };
  "session.schedule": { args: OnSession<{ text: string; delayMs: number; attachments?: string[]; replyTo?: PickyReplyReference }>; result: Done };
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
  /**
   * After a failure. `continue` asks the Pickle to go on, so finished tools do not run twice. `resend` sends the last request again, for
   * one that never reached the model; refused with `notFound` when there is none.
   */
  "session.retry": { args: OnSession<{ how: "continue" | "resend" }>; result: Done };
  /** What continues the Pickle's Pi session in a terminal of this computer. Refused with `notFound` when it has none yet. */
  "session.resumeCommand": { args: OnSession; result: { command: string } };
  /** The conversation was shown to the end of this message. */
  "session.readThrough": { args: OnSession<{ messageId: string }>; result: Done };
  "session.finalAnswer": { args: OnSession; result: { text: string } };
  /** With `query`, those whose title, folder, status, summary, answer, or links contain it, ignoring case. */
  "archive.list": { args: { after?: string; limit?: number; query?: string }; result: { rows: ArchivedRow[]; version: number; next: string | null } };
  /** Every archived Pickle, one after another. What could not be deleted stays and is named. */
  "archive.deleteAll": { args: Record<string, never>; result: { deleted: number; failed: Array<{ sessionId: string; error: CommandFailure }> } };
  /**
   * `firstMessage` says what became of `text`. The Pickle exists either way, so a page must not create it again. An uncertain
   * failure of the command itself means the Pickle may appear in the dock. A page that names it (`sessionId`, `session-<uuid>`)
   * can recognise it then, and can open `session/<id>` at once: it is `loading` until the Pickle is there.
   */
  "pickle.create": {
    args: { sessionId?: string; cwd?: string; text?: string; attachments?: string[]; newWorktree?: boolean; dockGroupId?: string };
    result: { sessionId: string; firstMessage: "none" | "sent" | CommandFailure };
  };
  "pickle.duplicate": { args: OnSession<{ newSessionId?: string }>; result: { sessionId: string } };
  "dock.createGroup": { args: { groupId: string; name?: string; memberIds?: string[]; colorRaw?: number }; result: Done };
  "dock.renameGroup": { args: { groupId: string; name: string }; result: Done };
  "dock.setGroupColor": { args: { groupId: string; colorRaw: number }; result: Done };
  "dock.setGroupCollapsed": { args: { groupId: string; isCollapsed: boolean }; result: Done };
  "dock.removeGroup": { args: { groupId: string }; result: Done };
  /**
   * Archives the members one after another, then removes the group. When one cannot be archived the group stays, with that one and the
   * ones after it. `mode` as for `session.archive`.
   */
  "dock.archiveGroup": { args: { groupId: string; mode?: "continue" | "stopThenArchive" }; result: Done };
  "dock.addToGroup": { args: { groupId: string; sessionIds: string[] }; result: Done };
  "dock.removeFromGroups": { args: { sessionIds: string[] }; result: Done };
  "dock.moveSession": { args: OnSession<{ groupId?: string; placement: Placement }>; result: Done };
  "dock.moveGroup": { args: { groupId: string; placement: Placement }; result: Done };
  "folders.pin": { args: { cwd: string }; result: Done };
  "folders.unpin": { args: { cwd: string }; result: Done };
  "folders.reorderPinned": { args: { cwds: string[] }; result: Done };
  "folders.removeRecent": { args: { cwd: string }; result: Done };
  "folders.forgetFrequent": { args: { cwd: string }; result: Done };
  /** "Try again" after `connection.service` failed. Nothing happens in any other state. These two are refused with `noService` where this client starts no Host. */
  "host.retry": { args: Record<string, never>; result: Done };
  /** The user agreed that another Picky's background work stops: it is stopped, then this client's Host starts. Only for `otherHostRunning`. */
  "host.stopOther": { args: Record<string, never>; result: Done };
  /** The Host's error log in the file manager, or the folder of the logs while there is none. */
  "host.showLogs": { args: Record<string, never>; result: Done };
  "main.send": { args: { text: string; attachments?: string[]; replyTo?: PickyReplyReference; meeting?: MessageSubject; inboxItem?: MessageSubject }; result: { contextId: string } };
  /** One main message in full. */
  "main.message": { args: { messageId: string }; result: MainMessage };
  "main.abort": { args: Record<string, never>; result: Done };
  "main.answer": { args: { requestId: string; value?: unknown }; result: Done };
  "main.new": { args: Record<string, never>; result: Done };
  "main.controlTask": { args: { taskId: string; action: "stop" | "resume" }; result: Done };
  "main.resolveDelegation": { args: { decisionId: string; choice: "pickle" | "task" | "cancel" }; result: Done };
  /**
   * One question to the Host's repository service. The document may itself describe a failure (`notGitRepository`, ...). It can be
   * many megabytes: it then arrives in parts, between other messages, and `cancel` stops it also while it arrives.
   */
  "repository.query": { args: { cwd: string; query: { kind: string; [key: string]: unknown } }; result: { document: unknown; fingerprint: string; /** Of the document's text. */ bytes: number } };
  /** Whether the answer would be another one: compare with the `fingerprint` of the document held. */
  "repository.fingerprint": { args: { cwd: string; query: { kind: string; [key: string]: unknown } }; result: { fingerprint: string } };
  /** Runs to its end, also when the page goes away. */
  "repository.remote": { args: { cwd: string; action: "push" | "pull" }; result: { exitCode: number; output: string } };
  /**
   * What a file is that the conversation names (`sessionId`, or `main`): a link in a message, a tool's path, an artifact, a changed
   * file. Anything else is refused with `notReferenced`.
   */
  "file.describe": { args: OnSession<{ path: string }>; result: ConversationFile };
  /** Which of these files are still there, for a list of them: `false` for one that is gone or that the conversation does not name. */
  "file.exist": { args: OnSession<{ paths: string[] }>; result: { exist: Record<string, boolean> } };
  /** One part, from `offset` to `next`. Refused with `fileChanged` when the file was written since `file.describe`. */
  "file.read": { args: { fileId: string; offset: number }; result: { base64: string; size: number; next: number | null } };
  "alarm.dismiss": { args: { alarmId: string }; result: Done };
  "alarm.snooze": { args: { alarmId: string; minutes: number }; result: Done };
  "inbox.dismissArrival": { args: { itemId: string }; result: Done };
  "inbox.markOpened": { args: { itemId: string }; result: Done };
  "vault.acknowledgeNotice": { args: { noticeId: string }; result: Done };
  "vault.resolveNotice": { args: { noticeId: string; action: "cancel" | "useNow" }; result: Done };
  /** A shown card wants the newest state of its pull request. It reads no news. */
  "github.refresh": { args: OnSession; result: Done };
  /** The pull request popover opened: the news counts as seen, and `detail` is kept fresh until `github.closeDetail`. */
  "github.openDetail": { args: OnPullRequest; result: Done };
  "github.closeDetail": { args: OnPullRequest; result: Done };
  /** What is left out stays as it is; without `on` a pause stays a pause. */
  "github.setAutoManage": { args: OnPullRequest<{ on?: boolean; styleId?: string; note?: string }>; result: Done };
  "github.unlink": { args: OnPullRequest; result: Done };
  "github.relink": { args: OnPullRequest; result: Done };
  /** A style or a one-off text, not both; with neither the pull request's own style. */
  "github.handOff": { args: OnPullRequest<{ styleId?: string; instruction?: string }>; result: Done };
  /** The user looked at the news on GitHub. */
  "github.dismissActivity": { args: OnPullRequest; result: Done };
  /** `headSha` is the commit the user confirmed. `ok: false` is GitHub's own refusal, with its words. */
  "github.action": {
    args: OnPullRequest<{ kind: "merge" | "enableAutoMerge" | "disableAutoMerge" | "updateBranch" | "addReviewer"; method?: "merge" | "squash" | "rebase"; headSha?: string; deleteBranch?: boolean; rebase?: boolean; login?: string }>;
    result: { ok: boolean; message?: string };
  };
  /** Every event up to `through` was taken. */
  "presentation.acknowledge": { args: { through: number }; result: Done };
  /** Without `value` the name is forgotten. One display holds 64 KiB. */
  "display.set": { args: { display: string; key: string; value?: unknown }; result: Done };
  /** These need a desktop shell and are refused with `noShell` in a browser. */
  /** A window of a Pickle that does not exist opens nothing. Asked again for one that is open, it comes to the front and gets the request. */
  "shell.openWindow": { args: { window: ShellWindow }; result: Done };
  /** A `picky://` link in a text. Refused with `notFound` when it names nothing, or a Pickle: what an agent wrote opens no card. */
  "shell.openLink": { args: { url: string }; result: Done };
  "shell.openUrl": { args: { url: string }; result: Done };
  /** A file the conversation names, as for `file.describe`, in its own program or in the file manager. */
  "shell.openFile": { args: OnSession<{ path: string; reveal?: boolean }>; result: Done };
  /** `use` words the dialog as the Mac does; without it the dialog only asks for a folder. */
  "shell.chooseFolder": { args: { startIn?: string; use?: "newPickle" | "continuePickle" }; result: { path: string | null } };
  /** One program, in the system's file dialog. */
  "shell.chooseProgram": { args: { startIn?: string }; result: { path: string | null } };
  "shell.readClipboard": { args: Record<string, never>; result: { text: string } };
  "shell.writeClipboard": { args: { text: string }; result: Done };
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
  /**
   * Changes settings by the names of `values`. Each part is saved whole or not at all, in the order the changes arrive, on the newest
   * settings: the last write wins, and changes of different fields both stay. Refused with the Host's code (`appSettingsInvalidValue`,
   * `appSettingsUnreadable`, ...). A path goes at most into a display's group inside a setting; `remove` takes an optional field out.
   */
  "settings.change": { args: { changes: SettingChange[] }; result: Done };
  /**
   * Stores the API key of a speech service in the system's secret store; an empty one deletes it. No page ever gets a key back: `settings`
   * says whether one is set. Refused with `appSecretUnavailable` where the store did not take it.
   */
  "settings.storeKey": { args: { account: Extract<AppSettingsCommand, { type: "writeAppSecret" }>["account"]; key: string }; result: Done };
  /**
   * A typed request with the screens the user looks at, for the armed Pickle, or for the main agent when none is armed or `sessionId` is
   * null. Refused with `notDelivered`: the text is still the user's. `withScreens` is false when there was no helper to ask.
   */
  "quickInput.submit": { args: { text: string; sessionId?: string | null; replyTo?: PickyReplyReference }; result: { withScreens: boolean } };
  /**
   * Sends a second of silence to the speech service with the stored key. `failed` without a status: no answer came. Refused only when
   * the key itself could not be asked for.
   */
  "voice.checkKey": { args: { provider: "groq" | "openai"; model: string; baseUrl: string }; result: KeyCheck };
  /** The panel opened: an armed Pickle gets ready. */
  "quickInput.opened": { args: Record<string, never>; result: Done };
  /** The stop pill or Escape. This and the ones below are refused with `voiceOff` while the voice is off. */
  "voice.stopTurn": { args: Record<string, never>; result: Done };
  /** Closes the reply; its work goes on. */
  "voice.dismissReply": { args: Record<string, never>; result: Done };
  "voice.dismissDrawings": { args: Record<string, never>; result: Done };
  /** The two buttons of the pill in `overlay/<display>.guide`. Nothing happens when no guide runs. */
  "voice.guideDone": { args: Record<string, never>; result: Done };
  "voice.guideStop": { args: Record<string, never>; result: Done };
  /** The overlay page tells how far the flight of `pointer` got. While `isHeldByDevice`, parked means that the mascot landed. */
  "voice.pointerParked": { args: { pointerId: string }; result: Done };
  "voice.pointerReturned": { args: { pointerId: string }; result: Done };
  "voice.pauseKeys": { args: { paused: boolean }; result: Done };
  /** Null goes back to the setting. */
  "voice.chooseDisplay": { args: { display: string; choice: "included" | "excluded" | null }; result: Done };
  /** The microphone button of a composer. Refused with `busy` while another input is heard. `stop` and `cancel` also clear a `problem`. */
  "voice.dictate": { args: { action: "start" | "stop" | "cancel"; draftId?: string }; result: Done };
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
  /** The Host's own code when it refused, else one of `notConnected`, `noAnswer`, `invalid`, `notFound`, `archived`, `notArchived`, `staleDraft`, `cutItem`, `cancelled`, `busy`, `noShell`, `internal`, or one its command names. */
  code: string;
  message: string;
  /**
   * The command left for the Host and no answer came (a timeout or a lost connection): it may have been carried out. Nothing is
   * sent again by itself; the page shows that the outcome is unknown and the topics show what really happened.
   */
  uncertain: boolean;
  /** Why no answer came, where the page says it. */
  noAnswer?: "timeout" | "disconnected";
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
  /** Nobody waits for the answer any more. It ends a command that only asks something; any other runs to its end. */
  | { type: "cancel"; id: string };

export type CoreToPage =
  | { type: "snapshot"; topic: Topic; revision: number; state: unknown }
  | { type: "patch"; topic: Topic; baseRevision: number; revision: number; ops: PatchOp[] }
  | { type: "result"; id: string; outcome: CommandOutcome }
  /** The page sent something client-core cannot read. */
  | { type: "invalid"; message: string }
  /** A slice of the JSON text of one larger message. Parts of one `id` arrive in order and join at `final`; other messages may come between. */
  | { type: "part"; id: number; text: string; final: boolean };
