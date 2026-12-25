/**
 * client-core: the one process of the desktop client that holds the Host connection and the client's state. It folds what the
 * Host sends, answers pages through the page protocol (`page/protocol.ts`), and is the only writer of every store.
 */
import { sectionValue } from "@src/domain/session-projection-reducer";
import { access } from "node:fs/promises";
import { parse } from "node:path";
import type { AppSettingsSnapshotEvent } from "@src/host/app-settings-protocol";
import type { PickyExtensionUiRequest } from "@src/protocol";
import { runCommand } from "./commands";
import { resourcesKey } from "./commands/composer";
import { MEETING_TIMEOUT_MS, readMeeting, readTranscript } from "./commands/meetings";
import { isArchived, SESSION_COMMAND_TIMEOUT_MS, type CommandContext, type HostService } from "./commands/context";
import { DebugChannel } from "./debug/debug-channel";
import { Desktop } from "./desktop/desktop";
import type { ShellCommand } from "./desktop/shell-command";
import { DocumentSide } from "./documents/side";
import { Drafts, MAIN_DRAFT_ID } from "./drafts";
import { FileAccess, type Conversation } from "./files";
import { AlarmRings } from "./fold/alarm-rings";
import { Accounts } from "./fold/accounts";
import { Dock } from "./fold/dock";
import { HubRecords } from "./fold/hub-records";
import { HubHome, type HubHomeTopic } from "./fold/hub-home";
import { MeetingsSide, type MeetingSideTopic } from "./meetings/side";
import { MainConversation } from "./fold/main-conversation";
import { NoticeBoards } from "./fold/notice-boards";
import { Onboarding } from "./fold/onboarding";
import { Permissions } from "./fold/permissions";
import { liveLine, PresenceLines } from "./fold/presence-line";
import { RewindUndo } from "./fold/rewind-undo";
import { sessionList, sessionView } from "./fold/session-view";
import { metaOf, Sessions, type RemovalReason } from "./fold/sessions";
import { SlashCommands } from "./fold/slash-commands";
import { UnreadMarks, type Mark } from "./fold/unread";
import { PhoneDictation } from "./extensions/phone-dictation";
import { Extensions, type ExtensionTopic } from "./extensions/side";
import { WarmHints } from "./fold/warm-hints";
import type { HostEndpoint, VerifyHost } from "./host/connection-info";
import { HostCommandError } from "./host/errors";
import { HostClient, type HostClientTiming, type HostFrame } from "./host/host-client";
import { HostControl } from "./host/host-control";
import { registrationFor } from "./host/registration";
import { errorMessage, silentLog, type Log } from "./log";
import { GroqAudioBudget, groqUsageFile } from "./meeting-transcription/groq-budget";
import { NoticeDesk, type Presenter } from "./notices";
import type { ConnectionState, FixedTopicStates, HostConnectionStatus, HostServiceState, SessionState, Topic } from "./page/protocol";
import type { NativeEvents, NativePort } from "./native/port";
import { Presentation } from "./presentation";
import { Settings } from "./settings";
import { SettingsDelivery } from "./settings-delivery";
import type { ShellEvents, ShellPort, ShellVault } from "./shell/port";
import { memoryStores, type ClientStores } from "./stores";
import type { ThemeImages } from "./theme-images";
import { PageConnection, type PageTransport } from "./topics/page-connection";
import { TopicHub } from "./topics/topic-hub";
import { CardMemories } from "./card-memory";
import { UiSelection } from "./ui-state";
import { readEdgeEndpoint } from "./voice/edge-voice";
import { HostSecrets } from "./voice/host-secrets";
import { systemClock } from "./voice/ports";
import type { SessionPresence } from "./voice/turn-runtime";
import { VoiceHostLink } from "./voice/voice-host";
import { VoiceSide, type VoiceSideOptions } from "./voice/voice-side";

/** One stuck session must not make its neighbours reconnect again and again. */
const STALL_RECONNECT_INTERVAL_MS = 30_000;
/** A quit waits this long for changes of the settings that are on their way to the Host. */
const SETTINGS_SAVE_WAIT_MS = 5_000;
/** `initialSnapshotWatchdogNanoseconds`: a list that is late does not hide the dock for longer (P21-097). */
const LOADING_MS = 4_000;
/** How long a presenter has to say that it took a notice. */
const NOTICE_ACKNOWLEDGE_MS = 10_000;

export interface ClientCoreOptions {
  supportDir: string;
  /** See `HostClientOptions.expectedBuildId`. */
  expectedBuildId?: string;
  /** See `HostClientOptions.verifyHost`. */
  verifyHost?: VerifyHost;
  stores?: ClientStores;
  /**
   * Whoever shows this client's notices, narration, and overlays, when it is there from the start; `attachPresenter` for one that
   * comes and goes. With one, client-core registers as a desktop client and takes a finished Pickle's notice away from every other
   * route the Host has for it. See `host/registration.ts` for what is limited without.
   */
  presenter?: Presenter;
  /** The desktop shell this process belongs to. It reports through `shellEvents`. */
  shell?: ShellPort & Partial<ShellVault>;
  /** Tests replace what reaches out of this process: the services, the clock, the keys. */
  voice?: Partial<Pick<VoiceSideOptions, "clock" | "secrets" | "environment" | "makeVoice" | "makeTranscriber">>;
  /** The system's languages, best first. */
  systemLanguages?(): readonly string[];
  /** The folder with the sample pages of the first-run setup. */
  samplePages?: string;
  /**
   * `PICKY_FORCE_PERMISSIONS_MISSING=1` shows setup as if nothing were allowed. `PICKY_SKIP_ONBOARDING=1` leaves setup out and holds nothing
   * back, for checks on the mock runtime, which has no model. Default: this process's.
   */
  environment?: NodeJS.ProcessEnv;
  /**
   * Hand the dock layout this client last saw, or an empty one, and an empty folder list to a Host that has none, without which it refuses every change. The Host takes
   * only the first copy it is offered, so this is off unless the embedder knows that no Picky.app has a real one to hand over: the
   * Windows shell, the demo, and tests on their own Host.
   */
  seedHostStores?: boolean;
  /** Whoever starts this client's own Host (`launcher/`). It reports through `hostServiceChanged`. */
  hostService?: HostService;
  /** The `picky` command of the user's terminals, for the one client that may install it. */
  shellCommand?: ShellCommand;
  timing?: Partial<HostClientTiming> & { recoveryDeadlineMs?: number; sessionCommandMs?: number; noticeAcknowledgeMs?: number; archiveUndoMs?: number; permissionPollMs?: number; loadingMs?: number };
  log?: Log;
}

