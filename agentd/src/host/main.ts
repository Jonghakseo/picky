import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseParentPid, startParentExitWatcher } from "../parent-watchdog.js";
import { defaultPickyAppSupportDir } from "../platform/app-support-dir.js";
import { exposeGitShim } from "../platform/git-shim.js";
import { planAdoption } from "./adoption.js";
import { plainGitCreationWorktrees } from "./creation-worktrees.js";
import { createHostAppSettings } from "./app-settings-wiring.js";
import { createHostPluginCatalog } from "./plugin-catalog-wiring.js";
import { seedDefaultWorkspace } from "./default-workspace.js";
import { ActivityLedgerStore, activityLedgerPath } from "./activity-ledger-store.js";
import { createHostCronJobs, type HostCronJobs } from "./cron-jobs/cron-jobs-wiring.js";
import { DockLayoutStore, dockLayoutPath } from "./dock-layout-store.js";
import { PickleFoldersStore, pickleFoldersPath } from "./pickle-folders-store.js";
import { PickyDatabase, pickyDatabasePath } from "./picky-db.js";
import { InboxStore } from "./inbox-store.js";
import { InboxService, inboxAttachmentsDir } from "./inbox-service.js";
import { answerAgentInboxRequest } from "./inbox-agent-requests.js";
import { VaultStore } from "./vault-store.js";
import { VaultService } from "./vault-service.js";
import { keepVaultValuesInHost } from "./vault-host-values.js";
import { createEngineVaultBrowser, prepareVaultTmp, vaultTmpDir } from "./vault-browser.js";
import { answerAgentVaultRequest } from "./vault-agent-requests.js";
import { MeetingStore } from "./meeting-store.js";
import { createMeetingReplier } from "./meeting-reply-link.js";
import { MeetingService } from "./meeting-service.js";
import { meetingsDir } from "./meeting-folders.js";
import { createMeetingBriefer, createMeetingCalendar, createMeetingCandidateFinder, createMeetingMaterialReader, createMeetingSummarizer } from "./meeting-summary-link.js";
import type { InboxAgentOperation } from "../domain/inbox.js";
import type { VaultAgentOperation } from "../domain/vault.js";
import { AlarmService } from "../features/alarms/alarm-service.js";
import { SqliteAlarmStorage, legacyAlarmsPath } from "./alarm-storage.js";
import { RepositoryWorkerHost } from "./repository/repository-worker-host.js";
import { createGithubConnector } from "./github/connector.js";
import { MemoryGithubWatchStore, SqliteGithubWatchStore } from "./github/watch-store.js";
import { MemoryGithubFollowStore, SqliteGithubFollowStore } from "./github/follow-store.js";
import { GithubFollowService } from "./github/follow-service.js";
import { answerAgentGithubRequest } from "./github/agent-requests.js";
import { handOffFollowUp } from "./github/pr-handoff-message.js";
import { GithubConnectorError } from "./github/connector-service.js";
import { findPullRequest, observingPullRequestAnswers, readBranch, resolveRepo } from "./github/repository-lookup.js";
import { SessionCommands } from "./session-commands.js";
import { resolveHostPort } from "./environment.js";
import { probeDaemonInstance } from "./daemon-probe.js";
import { logHost, writeHostStdout } from "./log.js";
import { NodeDaemonLauncher } from "./process.js";
import { daemonIdentity } from "./daemon-identity.js";
import { DEFAULT_LINGERING_WAIT_MS, findLingeringEntries, LingeringDaemons } from "./lingering-daemons.js";
import { writeLastExit } from "./last-exit.js";
import { findHostHolder, formatHostAlreadyRunningLine, HOST_ALREADY_RUNNING_EXIT_CODE, HOST_LIFETIME_ENV, isHostOfFolder, parseHostLifetime, probePort, readBuildInfo, readOrCreateHostToken, takeHostLock } from "./lifetime.js";
import { buildBackgroundLaunchEnvironment, DEFAULT_HOST_PORT, readAppLaunchSettings } from "./background-environment.js";
import { AGENTD_STDOUT_LOG, HostLogFiles, logsDir } from "./log-files.js";
import { collectHostWork, isTurnStatus, MAIN_AGENT_WORK_TIMEOUT_MS } from "./host-status.js";
import { AcceptedWork, HOST_RETIRING_MESSAGE, HostRetirement } from "./host-retirement.js";
import { HOST_RETIRE_EXIT_CODE } from "./lifecycle-protocol.js";
import { appendFileSync, mkdirSync, writeSync } from "node:fs";
import { ChildLifecycle } from "./child-lifecycle.js";
import { CompletionLinks } from "./completion-links.js";
import { CompletionRouter, type PickleCompletionNotice } from "./completion-router.js";
import { KeepAwake } from "./keep-awake.js";
import { readControlKey } from "../platform/control-key.js";
import { keepDirectoryPrivate } from "../platform/private-directory.js";
import { installTerminationHandler, isPidAlive } from "../platform/process-control.js";
import { processTiming } from "../platform/process-timing.js";
import { createSleepPreventer } from "../platform/sleep-prevention.js";
import { COMPLETION_INBOX_KEY_PREFIX, completionInboxPost } from "./completion-inbox.js";
import { hostTextLanguage } from "./app-language.js";
import { CronSessionDelegates, cronSessionDelegatesPath } from "./cron-session-delegates.js";
import { HostConnectionFile } from "./connection-file.js";
import { PrimaryLeaseClient } from "./lease-client.js";
import { PickleCreator } from "./pickle-creator.js";
import { PrimaryClientLink } from "./primary-client-link.js";
import { hasChildHome, hasFlatSessionFile, isExistingFolder, readAnyStoredSessionFile, readStoredSessionFile, readStoredSessionRun, readStoredSessionStatus } from "./session-cwd.js";
import { formatHostLogLine } from "./log.js";
import { backgroundRespawnRecords, registryEntries, RegistryStore, registryPath, respawnRecordsFor } from "./registry.js";
import { listChildSessionHomes, readScheduledDueTimes, ScheduledMessageWake } from "./scheduled-message-wake.js";
import { HostServer } from "./server.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";
import { HostSupervisor } from "./supervisor.js";
import { stopChromeEngine } from "../features/chrome/engine.js";
import { createWsUpstreamConnector } from "./ws-upstream-connector.js";
import { startHostRemoteAccess, type HostRemoteAccessHandle } from "./remote-access/host-wiring.js";
import { createHostRemoteControl } from "./remote-access/control-wiring.js";

