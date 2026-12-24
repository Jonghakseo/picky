import { CRON_SESSION_RESERVATION_ENV } from "../domain/cron-session-delegate.js";
import { copyEnvironment, pathListDelimiter, pathListIncludes, pathOf, setPath } from "../platform/env.js";
import { pathFor } from "../platform/paths.js";

/**
 * What the Host decides for a child it starts (`HostSupervisor.launchValues`): the Pi folder and binary from its own
 * launch environment, the Pickle model, thinking level, and completion-notification defaults from the primary's core
 * settings. A spawn request carries none of it. The archived-Pickle auto-delete flag is not a launch value: a child never purges, so its flag is always off.
 */
export interface PickleDaemonLaunch {
  piCodingAgentDir: string;
  piBinaryPath?: string | undefined;
  pickleModel?: string | undefined;
  pickleThinkingLevel?: string | undefined;
  /** The user's new-Pickle completion notification defaults, for a creation command that carries no flags. */
  newPickleNotifyMainOnCompletion?: boolean | undefined;
  newPickleNotifyMacOSOnCompletion?: boolean | undefined;
}

export interface ChildEnvironmentRequest {
  sessionId: string;
  cwd: string;
  /** The session already exists and this child resumes it (`SpawnPickleDaemonRequest.resume`). */
  resume?: boolean;
  launch: PickleDaemonLaunch;
}

/**
 * Set by the Host on the primary it starts, never read by a child: the ids of every Pickle child that is alive
 * when the primary starts (spawned or adopted, including one still starting), as a JSON array of strings, for
 * example `["pickle-a","pickle-b"]`; `[]` when there is none. The primary does not load, consolidate, or write
 * those sessions (their child owns the files), so it does not know them, like a session a child creates after
 * the primary started. A value that is not a JSON array of strings stops the primary at startup.
 */
export const LIVE_CHILD_SESSION_IDS_ENV = "PICKY_AGENTD_LIVE_CHILD_SESSION_IDS";

/**
 * Set by the Host on the primary it starts, never read by a child: the session URL of the Host itself (`ws://127.0.0.1:<port>`).
 * It tells the primary that a Host started it, so it leaves `agentd-connection.json` to the Host (`host/connection-file.ts`), which
 * writes its own endpoint in it. Absent for a primary no Host started, which writes the file itself.
 */
export const HOST_URL_ENV = "PICKY_AGENTD_HOST_URL";

/**
 * Set to `1` by the Host on a child that resumes an existing session, removed otherwise; only a child reads it. A child that
 * resumes never creates the session's working folder: the folder is the user's, and it is gone only when the user deleted it
 * (`process-cwd.ts`). The Host's spawn request is the only source: a session folder that is empty or missing says nothing about
 * whether the session is new.
 */
export const CHILD_RESUME_ENV = "PICKY_AGENTD_RESUME";

/**
 * Set to `1` or `0` by the Host on a child it starts for a new Pickle, removed otherwise; only a child reads them. They carry
 * the user's new-Pickle completion notification defaults (`notifications.newPicklesNotifyMainOnCompletion` and
 * `...MacOSOnCompletion`) for a creation command that names no flags (the phone's, through the gateway). A flag in the command
 * wins. A child that resumes a session gets neither: its notification flags are already in the session.
 */
export const NEW_PICKLE_NOTIFY_MAIN_ENV = "PICKY_NEW_PICKLE_NOTIFY_MAIN_ON_COMPLETION";
export const NEW_PICKLE_NOTIFY_MACOS_ENV = "PICKY_NEW_PICKLE_NOTIFY_MACOS_ON_COMPLETION";

/** Child-only identity. A Host launched from a Pickle's shell inherits that child's values. */
const PRIMARY_REMOVED_KEYS = ["PICKY_AGENTD_SESSION_ID", "PICKY_AGENTD_SESSION_CWD", CHILD_RESUME_ENV, "PICKY_AGENTD_PRIMARY_URL", HOST_URL_ENV, CRON_SESSION_RESERVATION_ENV] as const;

/**
 * The environment of the primary daemon. The Host sets the primary's role itself instead of trusting the
 * environment it was launched with: the Mac app scrubs that environment, but a Host started from a Pickle's
 * shell (an e2e test, a client other than the Mac app) carries the child's `PICKY_AGENTD_MODE=child`. Mirrors
 * `applyPrimaryEnvironment` in `Picky/PickyAgentDaemonLauncher.swift`. The primary binds a free port behind the Host.
 */
export function buildPrimaryEnvironment(base: NodeJS.ProcessEnv, liveChildSessionIds: readonly string[], hostUrl?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...copyEnvironment(base), PICKY_AGENTD_MODE: "primary", PICKY_AGENTD_PORT: "0", [LIVE_CHILD_SESSION_IDS_ENV]: JSON.stringify(liveChildSessionIds) };
  for (const key of PRIMARY_REMOVED_KEYS) delete env[key];
  if (hostUrl) env[HOST_URL_ENV] = hostUrl;
  return env;
}