/** Not on a drive that is only away: Windows says "no such file" for everything on an unplugged or disconnected one. */
async function isMissing(path: string): Promise<boolean> {
  const exists = (what: string): Promise<boolean> => access(what).then(() => true, (error: NodeJS.ErrnoException) => error.code !== "ENOENT");
  return !(await exists(path)) && await exists(parse(path).root || ".");
}

/** The topics of one name that no side of its own serves (`HubHome`, `MeetingsSide`, `Extensions`). */
type OwnTopic = Exclude<keyof FixedTopicStates, HubHomeTopic | MeetingSideTopic | ExtensionTopic>;
/** Of the topics that are left when the sides have taken theirs, only these have no id. */
const isOwnTopic = (topic: Exclude<Topic, HubHomeTopic | MeetingSideTopic | ExtensionTopic>): topic is OwnTopic => !topic.includes("/");

interface RewoundFrame {
  sessionId: string;
  editorText?: string;
  removedIds: string[];
  removedMessageCount?: number;
  undoAvailable?: boolean;
}

export class ClientCore {
  /** The Host's lifecycle, for the shell. No page command reaches it. */
  readonly hostControl: HostControl;
  /** What a shell tells client-core. */
  readonly shellEvents: ShellEvents;
  /** What the owner of the native helper tells client-core. */
  readonly nativeEvents: NativeEvents;
  /** For the bridges that serve files to pages. */
  readonly files: FileAccess;
  get themeImages(): Pick<ThemeImages, "file"> { return this.settings.themeImages; }
  private readonly log: Log;
  private readonly host: HostClient;
  private readonly stores: ClientStores;
  private readonly sessions: Sessions;
  private readonly dock: Dock;
  private readonly main = new MainConversation(() => this.hub.touch("main"));
  /** For what of Picky has to ask the user itself: its questions come before the agent's. */
  readonly mainQuestions = this.main.questions;
  private readonly alarmRings: AlarmRings;
  private readonly ui: UiSelection;
  private readonly cards = new CardMemories(() => this.hub.touch("cards"));
  private readonly notices: NoticeDesk;
  private readonly boards: NoticeBoards;
  private readonly presentation: Presentation;
  private readonly hubRecords: HubRecords;
  private readonly unread: UnreadMarks;
  private readonly drafts: Drafts;
  private readonly rewindUndo = new RewindUndo();
  private readonly hubHome: HubHome;
  private readonly slashCommands: SlashCommands;
  private readonly presenceLines: PresenceLines;
  /** What each Pickle's slash commands depend on, as last seen. */
  private readonly resources = new Map<string, string>();
  private presenter?: Presenter;
  /** Absent without a shell. */
  private readonly desktop?: Desktop;
  private readonly warmHints: WarmHints;
  private readonly hub: TopicHub;
  private readonly pages = new Set<PageConnection>();
  private readonly active = new Set<string>();
  /** Pickles this client is creating that have no snapshot yet. */
  private readonly expected = new Set<string>();
  /** The ones asked for before this connection: its complete list has them, or they never were. */
  private expectedBefore: string[] = [];
  private readonly sessionWaiters = new Set<() => void>();
  /** Restores the Host was asked for and has not answered. */
  private readonly restoring = new Map<string, Promise<unknown>>();
  private readonly archiving = new Map<string, { at: string }>();
  private readonly loadingMs: number;
  private loadingTimer?: NodeJS.Timeout;
  private readonly context: CommandContext;
  private connection: ConnectionState = { status: "stopped", sessions: "pending", everLoaded: false, host: null };
  private readonly settings: Settings;
  private readonly delivery: SettingsDelivery;
  private readonly phoneDictation: PhoneDictation;
  /** Dictation, a phone's too, and meetings share the user's limits at Groq. */
  private readonly groqAudio: GroqAudioBudget;
  private readonly voice: VoiceSide;
  private readonly extensions: Extensions;
  private readonly documents: DocumentSide;
  private readonly meetings: MeetingsSide;
  private native?: NativePort;
  private readonly accounts: Accounts;
  private readonly permissions: Permissions;
  private readonly onboarding: Onboarding;
  private readonly debug: DebugChannel;
  private hasNative = false;
  /** A page can show waiting Vault uses. True until one was missed. */
  private showsVault = true;
  private language?: string;
  private seeded = { layout: false, folders: false };
  private lastStallReconnect = -Infinity;
  private readonly unusedEvents = new Set<string>();

