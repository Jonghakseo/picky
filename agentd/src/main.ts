import { applyStoredCoreSettings } from "./features/core-settings/apply-core-settings.js";
import { composeAgentdServices, parseAgentdConfig, primeSessionIdFactoryForResume } from "./bootstrap.js";
import { installExtensionCrashGuard } from "./extension-crash-guard.js";
import { ConnectionInfoPublisher, removeConnectionInfo } from "./connection-info-store.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { logAgentd } from "./local-log.js";
import { finishedFileWrites } from "./session-store.js";
import { parseReadyFd, READY_FD_ENV, reportReadyOnFd } from "./ready-fd.js";
import { parseParentPid, startParentExitWatcher } from "./parent-watchdog.js";
import { OrphanExitWatch, ORPHAN_EXIT_ENV, parseOrphanExitMs, sameBuildHostHoldsFolder } from "./application/orphan-exit.js";
import { HOST_BUILD_ID_ENV, HOST_PID_ENV } from "./host/lifetime.js";
import { isHostProcess, isPidAlive } from "./host/process.js";
import { CRON_SESSION_RESERVATION_ENV } from "./domain/cron-session-delegate.js";
import { PARENT_EXIT_FORCE_SHUTDOWN_MS, SHUTDOWN_CREDENTIAL_SETTLE_MS, SHUTDOWN_WRITE_BACKLOG_MS, SHUTDOWN_WRITE_BARRIER_MS, SHUTDOWN_WRITE_STALL_MS } from "./domain/shutdown-policy.js";
import { settleCredentialWritesBeforeExit } from "./application/credential-write-settle.js";
import { exposeInternalPickyCli, installInternalPickyCli } from "./application/internal-picky-cli.js";
import { exposePickyGh } from "./host/github/gh-environment.js";
import { exposeGitShim } from "./platform/git-shim.js";
import { createClipboardWriter } from "./platform/clipboard.js";
import { filterTerminalOutput, TerminalClipboardFilter } from "./application/terminal-clipboard.js";
import { usePickySubagentRoles } from "./features/subagents/paths.js";
import { BUNDLED_PI_BIN_ENV, bundledPiWrapperPath, installBundledPiCli, useBundledPiForSubagents } from "./runtime/bundled-pi-cli.js";
import { usePickyCredentialFile } from "./runtime/provider-account-store.js";

// pi extensions run in-process within agentd. A throw from a passive hook
// (e.g. an idle-timer screensaver calling `ctx.ui.custom`, or an extension
// referencing a pi TUI API like `theme.fg` that Picky does not expose) would
// otherwise propagate up the timer/microtask stack and tear the daemon down,
// taking every running Pickle session with it. The crash guard swallows
// extension-originated errors after structured logging so the agent (and
// whoever inspects logs) can recognise unsupported references, while real
// daemon bugs are still re-thrown.
installExtensionCrashGuard();
// A background Host gives its daemons the log files as stdout, which no app reads: an extension's OSC 52 copy goes to the clipboard here
// instead of through the app (docs/host-background-mode.md). Only a background Host sets `PICKY_AGENTD_HOST_PID` on its daemons; under
// the app mode the app still reads the daemons' output and does the copy, so this is off.
if (process.env[HOST_PID_ENV]?.trim()) {
  const copy = createClipboardWriter({ onError: (error) => logAgentd("terminal clipboard copy failed", { error: error.message }) });
  filterTerminalOutput(process.stdout, new TerminalClipboardFilter((text) => {
    if (copy) copy(text);
    else logAgentd("terminal clipboard copy has no clipboard on this platform", { chars: [...text].length });
  }));
}

const config = parseAgentdConfig(process.env);
// Child daemons do not inherit the primary's mutated PATH. Publish its shared
// CLI location before loading any resumed sessions, without rewriting the wrapper.
exposeInternalPickyCli(config.appSupportDir);
// The `gh` Picky downloaded (if any) is on every runtime's PATH after the user's own tools; the user's shell is untouched.
exposePickyGh(config.appSupportDir);
// Without Xcode or the Command Line Tools, /usr/bin/git opens Apple's install dialog; the shim fails quietly instead.
exposeGitShim(config.appSupportDir);
// Children use the primary-owned wrapper; the Cron lifecycle checks it is executable before use.
process.env[BUNDLED_PI_BIN_ENV] ??= bundledPiWrapperPath(config.appSupportDir);
useBundledPiForSubagents();
// Subagent roles and the subagent switch are Picky's (Hub > Plugins), not the files under `~/.pi/agent/agents`.
usePickySubagentRoles(config.appSupportDir);
// Provider sign-ins live in Picky's own file, apart from the Pi CLI's. Every runtime created below reads it.
try {
  const takenOver = await usePickyCredentialFile({ appSupportDir: config.appSupportDir, importLegacy: config.mode === "primary" && !config.useMockRuntime });
  if (takenOver) logAgentd("provider credentials ready", takenOver);
} catch (error) {
  // The file is still the one in use; a sign-in the takeover missed is one the user makes again.
  logAgentd("provider credential takeover failed", { error: error instanceof Error ? error.message : String(error) });
}
logAgentd("startup", {
  mode: config.mode,
  port: config.port,
  runtime: config.useMockRuntime ? "mock" : "pi",
  appSupportDir: config.appSupportDir,
  defaultCwd: config.defaultCwd,
  mainAgentCwd: config.mainAgentCwd,
  mainAgentThinkingLevel: config.mainAgentThinkingLevel,
  mainAgentModelPattern: config.mainAgentModelPattern,
  pickleThinkingLevel: config.pickleThinkingLevel,
  pickleModelPattern: config.pickleModelPattern,
  sessionId: config.sessionId,
  primaryUrl: config.primaryUrl,
});