/**
 * The Host: a small Node process that owns daemon lifecycle (docs/multi-platform-plan.md 6.3). It
 * is launched with the environment the app builds for the primary, starts the primary with it
 * unchanged, derives each Pickle child's environment from it, and records what it started so a
 * restarted Host can adopt daemons that kept running.
 *
 * It never loads the Pi SDK. Daemons keep watching the app pid themselves, so a Host crash does not
 * stop a running Pickle.
 *
 * With `PICKY_HOST_LIFETIME=background` (docs/host-background-mode.md) it watches no app: it builds the launch environment itself,
 * keeps its own token, writes its own log files, refuses to run beside another Host (exit 0), and adopts the daemons of its own build.
 */
// Swift gives a terminated Host 2 s before SIGKILL. The supervisor SIGKILLs daemons at 1.5 s; this
// is the last resort for the Host itself, just inside the 2 s.
const SHUTDOWN_DEADLINE_MS = processTiming().shutdownDeadlineMs;
// Reading the primary's list of lent sessions is one local round trip; commands wait this long for it at most.
const RECONCILE_GATE_MS = 5_000;

const env = process.env;
const lifetime = parseHostLifetime(env[HOST_LIFETIME_ENV]);
const appSupportDir = env.PICKY_APP_SUPPORT_DIR ?? defaultPickyAppSupportDir({ env });
// `dist/build-info.json` next to `dist/index.js`; a source run has none and is `dev`.
const build = readBuildInfo(join(dirname(fileURLToPath(import.meta.url)), ".."));
const hostRunId = randomUUID();
let logFiles: HostLogFiles | undefined;
// Before anything else, in both lifetimes: a second Host must not open the database, write the files, or touch a daemon. One Host per
// support folder (its `host.pid`), and the port it would listen on, which a Host of an older build may hold without a pid file.
mkdirSync(appSupportDir, { recursive: true, mode: 0o700 });
await keepDirectoryPrivate(appSupportDir).catch((error: unknown) => logHost("support folder not private", { error: String(error) }));
const lock = await takeHostLock(appSupportDir, process.pid);
if (!lock.acquired) await exitBesideRunningHost(lock.holderPid);
else process.on("exit", lock.release);
const probedPort = resolveHostPort(lifetime === "background" ? { ...env, PICKY_AGENTD_PORT: env.PICKY_AGENTD_PORT?.trim() || DEFAULT_HOST_PORT } : env);
const portProbe = await probePort(probedPort);
if (!portProbe.free) await (portProbe.reason === "reserved" ? exitOnReservedPort(probedPort) : exitBesideRunningHost(undefined, probedPort));
if (lifetime === "background") {
  logFiles = HostLogFiles.open(appSupportDir);
  logFiles.redirectProcessOutput();
  logFiles.startRotation();
  replaceEnvironment(env, buildBackgroundLaunchEnvironment({ env, appSupportDir, token: readOrCreateHostToken(appSupportDir), settings: readAppLaunchSettings(appSupportDir), build, homeDir: homedir() }));
}
const token = env.PICKY_AGENTD_TOKEN ?? "";
if (!token) throw new Error("PICKY_AGENTD_TOKEN is required");
// Before the repository worker starts: it copies this PATH, and its `git` must not open Apple's developer-tools dialog.
exposeGitShim(appSupportDir, env);
// A background Host watches no app.
const parentPid = lifetime === "background" ? undefined : parseParentPid(env.PICKY_AGENTD_PARENT_PID);
const hostPort = resolveHostPort(env);
// Made once per app launch (not per Host launch), so a Host restarted inside the same app run still recognizes its sessions.
// A background Host has no app run: its records belong to the Hosts of its build.
const appRunId = lifetime === "background" ? undefined : env.PICKY_APP_RUN_ID?.trim() || undefined;

// Resolved next to this module: `src/index.ts` under tsx, `dist/index.js` when built.
// A background Host's daemons write to its log files, which they keep after the Host is gone.
const daemonOutput = logFiles ? { stdout: logFiles.stdout, stderr: logFiles.stderr } : undefined;
const daemonEntry = join(dirname(fileURLToPath(import.meta.url)), "..", `index${extname(fileURLToPath(import.meta.url))}`);
const daemonPlaces = { daemonEntry, supportDir: appSupportDir };
const registry = new RegistryStore(registryPath(appSupportDir));
const recorded = registry.read();
const recordedForThisApp = lifetime === "background" ? backgroundRespawnRecords(recorded, build.buildId) : respawnRecordsFor(recorded, appRunId);

