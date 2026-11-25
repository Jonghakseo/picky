import { Command, Option } from "commander";
import { PickyCliIdentitySchema, type DockGroup, type EventEnvelope, type PickyAgentSession } from "./protocol.js";
import { loadCliConnection, PickyCliDaemonNotRunningError } from "./cli/connection-loader.js";
import { readCliCallerContext } from "./cli/caller-context.js";
import { awaitTerminalAfterAck, matchExternalEntryAck, matchMainReplyForContext, printAck, printWaitResult, type ExternalEntryAck } from "./cli/external-entry.js";
import { parsePickleNotifyChannel, PickyCliExitError, resolveCwdOption, runPickleCreate, type PickleCreateOptions } from "./cli/pickle-create-cli.js";
import { DEVICE_EXIT, DeviceControlInputError, executeDeviceRun, executeDeviceStatus, loadDeviceRunInput, snapshotRunInput } from "./cli/device-control-cli.js";
import { buildFeedbackCommand, FEEDBACK_DIAGNOSTICS_OPTIONS, FeedbackInputError, readFeedbackStdin } from "./cli/feedback-cli.js";
import { CHROME_COMMANDS, ChromeCommandError, chromeErrorExitCode, executeChromeCommand, PICKY_CHROME_COMMANDS } from "./cli/chrome-cli.js";
import { sendCommand, sendCommandAndWaitForReply, PickyCliConnectionError, PickyCliServerError, PickyCliTimeoutError } from "./cli/ws-client.js";
import { sliceUtf16Safe } from "./domain/safe-truncate.js";
import { normalizePickleRenameTitle } from "./domain/session-rename-policy.js";
import { taskWorkerCliRefusal } from "./domain/task-worker-cli-policy.js";
import { AlarmTimeError, formatAlarmTime, parseAlarmAt, parseAlarmDuration } from "./cli/alarm-time.js";
import { registerInboxCommands } from "./cli/inbox-cli.js";
import { registerVaultCommands } from "./cli/vault-cli.js";
import { registerUiThemeCommands, UI_THEME_SETTING_KEY, type UiThemeSettingResult } from "./cli/ui-theme-cli.js";
import { registerGmailCommands } from "./cli/gmail-cli.js";
import { MEETING_BRIEF_CLI_TIMEOUT_MS, registerMeetingCommands } from "./cli/meeting-cli.js";
import {
  decodePickleListCursor,
  formatPickleListFooter,
  pagePickleList,
  pickleListFilterFingerprint,
  PickleListCursorError,
  type PickleListCursor,
  type PickleListScope,
} from "./cli/pickle-list-page.js";

const VERSION = "0.1.0";

interface SharedOptions {
  json?: boolean;
  archiveMode?: "continue" | "stopThenArchive";
}

interface PickleGroupListOptions extends SharedOptions {
  includeArchived?: boolean;
}

interface PickleListOptions extends SharedOptions {
  rawJson?: boolean;
  includeArchived?: boolean;
  archived?: boolean;
  query?: string;
  limit?: string;
  cursor?: string;
}

interface CompactPickleListDockGroup {
  id: string;
  name: string;
  color: number;
  collapsed: boolean;
}

interface CompactPickleListArtifact {
  id: string;
  kind: string;
  title: string;
  url?: string;
  updatedAt: string;
}

interface CompactPickleListSession {
  id: string;
  title: string;
  status: PickyAgentSession["status"];
  cwd?: string;
  createdAt: string;
  updatedAt: string;
  archived: boolean;
  archivedAt?: string;
  artifacts: CompactPickleListArtifact[];
  dockGroup?: CompactPickleListDockGroup;
}

interface CompactPickleListEnvelope {
  type: "pickleList";
  schemaVersion: 1;
  sessions: CompactPickleListSession[];
  /** Sessions matching the archive scope and query across all pages. */
  total: number;
  nextCursor: string | null;
}

interface PickleNotifyOptions {
  main?: string;
  macos?: string;
  json?: boolean;
}

interface PickleNotificationState {
  main: boolean;
  macos: boolean;
}

type PickleSessionsSnapshotEvent = Extract<EventEnvelope, { type: "pickleSessionsSnapshot" }>;
type PickleSessionUpdatedEvent = Extract<EventEnvelope, { type: "pickleSessionUpdated" }>;

// Set from the explicit `--from-main` flag in a preAction hook. The Picky main
// agent identifies itself per invocation; ambient environment variables are
// intentionally not consulted so sessions sharing the daemon environment (for
// example Pickles hosted in the primary daemon) can never inherit the
// main-agent identity by accident.
let isMainAgentCaller = false;
let callerFields: { caller: "mainAgent" } | Record<string, never> = {};
const MAIN_AGENT_LIST_DEFAULT = 10;
const MAIN_AGENT_LIST_MAX = 20;
const MAIN_AGENT_ID_MAX_CHARS = 128;
const MAIN_AGENT_TEXT_MAX_CHARS = 200;

const program = new Command();
program
  .name("picky")
  .description("Programmatic interface to a running Picky.app. Creates and manages Pickles, dock groups, push-to-talk, and main-session submissions.")
  .version(VERSION, "-v, --version", "Print the picky CLI version and exit")
  .option("--from-main", "Live Picky main agent only, never ordinary Pi/Pickles: marks inspect and manage commands as the main agent's. The main agent creates Pickles with its pickle_delegation tool, so pickle-create rejects it")
  .addHelpText("after", `
Examples:
  $ picky submit "정리 좀 해줘"
  $ picky submit "context-free reminder" --no-context
  $ picky pickle-create "Sentry 조사" --instructions "최근 24h 에러 그룹 정리" --no-context
  $ picky pickle-create --empty
  $ picky pickle-create "리서치" --instructions "경쟁사 조사" --group "Research" --no-context
  $ picky whoami --json
  $ picky pickle-rename --self "Research results"
  $ picky pickle-list --json
  $ picky pickle-list --include-archived
  $ picky pickle-list --archived --query "sentry"
  $ picky pickle-list --limit 20 --cursor <token-from-previous-page>
  $ picky pickle-archive pickle-abc
  $ picky pickle-unarchive pickle-abc
  $ picky pickle-notify pickle-abc --macos on
  $ picky pickle-steer pickle-abc "production 환경으로 다시"
  $ picky pickle-abort pickle-abc
  $ picky pickle-group-list
  $ picky pickle-group-create "Research" pickle-abc pickle-def
  $ picky pickle-group-add group-abc pickle-ghi
  $ picky pickle-group-remove group-abc
  $ picky ptt press
  $ picky ptt release
  $ picky alarm-add "Leave work in 10 minutes" --at 18:20 --label leave
  $ picky alarm-list
  $ picky alarm-cancel --label leave
  $ picky settings-list
  $ picky feedback "Dock stopped updating after a Pickle finished" --attach ~/Desktop/dock.png
  $ picky settings-set hud.dockVisible toggle
  $ picky settings-set cursor.visible off
  $ picky mcp-list
  $ picky mcp-add sentry '{"url":"https://mcp.sentry.dev/mcp"}'
  $ picky device snapshot --app com.apple.TextEdit
  $ picky device run --file steps.json --json
  $ picky device status

Environment:
  PICKY_APP_SUPPORT_DIR   Override the directory containing agentd-connection.json
                          (default: ~/Library/Application Support/Picky)

Exit codes:
  0   success
  1   server-side error returned by picky-agentd
  2   Picky daemon not reachable (Picky.app likely not running)
  3   timed out waiting for daemon response

\`picky device run\` and \`picky device snapshot\` use their own exit codes:
  0   completed
  1   stopped (a step did not do what was asked, or the run could not go on)
  2   refused (declined, blocked, turned off, or the Picky app is unavailable)
  64  the request itself is invalid
`);

program
  .command("submit <text>")
  .description("Send <text> into the Picky main session. By default Picky.app captures live desktop context (active app/window/screenshots).")
  .option("--no-context", "Skip app-side context capture; send the text alone with cwd/timestamp metadata only")
  .option("--cwd <path>", "Override the cwd attached to the captured context")
  .option("--wait", "Keep the connection open until the main agent's reply lands, then print it to stdout (default: fire-and-forget)")
  .option("--json", "Emit the raw ack JSON to stdout (with --wait, includes the reply text)")
  .addHelpText("after", `
Examples:
  $ picky submit "이 디자인 어떻게 줄일 수 있을까?"
  $ picky submit "queue this in the main agent" --no-context --cwd "$PWD"
  $ picky submit "표본 더 있으면 알려줘" --wait
`)
  .action(async (text: string, options: SharedOptions & { context?: boolean; cwd?: string; wait?: boolean }) => {
    await runWithErrorHandling(async () => {
      rejectForMainAgent("submit");
      const cwd = await resolveCwdOption(options.cwd);
      const connection = await loadCliConnection();
      const command = {
        type: "submitMainFromExternal",
        text,
        captureContext: options.context !== false,
        ...(cwd ? { cwd } : {}),
      } as const;
      if (!options.wait) {
        const ack = await sendCommand(connection, command, { matchEvent: matchExternalEntryAck("submitMain") });
        printAck(ack, options.json, "Submitted to main session");
        return;
      }
      const { ack, replyText } = await sendCommandAndWaitForReply<ExternalEntryAck>(connection, command, {
        matchAck: matchExternalEntryAck("submitMain"),
        afterAck: awaitTerminalAfterAck,
        matchReply: matchMainReplyForContext,
      });
      printWaitResult(ack, replyText, options.json, "Submitted to main session");
    });
  });