const services = composeAgentdServices(config);
let shuttingDown = false;
/** Primary only, once it is listening; shutdown may run before that. */
let connectionInfo: ConnectionInfoPublisher | undefined;
/** A Host started this primary and owns the connection file. */
const startedByHost = config.hostUrl !== undefined;
const parentPid = parseParentPid(process.env.PICKY_AGENTD_PARENT_PID);
const parentWatcher = startParentExitWatcher({
  parentPid,
  onParentExit: () => {
    void shutdown(0, { forceExitAfterMs: PARENT_EXIT_FORCE_SHUTDOWN_MS });
  },
});
// A background Host's daemon watches no app: it outlives the Host, and ends by itself only when no Host has owned it for a while and
// it is idle (docs/host-background-mode.md). Started once the daemon serves, so a Host that restarts meanwhile can link to it.
const hostPid = parentPid === undefined ? parseParentPid(process.env[HOST_PID_ENV]) : undefined;
const orphanWatch = hostPid === undefined ? undefined : new OrphanExitWatch({
  hostPid,
  orphanMs: parseOrphanExitMs(process.env[ORPHAN_EXIT_ENV]),
  isPidAlive,
  isHostProcess,
  hostLinked: () => services.server.hostLinked() || sameBuildHostHoldsFolder(config.appSupportDir, process.env[HOST_BUILD_ID_ENV], { isPidAlive, isHostProcess }),
  blocker: services.orphanBlocker,
  onOrphaned: () => void shutdown(0, { forceExitAfterMs: PARENT_EXIT_FORCE_SHUTDOWN_MS }),
});

// A child that committed its runtime release has already finished its writes; it exits once the reply (the
// ack, or the error of a release that failed after its fence) is on the wire. The Host waits for that exit.
services.onRuntimeReleaseReplied((committed) => {
  void shutdown(committed ? 0 : 1, { forceExitAfterMs: PARENT_EXIT_FORCE_SHUTDOWN_MS });
});

// A child the Host started for a sleeping Pickle may carry the session's cron lease (host/cron-session-delegates.ts). The cron extension
// adopts it while `load()` resumes the session's runtime and removes it; whatever is left must not reach a process this child starts.
const cronReservationHandedOver = process.env[CRON_SESSION_RESERVATION_ENV] !== undefined;
await services.supervisor.load();
if (cronReservationHandedOver) {
  logAgentd("cron session reservation handed over", { adopted: process.env[CRON_SESSION_RESERVATION_ENV] === undefined ? 1 : 0 });
  delete process.env[CRON_SESSION_RESERVATION_ENV];
}
await applyStoredCoreSettings(services.coreSettings, services.coreSettingsTargets);
primeSessionIdFactoryForResume(services);
const boundPort = await services.server.start();
// A child that serves starts its idle clock; the Host decides whether a quiet Pickle's child may go.
services.childIdle?.start();
orphanWatch?.start();
services.memoryDreaming?.start();
services.requiredPackages?.start();

// The primary of an app launch with no Host (tests, a standalone daemon) writes the shared `agentd-connection.json` itself. Under a
// Host the Host writes it, with its own endpoint in it, and the primary never touches it. Child daemons publish their bound port
// via the ready line (stdout, or the ready fd under the Host), which the parent captures.
if (config.mode === "primary" && !shuttingDown) {
  if (!startedByHost) {
    const publisher = connectionInfoPublisher(boundPort);
    connectionInfo = publisher;
    // The default folder in the file is the daemon's current one, not only the one it started with.
    services.onDefaultCwdChange(() => {
      publisher.publish().catch((error) => logAgentd("connection info rewrite failed", { error: error instanceof Error ? error.message : String(error) }));
    });
    const connectionInfoPath = await publisher.publish();
    logAgentd("connection info written", { path: connectionInfoPath });
  }
  const cliPath = await installInternalPickyCli({ appSupportDir: config.appSupportDir });
  logAgentd("main-agent picky CLI installed", { path: cliPath });
  try {
    const piPath = await installBundledPiCli({ appSupportDir: config.appSupportDir });
    logAgentd("bundled Pi CLI wrapper installed", { path: piPath });
    // On a first start the wrapper did not exist yet when startup looked for it.
    useBundledPiForSubagents();
  } catch (error) {
    // Cron setup reports its own failure and subagents fall back to `pi`; never block startup.
    logAgentd("bundled Pi CLI wrapper unavailable", { error: error instanceof Error ? error.message : String(error) });
  }
}