  constructor(private readonly options: ClientCoreOptions) {
    this.log = options.log ?? silentLog;
    this.stores = options.stores ?? memoryStores();
    this.groqAudio = new GroqAudioBudget(groqUsageFile(options.supportDir), this.log);
    this.hostControl = new HostControl(options.supportDir, options.verifyHost);
    this.ui = new UiSelection(this.stores.selection);
    this.hub = new TopicHub((topic) => this.read(topic), (topic) => this.watched(topic), (topic) => this.left(topic));
    this.hubRecords = this.makeHubRecords();
    this.presenceLines = new PresenceLines((sessionId) => this.hub.touch(`session/${sessionId}`));
    this.hubHome = new HubHome({
      onChanged: (topic) => this.hubHomeChanged(topic),
      isWatched: (topic) => this.hub.isWatched(topic),
      readMeeting: (meetingId) => readMeeting(this.host, meetingId),
      decisions: () => this.main.state().decisions,
      session: (sessionId) => this.sessions.get(sessionId),
    });
    this.settings = new Settings(options.systemLanguages, options.supportDir, options.environment);
    const { recoveryDeadlineMs, sessionCommandMs = SESSION_COMMAND_TIMEOUT_MS, noticeAcknowledgeMs = NOTICE_ACKNOWLEDGE_MS, archiveUndoMs, permissionPollMs, loadingMs = LOADING_MS, ...hostTiming } = options.timing ?? {};
    this.loadingMs = loadingMs;
    this.presenter = options.presenter;
    if (options.shell) {
      this.desktop = new Desktop({
        shell: options.shell,
        hostControl: this.hostControl,
        context: () => this.context,
        isPresenting: () => this.presenter !== undefined,
        isListed: () => this.connection.sessions !== "pending",
        openCard: (sessionId) => this.openCard(sessionId),
        dismissedMeetings: () => this.meetings.desk.state.dismissed,
        ...(archiveUndoMs === undefined ? {} : { archiveUndoMs }),
      });
    }
    this.notices = new NoticeDesk(() => this.presenter, options.shell && {
      show: (notice) => this.desktop!.completed(notice),
      withdraw: (completionId) => options.shell!.withdrawNotice(completionId),
      isCardVisible: (sessionId) => this.desktop!.isCardVisible(sessionId),
    }, noticeAcknowledgeMs, this.log);
    this.alarmRings = new AlarmRings((alarm, isReminder) => {
      options.shell?.playSound("alarm");
      if (!isReminder) this.voice.running?.announce(alarm.message);
    });
    this.boards = this.makeBoards(noticeAcknowledgeMs);
    this.presentation = new Presentation(noticeAcknowledgeMs, () => this.hub.touch("presentation"), this.log);
    this.presentation.setAttached(options.presenter !== undefined);
    this.unread = new UnreadMarks(this.stores.reads);
    this.drafts = new Drafts(this.stores.drafts, (draftId) => this.hub.touch(`draft/${draftId}`));
    this.slashCommands = new SlashCommands((sessionId) => this.hub.touch(`session/${sessionId}`));
    this.files = new FileAccess((id) => this.conversation(id));
    this.shellEvents = {
      attachPresenter: (presenter) => this.attachPresenter(presenter),
      visibleCardsChanged: (cards) => { if (this.desktop) this.desktop.visibleCards = cards; },
      dockShownChanged: (isShown) => { if (this.desktop) this.desktop.dockShown = isShown; },
      noticeShown: (completionId) => this.notices.acknowledge(completionId),
      noticeClicked: (completionId) => this.noticeClicked(completionId),
      noticeDismissed: (completionId) => this.dismissNotice(completionId),
    };
    this.sessions = new Sessions({
      requestSnapshot: (sessionId, requestId) => this.requestSnapshot(sessionId, requestId),
      onChanged: (sessionId) => this.sessionChanged(sessionId),
      onRemoved: (sessionIds, reason) => this.sessionsRemoved(sessionIds, reason),
      onListed: (outcome) => this.sessionsListed(outcome),
      onStalled: (sessionId) => this.sessionStalled(sessionId),
    }, this.log, recoveryDeadlineMs);
    this.dock = this.makeDock();
    this.host = new HostClient({
      supportDir: options.supportDir,
      registration: () => registrationFor({ presenter: this.presenter !== undefined, shell: options.shell !== undefined, voice: this.hasNative, vault: this.showsVault, recorder: this.meetings.canRecord }),
      ...(options.expectedBuildId === undefined ? {} : { expectedBuildId: options.expectedBuildId }),
      ...(options.verifyHost ? { verifyHost: options.verifyHost } : {}),
      timing: hostTiming,
      log: this.log,
      handlers: {
        onStatus: (status, endpoint) => this.statusChanged(status, endpoint),
        onRegistering: (bootstrapId) => this.registering(bootstrapId),
        onFrame: (frame) => this.receive(frame),
        onCommand: (command) => this.debug.commandSent(command),
      },
    });
    this.delivery = new SettingsDelivery({ host: this.host, settings: this.settings, onChanged: () => this.settingsChanged(), log: this.log });
    this.meetings = this.makeMeetings();
    this.meetings.setPresenting(options.presenter !== undefined, undefined);
    this.accounts = new Accounts({
      host: this.host,
      ...(options.shell ? { openUrl: (url: string) => options.shell!.openUrl(url) } : {}),
      onChanged: () => this.hub.touch("accounts"),
      onCredentialsChanged: () => this.onboarding.checkModels(),
    });
    this.permissions = new Permissions({
      ...(options.shell ? { shell: options.shell } : {}),
      onChanged: () => {
        this.hub.touch("permissions");
        this.onboarding.permissionsChanged();
      },
      forceMissing: (options.environment ?? process.env).PICKY_FORCE_PERMISSIONS_MISSING === "1",
      ...(permissionPollMs === undefined ? {} : { pollMs: permissionPollMs }),
      log: this.log,
    });
    this.onboarding = this.makeOnboarding();
    this.debug = this.makeDebug();
    this.voice = this.makeVoice();
    this.phoneDictation = this.makePhoneDictation();
    this.voice.setPresenting(options.presenter !== undefined);
    this.alarmRings.listen(options.presenter !== undefined);
    this.onboarding.setPresenting(options.presenter !== undefined);
    this.extensions = this.makeExtensions();
    this.documents = new DocumentSide({
      supportDir: options.supportDir, stores: this.stores, touch: (topic) => this.hub.touch(topic),
      session: (sessionId) => this.sessions.get(sessionId), // As in `pruneStores`: an empty list is too weak a reason to close what a user reads.
      isMissing: (sessionId) => this.connection.sessions === "complete" && this.sessions.entries().size > 0 && !this.expected.has(sessionId),
    });
    this.nativeEvents = { attach: (native) => this.attachNative(native) };
    if (options.shellCommand) options.shellCommand.onChanged = () => this.hub.touch("shellCommand");
    this.warmHints = new WarmHints((sessionId) => this.sendQuietly({ type: "warmSession", sessionId }));
    this.context = this.makeContext(sessionCommandMs);
  }

  start(): void {
    this.host.start();
    void this.dropMissingAttachments();
  }

  /** Ends the Host connection and every page. The Host and its Pickles go on. */
  async stop(): Promise<void> {
    await this.context.settings.saved(SETTINGS_SAVE_WAIT_MS);
    clearTimeout(this.loadingTimer);
    this.host.stop();
    this.notices.stop();
    this.boards.stop();
    this.alarmRings.listen(false);
    this.main.stop();
    this.presentation.stop();
    this.meetings.stop();
    this.voice.stop();
    this.extensions.stop();
    this.permissions.setWatching(false);
    this.desktop?.stop();
    for (const page of this.pages) page.close();
    this.pages.clear();
    this.hub.stop();
    this.presenceLines.stop();
    await this.stores.flush();
    this.stores.close?.();
  }

  /**
   * From now on `presenter` shows what only a desktop client gets. The Host learns it from a new registration, so the connection is
   * made again; every card stays on screen meanwhile. A later presenter takes over from an earlier one.
   */
  attachPresenter(presenter: Presenter): () => void {
    this.setPresenter(presenter);
    return () => { if (this.presenter === presenter) this.setPresenter(undefined); };
  }