const pickleCreate = program
  .command("pickle-create [title]")
  .description("Create a Pickle session. Provide a title and --instructions for a workspace-scoped Pickle, or --empty for a blank Pickle.")
  .option("--instructions <text>", "Instructions to seed the new Pickle's prompt")
  .option("--empty", "Create an empty Pickle session (no title or instructions required)")
  .option("--cwd <path>", "Workspace cwd for the Pickle session (defaults to the captured context cwd)")
  .option("--worktree <repo>", "Create a new git worktree of this repository and start the Pickle in it (not with --cwd or --empty)")
  .option("--branch <name>", "With --worktree: new branch name (default: a slug of the title)")
  .option("--base <ref>", "With --worktree: start point (default: origin's default branch after a fetch, else HEAD)")
  .option("--group <name>", "Assign the new Pickle to a dock group by name (created if it doesn't exist; first match wins on duplicate names)")
  .option("--no-context", "Use for self-contained handoffs: skip desktop context (omit --from-main, which currently overrides this option)")
  .option("--notify-main <on|off>", "Report this Pickle's completion to the main agent (default: the new-Pickle setting)")
  .option("--notify-macos <on|off>", "Show a macOS notification when this Pickle completes (default: the new-Pickle setting)")
  .option("--json", "Emit the raw ack JSON to stdout")
  .addHelpText("after", `
Examples:
  $ picky pickle-create "Sentry 조사" --instructions "최근 24h 에러 그룹 정리" --no-context
  $ picky pickle-create --empty
  $ picky pickle-create "release audit" --instructions "지난 주 머지 PR QA" --cwd "$PWD" --no-context
  $ picky pickle-create "리서치" --instructions "경쟁사 조사" --group "Research" --no-context
  $ picky pickle-create "login fix" --instructions "로그인 버그 수정" --worktree ~/Documents/product --branch fix/login --no-context

Worktree:
  --worktree runs plain git: it fetches the base when it lives on origin, then
  \`git worktree add --no-track -b <branch> <path> <base>\`. The folder is
  ~/.worktrees/<repository name>/<last segment of the branch>, for example
  ~/.worktrees/product/login for fix/login. An existing branch or folder is an error.
  If the daemon refuses the Pickle (or cannot be reached), the new worktree and branch
  are removed again. If it is unknown whether the Pickle exists (a timeout, a dropped
  connection), the worktree is kept and its path is in the error.

Caller and context:
  Ordinary Pi, resumed sessions, Pickles, and subagents must omit --from-main.
  For self-contained work, pass --no-context and put all relevant context in --instructions.
  The live Picky main agent does not create Pickles here: it uses its pickle_delegation
  tool, which also records the request in the main conversation. pickle-create rejects --from-main.
  Creation uses the external route. --notify-main and --notify-macos set this Pickle's
  completion notifications; an omitted one takes the new-Pickle default in Settings.
  Neither changes those defaults. Change them later with \`picky pickle-notify\`.
`)
  .option("--wait", "Keep the connection open until the Pickle finishes, then print its final answer (default: fire-and-forget)")
  .action(async (title: string | undefined, options: PickleCreateOptions) => {
    await runWithErrorHandling(() => runPickleCreate(title, options, { isMainAgent: isMainAgentCaller }));
  });
void pickleCreate;

program
  .command("whoami")
  .description("Show the current Picky-hosted session and its dock group without starting an agent.")
  .option("--json", "Print session identity as compact JSON (no conversation content)")
  .action(async (options: SharedOptions) => {
    await runWithErrorHandling(async () => {
      const callerContext = readCliCallerContext();
      if (isMainAgentCaller && callerContext.sessionId !== "picky") throw new Error("--from-main does not match the current caller");
      const connection = await loadCliConnection();
      const event = await sendCommand(connection, { type: "whoami", callerContext }, {
        timeoutMs: 12_000,
        matchEvent: (event, id) => event.type === "cliIdentity" && event.commandId === id ? event : null,
      });
      const identity = PickyCliIdentitySchema.parse(event.identity);
      if (options.json) process.stdout.write(`${JSON.stringify(identity)}\n`);
      else process.stdout.write([
        `${identity.kind}\t${identity.id}\t${JSON.stringify(identity.name)}`,
        `status=${identity.status} createdAt=${identity.createdAt ?? "none"}`,
        `cwd=${JSON.stringify(identity.cwd)} group=${JSON.stringify(identity.group)}`,
        "",
      ].join("\n"));
    });
  });

program
  .command("pickle-rename [target] [name]")
  .description("Change a Pickle display name without restarting work or changing its Pi session file.")
  .option("--self", "Rename the current Pickle; pass only the new name")
  .option("--json", "Print the saved name, ID, and revision as JSON")
  .addHelpText("after", '\nExamples:\n  picky pickle-rename pickle-abc "Research results"\n  picky pickle-rename --self "Research results"\n')
  .action(async (target: string | undefined, name: string | undefined, options: SharedOptions & { self?: boolean }) => {
    await runWithErrorHandling(async () => {
      const { sessionId, title, callerContext } = resolvePickleRenameInput(target, name, options.self === true);
      const connection = await loadCliConnection();
      let event: PickleSessionUpdatedEvent;
      try {
        event = await sendCommand(connection, { type: "renamePickle", sessionId, title, ...(callerContext ? { callerContext } : {}) }, {
          matchEvent: matchPickleSessionUpdated, timeoutMs: 20_000,
        });
      } catch (error) {
        if (error instanceof PickyCliTimeoutError || error instanceof PickyCliConnectionError) {
          error.message += ". The rename result is unconfirmed; check pickle-list --include-archived before retrying.";
        }
        throw error;
      }
      if (event.session.id !== sessionId || event.session.title !== title || event.session.titleOrigin !== "user") {
        throw new Error("The daemon did not confirm the requested name. Check pickle-list --include-archived before retrying.");
      }
      const result = { schemaVersion: 1, id: sessionId, name: event.session.title, revision: event.session.revision ?? 0 };
      process.stdout.write(options.json ? `${JSON.stringify(result)}\n` : `Renamed Pickle ${sessionId} to ${JSON.stringify(result.name)}\n`);
    });
  });