// The Host's one client connection to the primary: it holds `pickleCreation` (the primary asks the Host to create Pickles) and reads the
// core settings that decide a new Pickle's model and thinking level.
const connector = createWsUpstreamConnector(token);
/** The user's default Pickle folder as the primary last reported it; the folder a meeting's Pickles start in when none is named. */
let defaultPickleCwd = env.PICKY_DEFAULT_CWD?.trim() || homedir();
const pickleAgentSettings: PrimaryClientLink = new PrimaryClientLink({
  connector,
  primaryPort: () => supervisor.primaryPort(),
  // A retiring Host starts no new Pickle, whoever asks: the main agent, the CLI through the primary, a handoff.
  createPickle: (request) => (retirement.retiring ? Promise.reject(new Error(HOST_RETIRING_MESSAGE)) : pickleCreator.create(request)),
  // The default Pickle folder in the connection file follows the user's setting.
  onDefaultCwd: (cwd) => {
    defaultPickleCwd = cwd;
    connectionFile?.setDefaultCwd(cwd);
  },
  log: logHost,
});
/** The file clients find the Host by. Created once the Host listens, written again when the primary is ready or a setting it holds changes. */
let connectionFile: HostConnectionFile | undefined;
let server: HostServer | undefined;
/** Known once the Host listens, which is before it starts a primary. */
let hostUrl: string | undefined;
let sessions: SessionEndpoint | undefined;
let lifecycle: ChildLifecycle | undefined;
/** The daemons or the sessions changed: the clients' relays and the Host's own links to the daemons match them. */
const topologyChanged = (): void => {
  sessions?.topologyChanged();
  completionLinks?.sync();
};
let completionLinks: CompletionLinks | undefined;
/** The Host's following of pull requests; made once the repository worker exists, which the links answer for lazily. */
let githubFollow: GithubFollowService | undefined;
let cronJobs: HostCronJobs | undefined;
// A sleeping Pickle's cron session lease (cron-session-delegates.ts): held after its child exits, handed to the next child it starts.
const cronSessionDelegates = new CronSessionDelegates({
  file: cronSessionDelegatesPath(appSupportDir),
  hasChild: (sessionId) => supervisor.childState(sessionId) !== undefined,
  readSession: (sessionId) => readStoredSessionFile(appSupportDir, sessionId),
  wake: (sessionId) => lifecycle?.wakeForHost(sessionId) ?? "unavailable",
  log: logHost,
});
const supervisor: HostSupervisor = new HostSupervisor({
  launcher: new NodeDaemonLauncher(daemonEntry, undefined, daemonOutput ? () => daemonOutput : undefined, { key: () => readControlKey(appSupportDir), log: logHost }),
  baseEnvironment: env,
  hostUrl: () => hostUrl,
  persist: (state) => registry.write(state),
  announcePrimaryReady: (port) => writeHostStdout(`picky-agentd listening on 127.0.0.1:${port}`),
  log: logHost,
  hostPid: process.pid,
  parentPid,
  appRunId,
  lifetime,
  buildId: build.buildId,
  initialGenerations: recorded?.generations,
  // The sessions a child was spawned for are valid for the app run they were recorded in.
  initialChildSessions: recordedForThisApp.childSessions,
  pickleAgentSettings,
  childStartEnvironment: (sessionId) => cronSessionDelegates.environmentForChild(sessionId),
  onChildExited: (event) => {
    // First: a command held for this session must see the lease moving back, not find no child and go to the primary.
    lifecycle?.noteChildExited(event);
    void cronSessionDelegates.childExited(event.sessionId);
    server?.broadcastChildExit(event);
    topologyChanged();
    // A child that crashed or was stopped with a message still scheduled is started again before that message is due.
    void scheduledMessageWake.note(event.sessionId);
  },
  onPrimaryReady: () => {
    pickleAgentSettings.start();
    // Waking a child lends its lease from the primary, so the scan waits for it. The Host exits with its primary, so this runs once.
    void scheduledMessageWake.start();
    void cronSessionDelegates.start();
    // Its jobs run through the launcher the primary just wrote. Only on Windows; elsewhere the Cron package's daemon runs them.
    cronJobs?.start();
    // The primary's HTTP base (Edge Read Aloud) is known now, and may be another primary than before when the Host adopted one.
    void connectionFile?.publish();
    topologyChanged();
  },
  onChildReady: () => topologyChanged(),
  onPrimaryExited: (exit) => {
    // Children stay up and stay registered. Exiting with the primary's own code lets the Swift
    // launcher's restart, backoff, and failure classification apply as they do today.
    // A background Host whose primary went away unasked is in error even when the primary exited cleanly (a signal): launchd starts it again.
    const exitCode = lifetime === "background" && exit.code === 0 ? 1 : exit.code ?? 1;
    logHost("primary exited, host exiting", { exitCode });
    // The repository worker's git processes would outlive the Host, so they end first (bounded).
    void (connectionFile?.remove() ?? Promise.resolve()).then(stopCron).then(() => server?.stop()).then(() => repositoryWorker.shutdown()).finally(() => process.exit(exitCode));
  },
});
// Whatever is written before the adoption plan is done must not lose what it is about.
supervisor.keepUndecided(recorded ? registryEntries(recorded) : []);
// Commands wait for this: until recorded daemons are adopted (or terminated), the Host does not know
// which sessions already have a child.
// Retiring for a newer build (`retireHost`, host-retirement.ts): new work is refused, and the Host exits 75 once nothing runs. A primary
// that is not there (yet, or any more) has no main work; one that is there and does not answer is not taken for idle.
// Unadopted daemons that still run: waited for during adoption, handed to the supervisor at once when the Host stops meanwhile.
const lingering = new LingeringDaemons({
  isPidAlive,
  isOurDaemon: daemonIdentity(daemonPlaces).isStillOurDaemon,
  terminate: (entry) => supervisor.terminateUnadopted(entry),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log: logHost,
});

const acceptedWork = new AcceptedWork();
const retirement = new HostRetirement({
  readWork: async () => {
    // Adoption decides which daemons' work counts: until then nothing is known.
    if (adopting) throw new Error("the Host is still adopting its daemons");
    return await readWork({ strict: supervisor.primaryPort() !== undefined });
  },
  exit: () => void shutdown(HOST_RETIRE_EXIT_CODE),
  ...(Number(env.PICKY_HOST_RETIRE_POLL_MS) > 0 ? { pollMs: Number(env.PICKY_HOST_RETIRE_POLL_MS) } : {}),
  log: logHost,
});
let finishAdoption!: () => void;
let adopting = true;
const adoptionDone = new Promise<void>((resolve) => { finishAdoption = resolve; }).then(() => { adopting = false; });
// Settles once every recorded daemon is decided (adopted, stopped, or left). A shutdown waits for it, so a daemon this Host would have
// adopted is stopped with the others instead of being dropped from the registry while still running.
let finishAdoptionPlan!: () => void;
const adoptionPlanned = new Promise<void>((resolve) => { finishAdoptionPlan = resolve; });
/**
 * Probing a recorded daemon takes 3 s at most; a shutdown waits a little longer for the plan, never forever. On Windows it does not wait
 * for all of it: what is not decided by then stays in the registry for the next Host.
 */