  private setPresenter(presenter: Presenter | undefined): void {
    const changesRegistration = (this.presenter === undefined) !== (presenter === undefined);
    // What the one that leaves did not take goes back through itself.
    this.notices.stop();
    this.presenter = presenter;
    this.presentationChanged();
    this.meetings.setPresenting(presenter !== undefined, this.native);
    this.voice.setPresenting(presenter !== undefined);
    this.alarmRings.listen(presenter !== undefined);
    this.onboarding.setPresenting(presenter !== undefined);
    if (!presenter) this.desktop?.presenterLeft();
    if (changesRegistration) this.host.reconnect("presenter changed");
  }

  /** The voice speaks and draws; without it a page of the presenter may. */
  private presentationChanged(): void {
    this.presentation.setAttached(this.presenter !== undefined && !this.hasNative);
  }

  private attachNative(native: NativePort): () => void {
    this.native = native;
    const detach = this.voice.attach(native);
    const detachMeetings = this.meetings.attach(native);
    this.phoneDictation.refresh();
    this.nativeChanged(true);
    return () => {
      if (this.native === native) this.native = undefined;
      detachMeetings();
      detach();
      this.phoneDictation.refresh();
      this.nativeChanged(this.voice.hasHelper);
    };
  }

  private nativeChanged(hasNative: boolean): void {
    if (this.hasNative === hasNative) return;
    this.hasNative = hasNative;
    this.presentationChanged();
    // The CLI may ask a voice for the screen and the talk key only while there is one.
    if (this.presenter) this.host.reconnect("native helper changed");
  }

  private vaultShown(isShown: boolean): void {
    if (this.showsVault === isShown) return;
    this.showsVault = isShown;
    if (this.presenter) this.host.registerAgain("vault notices changed");
  }

  private watched(topic: Topic): void {
    if (topic === "vault") this.vaultShown(true);
    if (HubHome.owns(topic)) this.hubHome.watched(topic);
    this.extensions.watched(topic);
  }

  /** Nobody looks at the topic any more. */
  private left(topic: Topic): void {
    this.hubRecords.left(topic);
    if (topic.startsWith("session/")) this.presenceLines.forget(topic.slice("session/".length));
  }

  private makeDock(): Dock {
    return new Dock(this.sessions, {
      isUnread: (sessionId) => this.isUnread(sessionId),
      cronRunsOf: (sessionId) => this.hubHome.cron.runsOf(sessionId),
      isRestoring: (sessionId) => this.restoring.has(sessionId),
      archivingSince: (sessionId) => this.archiving.get(sessionId)?.at,
      copies: this.stores.dockCopies,
    });
  }

  private makeBoards(noticeAcknowledgeMs: number): NoticeBoards {
    return new NoticeBoards({
      onAlarms: (alarms) => this.alarmRings.apply(alarms),
      send: (command) => this.sendQuietly(command),
      onChanged: (topic) => this.hub.touch(topic),
      onArrived: (item) => this.desktop?.arrived(item) ?? "dock",
      onVaultUnseen: () => this.vaultShown(false),
      language: () => this.settings.language,
    }, noticeAcknowledgeMs);
  }

  private makeHubRecords(): HubRecords {
    return new HubRecords({ send: (command) => this.sendQuietly(command), onChanged: (topic) => this.hub.touch(topic) });
  }

  private makeOnboarding(): Onboarding {
    const { shell, samplePages, environment = process.env } = this.options;
    return new Onboarding({
      isSkipped: environment.PICKY_SKIP_ONBOARDING === "1",
      host: this.host,
      accounts: this.accounts,
      permissions: this.permissions,
      messages: () => this.main.all,
      ...(shell ? { openHub: () => this.desktop!.openWindow({ kind: "hub", page: "conversation" }), openFile: (path: string) => shell.openFile(path) } : {}),
      ...(samplePages === undefined ? {} : { samplePages }),
      language: () => this.settings.language,
      onChanged: () => this.hub.touch("onboarding"),
      log: this.log,
    });
  }

  private makeVoice(): VoiceSide {
    const { ui, options } = this;
    return new VoiceSide({
      secrets: new HostSecrets(this.host, this.log),
      ...options.voice,
      host: new VoiceHostLink(this.host, this.log),
      settings: () => this.settings.values,
      language: () => this.settings.language,
      agentName: () => this.settings.agentName,
      edgeEndpoint: () => readEdgeEndpoint(options.supportDir),
      onGroqAudio: (seconds) => this.groqAudio.record(seconds, "dictation", new Date()),
      log: this.log,
      pickles: {
        target: () => ui.state().armedTarget,
        disarm: (sessionId, revision) => {
          const armed = ui.state().armedTarget;
          if (armed?.sessionId === sessionId) ui.consumeArmed(revision ?? armed.revision);
          this.hub.touch("ui");
        },
        warm: (sessionId) => this.warm(sessionId),
      },
      sessions: () => [...this.sessions.entries().keys()].flatMap((sessionId) => this.presence(sessionId) ?? []),
      changed: () => {
        this.hub.touch("voice");
        this.hub.touchAll("overlay/");
      },
      clearActivity: () => {
        this.main.activityCleared();
        this.hub.touch("main");
      },
      gesture: (event) => this.gesture(event),
      meeting: this.meetings.talkKey,
      isReady: () => this.onboarding.admit(),
      typed: this.onboarding.typed,
      observer: this.debug.observer,
      replyRead: (contextId) => this.hubRecords.activity.replyRead(contextId),
      dictated: (draftId, text) => this.drafts.append(draftId, text),
    });
  }

  /** A phone's recording has the settings, keys and limits of the talk key's. */
  private makePhoneDictation(): PhoneDictation {
    const { voice, environment = process.env } = this.options;
    return new PhoneDictation({
      secrets: voice?.secrets ?? new HostSecrets(this.host, this.log),
      environment: voice?.environment ?? environment,
      clock: voice?.clock ?? systemClock,
      settings: () => this.settings.values,
      hasKey: (account) => this.settings.state().app?.secrets[account as keyof AppSettingsSnapshotEvent["secrets"]] === "set",
      language: () => this.settings.language,
      agentName: () => this.settings.agentName,
      onDevice: () => (this.native?.audioFiles ? { recognizer: this.native.recognizer, files: this.native.audioFiles } : undefined),
      onGroqAudio: (seconds) => this.groqAudio.record(seconds, "dictation", new Date()),
      send: (command) => this.sendQuietly(command),
      log: this.log,
    });
  }