program
  .command("pickle-list")
  .description("List non-archived Pickle sessions shown in the Picky dock, most recently active first, with the matching total and a cursor for the next page.")
  .option("--json", "Emit stable compact JSON for automation (safe allowlisted session, artifact, and dock-group fields)")
  .option("--raw-json", "Emit the legacy filtered session snapshot; may contain sensitive session details")
  .option("--include-archived", "Include archived Pickle sessions hidden from the Picky dock")
  .option("--archived", "List only archived Pickle sessions hidden from the Picky dock")
  .option("--query <text>", "Filter the selected Pickle set by id, title, cwd, status, summary, or final answer")
  .option("--limit <count>", "Maximum rows per page (main-agent calls default to 10 and cap at 20)")
  .option("--cursor <token>", "Continue after the previous page; pass the token printed as next/nextCursor with the same archive and query options")
  .addHelpText("after", `
Counting and paging:
  total counts every Pickle matching the archive scope and --query at the time
  of the call, across all pages: not archived by default, archived only with
  --archived, both with --include-archived. The first page keeps recent-activity order; later pages continue in creation
  order (newest first) and skip the rows already shown, so following each next
  cursor visits every Pickle that exists for the whole walk exactly once, even
  while running Pickles update. --json adds "total" and "nextCursor" (null on
  the last page). Text output ends with a "# total=..." line when --limit or
  --cursor is given, and always for main-agent calls.

Examples:
  $ picky pickle-list
  $ picky pickle-list --json
  $ picky pickle-list --include-archived --json
  $ picky pickle-list --archived --query "sentry"
  $ picky pickle-list --limit 20
  $ picky pickle-list --limit 20 --cursor <token-from-previous-page>
  $ picky pickle-list --raw-json  # legacy snapshot; may expose sensitive session details
`)
  .action(async (options: PickleListOptions) => {
    await runWithErrorHandling(async () => {
      if (options.archived && options.includeArchived) {
        fail("--archived cannot be combined with --include-archived", 64);
      }
      if (options.json && options.rawJson) fail("--json cannot be combined with --raw-json", 64);
      if (isMainAgentCaller && options.json) fail("--json is not available from the Picky main agent; use --query and --limit", 64);
      if (isMainAgentCaller && options.rawJson) fail("--raw-json is not available from the Picky main agent; use --query and --limit", 64);
      const scope = pickleListScope(options);
      const queryApplied = (options.query?.trim().length ?? 0) > 0;
      const fingerprint = pickleListFilterFingerprint(scope, options.query);
      const limit = parseListLimit(options.limit);
      const cursor = parseListCursor(options.cursor, fingerprint);
      const connection = await loadCliConnection();
      const snapshot = await fetchSessionSnapshot(connection);
      const dockGroups = await fetchDockGroups(connection);
      const groupBySessionId = indexDockGroupsBySessionId(dockGroups);
      const page = pagePickleList(filterSessionsForList(snapshot.sessions, options), { limit, cursor, fingerprint });
      const sessions = page.sessions;
      const enrichedSessions = sessions.map((session) => sessionWithDockGroup(session, groupBySessionId.get(session.id)));
      if (options.json) {
        const compactList: CompactPickleListEnvelope = {
          type: "pickleList",
          schemaVersion: 1,
          sessions: enrichedSessions.map(compactSessionForList),
          total: page.total,
          nextCursor: page.nextCursor,
        };
        process.stdout.write(`${JSON.stringify(compactList, null, 2)}\n`);
        return;
      }
      if (options.rawJson) {
        const visibleSnapshot = {
          ...snapshot,
          sessions: enrichedSessions,
          total: page.total,
          nextCursor: page.nextCursor,
        };
        process.stdout.write(`${JSON.stringify(visibleSnapshot, null, 2)}\n`);
        return;
      }
      const footer = isMainAgentCaller || options.limit !== undefined || options.cursor !== undefined
        ? formatPickleListFooter(page, scope, queryApplied)
        : undefined;
      printSessionListText(sessions, groupBySessionId, footer);
    });
  });

program
  .command("pickle-archive <session-id>")
  .addOption(new Option("--archive-mode <mode>", "Required while work remains: continue running, or stop before archiving").choices(["continue", "stopThenArchive"]))
  .description("Archive a Pickle session so it is hidden from the Picky dock. Archived terminal Pickles are deleted after 30 days unless automatic deletion is turned off in Picky settings.")
  .option("--json", "Emit the archive-state event JSON to stdout")
  .addHelpText("after", `
Examples:
  $ picky pickle-archive pickle-abc
`)
  .action(async (sessionId: string, options: SharedOptions) => {
    await runWithErrorHandling(async () => {
      const connection = await loadCliConnection();
      const session = await requireSessionForArchiveAction(connection, sessionId);
      if (session.archived === true) {
        printArchiveNoop(sessionId, true, options.json, session);
        return;
      }
      const event = await setPickleArchiveState(connection, sessionId, true, options.archiveMode);
      printArchiveStateResult(event, options.json, `Archived Pickle ${sessionId}`);
    });
  });

program
  .command("pickle-unarchive <session-id>")
  .description("Restore an archived Pickle session so it reappears in the Picky dock, if it is still within the retention window.")
  .option("--json", "Emit the archive-state event JSON to stdout")
  .addHelpText("after", `
Examples:
  $ picky pickle-unarchive pickle-abc
`)
  .action(async (sessionId: string, options: SharedOptions) => {
    await runWithErrorHandling(async () => {
      const connection = await loadCliConnection();
      const session = await requireSessionForArchiveAction(connection, sessionId);
      if (session.archived !== true) {
        printArchiveNoop(sessionId, false, options.json, session);
        return;
      }
      const event = await setPickleArchiveState(connection, sessionId, false);
      printArchiveStateResult(event, options.json, `Restored Pickle ${sessionId}`);
    });
  });

program
  .command("pickle-notify <session-id>")
  .description("Show or change one Pickle's completion notifications. Without --main or --macos, prints the current settings.")
  .option("--main <on|off>", "Report this Pickle's completion to the main agent")
  .option("--macos <on|off>", "Show a macOS notification when this Pickle completes")
  .option("--json", "Emit { schemaVersion: 1, id, notifications: { main, macos }, changed } to stdout")
  .addHelpText("after", `
Both channels act only on successful completion and are independent of each
other. New-Pickle defaults in Settings do not change existing Pickles, and this
command does not change those defaults. An omitted channel keeps its value.

Examples:
  $ picky pickle-notify pickle-abc
  $ picky pickle-notify pickle-abc --macos on
  $ picky pickle-notify pickle-abc --main off --macos off --json
`)
  .action(async (sessionId: string, options: PickleNotifyOptions) => {
    await runWithErrorHandling(async () => {
      const requested = {
        main: parsePickleNotifyChannel("--main", options.main),
        macos: parsePickleNotifyChannel("--macos", options.macos),
      };
      if (sessionId === "picky") fail("Notification settings apply only to Pickles, not the main agent", 64);
      const connection = await loadCliConnection();
      const session = await fetchSessionByID(connection, sessionId);
      if (!session) fail(`Pickle session not found: ${sessionId}`, 1);
      const current = pickleNotificationState(session);
      const change = {
        ...(requested.main !== undefined && requested.main !== current.main ? { notifyMainOnCompletion: requested.main } : {}),
        ...(requested.macos !== undefined && requested.macos !== current.macos ? { notifyMacOSOnCompletion: requested.macos } : {}),
      };
      if (Object.keys(change).length === 0) {
        printPickleNotifications(sessionId, current, false, options.json);
        return;
      }
      const event = await sendCommand(connection, { type: "setPickleNotifications", sessionId, ...change, ...callerFields }, {
        matchEvent: matchPickleSessionUpdated,
        timeoutMs: 17_000,
      });
      printPickleNotifications(sessionId, pickleNotificationState(event.session), true, options.json);
    });
  });

program
  .command("pickle-group-list")
  .description("List Pickle dock groups defined in the Picky app dock.")
  .option("--json", "Emit the dock groups JSON to stdout")
  .option("--include-archived", "Include archived Pickle members hidden by default")
  .addHelpText("after", `
Examples:
  $ picky pickle-group-list
  $ picky pickle-group-list --include-archived
  $ picky pickle-group-list --json
`)
  .action(async (options: PickleGroupListOptions) => {
    await runWithErrorHandling(async () => {
      if (isMainAgentCaller && options.json) fail("--json is not available from the Picky main agent", 64);
      const connection = await loadCliConnection();
      const snapshot = await sendCommand(connection, { type: "listDockGroups", ...callerFields }, {
        matchEvent: (event) => (event.type === "dockGroupsSnapshot" ? event : null),
      });
      if (snapshot.type !== "dockGroupsSnapshot") return;
      const groups = !options.includeArchived
        ? excludeArchivedGroupMembers(snapshot.groups, (await fetchSessionSnapshot(connection)).sessions)
        : snapshot.groups;
      if (options.json) {
        process.stdout.write(`${JSON.stringify(groups, null, 2)}\n`);
        return;
      }
      if (groups.length === 0) {
        process.stdout.write("(no groups)\n");
        return;
      }
      for (const group of groups) {
        const name = isMainAgentCaller
          ? normalizeMainAgentListText(group.name, MAIN_AGENT_TEXT_MAX_CHARS) || "(untitled)"
          : group.name.trim().length > 0 ? group.name : "(untitled)";
        const members = isMainAgentCaller ? formatGroupMemberIDs(group.memberSessionIds) : String(group.memberSessionIds.length);
        const id = isMainAgentCaller ? normalizeMainAgentListText(group.id, MAIN_AGENT_ID_MAX_CHARS) : group.id;
        process.stdout.write(`${id}\t${name}\tmembers=${members}\n`);
      }
    });
  });

program
  .command("pickle-group-create <name> [session-ids...]")
  .description("Create a persisted Picky dock group, optionally with existing Pickle session IDs.")
  .action(async (name: string, sessionIds: string[]) => {
    await runWithErrorHandling(async () => {
      await runDockGroupMutation({ groupAction: "create", name, sessionIds });
    });
  });

program
  .command("pickle-group-add <group-id> <session-ids...>")
  .description("Move existing Pickles into a dock group by exact IDs.")
  .action(async (groupId: string, sessionIds: string[]) => {
    await runWithErrorHandling(async () => {
      await runDockGroupMutation({ groupAction: "addMembers", groupId, sessionIds });
    });
  });

program
  .command("pickle-group-remove-members <group-id> <session-ids...>")
  .description("Move members out of a group while keeping the Pickles active in the top-level dock.")
  .action(async (groupId: string, sessionIds: string[]) => {
    await runWithErrorHandling(async () => {
      await runDockGroupMutation({ groupAction: "removeMembers", groupId, sessionIds });
    });
  });