const ADOPTION_PLAN_WAIT_MS = processTiming().adoptionPlanWaitMs;
// The session endpoint (the root path) is the one place clients see sessions: it relays to every daemon
// and takes ownership from the supervisor alone.
const directory = new SessionDirectory();
const childLifecycle = new ChildLifecycle(supervisor, {
  log: logHost,
  // The Host moves a child session's write lease on its own connection to the primary (docs/multi-platform-plan.md 6.5, 2c-2b-2).
  lease: new PrimaryLeaseClient({ connector, primaryPort: () => supervisor.primaryPort() }),
  isChildSession: (sessionId) => hasChildHome(appSupportDir, sessionId),
  hasFlatSession: (sessionId) => hasFlatSessionFile(appSupportDir, sessionId),
  readSession: (sessionId) => readStoredSessionFile(appSupportDir, sessionId),
  readSourceSession: (sessionId) => readAnyStoredSessionFile(appSupportDir, sessionId),
  folderExists: isExistingFolder,
  pins: directory,
  fanoutInFlight: () => sessions?.fanoutInFlight() ?? false,
});
lifecycle = childLifecycle;
// Scheduled messages fire inside their Pickle's child, which an app restart or a crash leaves stopped (scheduled-message-wake.ts).
const scheduledMessageWake = new ScheduledMessageWake({
  listChildSessions: () => listChildSessionHomes(appSupportDir),
  readDueTimes: (sessionId) => readScheduledDueTimes(appSupportDir, sessionId),
  wake: (sessionId) => childLifecycle.wakeForHost(sessionId),
  log: logHost,
});
childLifecycle.onChange(() => topologyChanged());
// A finished Pickle's completion goes to the Host, which decides where it goes (docs/multi-platform-plan.md 6.7, step 2g): the Host holds
// `pickleCompletion` on its own connection to every daemon, delivers to the main agent over its connection to the primary, and sends the
// macOS banner notice to the desktop clients.
const completionRouter = new CompletionRouter({
  deliverMain: (completion) => completionLinks?.deliverMain(completion) ?? Promise.reject(new Error("The Host is not connected to the primary.")),
  notifyDesktops: (notice) => sessions?.notifyDesktopClients(notice) ?? 0,
  // A background Host outlives the app: a banner with no app to show it becomes an inbox item the app announces when it connects again.
  ...(lifetime === "background" ? { keepWithoutDesktop: async (notice: PickleCompletionNotice) => (mailbox ? (await mailbox.postOnce(completionInboxPost(notice, hostTextLanguage(appSupportDir))), true) : false) } : {}),
  log: logHost,
});
// The mailbox (docs/inbox-plan.md) is the first user of the Host's SQLite file; its clock delivers scheduled items with no model turn.
// Alarms ring on the Host's clock, as they rang on the primary's before; the primary's old file is taken over once.
// A `picky.db` that cannot be opened or migrated must not stop the Host (no primary, no Pickles): it starts without the mailbox and the
// alarms, whose commands then fail with their own error, and the file is left as it is.
let pickyDatabase: PickyDatabase | undefined;
let inbox: InboxService | undefined;
let alarms: AlarmService | undefined;
let meetings: MeetingService | undefined;
let vault: VaultService | undefined;
try {
  pickyDatabase = new PickyDatabase(pickyDatabasePath(appSupportDir));
  inbox = new InboxService({ store: new InboxStore(pickyDatabase), attachmentsDir: inboxAttachmentsDir(appSupportDir), log: logHost });
  inbox.start();
  alarms = new AlarmService(new SqliteAlarmStorage(pickyDatabase, legacyAlarmsPath(appSupportDir)));
  // Meetings (docs/meeting-mode-implementation.md): the Host is their one writer. The app records and transcribes for it; the primary writes
  // the summary (`createMeetingSummarizer`), which lands in the mailbox; handed-off actions become Pickles through the creator below.
  meetings = new MeetingService({
    store: new MeetingStore(pickyDatabase),
    rootDir: meetingsDir(appSupportDir),
    summarizer: createMeetingSummarizer(pickleAgentSettings),
    // A virtual meeting's other side: the primary's conversation model, streamed a sentence at a time (docs/virtual-meeting-implementation.md).
    replier: createMeetingReplier(pickleAgentSettings),
    // Step 2: the primary reads the calendar, writes the briefings, and finds promises in the live text. Briefings and summaries land in the mailbox.
    calendar: createMeetingCalendar(pickleAgentSettings),
    briefer: createMeetingBriefer(pickleAgentSettings),
    materialReader: createMeetingMaterialReader(pickleAgentSettings),
    candidateFinder: createMeetingCandidateFinder(pickleAgentSettings),
    mailbox: inbox,
    folderExists: isExistingFolder,
    pickles: {
      defaultCwd: () => defaultPickleCwd,
      create: async ({ title, instructions, cwd }) => {
        if (retirement.retiring) throw new Error(HOST_RETIRING_MESSAGE);
        const settings = pickleAgentSettings.current();
        const created = await pickleCreator.create({
          context: { id: `context-meeting-${randomUUID()}`, source: "system", capturedAt: new Date().toISOString(), cwd, screenshots: [], inkMarks: [], warnings: [] },
          title,
          instructions,
          cwd,
          notifyMainOnCompletion: settings?.notifyMainOnCompletion === true,
          notifyMacOSOnCompletion: settings?.notifyMacOSOnCompletion === true,
        });
        return { sessionId: created.sessionId };
      },
    },
    log: logHost,
  });
  meetings.start();
  // The Vault (docs/vault-implementation.md): API tokens' and web logins' rules, approvals, and use records. The values stay in the app's Keychain.
  // A web login is filled into the user's Chrome through Picky's chrome-devtools-mcp daemon (its socket, not a command line); the folder
  // holds the picture of a tab for as long as one enrollment lasts, and what an earlier run left in it is removed now.
  // The folder is its own failure: without it only the one-time code's setup is unavailable, and the mailbox, alarms, and meetings stay.
  let vaultTmp: string | undefined = vaultTmpDir(appSupportDir);
  try {
    prepareVaultTmp(vaultTmp);
  } catch (error) {
    logHost("vault picture folder unavailable, one-time code setup is off", { error: error instanceof Error ? error.message : String(error) });
    vaultTmp = undefined;
  }
  vault = new VaultService({ store: new VaultStore(pickyDatabase, logHost), browser: createEngineVaultBrowser(), ...(vaultTmp !== undefined ? { tmpDir: vaultTmp } : {}), log: logHost });
  vault.start();
  // Where no Mac app keeps the values (Windows), the Host does.
  keepVaultValuesInHost(vault, { supportDir: appSupportDir, log: logHost });
} catch (error) {
  logHost("picky.db unavailable, starting without the mailbox, alarms, meetings, and Vault", { error: error instanceof Error ? error.message : String(error) });
  inbox?.stop();
  alarms?.close();
  meetings?.stop();
  vault?.stop();
  vault = undefined;
  pickyDatabase?.close();
  inbox = undefined;
  alarms = undefined;
  meetings = undefined;
  pickyDatabase = undefined;
}
const meetingService = meetings;
const vaultService = vault;
const mailbox = inbox;
// The Hub's GitHub card (docs/github-connector-plan.md): `gh` lookup, install, login, the PR-follow switch. Without a `picky.db` the switch lives in memory.
const githubWatchStore = pickyDatabase ? new SqliteGithubWatchStore(pickyDatabase) : new MemoryGithubWatchStore();
const github = createGithubConnector({ appSupportDir, store: githubWatchStore, env, log: logHost });
completionLinks = new CompletionLinks({
  connector,
  topology: childLifecycle,
  route: (completion) => {
    // A finished Pickle finishes the meeting actions it ran, whatever channel its completion goes to.
    meetingService?.pickleCompleted(completion.sessionId).catch((error: unknown) => logHost("meeting actions were not updated for a finished Pickle", { sessionId: completion.sessionId, error: error instanceof Error ? error.message : String(error) }));
    return completionRouter.route(completion);
  },
  idleRelease: childLifecycle,
  onSessionHeld: (daemon, sessionId) => childLifecycle.noteSessionHeld(daemon, sessionId),
  onIdleReleaseApproved: (sessionId, cronSessionDelegate) => cronSessionDelegates.noteIdleRelease(sessionId, cronSessionDelegate),
  // Agents' mailbox tools: their daemon names the session, so the post needs no further proof.
  ...(mailbox ? { inbox: (sessionId: string, operation: InboxAgentOperation) => answerAgentInboxRequest(mailbox, sessionId, operation) } : {}),
  // Agents' Vault tools: their daemon names the session; no credential travels on this link.
  ...(vaultService ? {
    vault: (sessionId: string, operation: VaultAgentOperation, linkId: string) => answerAgentVaultRequest(vaultService, sessionId, operation, linkId),
    vaultLinkClosed: (linkId: string) => vaultService.linkClosed(linkId),
  } : {}),
  // Pickles' pull request tools (`pr_follow`, `pr_unfollow`), answered by the Host's follow.
  github: (sessionId, operation) => (githubFollow ? answerAgentGithubRequest(githubFollow, sessionId, operation) : Promise.reject(new GithubConnectorError("githubUnavailable", "Watching pull requests is not available yet."))),
  log: logHost,
});
// The Pickles the primary asks the Host for are created in a child through the same lifecycle a client's creation command uses.
const pickleCreator = new PickleCreator({
  lifecycle: childLifecycle,
  topology: childLifecycle,
  connector,
  awaitProjected: (sessionId, timeoutMs) => sessions?.awaitSessionProjected(sessionId, timeoutMs) ?? Promise.resolve(),
  // A Pickle that names a dock group is placed by the Host's layout, which exists once the endpoint does.
  dock: {
    place: (sessionId, groupName) => sessions?.dockLayout?.placeNewSession(sessionId, { groupName }) ?? Promise.resolve(),
    cancel: (sessionId) => sessions?.dockLayout?.cancelNewSessionPlacement(sessionId),
  },
  // The CLI, the main agent, and handoffs create Pickles here, so their folders are recorded here too.
  folders: { recordStart: (cwd) => void sessions?.pickleFolders?.recordPickleStart(cwd) },
  log: logHost,
});
// The dock layout and the Pickle folders are the user's own data: sessions are served only once they are loaded, so the first snapshots are the stored ones.
const dockLayoutStore = new DockLayoutStore(dockLayoutPath(appSupportDir));
const pickleFoldersStore = new PickleFoldersStore(pickleFoldersPath(appSupportDir));
// Only for a client that has no Mac app to keep `Settings/settings.json`: its launcher says so (`PICKY_HOST_APP_SETTINGS`).
const appSettings = createHostAppSettings({ env, appSupportDir, readCoreSettings: () => pickleAgentSettings.readCoreSettings(), log: logHost });
// Before the primary starts in it. The Mac app makes the folder itself.
if (appSettings) seedDefaultWorkspace(appSupportDir, logHost);
// The same Host then drives remote access, which the Mac app does on macOS: pairing, the lock, Tailscale, and Telegram.
const remoteControl = appSettings ? await createHostRemoteControl({
  appSettings,
  appSupportDir,
  isBackground: lifetime === "background",
  appVersion: env.PICKY_APP_VERSION?.trim() || build.buildId,
  readCoreSettings: () => pickleAgentSettings.readCoreSettings(),
  sendToPrimary: (body, timeoutMs) => completionLinks?.sendToDaemon({ kind: "primary" }, body, timeoutMs) ?? Promise.reject(new Error("The Host is not connected to the daemon.")),
}) : undefined;
const pluginCatalog = createHostPluginCatalog({
  env, appSupportDir,
  ...(build.buildId === "dev" ? {} : { build: build.buildId }),
  // The Host that owns the settings has no Mac app beside it, which looks after the bundled skills itself.
  maintainsSkills: appSettings !== undefined,
  readCoreSettings: () => pickleAgentSettings.readCoreSettings(),
  readFolders: () => pickleFoldersStore.snapshot().folders,
  log: logHost,
});
const activityLedgerStore = new ActivityLedgerStore(activityLedgerPath(appSupportDir));
const sessionsReady = Promise.all([adoptionDone, dockLayoutStore.ready, pickleFoldersStore.ready, appSettings?.ready, pluginCatalog.ready, activityLedgerStore.ready]).then(() => undefined);
// Git review work (docs/multi-platform-plan.md section 7, step 3a-3) runs in one worker thread, started by the first query.
const repositoryWorker = new RepositoryWorkerHost({ log: logHost, appSupportDir, ...repositoryWorkerTuning(env) });
// The Host's own commands to a Pickle's daemon: the follow-up that hands a pull request's new activity over (waking a sleeping child), and the note a popover action leaves.
const sessionCommands = new SessionCommands({
  topology: childLifecycle,
  wake: (sessionId) => childLifecycle.wakeForHost(sessionId),
  links: { sendToDaemon: (target, body, timeoutMs) => completionLinks?.sendToDaemon(target, body, timeoutMs) ?? Promise.reject(new Error("The Host is not connected to the daemons.")) },
});
// The scheduled jobs: their list for clients without the Mac app, and on Windows their scheduler too.
cronJobs = createHostCronJobs({
  env,
  appSupportDir,
  sendToPickle: (sessionId, body, timeoutMs) => sessionCommands.send(sessionId, body, { wake: true, timeoutMs }),
  sendToPrimary: (body, timeoutMs) => completionLinks?.sendToDaemon({ kind: "primary" }, body, timeoutMs) ?? Promise.reject(new Error("The Host is not connected to the daemon.")),
  isMainBusy: async () => (await pickleAgentSettings.mainAgentWork(MAIN_AGENT_WORK_TIMEOUT_MS)).mainTurnRunning,
  paused: () => retirement.retiring || shuttingDown,
  log: logHost,
});
const githubFollowStore = pickyDatabase ? new SqliteGithubFollowStore(pickyDatabase) : new MemoryGithubFollowStore();
githubFollow = new GithubFollowService({
  store: githubFollowStore,
  watchStore: githubWatchStore,
  queue: github.queue,
  connector: { snapshot: () => github.service.snapshot(), subscribe: (listener) => github.service.subscribe(listener), refresh: () => github.service.refresh() },
  readSession: (sessionId) => readAnyStoredSessionFile(appSupportDir, sessionId),
  readRun: (sessionId) => readStoredSessionRun(appSupportDir, sessionId),
  readBranch: (cwd) => readBranch(repositoryWorker, cwd),
  findPullRequest: (cwd, branch) => findPullRequest(repositoryWorker, cwd, branch, () => github.queue.noteExternalLimit({})),
  resolveRepo: (cwd) => resolveRepo(repositoryWorker, cwd),
  handOff: (sessionId, text, reference) => sessionCommands.send(sessionId, handOffFollowUp(sessionId, text, reference), { wake: true, timeoutMs: 60_000 }),
  note: (sessionId, { text, presentation }) => sessionCommands.send(sessionId, { type: "recordSystemNote", sessionId, text, presentation }, { wake: false, timeoutMs: 10_000 }),
  runGh: (cwd, args) => github.runInFolder(cwd, args),
  log: logHost,
});
githubFollow.start();
// With no app connected the card never looks at `gh`; the pull requests followed before the Host restarted still need to be watched.
if (githubFollowStore.listFollowed().length > 0) void github.service.refresh();
// A client's PR badge that finds an open pull request lets the follow service link that Pickle now, not on its next round.
const clientRepository = observingPullRequestAnswers(repositoryWorker, (cwd, branch, ref) => githubFollow?.pullRequestSeen(cwd, branch, ref));
sessions = new SessionEndpoint({ topology: childLifecycle, connector, directory, ready: sessionsReady, dockLayoutStore, pickleFoldersStore, ...(appSettings ? { appSettings } : {}), repository: clientRepository, creationWorktrees: plainGitCreationWorktrees, github: github.service, githubFollow, pluginCatalog: pluginCatalog.service, activityLedgerStore, ...(inbox ? { inbox } : {}), ...(alarms ? { alarms } : {}), ...(meetingService ? { meetings: meetingService } : {}), ...(vaultService ? { vault: vaultService } : {}), ...(remoteControl ? { remoteAccess: remoteControl } : {}), cronJobs: cronJobs.service, onClientBootstrapped: (send) => completionRouter.deliverHeldNotices(send), ...(lifetime === "background" && mailbox ? { onSessionRead: (sessionId: string) => void settleKeptCompletions(mailbox, sessionId) } : {}), retiring: () => retirement.retiring, acceptedWork, log: logHost });
/** What runs under this Host: `hostStatus.work`, and what a retiring Host waits for. */
function readWork(options: { strict?: boolean } = {}): ReturnType<typeof collectHostWork> {
  return collectHostWork({
    liveChildSessionIds: () => supervisor.liveChildren().map((child) => child.sessionId),
    startingChildren: () => supervisor.startingChildCount(),
    pendingPrimaryRequests: () => pickleAgentSettings.pendingRequests(),
    acceptedWork: () => acceptedWork.counts(),
    isPickleRunning: async (sessionId) => isTurnStatus(await readStoredSessionStatus(appSupportDir, sessionId)),
    mainAgentWork: () => pickleAgentSettings.mainAgentWork(MAIN_AGENT_WORK_TIMEOUT_MS),
  }, options);
}
// The app's spawn request goes through the lifecycle, so a session that already has a child home is lent before its child starts.
server = new HostServer({
  port: hostPort,
  token,
  supervisor: { spawnPickleDaemon: (request) => childLifecycle.spawnForApp(request), releasePickleDaemon: (sessionId, generation) => supervisor.releasePickleDaemon(sessionId, generation), releaseAllPickleDaemons: () => supervisor.releaseAllPickleDaemons(), list: () => supervisor.list() },
  ready: adoptionDone,
  sessions,
  // The lifecycle commands are the same in both lifetimes (docs/host-background-mode.md); their shape never changes.
  lifecycle: {
    status: async () => ({
      buildId: build.buildId,
      lifetime,
      pid: process.pid,
      runId: hostRunId,
      retiring: retirement.retiring,
      work: await readWork(),
      adopting,
    }),
    runId: hostRunId,
    stop: (exitCode) => void shutdown(exitCode),
    retire: (when) => retirement.retire(when),
    retiring: () => retirement.retiring,
  },
});