const CHILD_REMOVED_KEYS = [
  // A cron lease is single-use and names one session; only the Host's own reservation for this child may reach it (`supervisor.ts`).
  CRON_SESSION_RESERVATION_ENV,
  "PICKY_AGENTD_PRIMARY_URL",
  HOST_URL_ENV,
  // Children always bind an OS-assigned port and never run main-agent code.
  "PICKY_AGENTD_PORT",
  "PICKY_DEFAULT_CWD",
  "PICKY_MAIN_AGENT_CWD",
  "PICKY_MAIN_AGENT_THINKING_LEVEL",
  "PICKY_MAIN_AGENT_MODEL",
  "PICKY_MAIN_AGENT_DISPLAY_NAME",
] as const;

/**
 * The environment of one child daemon, derived from the environment the Host was launched with
 * (the one the app builds for the primary). Mirrors `applyChildEnvironment`,
 * `applyPickleAgentEnvironment`, and the per-child half of `baseLaunchEnvironment` in
 * `Picky/PickyAgentDaemonLauncher.swift`.
 */
export function buildChildEnvironment(base: NodeJS.ProcessEnv, request: ChildEnvironmentRequest, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const env = copyEnvironment(base, platform);
  env.PICKY_AGENTD_MODE = "child";
  env.PICKY_AGENTD_SESSION_ID = request.sessionId;
  env.PICKY_AGENTD_SESSION_CWD = request.cwd;
  for (const key of CHILD_REMOVED_KEYS) delete env[key];
  if (request.resume === true) env[CHILD_RESUME_ENV] = "1";
  else delete env[CHILD_RESUME_ENV];

  const { launch } = request;
  const model = launch.pickleModel?.trim();
  if (model) env.PICKY_PICKLE_MODEL = model;
  else delete env.PICKY_PICKLE_MODEL;
  const thinking = launch.pickleThinkingLevel?.trim();
  if (thinking) env.PICKY_PICKLE_THINKING_LEVEL = thinking;
  else delete env.PICKY_PICKLE_THINKING_LEVEL;

  for (const [key, value] of [[NEW_PICKLE_NOTIFY_MAIN_ENV, launch.newPickleNotifyMainOnCompletion], [NEW_PICKLE_NOTIFY_MACOS_ENV, launch.newPickleNotifyMacOSOnCompletion]] as const) {
    if (value === undefined) delete env[key];
    else env[key] = value ? "1" : "0";
  }

  const piBinaryPath = launch.piBinaryPath?.trim();
  if (piBinaryPath) env.PICKY_PI_BINARY_PATH = piBinaryPath;
  else delete env.PICKY_PI_BINARY_PATH;

  // A child holds one session, so there is nothing for it to purge; the primary cleans up archived Pickles at startup.
  env.PICKY_ARCHIVED_PICKLE_AUTO_DELETE = "0";

  const launchTimeAgentDir = base.PI_CODING_AGENT_DIR?.trim();
  env.PI_CODING_AGENT_DIR = launch.piCodingAgentDir;
  setPath(env, withPiBinFirst(pathOf(base, platform), launchTimeAgentDir, launch.piCodingAgentDir, platform), platform);
  return env;
}

/** Puts `<agentDir>/bin` first on PATH, dropping the launch-time Pi `bin` entry it replaces. */
export function withPiBinFirst(pathValue: string | undefined, launchTimeAgentDir: string | undefined, agentDir: string, platform: NodeJS.Platform = process.platform): string {
  const flavor = pathFor(platform);
  const delimiter = pathListDelimiter(platform);
  const next = flavor.join(agentDir, "bin");
  const replaced = launchTimeAgentDir ? [next, flavor.join(launchTimeAgentDir, "bin")] : [next];
  // Split as text, not with `splitPathList`: the other entries, empty ones included, come out as they went in.
  const rest = (pathValue ? pathValue.split(delimiter) : []).filter((entry) => !pathListIncludes(replaced, entry, platform));
  return [next, ...rest].join(delimiter);
}

/**
 * The port the Host listens on: `PICKY_HOST_PORT` when set (tests), otherwise the port the app has
 * always configured for the daemon (`PICKY_AGENTD_PORT`, 17631), otherwise a free one. Clients keep
 * connecting where they always did; the primary binds its own free port behind the Host.
 */
export function resolveHostPort(env: NodeJS.ProcessEnv): number {
  const named = (["PICKY_HOST_PORT", "PICKY_AGENTD_PORT"] as const)
    .map((name) => ({ name, value: env[name]?.trim() }))
    .find((candidate) => candidate.value);
  if (!named?.value) return 0;
  if (!/^[0-9]+$/.test(named.value) || Number(named.value) > 65535) throw new Error(`Invalid ${named.name}: ${JSON.stringify(env[named.name])}`);
  return Number(named.value);
}