program
  .command("pickle-group-remove <group-id>")
  .description("Remove a dock group and keep all of its Pickles active at top level.")
  .action(async (groupId: string) => {
    await runWithErrorHandling(async () => {
      await runDockGroupMutation({ groupAction: "removeGroup", groupId });
    });
  });

program
  .command("pickle-group-delete <group-id>")
  .addOption(new Option("--archive-mode <mode>", "Choose how to archive members that still have work").choices(["continue", "stopThenArchive"]))
  .description("Remove a dock group and archive every Pickle in it. Requires explicit confirmation flags.")
  .option("--archive-members", "Archive every group member")
  .option("--confirm", "Confirm the destructive group operation")
  .action(async (groupId: string, options: { archiveMembers?: boolean; confirm?: boolean; archiveMode?: "continue" | "stopThenArchive" }) => {
    await runWithErrorHandling(async () => {
      if (!options.archiveMembers || !options.confirm) {
        fail("pickle-group-delete requires --archive-members --confirm", 64);
      }
      await runDockGroupMutation({ groupAction: "archiveGroup", groupId, archiveMode: options.archiveMode });
    });
  });

const ptt = program
  .command("ptt")
  .description("Control Picky push-to-talk from external integrations such as hardware buttons.");

ptt
  .command("press")
  .description("Start a Picky push-to-talk turn, equivalent to pressing the configured PTT shortcut.")
  .option("--json", "Emit the raw ack JSON to stdout")
  .addHelpText("after", `
Examples:
  $ picky ptt press
`)
  .action(async (options: SharedOptions) => {
    await runWithErrorHandling(async () => {
      rejectForMainAgent("ptt");
      const connection = await loadCliConnection();
      const ack = await sendCommand(connection, { type: "controlPushToTalkFromExternal", action: "press" }, {
        matchEvent: matchPushToTalkControlAck("press"),
      });
      printAck(ack, options.json, "PTT press sent");
    });
  });

ptt
  .command("release")
  .description("End the current Picky push-to-talk turn, equivalent to releasing the configured PTT shortcut.")
  .option("--json", "Emit the raw ack JSON to stdout")
  .addHelpText("after", `
Examples:
  $ picky ptt release
`)
  .action(async (options: SharedOptions) => {
    await runWithErrorHandling(async () => {
      rejectForMainAgent("ptt");
      const connection = await loadCliConnection();
      const ack = await sendCommand(connection, { type: "controlPushToTalkFromExternal", action: "release" }, {
        matchEvent: matchPushToTalkControlAck("release"),
      });
      printAck(ack, options.json, "PTT release sent");
    });
  });
void ptt;

type AlarmCommandResult = Extract<EventEnvelope, { type: "alarmCommandResult" }>;
type CliAlarm = AlarmCommandResult["alarms"][number];

function matchAlarmCommandResult(event: EventEnvelope, commandId: string): AlarmCommandResult | null {
  return event.type === "alarmCommandResult" && event.commandId === commandId ? event : null;
}

async function sendAlarmCommand(command: { type: string; [key: string]: unknown }): Promise<AlarmCommandResult> {
  const connection = await loadCliConnection();
  return await sendCommand(connection, { ...command, ...callerFields }, { matchEvent: matchAlarmCommandResult });
}

function alarmTimeInput<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (error instanceof AlarmTimeError) fail(error.message, 64);
    throw error;
  }
}

function describeAlarm(alarm: CliAlarm): string {
  const label = alarm.label ? `[${alarm.label}] ` : "";
  return `${alarm.id}  ${formatAlarmTime(alarm.fireAt)}  ${alarm.state}  ${label}${alarm.message}`;
}

function printAlarmResult(result: AlarmCommandResult, json: boolean | undefined, line: string): void {
  if (json) {
    process.stdout.write(`${JSON.stringify({ schemaVersion: 1, ...(result.alarm ? { alarm: result.alarm } : {}), alarms: result.alarms }, null, 2)}\n`);
    return;
  }
  process.stdout.write(`${line}\n`);
}

program
  .command("alarm-add <message>")
  .description("Set an alarm. At its time Picky shows <message> in the dock until it is dismissed, plays a sound, and reads it aloud when idle.")
  .option("--at <time>", 'HH:MM today, "YYYY-MM-DD HH:MM" (local time), or an ISO timestamp with an offset')
  .option("--in <duration>", "From now, such as 10m, 1h, or 1h30m")
  .option("--label <name>", "Short name to find the alarm again, such as leave")
  .option("--json", "Emit { schemaVersion: 1, alarm, alarms } to stdout")
  .addHelpText("after", `
Pass exactly one of --at or --in. A time that already passed today is an
error, not tomorrow; pass a date for another day.

Examples:
  $ picky alarm-add "Leave work in 10 minutes" --at 18:20 --label leave
  $ picky alarm-add "Time to take your medicine" --in 30m
  $ picky alarm-add "Prepare for standup" --at "2026-10-24 09:50"
`)
  .action(async (message: string, options: { at?: string; in?: string; label?: string; json?: boolean }) => {
    await runWithErrorHandling(async () => {
      if ((options.at === undefined) === (options.in === undefined)) fail("Pass exactly one of --at or --in", 64);
      const fireAt = alarmTimeInput(() => options.at !== undefined
        ? parseAlarmAt(options.at)
        : new Date(Date.now() + parseAlarmDuration(options.in!)));
      const result = await sendAlarmCommand({
        type: "addAlarm",
        fireAt: fireAt.toISOString(),
        message,
        ...(options.label?.trim() ? { label: options.label.trim() } : {}),
      });
      const alarm = result.alarm!;
      printAlarmResult(result, options.json, `Alarm set for ${formatAlarmTime(alarm.fireAt)} (${alarm.id})`);
    });
  });

program
  .command("alarm-list")
  .description("List alarms, soonest first. States: scheduled, ringing (shown until dismissed), missed (its time passed while the Mac slept or Picky was closed).")
  .option("--json", "Emit { schemaVersion: 1, alarms } to stdout")
  .action(async (options: { json?: boolean }) => {
    await runWithErrorHandling(async () => {
      const result = await sendAlarmCommand({ type: "listAlarms" });
      printAlarmResult(result, options.json, result.alarms.length === 0 ? "(no alarms)" : result.alarms.map(describeAlarm).join("\n"));
    });
  });

program
  .command("alarm-cancel [alarm-id]")
  .description("Cancel a scheduled alarm, or dismiss a ringing or missed one.")
  .option("--label <name>", "Cancel the alarm with this label instead of an id; fails when several alarms share it")
  .option("--json", "Emit { schemaVersion: 1, alarm, alarms } to stdout")
  .addHelpText("after", `
Examples:
  $ picky alarm-cancel alarm-1a2b3c4d
  $ picky alarm-cancel --label leave
`)
  .action(async (alarmId: string | undefined, options: { label?: string; json?: boolean }) => {
    await runWithErrorHandling(async () => {
      if ((alarmId === undefined) === (options.label === undefined)) fail("Pass an alarm id or --label, not both", 64);
      let id = alarmId;
      if (options.label !== undefined) {
        const label = options.label.trim();
        const matches = (await sendAlarmCommand({ type: "listAlarms" })).alarms.filter((alarm) => alarm.label === label);
        if (matches.length === 0) fail(`No alarm with label: ${label}`, 1);
        if (matches.length > 1) fail(`Several alarms have label ${label}; pass an id:\n${matches.map(describeAlarm).join("\n")}`, 1);
        id = matches[0]!.id;
      }
      const result = await sendAlarmCommand({ type: "removeAlarm", alarmId: id });
      printAlarmResult(result, options.json, `Alarm removed (${id})`);
    });
  });

program
  .command("alarm-snooze <alarm-id> [duration]")
  .description("Ring the alarm again after [duration] (default 5m), whatever its state.")
  .option("--json", "Emit { schemaVersion: 1, alarm, alarms } to stdout")
  .action(async (alarmId: string, duration: string | undefined, options: { json?: boolean }) => {
    await runWithErrorHandling(async () => {
      const ms = alarmTimeInput(() => parseAlarmDuration(duration ?? "5m"));
      const result = await sendAlarmCommand({ type: "snoozeAlarm", alarmId, minutes: Math.round(ms / 60_000) });
      printAlarmResult(result, options.json, `Alarm snoozed until ${formatAlarmTime(result.alarm!.fireAt)} (${alarmId})`);
    });
  });

registerInboxCommands(program, {
  send: async (command, matchEvent) => sendCommand(await loadCliConnection(), { ...command, ...callerFields }, { matchEvent, timeoutMs: 30_000 }),
  run: runWithErrorHandling,
  fail,
});

registerVaultCommands(program, {
  send: async (command, matchEvent) => sendCommand(await loadCliConnection(), { ...command, ...callerFields }, { matchEvent, timeoutMs: 30_000 }),
  run: runWithErrorHandling,
  fail,
});