// A background Host keeps the Mac from idle sleep while it has work (docs/host-background-mode.md, "잠자기 방지"): the app is not there to.
// The work is what `hostStatus` reports, so a retiring Host and this agree on what "work" is. It is read strictly while a primary
// runs, as a retiring Host reads it: a primary slow to answer keeps the last decision instead of reading as idle. Remote access counts while
// its gateway runs here with "keep awake" on (`remoteAccess` below, A2 U6). The two variables are test stand-ins only.
/** Set by remote access (U6): the gateway runs here and the user asked to keep the Mac awake for the phone. */
let remoteWantsAwake = false;
/** The gateway and the tunnel a background Host runs for remote access; stopped with the Host. */
let remoteAccess: HostRemoteAccessHandle | undefined;
// Where no Mac app runs remote access, this Host does in either lifetime, and nothing else would keep the computer awake for it.
const sleepPreventer = lifetime === "background" || remoteControl
  ? createSleepPreventer({ watchPid: process.pid, ...(env.PICKY_HOST_CAFFEINATE_PATH?.trim() ? { command: env.PICKY_HOST_CAFFEINATE_PATH.trim() } : {}), log: logHost })
  : undefined;
const keepAwake = sleepPreventer
  ? new KeepAwake({ preventer: sleepPreventer, readWork: () => readWork({ strict: supervisor.primaryPort() !== undefined }), remoteEnabled: () => remoteWantsAwake, ...(positiveInteger(env.PICKY_HOST_KEEP_AWAKE_INTERVAL_MS) ? { intervalMs: positiveInteger(env.PICKY_HOST_KEEP_AWAKE_INTERVAL_MS) } : {}), log: logHost })
  : undefined;