  private makeMeetings(): MeetingsSide {
    const { voice, supportDir } = this.options;
    return new MeetingsSide({
      secrets: voice?.secrets ?? new HostSecrets(this.host, this.log),
      ...(voice?.clock ? { clock: voice.clock } : {}),
      ...(voice?.environment ? { environment: voice.environment } : {}),
      edgeEndpoint: () => readEdgeEndpoint(supportDir),
      send: (command) => this.host.send(command, { timeoutMs: MEETING_TIMEOUT_MS }),
      transcript: (meetingId, toMs) => readTranscript(this.host, meetingId, toMs),
      voiceSettings: () => this.settings.values,
      meetingSettings: () => this.hubHome.meetings.hostSettings,
      language: () => this.settings.language,
      agentName: () => this.settings.agentName,
      silencePicky: () => this.voice.running?.yieldSpeech(),
      changed: (topic) => this.hub.touch(topic),
      notesReady: (meeting) => this.desktop?.meetingNotesReady(meeting),
      talkFailed: (meetingId, failure) => this.desktop?.talkFailed(meetingId, failure),
      log: this.log,
    });
  }

  private makeDebug(): DebugChannel {
    return new DebugChannel({
      send: (command) => this.host.send(command),
      voice: () => this.voice.running,
      // Without the voice there are no screens to take along, as for everything typed then.
      submitText: async (text, inputId) => (await this.voice.submit(text, { isQuickInput: false, inputId }))?.isDelivered
        ?? (await runCommand(this.context, "main.send", { text }, new AbortController().signal)).ok,
      readsAloud: () => this.settings.values.ttsEnabled === true,
      pickles: () => {
        const { armedTarget, selectedSessionId } = this.ui.state();
        return { armed: armedTarget?.sessionId, selected: selectedSessionId ?? undefined };
      },
      log: this.log,
    });
  }

  private makeExtensions(): Extensions {
    const { shell } = this.options;
    return new Extensions({
      host: this.host,
      send: (command) => this.sendQuietly(command),
      language: () => this.settings.language,
      onChanged: (topic) => this.hub.touch(topic),
      isPresenting: () => this.presenter !== undefined,
      ...(shell ? { openUrl: (url) => shell.openUrl(url), openRemotePage: () => this.desktop?.openWindow({ kind: "hub", page: "remote" }) } : {}),
      onRemoteAttention: (attention) => this.desktop?.remoteAttention(attention),
      dictation: this.phoneDictation,
      onRemoteTurn: (contextId, remoteChannel) => this.voice.receive({ type: "remoteMainInput", contextId, remoteChannel }),
      log: this.log,
    });
  }

  /** After every part it names. */
  private makeContext(sessionCommandMs: number): CommandContext {
    const { options } = this;
    return {
      supportDir: options.supportDir,
      host: this.host,
      sessions: this.sessions,
      dock: this.dock,
      main: this.main,
      ui: this.ui,
      cards: this.cards,
      notices: this.notices,
      boards: this.boards,
      presentation: this.presentation,
      settings: this.settings,
      delivery: this.delivery,
      voice: this.voice,
      drafts: this.drafts,
      displays: this.stores.displays,
      positions: this.stores.positions,
      slashCommands: this.slashCommands,
      rewindUndo: this.rewindUndo,
      generations: new Map(),
      files: this.files,
      hubRecords: this.hubRecords,
      hubHome: this.hubHome,
      meetings: this.meetings,
      ...(options.shell ? { shell: options.shell } : {}),
      ...(this.desktop ? { desktop: this.desktop } : {}),
      ...(options.hostService ? { hostService: options.hostService } : {}),
      ...(options.shellCommand ? { shellCommand: options.shellCommand } : {}),
      isUnread: (sessionId) => this.isUnread(sessionId),
      markRead: (sessionId) => this.markRead(sessionId),
      warm: (sessionId) => this.warm(sessionId),
      sessionCommandMs,
      expectSession: (sessionId) => {
        this.expected.add(sessionId);
        this.hub.touch(`session/${sessionId}`);
      },
      isExpected: (sessionId) => this.expected.has(sessionId),
      dropExpected: (sessionId) => this.dropExpected(sessionId),
      waitForSession: (sessionId, timeoutMs, active) => this.waitForSession(sessionId, timeoutMs, active),
      restoring: this.restoring,
      archiving: this.archiving,
      deleting: new Set(),
      touch: (topic) => this.hub.touch(topic),
      log: this.log,
      extensions: this.extensions,
      documents: this.documents,
      accounts: this.accounts,
      permissions: this.permissions,
      onboarding: this.onboarding,
    };
  }

  private presence(sessionId: string): SessionPresence | undefined {
    const session = this.sessions.get(sessionId);
    const meta = session && metaOf(session);
    return meta && { id: meta.id, title: meta.title, status: meta.status, ...(meta.lastSummary === undefined ? {} : { lastSummary: meta.lastSummary }) };
  }

  /** Quick Input is a window of the shell; the other shortcut opens the next Pickle that has news. */
  private gesture(event: Parameters<VoiceSideOptions["gesture"]>[0]): void {
    if (event.type === "quickInput") {
      this.desktop?.openWindow({ kind: "quickInput", at: event.point });
      return;
    }
    if (event.type !== "focusPickle") return;
    const sessionId = this.ui.nextUnread(this.dock.order(), (id) => this.isUnread(id));
    if (sessionId) this.openCard(sessionId);
  }

  private openCard(sessionId: string): void {
    this.ui.openCard(sessionId, { active: this.active.has(sessionId) });
    this.hub.touch("ui");
  }

  private noticeClicked(completionId: string): void {
    const notice = this.notices.get(completionId);
    if (!notice) return this.desktop?.noticeClicked(completionId);
    this.openCard(notice.sessionId);
    this.dismissNotice(completionId);
  }

  private dismissNotice(completionId: string): void {
    this.notices.dismiss(completionId);
    this.hub.touch("ui");
  }

  /** The Host this client starts: the pages show it, and one that just began to listen is looked for now instead of at the next retry. */
  hostServiceChanged(service: HostServiceState): void {
    this.connection = { ...this.connection, service };
    this.hub.touch("connection");
    if (service.status === "running") this.reconnectHost();
  }