registerGmailCommands(program, {
  send: async (command, matchEvent, timeoutMs) => sendCommand(await loadCliConnection(), { ...command, ...callerFields }, { matchEvent, timeoutMs }),
  run: runWithErrorHandling,
  fail,
});

registerMeetingCommands(program, {
  // `meeting-brief --wait` waits for the primary to write it (up to 11 minutes on the Host's link when a Task gathers for it); everything else answers at once.
  send: async (command, matchEvent) => sendCommand(await loadCliConnection(), { ...command, ...callerFields }, { matchEvent, timeoutMs: command.type === "writeMeetingBriefing" && command.wait === true ? MEETING_BRIEF_CLI_TIMEOUT_MS : 60_000 }),
  run: runWithErrorHandling,
  fail,
});

program
  .command("settings-list")
  .description("List Picky settings that can be read or changed through the running app.")
  .option("--json", "Emit the raw settings acknowledgement JSON to stdout")
  .action(async (options: SharedOptions) => {
    await runWithErrorHandling(async () => {
      const connection = await loadCliConnection();
      const ack = await sendCommand(connection, { type: "listPickySettings", ...callerFields }, {
        matchEvent: matchPickySettingsAck,
      });
      printPickySettingsResult("list", ack, options.json);
    });
  });

program
  .command("settings-get <key>")
  .description("Read one Picky setting by catalog key.")
  .option("--json", "Emit the raw settings acknowledgement JSON to stdout")
  .action(async (key: string, options: SharedOptions) => {
    await runWithErrorHandling(async () => {
      const connection = await loadCliConnection();
      const ack = await sendCommand(connection, { type: "getPickySettings", key, ...callerFields }, {
        matchEvent: matchPickySettingsAck,
      });
      printPickySettingsResult("get", ack, options.json);
    });
  });

program
  .command("settings-set <key> <value>")
  .description("Change one Picky setting. Boolean values accept true/false/on/off; toggle is available for catalog entries that allow it.")
  .option("--display <id>", "Target a display for hud.dockVisible")
  .option("--json", "Emit the raw settings acknowledgement JSON to stdout")
  .action(async (key: string, rawValue: string, options: SharedOptions & { display?: string }) => {
    await runWithErrorHandling(async () => {
      if (options.display && key !== "hud.dockVisible") {
        fail("--display is available only for hud.dockVisible", 64);
      }
      const parsed = parsePickySettingValue(rawValue);
      const connection = await loadCliConnection();
      const ack = await sendCommand(connection, {
        type: "setPickySettings",
        key,
        value: parsed.value,
        ...(parsed.toggle ? { toggle: true } : {}),
        ...(options.display ? { displayId: options.display } : {}),
        ...callerFields,
      }, {
        matchEvent: matchPickySettingsAck,
      });
      printPickySettingsResult("set", ack, options.json);
    });
  });

registerUiThemeCommands(program, {
  setting: async (value) => {
    const connection = await loadCliConnection();
    const command = value === undefined
      ? { type: "getPickySettings" as const, key: UI_THEME_SETTING_KEY, ...callerFields }
      : { type: "setPickySettings" as const, key: UI_THEME_SETTING_KEY, value, ...callerFields };
    const ack = await sendCommand(connection, command, { matchEvent: matchPickySettingsAck });
    return ack.result as UiThemeSettingResult;
  },
  readStdin: readFeedbackStdin,
  run: runWithErrorHandling,
  fail,
});

program
  .command("feedback [message]")
  .description("Send a bug report, idea, or other feedback to the Picky team, the same way as the feedback form in Picky Hub. Picky stores it and sends it in the background, retrying if the network is down.")
  .addOption(new Option("--category <category>", "What kind of feedback").choices(["bug", "idea", "other"]).default("bug"))
  .addOption(new Option("--diagnostics <scope>", "Diagnostics to attach: off, logs (recent Picky logs), or full (logs plus sanitized settings)").choices([...FEEDBACK_DIAGNOSTICS_OPTIONS]).default("logs"))
  .option("--attach <path>", "Attach a file such as a screenshot or screen recording; repeat for more (up to 5)", (value: string, previous: string[] = []) => [...previous, value])
  .option("--stdin", "Read the report from standard input instead of the argument")
  .option("--json", "Emit the raw acknowledgement JSON to stdout")
  .addHelpText("after", `
Examples:
  $ picky feedback "The dock stopped updating after the Pickle finished."
  $ picky feedback --category idea "Let me pin a Pickle to the top of the dock"
  $ picky feedback --stdin --attach ./screenshot.png <<'EOF'
  What happened: ...
  Expected: ...
  EOF
`)
  .action(async (message: string | undefined, options: { category: string; diagnostics: string; attach?: string[]; stdin?: boolean; json?: boolean }) => {
    await runWithErrorHandling(async () => {
      let fields;
      try {
        fields = buildFeedbackCommand(message, options.stdin ? await readFeedbackStdin() : undefined, options, process.cwd());
      } catch (error) {
        if (error instanceof FeedbackInputError) fail(error.message, 64);
        throw error;
      }
      const connection = await loadCliConnection();
      const ack = await sendCommand(connection, { ...fields, ...callerFields }, {
        // The app answers once the report and copies of its files are stored, which can take a while for large recordings.
        timeoutMs: 130_000,
        matchEvent: (event, commandId) => event.type === "feedbackSubmissionAck" && event.commandId === commandId ? event : null,
      });
      if (options.json) {
        process.stdout.write(`${JSON.stringify({ schemaVersion: 1, feedbackId: ack.feedbackId }, null, 2)}\n`);
        return;
      }
      process.stdout.write(`Feedback saved (${ack.feedbackId}). Picky sends it in the background; its status shows in Hub's feedback form.\n`);
    });
  });

program
  .command("mcp-list")
  .description("List the MCP servers in Pi's global mcp.json with their connection state. Connecting to every server can take a while.")
  .option("--json", "Emit the raw listing JSON to stdout")
  .action(async (options: SharedOptions) => {
    await runWithErrorHandling(async () => {
      const connection = await loadCliConnection();
      const event = await sendCommand(connection, { type: "listMcpServers" }, {
        timeoutMs: 120_000,
        matchEvent: (candidate, id) => candidate.type === "mcpServerList" && candidate.commandId === id ? candidate : null,
      });
      if (!event.ok) throw new PickyCliServerError("mcp_list_failed", event.errorMessage ?? "Could not list MCP servers");
      if (options.json) {
        process.stdout.write(`${JSON.stringify({ configPath: event.configPath, servers: event.servers, configErrors: event.configErrors }, null, 2)}\n`);
        return;
      }
      process.stdout.write(formatMcpServerList(event));
    });
  });

program
  .command("mcp-add <name> <config-json>")
  .description("Add one MCP server to Pi's global mcp.json. <config-json> is the server's own entry, such as {\"url\":\"https://...\"} or {\"command\":\"npx\",\"args\":[...]}. Running Picky sessions pick it up automatically.")
  .addOption(new Option("--scope <scope>", "Who may use the server: all (the main agent and every Pickle) or main (the main agent only)").choices(["all", "main"]).default("all"))
  .option("--json", "Emit the raw result JSON to stdout")
  .addHelpText("after", `
Examples:
  $ picky mcp-add sentry '{"url":"https://mcp.sentry.dev/mcp"}'
  $ picky mcp-add context7 '{"command":"npx","args":["-y","@upstash/context7-mcp"]}'
  $ picky mcp-add notes '{"url":"https://notes.example/mcp"}' --scope main
`)
  .action(async (name: string, configJson: string, options: SharedOptions & { scope: "all" | "main" }) => {
    await runWithErrorHandling(async () => {
      const connection = await loadCliConnection();
      const event = await sendCommand(connection, { type: "addMcpServer", name, configJson, pickyScope: options.scope }, {
        timeoutMs: 30_000,
        matchEvent: (candidate, id) => candidate.type === "mcpServerOperationCompleted" && candidate.requestId === id ? candidate : null,
      });
      if (options.json) process.stdout.write(`${JSON.stringify(event, null, 2)}\n`);
      if (!event.ok) throw new PickyCliServerError(event.errorCode ?? "mcp_add_failed", event.errorMessage ?? `Could not add MCP server "${name}"`);
      if (!options.json) {
        process.stdout.write(`Added MCP server "${name}" (scope=${options.scope}). Running sessions reload it automatically; run \`picky mcp-list\` to check the connection.\n`);
      }
    });
  });

const device = program
  .command("device")
  .description("Operate other Mac apps through the running Picky app, through accessibility. Picky does not ask before it acts; the Operate apps setting and blocked apps still refuse. Google Chrome pages: use picky chrome.");