let shuttingDown = false;
const parentWatcher = startParentExitWatcher({
  parentPid,
  onParentExit: () => void shutdown(),
  log: logHost,
});
installTerminationHandler(() => void shutdown());

const boundPort = await server.start().catch((error: unknown) => {
  // The port is the last lock: a Host that took a stale `host.pid` at the same moment as another one still cannot bind beside it.
  if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") return exitBesideRunningHost(undefined, hostPort);
  throw error;
});
hostUrl = `ws://127.0.0.1:${boundPort}`;
// Before the app is told where the Host is: whatever file an earlier run left behind is replaced now, not when the primary is ready.
connectionFile = new HostConnectionFile({
  appSupportDir,
  token,
  port: boundPort,
  pid: process.pid,
  startedAt: new Date().toISOString(),
  ...(env.PICKY_DEFAULT_CWD?.trim() ? { fallbackCwd: env.PICKY_DEFAULT_CWD.trim() } : {}),
  // The app names its version when it starts the Host; `picky status` prints it.
  ...(env.PICKY_APP_VERSION?.trim() ? { appVersion: env.PICKY_APP_VERSION.trim().slice(0, 100) } : {}),
  hostBuildId: build.buildId,
  hostLifetime: lifetime,
  hostRunId,
  primaryPort: () => supervisor.primaryPort(),
  log: logHost,
});
await connectionFile.publish();
// Remote access with the app closed (docs/host-background-mode.md, U6): only a background Host runs the gateway and the tunnel; an
// app-lifetime Host leaves them to the app as before. A Host that drives remote access itself has no app to leave them to.
if ((lifetime === "background" || remoteControl) && !shuttingDown) {
  remoteAccess = startHostRemoteAccess({
    ...(remoteControl ? { control: remoteControl.control } : {}),
    appSupportDir,
    hostUrl,
    hostToken: token,
    env,
    keepAwake: (wanted) => {
      remoteWantsAwake = wanted;
      void keepAwake?.check();
    },
    recordGateway: (gateway) => supervisor.recordGateway(gateway),
    log: logHost,
  });
}
logHost("startup", { port: boundPort, parentPid, appSupportDir, lifetime, buildId: build.buildId });
// The app reads this line to learn where to reach the Host; the primary's own listening line follows.
writeHostStdout(`picky-host listening on 127.0.0.1:${boundPort}`);