  /** Looks for the Host now instead of at the next retry. */
  reconnectHost(): void {
    this.host.reconnect("requested");
  }

  connectPage(transport: PageTransport): { receive(text: string): void; close(): void } {
    const page = new PageConnection(this.hub, (name, args, signal) => runCommand(this.context, name, args, signal), transport);
    this.pages.add(page);
    return {
      receive: (text) => page.receive(text),
      close: () => {
        page.close();
        this.pages.delete(page);
      },
    };
  }

  // MARK: Topics

  private readonly readers: Record<OwnTopic, () => unknown> = {
    connection: () => this.connection,
    dock: () => this.dock.state(),
    main: () => this.main.state(),
    ui: () => ({ ...this.ui.state(), notices: this.notices.list() }),
    cards: () => this.cards.state(),
    settings: () => this.settings.state(),
    voice: () => this.voice.state(),
    presentation: () => this.presentation.state(),
    accounts: () => this.accounts.state(),
    permissions: () => this.permissions.state(),
    onboarding: () => this.onboarding.state(),
    hubActivity: () => this.hubRecords.state("hubActivity"),
    vaultItems: () => this.hubRecords.state("vaultItems"),
    vaultImport: () => this.hubRecords.state("vaultImport"),
    shellCommand: () => this.options.shellCommand?.state() ?? { status: "unavailable" },
    alarms: () => this.boards.state("alarms"),
    github: () => this.boards.state("github"),
    inbox: () => this.boards.state("inbox"),
    vault: () => this.boards.state("vault"),
  };

  private read(topic: Topic): unknown {
    if (HubHome.owns(topic)) return this.hubHome.read(topic);
    if (MeetingsSide.owns(topic)) return this.meetings.read(topic);
    if (Extensions.owns(topic)) return this.extensions.read(topic);
    if (isOwnTopic(topic)) return this.readers[topic]();
    return this.documents.read(topic) ?? this.readOne(topic);
  }

  /** The topics about one display, draft, or Pickle. */
  private readOne(topic: Topic): unknown {
    const id = topic.slice(topic.indexOf("/") + 1);
    if (topic.startsWith("overlay/")) return this.voice.overlay(id);
    if (topic.startsWith("display/")) return { values: this.stores.displays.get(id) };
    return topic.startsWith("draft/") ? this.drafts.get(id) : this.sessionState(id);
  }

  private sessionState(sessionId: string): SessionState {
    const session = this.sessions.get(sessionId);
    if (!session) return { availability: this.connection.sessions === "complete" && !this.expected.has(sessionId) ? "missing" : "loading" };
    // Reading it means a page has it open.
    this.sessions.complete(sessionId);
    const presence = this.sessions.presence(sessionId);
    const view = sessionView(session, this.isUnread(sessionId), presence, this.presenceLines.read(sessionId, liveLine(session, presence)));
    if (!view) return { availability: "loading" };
    const rewindUndo = this.rewindUndo.get(sessionId);
    const resourcesRevision = this.slashCommands.revision(sessionId);
    const readThrough = this.stores.positions.get(sessionId);
    // On its way back it is the Pickle of the dock already.
    if (this.restoring.has(sessionId)) view.meta.archived = false;
    else if (this.archiving.has(sessionId)) view.meta.archived = true;
    return { availability: "ready", session: { ...view, resourcesRevision, ...(readThrough ? { readThrough } : {}), ...(rewindUndo ? { rewindUndo } : {}) } };
  }

  /** What makes files reachable: everything a conversation shows that names one. */
  private conversation(id: string): Conversation | undefined {
    if (id === MAIN_DRAFT_ID) return this.main.conversation();
    const session = this.sessions.get(id);
    if (!session) return undefined;
    const messages = sessionList(session, "messages");
    const tools = sessionList(session, "tools");
    const artifacts = sessionList(session, "artifacts");
    const changedFiles = sessionList(session, "changedFiles");
    const cwd = metaOf(session)?.cwd;
    return {
      parts: [messages, tools, artifacts, changedFiles, cwd],
      source: () => ({
        ...(cwd ? { cwd } : {}),
        messages: messages ?? [],
        tools: tools ?? [],
        // An image a tool read is drawn from its file.
        artifacts: [...(artifacts ?? []), ...(messages ?? []).flatMap(({ toolImage }) => (toolImage ? [toolImage] : []))],
        changedFiles: changedFiles ?? [],
      }),
    };
  }

  // MARK: The Host connection

  private statusChanged(status: HostConnectionStatus, endpoint?: HostEndpoint): void {
    if (status !== this.connection.status) this.log("host status", { status });
    const live = status === "connected";
    this.connection = {
      ...this.connection,
      status,
      ...(live ? {} : { sessions: "pending" }),
      host: endpoint
        ? {
          protocolVersion: endpoint.protocolVersion,
          ...(endpoint.hostBuildId ? { buildId: endpoint.hostBuildId } : {}),
          ...(endpoint.hostRunId ? { runId: endpoint.hostRunId } : {}),
          ...(endpoint.hostLifetime ? { lifetime: endpoint.hostLifetime } : {}),
        }
        : this.connection.host,
    };
    this.hub.touch("connection");
    this.voice.connectionChanged(live);
    if (!live) clearTimeout(this.loadingTimer);
    if (live) {
      this.settings.connected(endpoint?.hostRunId);
      this.sendQuietly({ type: "listMainMessages" });
      this.sendQuietly({ type: "getCoreSettings" });
      this.boards.connected();
      this.extensions.connected();
      this.onboarding.connected();
      this.debug.connected();
      return;
    }
    this.settings.disconnected();
    this.meetings.disconnected();
    this.boards.disconnected();
    this.hubRecords.disconnected();
    this.hubHome.disconnected();
    this.extensions.disconnected();
    this.onboarding.disconnected();
    this.sessions.disconnected();
    this.main.disconnected();
    this.dock.setLive(false);
    this.hub.touch("main");
    this.hub.touch("dock");
  }

  private registering(bootstrapId: string): void {
    this.sessions.registering(bootstrapId);
    this.expectedBefore = [...this.expected];
    this.seeded = { layout: false, folders: false };
    // Another run of the Host may have other plugins.
    this.slashCommands.invalidateAll();
    this.dock.setLive(true);
    clearTimeout(this.loadingTimer);
    this.loadingTimer = setTimeout(() => this.endLoading(), this.loadingMs);
  }