device
  .command("run")
  .description("Run the steps in a request body, one after another, and stop at the first step that does not go through.")
  .option("--file <path>", "Read the request JSON from a file")
  .option("--stdin", "Read the request JSON from standard input")
  .option("--json", "Print the run result as JSON instead of one line per step")
  .addHelpText("after", `
The request body is JSON: { "steps": [ ... ], "limits": { "maxDurationMs": 60000 } } (limits is optional, at most 300000).
  { "steps": [ { "op": "snapshot", "app": "com.apple.TextEdit" },
               { "op": "click", "target": { "app": "com.apple.TextEdit", "role": "button", "name": "Save" } } ] }
Steps (at most 32), with their fields (? is optional; unknown fields are rejected). Only confirm asks the user:
  snapshot  app, window?, query?, max?
  read      target
  wait_for  target, gone?, value?, timeoutMs?
  expect    target, value?, checked?
  click     target, action? (press | open | confirm | show_menu), timeoutMs?, optional?
  set       target, value or checked, timeoutMs?, optional?
  type      target, text, replace?, timeoutMs?, optional?
  key       app, window?, combo (for example enter, cmd+s)
  menu      app, path (for example ["File", "Export as PDF\u2026"])
  open      app (launch it)
  confirm   label
  scroll    target (the area to scroll) or app and window?, direction (up | down | left | right), amount?
A target is a ref copied from a snapshot ({ "ref": "w<window>:s<snapshot>:<row>" }) or
{ "app", "window"?, "role"?, "name"?, "nameContains"?, "id"?, "index"? }. A row with no name of its own is named by the text
inside it, so target it with nameContains. To open a list item, click it and then send key enter; use "action": "open" only if that does not work.
A snapshot's first line names the window: window <id> "<title>". A window field takes that id too, which keeps naming
the same window when its title changes.
A run that ends with an input prints the window's new state: do not snapshot again just to check.
Picky does not ask before a step runs. It refuses when Operate apps is turned off (turned_off) or the app is blocked (blocked_target); a confirm step stops the run until the user answers (needs_approval means they declined).
Run it in the foreground (bash without runInBackground, not bash_async) with a bash timeout of at least 200 seconds: a confirm step may wait for the user.
`)
  .action((options: { file?: string; stdin?: boolean; json?: boolean }) => runDeviceCommand(async () => {
    await executeDeviceRun(await loadDeviceRunInput(options), options.json);
  }));

device
  .command("snapshot")
  .description("Read one window of an app as compact text with refs, without changing anything.")
  .requiredOption("--app <bundle-id>", "Bundle id of the app, for example com.apple.TextEdit")
  .option("--window <title-or-id>", "Part of the window title, or the window id a snapshot's first line shows (a title can change; the id does not)")
  .option("--query <text>", "Keep only the rows that match this text (prefer it: the output is shorter and carries less of the user's screen text)")
  .option("--max <rows>", "Show at most this many rows (default 80)")
  .option("--json", "Print the run result as JSON instead of one line per step")
  .action((options: { app: string; window?: string; query?: string; max?: string; json?: boolean }) => runDeviceCommand(async () => {
    await executeDeviceRun(snapshotRunInput(options), options.json);
  }));

device
  .command("status")
  .description("Show whether the Picky app is connected for device control. The app reports the engine's state during a run.")
  .option("--json", "Print the status as JSON")
  .action((options: SharedOptions) => runDeviceCommand(() => executeDeviceStatus(options.json)));

const chrome = program
  .command("chrome [command] [args...]")
  .description("Operate web pages in the user's own Google Chrome (tabs by page id) through Picky's Chrome connection. Picky does not ask before a command runs; the Operate apps setting and blocked apps still refuse. Not for Safari or other browsers: use picky device there.")
  .allowUnknownOption(true)
  .helpOption(false)
  .addHelpText("after", `
Commands (picky chrome <command> --help prints its own options):
  ${[...CHROME_COMMANDS, ...PICKY_CHROME_COMMANDS].join(", ")}
  upload_file <pageId> <uid> <files..> sends files from this Mac to the page; paths in hidden folders, key stores, and browser profiles are refused.
  status, stop, start (reconnect to Chrome)
Start with list_pages --query <text> (only the matching tabs are printed), then take_snapshot <pageId>; act on uids from the newest snapshot. new_page <url> [--background] opens a tab.
Do not sleep between commands: click, fill, type_text, press_key, navigate_page, and new_page wait for the page to settle before they answer. If content arrives later, use wait_for <pageId> --text <text> --timeout <ms> (also --url, --closed, --dialog; see wait_for --help). To fill several fields, repeat fill. Other answers show only the tab they are about, in text or with --output-format json.
start (reconnect) prints which page ids changed.
The first connection needs Chrome 144+ with chrome://inspect/#remote-debugging turned on, and the user presses Allow once. When it is off, Picky opens that page in Chrome; ask the user to turn it on there.
Run it in the foreground (not bash_async) with a bash timeout of at least 200 seconds: the first connection waits for the user to press Allow in Chrome.
`)
  .action((command: string | undefined, args: string[]) => runWithErrorHandling(async () => {
    // The help option is off so that `picky chrome <command> --help` reaches the engine; the command's own help is here.
    if (command === undefined || ["--help", "-h", "help"].includes(command)) {
      chrome.outputHelp();
      return;
    }
    try {
      await executeChromeCommand(command, args);
    } catch (error) {
      if (error instanceof ChromeCommandError) fail(error.message, chromeErrorExitCode(error));
      throw error;
    }
  }));

program
  .command("pickle-steer <session-id> <text>")
  .description("Steer an existing Pickle at its next steering point.")
  .action(async (sessionId: string, text: string) => {
    await runWithErrorHandling(async () => {
      const connection = await loadCliConnection();
      await ensureSessionIsSteerable(connection, sessionId, "follow-up");
      await sendPickleInput(connection, "steer", sessionId, text);
      process.stdout.write(`Steering sent to ${sessionId}\n`);
    });
  });

program
  .command("pickle-followup <session-id> <text>")
  .description("Append <text> as a follow-up turn to an existing Pickle session.")
  .option("--no-context", "Skip app-side context capture for the follow-up")
  .addHelpText("after", `
Examples:
  $ picky pickle-followup pickle-abc "production 환경으로 다시"
`)
  .action(async (sessionId: string, text: string, options: { context?: boolean }) => {
    await runWithErrorHandling(async () => {
      const connection = await loadCliConnection();
      await ensureSessionIsSteerable(connection, sessionId, "follow-up");
      // No bespoke ack event yet — the daemon does not return a "followUp accepted"
      // event today. Use a short ack timeout and resolve as soon as a session update
      // tagged with the same session id arrives, which the supervisor emits when the
      // queued follow-up lands.
      // Exit on the next session update (full lifecycle or thin metadata) for
      // this session, with a small grace period.
      void options;
      await sendPickleInput(connection, "followUp", sessionId, text);
      process.stdout.write(`Queued follow-up for ${sessionId}\n`);
    });
  });

program
  .command("pickle-abort <session-id>")
  .description("Abort an in-flight Pickle session.")
  .addHelpText("after", `
Examples:
  $ picky pickle-abort pickle-abc
`)
  .action(async (sessionId: string) => {
    await runWithErrorHandling(async () => {
      const connection = await loadCliConnection();
      await ensureSessionIsSteerable(connection, sessionId, "abort");
      await sendCommand(connection, { type: "controlPickle", pickleAction: "abort", sessionId, ...callerFields }, {
        matchEvent: matchPickleSessionUpdated,
        timeoutMs: 4_000,
      });
      process.stdout.write(`Abort requested for ${sessionId}\n`);
    });
  });

function resolvePickleRenameInput(target: string | undefined, name: string | undefined, self: boolean) {
  if (!target || (self ? name !== undefined : name === undefined)) {
    throw new Error('Use pickle-rename <id> "<name>" or pickle-rename --self "<name>". Do not combine --self with an ID.');
  }
  const callerContext = self ? readCliCallerContext() : undefined;
  const sessionId = callerContext?.sessionId ?? target;
  if (sessionId === "picky") throw new Error("Only Pickle names can be changed");
  if (callerContext && isMainAgentCaller) throw new Error("--from-main does not match the current Pickle caller");
  const title = normalizePickleRenameTitle(self ? target : name!);
  return { sessionId, title, callerContext };
}

async function sendPickleInput(
  connection: Awaited<ReturnType<typeof loadCliConnection>>,
  type: "steer" | "followUp",
  sessionId: string,
  text: string,
): Promise<void> {
  await sendCommand(connection, { type: "controlPickle", pickleAction: type, sessionId, text, ...callerFields }, {
    matchEvent: matchPickleSessionUpdated,
    timeoutMs: 4_000,
  });
}