try {
  await adoptRecordedDaemons();
  // A Host that restarted inside the app run: a child that died, or never became ready, while no Host watched leaves its
  // session lent. The lease goes back for every session a child ran for in this run and for every session the primary still
  // has lent, whose child is not alive (a return is a cheap success in the primary for a session that is not lent). A primary
  // this Host started loaded every session that was not live itself, so only an adopted (already ready) primary needs it.
  // Commands wait for it, so none reaches the primary for a lent session; a primary that is slow to answer holds them for
  // `RECONCILE_GATE_MS` at most, and the reconciliation goes on in the background.
  if (!shuttingDown && supervisor.primaryPort() !== undefined) {
    let gate: NodeJS.Timeout | undefined;
    await Promise.race([
      childLifecycle.reconcileAfterRestart(Object.keys(recordedForThisApp.childSessions ?? {})),
      new Promise<void>((resolve) => { gate = setTimeout(resolve, RECONCILE_GATE_MS); }),
    ]);
    clearTimeout(gate);
  }
} finally {
  finishAdoption();
}
// An adopted primary is already running from before a Host restart; otherwise start one. A primary
// that never became ready has been terminated by now, so two primaries never share the store.
if (!shuttingDown && !supervisor.hasPrimary()) supervisor.startPrimary();
// Adopted daemons may already be working; the first check runs now.
if (!shuttingDown) keepAwake?.start();

async function adoptRecordedDaemons(): Promise<void> {
  try {
    await adoptRecorded();
  } finally {
    finishAdoptionPlan();
  }
}

async function adoptRecorded(): Promise<void> {
  if (!recorded) return;
  const undecided = new Set<number>();
  const { isDaemonProcess, isOurDaemon } = daemonIdentity(daemonPlaces, { deadlineAt: Date.now() + processTiming().adoptionPlanMs, onUndecided: ({ pid }) => undecided.add(pid) });
  const decisions = await planAdoption(recorded, { parentPid, ...(lifetime === "background" ? { backgroundBuildId: build.buildId } : {}) }, {
    isPidAlive,
    probeInstance: (entry) => probeDaemonInstance({ port: entry.port, token }),
    isDaemonProcess,
  });
  // Looked for before the first decision is applied, which writes the registry: until then it holds every entry.
  const lingeringEntries = await findLingeringEntries(decisions, { isPidAlive, isOurDaemon });
  const unknown = registryEntries(recorded).filter((entry) => undecided.has(entry.pid));
  supervisor.keepUndecided(unknown);
  for (const entry of unknown) logHost("recorded daemon undecided", { role: entry.role, pid: entry.pid });
  const terminations: Promise<void>[] = [];
  for (const decision of decisions) {
    if (decision.action === "terminate") {
      terminations.push(supervisor.terminateUnadopted(decision.entry));
      continue;
    }
    if (decision.action === "drop") {
      logHost("recorded daemon dropped", { role: decision.entry.role, pid: decision.entry.pid, reason: decision.reason });
      continue;
    }
    // A Host that is stopping does not adopt, but it does not leave a daemon of its own run behind either: it stops it like the rest.
    if (shuttingDown) {
      terminations.push(supervisor.terminateUnadopted(decision.entry));
      continue;
    }
    if (decision.entry.role === "primary") supervisor.adoptPrimary(decision.entry);
    else supervisor.adoptChild(decision.entry);
  }
  // Daemons it did not adopt that still run end before anything new starts beside them (lingering-daemons.ts).
  const lingeringWaitMs = Number(env.PICKY_HOST_LINGERING_WAIT_MS) >= 0 && env.PICKY_HOST_LINGERING_WAIT_MS?.trim() ? Number(env.PICKY_HOST_LINGERING_WAIT_MS) : DEFAULT_LINGERING_WAIT_MS;
  for (const entry of lingeringEntries) {
    logHost("lingering daemon found", { role: entry.role, pid: entry.pid });
    terminations.push(lingering.settle(entry, lingeringWaitMs));
  }
  // Every decision is applied: a shutdown may go on now. The daemons being stopped are in the supervisor's list, whose shutdown gives
  // them its own short grace and waits for them.
  finishAdoptionPlan();
  // A session must not get a new child while its unready one is still exiting.
  await Promise.all(terminations);
}

/**
 * Tuning of the repository worker, for tests: `PICKY_REPOSITORY_WORKER_IDLE_MS` (how long the worker waits with nothing to do before
 * it stops, default 60 s) and `PICKY_REPOSITORY_WORKER_HEAP_MB` (its heap limit, default 1 GiB).
 */
function repositoryWorkerTuning(environment: NodeJS.ProcessEnv): { idleMs?: number; maxHeapMb?: number } {
  const positive = (value: string | undefined): number | undefined => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  };
  const idleMs = positive(environment.PICKY_REPOSITORY_WORKER_IDLE_MS);
  const maxHeapMb = positive(environment.PICKY_REPOSITORY_WORKER_HEAP_MB);
  return { ...(idleMs === undefined ? {} : { idleMs }), ...(maxHeapMb === undefined ? {} : { maxHeapMb }) };
}

/**
 * Another Host already holds this support folder (`holderPid`, when the pid file named it), or something holds `port`. Nothing was
 * opened. A background Host exits 0, so launchd's KeepAlive (`SuccessfulExit=false`) does not start it again, and notes it in the log
 * file. An app-lifetime Host beside an identified Host exits `HOST_ALREADY_RUNNING_EXIT_CODE` with one marker line on stderr naming it,
 * which the app reads instead of a crash. When only the port says so and no Host answers for it (another program, most likely), it
 * fails as it did before the lock existed: Node's `EADDRINUSE` line and exit 1, which the app reports as a port conflict.
 */