  private endLoading(): void {
    if (this.connection.everLoaded) return;
    this.log("sessions are late, showing the dock without them");
    this.connection = { ...this.connection, everLoaded: true };
    this.hub.touch("connection");
  }

  private hubHomeChanged(topic: HubHomeTopic): void {
    this.hub.touch(topic);
    if (topic === "meetings" && this.hubHome.meetings.state().loaded) this.meetings.listed(this.hubHome.meetings.all);
    // The dock's rows show the next run of a job.
    if (topic === "cronJobs") this.hub.touch("dock");
  }

  private receive(frame: HostFrame): void {
    if (!this.extensions.isOfRemoteTurn(frame)) this.presentation.receive(frame);
    this.hubHome.receive(frame);
    this.meetings.receive(frame);
    this.onboarding.receive(frame);
    if (this.accounts.receive(frame)) return;
    if (this.desktop?.receive(frame) || this.debug.receive(frame)) return;
    this.voice.receive(frame);
    if (this.settings.receive(frame)) {
      this.settingsChanged();
      return void this.delivery.deliver(frame.type === "coreSettingsSnapshot" ? "core" : "app");
    }
    if (this.extensions.receive(frame)) return;
    if (this.sessions.receive(frame) || this.receiveBoards(frame)) return;
    if (this.main.receive(frame)) return this.hub.touch("main");
    if (this.dock.receive(frame)) {
      this.seedHost();
      return this.hub.touch("dock");
    }
    this.receiveOne(frame);
  }

  /** What no part of its own takes. */
  private receiveOne(frame: HostFrame): void {
    switch (frame.type) {
      case "pickleCompletionNotice": {
        const { completionId, sessionId, title, summary } = frame as HostFrame & { completionId: string; sessionId: string; title: string; summary?: string };
        this.notices.add({ completionId, sessionId, title, ...(summary ? { summary } : {}) });
        return this.hub.touch("ui");
      }
      case "sessionRewound": return this.rewound(frame as HostFrame & RewoundFrame);
      case "sessionRewindUndone": return this.rewindUndone(frame.sessionId as string);
      case "sessionResourcesReloaded": return this.slashCommands.invalidate(frame.sessionId as string);
      case "pluginsReloaded": return this.slashCommands.invalidateAll();
      case "extensionUiRequest": {
        // The one request of an extension that nobody answers: it puts text in the box (P22-101).
        const { method, sessionId, text } = frame.request as PickyExtensionUiRequest;
        if (method === "set_editor_text" && this.sessions.get(sessionId)) this.drafts.replaceText(sessionId, (text ?? "").trim());
        return;
      }
      default:
        // Of a newer Host, or nothing for this client: its name is for the log, once.
        if (this.unusedEvents.has(frame.type)) return;
        this.unusedEvents.add(frame.type);
        this.log("host event not used", { type: frame.type });
    }
  }

  /** The Vault's list and its waiting uses come in one frame, so the records read first and leave it to the boards. */
  private receiveBoards(frame: HostFrame): boolean {
    return this.hubRecords.receive(frame) || this.boards.receive(frame);
  }

  private settingsChanged(): void {
    this.hub.touch("settings");
    this.voice.running?.settingsChanged();
    this.phoneDictation.refresh();
    this.onboarding.settingsChanged(this.settings.state());
    const { language } = this.settings;
    if (this.language !== undefined && this.language !== language) {
      this.boards.languageChanged();
      this.extensions.languageChanged();
    }
    this.language = language;
  }