async function runDockGroupMutation(input: {
  groupAction: "create" | "addMembers" | "removeMembers" | "removeGroup" | "archiveGroup";
  groupId?: string;
  archiveMode?: "continue" | "stopThenArchive";
  name?: string;
  sessionIds?: string[];
}): Promise<void> {
  const connection = await loadCliConnection();
  const snapshot = await sendCommand(connection, {
    type: "manageDockGroups",
    ...input,
    ...callerFields,
  }, {
    matchEvent: (event) => event.type === "dockGroupsSnapshot" ? event : null,
  });
  if (snapshot.type !== "dockGroupsSnapshot") return;
  process.stdout.write(`Updated Pickle dock groups (${snapshot.groups.length} groups)\n`);
}

function excludeArchivedGroupMembers(groups: DockGroup[], sessions: PickyAgentSession[]): DockGroup[] {
  const archivedSessionIds = new Set(
    sessions.filter((session) => session.archived === true).map((session) => session.id),
  );
  if (archivedSessionIds.size === 0) return groups;
  return groups.map((group) => ({
    ...group,
    memberSessionIds: group.memberSessionIds.filter((sessionId) => !archivedSessionIds.has(sessionId)),
  }));
}

function formatGroupMemberIDs(sessionIds: string[]): string {
  if (sessionIds.length === 0) return "none";
  const shown = sessionIds
    .slice(0, 50)
    .map((sessionId) => normalizeMainAgentListText(sessionId, MAIN_AGENT_ID_MAX_CHARS))
    .join(",");
  const remaining = sessionIds.length - 50;
  return remaining > 0 ? `${shown},…(+${remaining})` : shown;
}

function parseListLimit(raw: string | undefined): number {
  if (raw === undefined) return isMainAgentCaller ? MAIN_AGENT_LIST_DEFAULT : Number.MAX_SAFE_INTEGER;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) fail("--limit must be a positive integer", 64);
  return isMainAgentCaller ? Math.min(parsed, MAIN_AGENT_LIST_MAX) : parsed;
}

function pickleListScope(options: { archived?: boolean; includeArchived?: boolean }): PickleListScope {
  if (options.archived) return "archived";
  return options.includeArchived ? "all" : "active";
}

function printSessionListText(sessions: PickyAgentSession[], groupBySessionId: Map<string, DockGroup>, footer: string | undefined): void {
  if (sessions.length === 0) process.stdout.write("(no sessions)\n");
  for (const session of sessions) {
    process.stdout.write(`${formatSessionListRow(session, groupBySessionId.get(session.id))}\n`);
  }
  if (footer) process.stdout.write(`${footer}\n`);
}

function parseListCursor(raw: string | undefined, fingerprint: string): PickleListCursor | undefined {
  if (raw === undefined) return undefined;
  try {
    return decodePickleListCursor(raw.trim(), fingerprint);
  } catch (error) {
    if (error instanceof PickleListCursorError) fail(error.message, 64);
    throw error;
  }
}

function rejectForMainAgent(command: string): void {
  if (isMainAgentCaller) fail(`${command} cannot be called from the Picky main agent`, 64);
}

/** Archived work may be stopped, but ordinary follow-up must explicitly restore visibility. */
async function ensureSessionIsSteerable(connection: Awaited<ReturnType<typeof loadCliConnection>>, sessionId: string, action: "follow-up" | "abort"): Promise<void> {
  const target = await fetchSessionByID(connection, sessionId);
  if (!target) fail(`Pickle session not found: ${sessionId}`, 1);
  if (target.archived === true && action !== "abort") {
    fail(`Pickle session ${sessionId} is archived; restore it from the Picky dock or with \`picky pickle-unarchive ${sessionId}\` before sending a ${action}.`, 1);
  }
}

async function requireSessionForArchiveAction(connection: Awaited<ReturnType<typeof loadCliConnection>>, sessionId: string): Promise<PickyAgentSession> {
  const target = await fetchSessionByID(connection, sessionId);
  if (!target) fail(`Pickle session not found: ${sessionId}`, 1);
  return target;
}

async function fetchSessionByID(connection: Awaited<ReturnType<typeof loadCliConnection>>, sessionId: string): Promise<PickyAgentSession | undefined> {
  if (!isMainAgentCaller) {
    const snapshot = await fetchSessionSnapshot(connection);
    return snapshot.sessions.find((session) => session.id === sessionId);
  }
  const event = await sendCommand(connection, { type: "getPickle", sessionId, ...callerFields }, { matchEvent: matchPickleSessionUpdated });
  return event.session;
}

async function fetchSessionSnapshot(connection: Awaited<ReturnType<typeof loadCliConnection>>): Promise<PickleSessionsSnapshotEvent> {
  return await sendCommand(connection, { type: "listPickles", ...callerFields }, {
    matchEvent: (event, commandId) => (event.type === "pickleSessionsSnapshot" && event.commandId === commandId ? event : null),
  });
}

function matchPickleSessionUpdated(event: EventEnvelope, commandId: string): PickleSessionUpdatedEvent | null {
  return event.type === "pickleSessionUpdated" && event.commandId === commandId ? event : null;
}

async function fetchDockGroups(connection: Awaited<ReturnType<typeof loadCliConnection>>): Promise<DockGroup[]> {
  const snapshot = await sendCommand(connection, { type: "listDockGroups", ...callerFields }, {
    matchEvent: (event) => event.type === "dockGroupsSnapshot" ? event : null,
  });
  return snapshot.type === "dockGroupsSnapshot" ? snapshot.groups : [];
}

function indexDockGroupsBySessionId(groups: DockGroup[]): Map<string, DockGroup> {
  const result = new Map<string, DockGroup>();
  for (const group of groups) {
    for (const sessionId of group.memberSessionIds) {
      if (!result.has(sessionId)) result.set(sessionId, group);
    }
  }
  return result;
}

type SessionWithDockGroup = PickyAgentSession & { dockGroup?: CompactPickleListDockGroup };

function sessionWithDockGroup(session: PickyAgentSession, group: DockGroup | undefined): SessionWithDockGroup {
  if (!group) return session;
  return {
    ...session,
    dockGroup: { id: group.id, name: group.name, color: group.color, collapsed: group.collapsed },
  };
}

function compactSessionForList(session: SessionWithDockGroup): CompactPickleListSession {
  const compactSession: CompactPickleListSession = {
    id: session.id,
    title: session.title,
    status: session.status,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    archived: session.archived === true,
    artifacts: session.artifacts.map(compactArtifactForList),
  };
  if (session.cwd !== undefined) compactSession.cwd = session.cwd;
  if (session.archivedAt !== undefined) compactSession.archivedAt = session.archivedAt;
  if (session.dockGroup !== undefined) {
    compactSession.dockGroup = {
      id: session.dockGroup.id,
      name: session.dockGroup.name,
      color: session.dockGroup.color,
      collapsed: session.dockGroup.collapsed,
    };
  }
  return compactSession;
}

function compactArtifactForList(artifact: PickyAgentSession["artifacts"][number]): CompactPickleListArtifact {
  const compactArtifact: CompactPickleListArtifact = {
    id: artifact.id,
    kind: artifact.kind,
    title: artifact.title,
    updatedAt: artifact.updatedAt,
  };
  if (artifact.url !== undefined) compactArtifact.url = artifact.url;
  return compactArtifact;
}

function filterSessionsForList(sessions: PickyAgentSession[], options: { includeArchived?: boolean; archived?: boolean; query?: string }): PickyAgentSession[] {
  const selected = options.archived
    ? sessions.filter((session) => session.archived === true)
    : options.includeArchived
      ? sessions
      : sessions.filter((session) => session.archived !== true);
  const query = options.query?.trim().toLowerCase();
  if (!query) return selected;
  return selected.filter((session) => sessionSearchText(session).includes(query));
}

function sessionSearchText(session: PickyAgentSession): string {
  return [
    session.id,
    session.title,
    session.cwd,
    session.status,
    session.lastSummary,
    session.finalAnswer,
  ].filter((value): value is string => typeof value === "string" && value.length > 0).join(" ").toLowerCase();
}

function formatSessionListRow(session: PickyAgentSession, group: DockGroup | undefined): string {
  const cwd = session.cwd ? ` cwd=${session.cwd}` : "";
  const archived = session.archived === true ? " archived=true" : "";
  const archivedAt = session.archived === true && session.archivedAt ? ` archivedAt=${session.archivedAt}` : "";
  const dockGroup = formatSessionDockGroup(group, false);
  if (!isMainAgentCaller) return `${session.id}\t${session.status}\t${session.title}${cwd}${archived}${archivedAt}${dockGroup}`;

  const pendingInput = session.pendingExtensionUiRequest ? " pendingInput=true" : "";
  const changedFiles = session.changedFiles.length > 0 ? ` changedFiles=${session.changedFiles.length}` : "";
  const summarySource = session.lastSummary ?? session.finalAnswer;
  const summary = summarySource
    ? ` summary=${normalizeMainAgentListText(summarySource, MAIN_AGENT_TEXT_MAX_CHARS)}`
    : "";
  const id = normalizeMainAgentListText(session.id, MAIN_AGENT_ID_MAX_CHARS);
  const title = normalizeMainAgentListText(session.title, MAIN_AGENT_TEXT_MAX_CHARS);
  const normalizedCwd = session.cwd ? ` cwd=${normalizeMainAgentListText(session.cwd, MAIN_AGENT_TEXT_MAX_CHARS)}` : "";
  const normalizedDockGroup = formatSessionDockGroup(group, true);
  return `${id}\t${session.status}\t${title}${normalizedCwd}${archived} updatedAt=${normalizeMainAgentListText(session.updatedAt, MAIN_AGENT_ID_MAX_CHARS)}${normalizedDockGroup}${pendingInput}${changedFiles}${summary}`;
}