const listeningLine = `picky-agentd listening on 127.0.0.1:${boundPort}`;
// A Host that spawned this daemon reads readiness from the ready fd. A child then stays quiet on
// stdout, which belongs to the Host's launcher and must only ever show the primary's line.
const readyFd = parseReadyFd(process.env[READY_FD_ENV]);
delete process.env[READY_FD_ENV];
if (readyFd !== undefined) reportReadyOnFd(readyFd, listeningLine);
if (readyFd === undefined || config.mode === "primary") console.log(listeningLine);

if (config.mode === "primary" && services.mainRuntime) {
  void services.supervisor.prewarmMainAgent(config.mainAgentCwd)
    .then(() => console.log(`Picky prewarmed for ${config.mainAgentCwd}`))
    .catch((error) => console.error(`Picky prewarm failed: ${error instanceof Error ? error.message : String(error)}`));
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void shutdown(0);
  });
}

function stopWatchers(): void {
  parentWatcher?.stop();
  orphanWatch?.stop();
}

function connectionInfoPublisher(port: number): ConnectionInfoPublisher {
  const startedAt = new Date().toISOString();
  return new ConnectionInfoPublisher(config.appSupportDir, () => ({
    protocolVersion: PROTOCOL_VERSION,
    url: `ws://127.0.0.1:${port}`,
    token: config.token,
    port,
    pid: process.pid,
    appSupportDir: config.appSupportDir,
    defaultCwd: services.currentDefaultCwd.value,
    startedAt,
  }));
}

async function shutdown(exitCode: number, options: { forceExitAfterMs?: number } = {}): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  stopWatchers();
  services.childIdle?.stop();
  const forceExitTimer = options.forceExitAfterMs
    ? setTimeout(() => process.exit(exitCode), options.forceExitAfterMs)
    : undefined;
  forceExitTimer?.unref();
  if (config.mode === "primary" && !startedByHost) {
    // Before the publisher exists this still clears a file a crashed run left behind.
    await (connectionInfo?.remove() ?? removeConnectionInfo(config.appSupportDir))
      .catch((error) => logAgentd("connection info remove failed", { error: error instanceof Error ? error.message : String(error) }));
  }
  // Time budget: when the Host itself shuts down it sends SIGKILL 1.5 s after SIGTERM; a single child it stops
  // gets 10 s. The write barrier runs first and normally takes at most SHUTDOWN_WRITE_BARRIER_MS (1 s), so
  // session files are final inside either grace however long the steps after it take. Only a backlog that is
  // still being saved gets longer (SHUTDOWN_WRITE_BACKLOG_MS): saving it matters more than those steps.
  // Closing main Tasks (bounded to 5 s) and the server come second: they are best effort, and a SIGKILL
  // during them loses no session write. New admission is not stopped first; stopping the server is not cheap
  // enough to put in front of the barrier, and a write queued after the barrier's first second is not waited
  // for. A sign-in token a cached model runtime is refreshing is settled alongside, under the same first second.
  const drainStartedAt = Date.now();
  const [writesDrained] = await Promise.all([
    services.supervisor.drainWrites(SHUTDOWN_WRITE_BARRIER_MS, {
      finishedWrites: finishedFileWrites,
      stallMs: SHUTDOWN_WRITE_STALL_MS,
      maxMs: SHUTDOWN_WRITE_BACKLOG_MS,
      // Logged now: a shorter deadline may end the process before the wait does.
      onStart: () => logAgentd("session writes still being saved at shutdown", { waitedMs: SHUTDOWN_WRITE_BARRIER_MS }),
    }),
    settleCredentialWritesBeforeExit(services.credentialWriters, SHUTDOWN_CREDENTIAL_SETTLE_MS, logAgentd),
  ]);
  if (!writesDrained) {
    logAgentd("session writes still pending at shutdown", { waitedMs: Date.now() - drainStartedAt });
  }
  // Unfinished Tasks are recorded as interrupted before their workers are asked to exit; the
  // bound keeps a stuck worker from holding shutdown (its stdin closes with this process anyway).
  await Promise.race([
    Promise.all([
      services.mainTasks?.close().catch((error) => logAgentd("main task shutdown failed", { error: error instanceof Error ? error.message : String(error) })),
      services.meetingTasks?.close().catch((error) => logAgentd("meeting task shutdown failed", { error: error instanceof Error ? error.message : String(error) })),
      services.scheduledTasks?.close().catch((error) => logAgentd("scheduled task shutdown failed", { error: error instanceof Error ? error.message : String(error) })),
    ]),
    new Promise((resolve) => setTimeout(resolve, 5_000).unref()),
  ]);
  services.memoryDreaming?.stop();
  services.requiredPackages?.stop();
  await services.server.stop();
  if (forceExitTimer) clearTimeout(forceExitTimer);
  process.exit(exitCode);
}