  /** From this client or any other: the words that left the conversation join what the user is writing (P21-169). */
  private rewound({ sessionId, editorText, removedIds, removedMessageCount, undoAvailable }: RewoundFrame): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    const inserted = editorText?.trim();
    if (inserted) this.drafts.append(sessionId, inserted);
    if (undoAvailable) {
      const count = Math.max(removedMessageCount ?? removedIds.length, 1);
      this.rewindUndo.offer(sessionId, { removedMessageCount: count, removedIds, ...(inserted ? { inserted } : {}) }, sessionList(session, "messages") ?? []);
    } else this.rewindUndo.end(sessionId);
    this.hub.touch(`session/${sessionId}`);
  }

  private rewindUndone(sessionId: string): void {
    const inserted = this.rewindUndo.inserted(sessionId);
    if (inserted) this.drafts.removeTrailing(sessionId, inserted);
    this.rewindUndo.end(sessionId);
    this.hub.touch(`session/${sessionId}`);
  }

  private requestSnapshot(sessionId: string, requestId: string): void {
    this.host.send({ type: "getSessionProjectionSnapshot", requestId, sessionId }, { id: requestId }).catch((error: unknown) => {
      // A missing answer is the recovery's own deadline to judge.
      if (error instanceof HostCommandError) this.sessions.requestRefused(sessionId, requestId);
    });
  }

  private sendQuietly(command: HostFrame): void {
    this.host.send(command).catch((error: unknown) => this.log("host command failed", { type: command.type, error: errorMessage(error) }));
  }

  /** Once per connection, after the sessions are known: the Host puts the ones its layout lacks in this order. */
  private seedHost(): void {
    if (this.options.seedHostStores !== true || this.connection.sessions !== "complete") return;
    const wanted = this.dock.unseeded();
    if (wanted.layout && !this.seeded.layout) {
      this.seeded.layout = true;
      this.sendQuietly({ type: "seedDockLayout", ...this.dock.seed() });
    }
    if (wanted.folders && !this.seeded.folders) {
      this.seeded.folders = true;
      this.sendQuietly({ type: "seedPickleFolders", pinned: [], recent: [] });
    }
  }

  // MARK: Sessions

  private sessionChanged(sessionId: string): void {
    this.expected.delete(sessionId);
    const mark = this.mark(sessionId);
    if (this.unread.noteMark(sessionId, mark)) this.sendRead(sessionId).catch((error: unknown) => this.log("repeating a read failed", { sessionId, error: errorMessage(error) }));
    const session = this.sessions.get(sessionId)!;
    const messages = sessionList(session, "messages");
    if (messages) this.rewindUndo.conversationChanged(sessionId, messages);
    const steps = sectionValue(session.state.sections.todo)?.tasks ?? [];
    this.cards.planChanged(sessionId, steps.length > 0 ? steps.every(({ status }) => status === "completed") : undefined);
    const resources = resourcesKey(session);
    if (this.resources.has(sessionId) && this.resources.get(sessionId) !== resources) this.slashCommands.invalidate(sessionId);
    this.resources.set(sessionId, resources);
    if (this.active.has(sessionId) === mark.archived) {
      if (mark.archived) this.active.delete(sessionId);
      else this.active.add(sessionId);
      this.syncSelection();
    }
    const presence = this.presence(sessionId);
    if (presence) this.voice.running?.sessionChanged(presence);
    this.desktop?.sessionChanged(sessionId, session);
    this.hub.touch(`session/${sessionId}`);
    this.documents.sessionChanged(sessionId);
    this.hub.touch("dock");
    this.hubHome.sessionChanged();
    for (const check of [...this.sessionWaiters]) check();
  }

  private sessionsRemoved(sessionIds: string[], reason: RemovalReason): void {
    this.warmHints.forget(sessionIds);
    this.slashCommands.forget(sessionIds);
    for (const sessionId of sessionIds) this.presenceLines.forget(sessionId);
    this.boards.forget(sessionIds);
    this.cards.forget(sessionIds);
    this.voice.running?.sessionsRemoved(sessionIds);
    this.desktop?.sessionsRemoved(sessionIds);
    for (const sessionId of sessionIds) {
      this.active.delete(sessionId);
      this.unread.dropRead(sessionId);
      this.rewindUndo.end(sessionId);
      this.resources.delete(sessionId);
      this.context.generations.delete(sessionId);
      // What a list left out is `pruneStores`' to judge.
      if (reason === "deleted") {
        this.drafts.delete(sessionId);
        this.stores.positions.delete(sessionId);
        this.documents.forget(sessionId);
      }
      this.hub.touch(`session/${sessionId}`);
      this.documents.sessionChanged(sessionId);
    }
    this.syncSelection();
    this.hub.touch("dock");
    this.hubHome.sessionChanged();
  }

  private sessionsListed(outcome: "partial" | "complete"): void {
    clearTimeout(this.loadingTimer);
    this.connection = { ...this.connection, sessions: outcome, everLoaded: true };
    this.hub.touch("connection");
    this.hub.touchAll("session/");
    this.hub.touchAll("window/");
    this.syncSelection();
    if (outcome === "complete") {
      for (const sessionId of this.expectedBefore) this.dropExpected(sessionId);
      this.pruneStores();
      this.seedHost();
    }
  }

  /** Drafts and reading positions kept from an earlier run for Pickles that are gone. An empty list is too weak a reason to delete what a user typed (P22-099). */
  private pruneStores(): void {
    if (this.sessions.entries().size === 0) return;
    for (const draftId of this.drafts.ids()) {
      if (this.sessions.get(draftId) || this.expected.has(draftId)) continue;
      this.drafts.delete(draftId);
    }
    for (const sessionId of this.stores.positions.ids()) if (!this.sessions.get(sessionId)) this.stores.positions.delete(sessionId);
    this.documents.prune();
  }

  /** A file attached before a restart may be gone (P22-098). One look at a time: a network drive that is away answers late. */
  private async dropMissingAttachments(): Promise<void> {
    const gone = new Set<string>();
    for (const path of new Set(this.stores.drafts.ids().flatMap((draftId) => this.drafts.get(draftId).attachments))) {
      // A link to something of Picky's is no file.
      if (path.startsWith("picky://")) continue;
      if (await isMissing(path)) gone.add(path);
    }
    if (gone.size === 0) return;
    for (const draftId of this.stores.drafts.ids()) {
      const draft = this.drafts.get(draftId);
      const attachments = draft.attachments.filter((path) => !gone.has(path));
      if (attachments.length < draft.attachments.length) this.drafts.set(draftId, { ...draft, attachments, editorRevision: draft.editorRevision + 1 });
    }
  }

  private sessionStalled(sessionId: string): void {
    const now = Date.now();
    if (now - this.lastStallReconnect < STALL_RECONNECT_INTERVAL_MS) return this.log("session stalled again", { sessionId });
    this.lastStallReconnect = now;
    this.host.reconnect("session stalled");
  }

  private syncSelection(): void {
    const active = [...this.active].map((id) => ({ id, updatedAt: metaOf(this.sessions.get(id)!)?.updatedAt ?? "" }));
    this.ui.sync(active, { listed: this.connection.sessions === "complete", archived: (sessionId) => this.mark(sessionId).archived });
    this.boards.setShown([...this.active]);
    this.hub.touch("ui");
  }

  private dropExpected(sessionId: string): void {
    if (this.expected.delete(sessionId)) this.hub.touch(`session/${sessionId}`);
  }

  private waitForSession(sessionId: string, timeoutMs: number, active = false): Promise<boolean> {
    const isThere = (): boolean => {
      const session = this.sessions.get(sessionId);
      return session !== undefined && !(active && isArchived(session));
    };
    if (isThere()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const end = (found: boolean): void => {
        clearTimeout(timer);
        this.sessionWaiters.delete(check);
        resolve(found);
      };
      const check = (): void => { if (isThere()) end(true); };
      const timer = setTimeout(() => end(false), timeoutMs);
      this.sessionWaiters.add(check);
    });
  }

  private warm(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session && metaOf(session)?.archived !== true) this.warmHints.hint(sessionId);
  }

  // MARK: Unread

  private mark(sessionId: string): Mark {
    const session = this.sessions.get(sessionId);
    const meta = session ? metaOf(session) : undefined;
    return { unread: meta?.unread === true, archived: meta?.archived === true, updatedAt: meta?.updatedAt ?? "" };
  }

  private isUnread(sessionId: string): boolean {
    return this.unread.isShown(sessionId, this.mark(sessionId));
  }

  private async markRead(sessionId: string): Promise<void> {
    if (!this.unread.beginRead(sessionId, this.mark(sessionId))) return;
    this.touchMark(sessionId);
    await this.sendRead(sessionId);
  }

  private async sendRead(sessionId: string): Promise<void> {
    try {
      await this.host.send({ type: "markSessionRead", sessionId });
    } catch (error) {
      this.unread.dropRead(sessionId);
      this.touchMark(sessionId);
      throw error;
    }
  }

  private touchMark(sessionId: string): void {
    this.hub.touch("dock");
    this.hub.touch(`session/${sessionId}`);
  }
}