async function exitBesideRunningHost(holderPid: number | undefined, port?: number): Promise<never> {
  const holder = await findHostHolder(appSupportDir, holderPid, { isPidAlive, isHostProcess: (pid) => isHostOfFolder(appSupportDir, pid) });
  if (lifetime === "app" && holder.pid === undefined) {
    try {
      writeSync(2, `Error: listen EADDRINUSE: address already in use 127.0.0.1:${port ?? hostPortForMessage()}\n`);
    } catch {
      // Nobody reads stderr.
    }
    process.exit(1);
  }
  if (lifetime === "app") {
    // Written straight to fd 2: a pipe's stream write is asynchronous on macOS, and nothing after this call may run.
    try {
      writeSync(2, `${formatHostAlreadyRunningLine(holder)}\n`);
    } catch {
      // Nobody reads stderr; the exit code still says it.
    }
    process.exit(HOST_ALREADY_RUNNING_EXIT_CODE);
  }
  logBeforeStart("host already running", { holderPid: holder.pid, holderLifetime: holder.lifetime, holderBuildId: holder.buildId, pid: process.pid });
  process.exit(0);
}

/** Windows keeps this port for itself: no other Host has it and no retry gets it. Fails as the listen would, before anything is opened. */
function exitOnReservedPort(port: number): never {
  if (lifetime === "background") logBeforeStart("host port reserved by the system", { port, pid: process.pid });
  try {
    writeSync(2, `Error: listen EACCES: permission denied 127.0.0.1:${port} (the system reserves this port)\n`);
  } catch {
    // Nobody reads stderr.
  }
  process.exit(1);
}

/** One line in the background Host's log file, for a Host that ends before it opened its log. */
function logBeforeStart(event: string, fields: Parameters<typeof formatHostLogLine>[1]): void {
  try {
    mkdirSync(logsDir(appSupportDir), { recursive: true });
    appendFileSync(join(logsDir(appSupportDir), AGENTD_STDOUT_LOG), `${formatHostLogLine(event, fields, new Date())}\n`);
  } catch {
    // Nothing to report to.
  }
}

function hostPortForMessage(): number {
  try {
    return resolveHostPort(env);
  } catch {
    return 0;
  }
}

/** Makes `target` hold exactly `next`, keeping the object (`process.env`) every module already reads. */
function replaceEnvironment(target: NodeJS.ProcessEnv, next: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(target)) if (!(key in next)) delete target[key];
  Object.assign(target, next);
}

/**
 * `exitCode`: 0 for a signal, the app's pid going away, and `stopHost`; `HOST_RETIRE_EXIT_CODE` for `retireHost now`, so launchd starts
 * the Host again.
 */
/** The leases, and the scheduled jobs of this Host: a job cut short before its daemon goes is one to run again, not a run that failed. */
async function stopCron(): Promise<void> {
  await Promise.all([cronSessionDelegates.stop(), cronJobs?.stop()]);
}

async function shutdown(exitCode = 0): Promise<void> {
  retirement.stop();
  if (shuttingDown) return;
  shuttingDown = true;
  // First: the app reads it once this Host's process is gone (last-exit.ts).
  writeLastExit(appSupportDir, { runId: hostRunId, exitCode, at: new Date().toISOString() });
  parentWatcher?.stop();
  // Every daemon is signalled at once and killed after 1.5 s (see HostSupervisor.shutdown), so the
  // update that replaces this bundle finds nothing running from it.
  const armForceExit = (): NodeJS.Timeout => {
    const timer = setTimeout(() => process.exit(exitCode), SHUTDOWN_DEADLINE_MS);
    timer.unref();
    return timer;
  };
  let forceExit = armForceExit();
  logHost("shutting down");
  keepAwake?.stop();
  scheduledMessageWake.stop();
  inbox?.stop();
  meetingService?.stop();
  vaultService?.stop();
  alarms?.close();
  // Before the children stop: their exits must not take leases again. Without the Host's leases the cron daemon resumes those Pickles itself.
  const cronStopped = stopCron();
  sessions?.refuseConnections();
  lifecycle?.beginShutdown();
  pickleAgentSettings.stop();
  completionLinks?.stop();
  // Ends every git process group the repository worker started (bounded), alongside the daemons' own shutdown below.
  const repositoryStopped = repositoryWorker.shutdown();
  githubFollow?.stop();
  const githubStopped = github.stop();
  // picky chrome's daemon is a detached process holding a connection to the user's Chrome; it ends with Picky (bounded).
  const chromeStopped = stopChromeEngine();
  // The gateway and the tunnel go with the Host; the phone keeps its saved copy and reconnects to the next Host's gateway.
  const remoteStopped = remoteAccess?.stop() ?? Promise.resolve();
  // First: a CLI that reads the file after this point is told the Host is not running, not sent to a port about to close.
  await connectionFile?.remove();
  // The adoption plan first (bounded): the daemons it finds must be among those the shutdown stops and waits for. The deadline starts
  // again after it, so the plan's wait does not eat the daemons' grace. It is settled at once unless a Host stops while it still probes.
  clearTimeout(forceExit);
  await Promise.race([adoptionPlanned, new Promise<void>((resolve) => setTimeout(resolve, ADOPTION_PLAN_WAIT_MS).unref())]);
  forceExit = armForceExit();
  // A lingering daemon still waited for is in the supervisor's list before its shutdown starts, or on Windows, where each is asked
  // first, shortly after it (lingering-daemons.ts). The Host's own daemons are told to stop without waiting for that.
  lingering.stopNow();
  await supervisor.shutdown(lingering.handedOver());
  pickyDatabase?.close();
  await repositoryStopped;
  await githubStopped;
  await chromeStopped;
  await remoteStopped;
  await cronStopped;
  await server?.stop();
  process.exit(exitCode);
}

function positiveInteger(raw: string | undefined): number | undefined {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

/** The user read a Pickle: the completions of it kept in the inbox while no app was connected are handled (docs/host-background-mode.md). */
async function settleKeptCompletions(box: InboxService, sessionId: string): Promise<void> {
  try {
    const settled = await box.settleKeyPrefix({ kind: "pickle", sessionId }, COMPLETION_INBOX_KEY_PREFIX);
    if (settled > 0) logHost("kept completions settled", { sessionId, settled });
  } catch (error) {
    logHost("kept completions not settled", { sessionId, error: error instanceof Error ? error.message : String(error) });
  }
}