function formatSessionDockGroup(group: DockGroup | undefined, normalize: boolean): string {
  if (!group) return "";
  const id = normalize ? normalizeMainAgentListText(group.id, MAIN_AGENT_ID_MAX_CHARS) : group.id;
  const name = normalize ? normalizeMainAgentListText(group.name, MAIN_AGENT_TEXT_MAX_CHARS) : group.name;
  return ` groupId=${id} group=${name || "(untitled)"}`;
}

function normalizeMainAgentListText(value: string, maxChars: number): string {
  return truncateCliText(value.replaceAll(/\s+/g, " ").trim(), maxChars);
}

function truncateCliText(value: string, maxChars: number): string {
  return value.length <= maxChars ? value : `${sliceUtf16Safe(value, maxChars - 1)}…`;
}

async function setPickleArchiveState(connection: Awaited<ReturnType<typeof loadCliConnection>>, sessionId: string, archived: boolean, archiveMode?: "continue" | "stopThenArchive"): Promise<PickleSessionUpdatedEvent> {
  return await sendCommand(connection, { type: "setPickleArchived", sessionId, archived, archiveMode, ...callerFields }, { matchEvent: matchPickleSessionUpdated });
}

function printArchiveStateResult(event: PickleSessionUpdatedEvent, asJson: boolean | undefined, message: string): void {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(event, null, 2)}\n`);
    return;
  }
  process.stdout.write(`${message}\n`);
}

function printArchiveNoop(sessionId: string, archived: boolean, asJson: boolean | undefined, session: PickyAgentSession): void {
  if (asJson) {
    process.stdout.write(`${JSON.stringify({ session, noop: true }, null, 2)}\n`);
    return;
  }
  process.stdout.write(archived ? `Pickle already archived: ${sessionId}\n` : `Pickle already visible: ${sessionId}\n`);
}

/** Matches the HUD toggles: only an explicit true enables a channel. */
function pickleNotificationState(session: PickyAgentSession): PickleNotificationState {
  return { main: session.notifyMainOnCompletion === true, macos: session.notifyMacOSOnCompletion === true };
}

function printPickleNotifications(sessionId: string, state: PickleNotificationState, changed: boolean, asJson: boolean | undefined): void {
  if (asJson) {
    process.stdout.write(`${JSON.stringify({ schemaVersion: 1, id: sessionId, notifications: state, changed }, null, 2)}\n`);
    return;
  }
  const prefix = changed ? "Updated" : "Pickle";
  process.stdout.write(`${prefix} ${sessionId} notifications: main=${state.main ? "on" : "off"} macos=${state.macos ? "on" : "off"}\n`);
}

async function runWithErrorHandling(action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (error) {
    if (error instanceof PickyCliExitError) fail(error.message, error.exitCode);
    if (error instanceof PickyCliDaemonNotRunningError) {
      process.stderr.write(`picky: ${error.message}\n`);
      process.exit(2);
    }
    if (error instanceof PickyCliTimeoutError) {
      process.stderr.write(`picky: ${error.message}\n`);
      process.exit(3);
    }
    if (error instanceof PickyCliServerError) {
      process.stderr.write(`picky: ${error.message}\n`);
      process.exit(1);
    }
    if (error instanceof PickyCliConnectionError) {
      process.stderr.write(`picky: ${error.message}\n`);
      process.exit(2);
    }
    process.stderr.write(`picky: ${(error as Error).message ?? String(error)}\n`);
    process.exit(1);
  }
}

type McpServerListEvent = Extract<EventEnvelope, { type: "mcpServerList" }>;

function formatMcpServerList(event: McpServerListEvent): string {
  const lines = [`# config=${event.configPath ?? "unknown"} servers=${event.servers.length}`];
  for (const server of event.servers) {
    const state = server.enabled ? server.state : "disabled";
    lines.push(`${server.name}\tstate=${state}\tscope=${server.pickyScope}\ttools=${server.tools.length}\t${server.transport}`);
    if (server.error && server.state !== "connected") lines.push(`  error: ${server.error}`);
  }
  for (const error of event.configErrors) lines.push(`# config error: ${error}`);
  return `${lines.join("\n")}\n`;
}

/**
 * Runs a `picky device` command. The main agent, Pickles, and shells all use it; who is calling comes from the injected
 * session context (the daemon confirms it), so `--from-main` is accepted and changes nothing. An invalid request exits 64.
 */
async function runDeviceCommand(action: () => Promise<void>): Promise<void> {
  await runWithErrorHandling(async () => {
    try {
      await action();
    } catch (error) {
      if (error instanceof DeviceControlInputError) fail(error.message, DEVICE_EXIT.inputError);
      throw error;
    }
  });
}

function fail(message: string, code: number): never {
  process.stderr.write(`picky: ${message}\n`);
  process.exit(code);
}

type PushToTalkControlAction = "press" | "release";

type PickySettingsAck = Extract<EventEnvelope, { type: "pickySettingsAck" }>;

function matchPickySettingsAck(event: EventEnvelope, commandId: string): PickySettingsAck | null {
  if (event.type !== "pickySettingsAck" || event.commandId !== commandId) return null;
  return event;
}

function parsePickySettingValue(raw: string): { value: boolean | string; toggle?: true } {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "on") return { value: true };
  if (normalized === "false" || normalized === "off") return { value: false };
  if (normalized === "toggle") return { value: raw, toggle: true };
  return { value: raw };
}

function printPickySettingsResult(action: "list" | "get" | "set", ack: PickySettingsAck, asJson: boolean | undefined): void {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(ack, null, 2)}\n`);
    return;
  }
  const result = ack.result as Record<string, unknown>;
  if (action === "list" && Array.isArray(result.entries)) {
    for (const entry of result.entries) {
      if (!entry || typeof entry !== "object") continue;
      const { key, currentValue } = entry as { key?: unknown; currentValue?: unknown };
      if (typeof key === "string") process.stdout.write(`${key}\t${formatPickySettingValue(currentValue)}\n`);
    }
    return;
  }
  if (action === "get" && typeof result.key === "string") {
    process.stdout.write(`${result.key}=${formatPickySettingValue(result.value)}\n`);
    return;
  }
  if (action === "set" && typeof result.key === "string") {
    const applicationError = typeof result.errorMessage === "string" ? `: ${result.errorMessage}` : "";
    const applied = result.applied === false ? ` (saved but not applied${applicationError})` : "";
    process.stdout.write(`Updated ${result.key}=${formatPickySettingValue(result.value)}${applied}\n`);
    return;
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

function formatPickySettingValue(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function matchPushToTalkControlAck(action: PushToTalkControlAction): (event: EventEnvelope, commandId: string) => EventEnvelope | null {
  return (event, commandId) => {
    if (event.type !== "pushToTalkControlAck") return null;
    if (event.commandId !== commandId) return null;
    if (event.action !== action) return null;
    return event;
  };
}

// Use `Option`'s default fallback so commander's auto-help / --help / help <cmd> work
// out of the box without us having to think about edge cases.
void Option;

// Accept `--from-main` both before and after the subcommand name.
function registerFromMainOption(command: Command): void {
  for (const sub of command.commands) {
    sub.option("--from-main", "Live Picky main agent only; ordinary Pi/Pickles must omit");
    registerFromMainOption(sub);
  }
}
registerFromMainOption(program);

program.hook("preAction", (_thisCommand, actionCommand) => {
  // A nested command such as `picky device run` is judged by the command it sits under.
  const refusal = taskWorkerCliRefusal(actionCommand.parent && actionCommand.parent !== program ? actionCommand.parent.name() : actionCommand.name(), process.env);
  if (refusal) fail(refusal, 77);
  isMainAgentCaller = Boolean(actionCommand.optsWithGlobals().fromMain);
  callerFields = isMainAgentCaller ? { caller: "mainAgent" } : {};
});

program.parseAsync(process.argv).catch((error) => {
  process.stderr.write(`picky: ${(error as Error).message ?? String(error)}\n`);
  process.exit(1);
});
