import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { writeConnectionInfo } from "../../connection-info-store.js";
import { PROTOCOL_VERSION, type PickyAgentSession } from "../../protocol.js";

function sessionFixture(overrides: Partial<PickyAgentSession>): Record<string, unknown> {
  return {
    id: overrides.id ?? "session-fixture",
    title: overrides.title ?? "Fixture",
    status: overrides.status ?? "running",
    createdAt: overrides.createdAt ?? new Date().toISOString(),
    updatedAt: overrides.updatedAt ?? new Date().toISOString(),
    logs: [],
    tools: [],
    artifacts: [],
    changedFiles: [],
    messages: [],
    queuedSteers: [],
    queuedFollowUps: [],
    steeringMode: "one-at-a-time",
    followUpMode: "one-at-a-time",
    activitySummary: { edit: 0, bash: 0, thinking: 0, other: 0, read: 0, write: 0 },
    ...overrides,
  } as unknown as Record<string, unknown>;
}

const FIXTURE_CREATED_AT = "2026-08-28T00:00:00.000Z";
const FIXTURE_UPDATED_AT = "2026-08-28T01:00:00.000Z";

function sensitiveSessionFixture(): Record<string, unknown> {
  return sessionFixture({
    id: "visible",
    title: "Visible Pickle",
    status: "completed",
    cwd: "/workspace",
    createdAt: FIXTURE_CREATED_AT,
    updatedAt: FIXTURE_UPDATED_AT,
    piSessionFilePath: "/private/SENSITIVE_PI_SESSION.jsonl",
    lastSummary: "SENSITIVE_SUMMARY",
    thinkingPreview: "SENSITIVE_THINKING",
    finalAnswer: "SENSITIVE_FINAL_ANSWER",
    logs: ["SENSITIVE_LOG"],
    tools: [{ toolCallId: "tool-1", name: "bash", status: "succeeded", resultPreview: "SENSITIVE_TOOL_RESULT" }],
    todoState: {
      tasks: [{ id: "todo-1", content: "SENSITIVE_TODO", status: "in_progress" }],
      updatedAt: FIXTURE_UPDATED_AT,
    },
    subagentRuns: [{ runId: 1, agent: "worker", task: "SENSITIVE_SUBAGENT_TASK", status: "running" }],
    artifacts: [
      {
        id: "link-github-123",
        kind: "github",
        title: "#5101",
        path: "/private/SENSITIVE_ARTIFACT_PATH.md",
        url: "https://github.com/example/repo/pull/5101",
        updatedAt: FIXTURE_UPDATED_AT,
      },
      { id: "report-1", kind: "report", title: "Report", updatedAt: FIXTURE_UPDATED_AT },
    ],
    changedFiles: [{ path: "SENSITIVE_CHANGED_FILE.ts", status: "M" }],
    messages: [{ id: "message-1", kind: "user_text", createdAt: FIXTURE_CREATED_AT, text: "SENSITIVE_MESSAGE" }],
    messageJournalAvailable: true,
    queuedSteers: [{ id: "steer-1", text: "SENSITIVE_STEER", enqueuedAt: FIXTURE_CREATED_AT }],
    queuedFollowUps: [{ id: "followup-1", text: "SENSITIVE_FOLLOW_UP", enqueuedAt: FIXTURE_CREATED_AT }],
    steeringMode: "all",
    followUpMode: "all",
    contextUsage: { tokens: 123, contextWindow: 1_000, percent: 12.3 },
    currentAssistantRun: { model: "SENSITIVE_MODEL", thinkingLevel: "high" },
    pendingExtensionUiRequest: {
      id: "request-1",
      sessionId: "visible",
      method: "input",
      prompt: "SENSITIVE_PENDING_INPUT",
      createdAt: FIXTURE_CREATED_AT,
    },
  });
}
import { startMockAgentd, type MockAgentd } from "./mock-agentd.js";

const execFileAsync = promisify(execFile);

const here = fileURLToPath(new URL(".", import.meta.url));
const cliEntry = resolve(here, "..", "..", "cli.ts");

/**
 * The CLI as one file. Through tsx each run loads every module on its own (about 0.8s of CPU against 0.2s for the bundle), which this
 * file pays over a hundred times; `cli-e2e.test.ts` still runs the CLI through tsx.
 */
let cliDir: string;
let cliBundle: string;

beforeAll(async () => {
  cliDir = await mkdtemp(join(tmpdir(), "picky-cli-bundle-"));
  cliBundle = join(cliDir, "cli.mjs");
  await build({
    entryPoints: [cliEntry],
    outfile: cliBundle,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "error",
    // Bundled CommonJS dependencies still call `require` for Node's own modules.
    banner: { js: 'import { createRequire as bundleRequire } from "node:module"; const require = bundleRequire(import.meta.url);' },
  });
});

afterAll(() => {
  rmSync(cliDir, { recursive: true, force: true });
});

let server: MockAgentd;
let appSupportDir: string;

beforeEach(async () => {
  server = await startMockAgentd();
  server.onCommand("listDockGroups", (_, send) => {
    send({ type: "dockGroupsSnapshot", groups: [] });
  });
  server.onCommand("listPickles", (command, send) => {
    send({ type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id, sessions: [] });
  });
  appSupportDir = await mkdtemp(join(tmpdir(), "picky-cli-test-"));
  await writeConnectionInfo(appSupportDir, {
    protocolVersion: PROTOCOL_VERSION,
    url: `ws://127.0.0.1:${server.port}`,
    token: server.token,
    port: server.port,
    pid: process.pid,
    appSupportDir,
    defaultCwd: appSupportDir,
    startedAt: new Date().toISOString(),
  });
});

afterEach(async () => {
  await server.stop();
});

/**
 * Each runCli starts a fresh Node process. A test that runs six in a row needs more than Vitest's 5s default
 * while the pre-push suite loads every core, so those tests take this budget instead.
 */
const CLI_SEQUENCE_TIMEOUT_MS = 30_000;

async function runCli(args: string[], env: NodeJS.ProcessEnv = {}): Promise<{ stdout: string; stderr: string; code: number }> {
  try {
    const result = await execFileAsync(process.execPath, [cliBundle, ...args], {
      env: { ...process.env, PICKY_APP_SUPPORT_DIR: appSupportDir, ...env },
    });
    return { stdout: result.stdout, stderr: result.stderr, code: 0 };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: err.stdout ?? "", stderr: err.stderr ?? "", code: err.code ?? 1 };
  }
}

describe("picky cli", () => {
  const callerContext = { bindingId: "binding-1", sessionId: "pickle-self", piSessionId: "pi-self", generation: 1 };
  const callerEnv = { PICKY_CLI_CONTEXT: JSON.stringify(callerContext), PI_SESSION_ID: callerContext.piSessionId };

  it("reports the bound caller and group as allowlisted JSON", async () => {
    server.onCommand("whoami", (command, send) => {
      send({ type: "cliIdentity", commandId: (command as { id: string }).id, identity: {
        schemaVersion: 1, kind: "pickle", id: "pickle-self", name: "My Pickle", status: "running",
        cwd: "/workspace", createdAt: FIXTURE_CREATED_AT, group: { id: "group-1", name: "Research" },
        messages: ["SENSITIVE_MESSAGE"],
      } });
    });
    const result = await runCli(["whoami", "--json"], callerEnv);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ schemaVersion: 1, kind: "pickle", id: "pickle-self", name: "My Pickle", status: "running", cwd: "/workspace", createdAt: FIXTURE_CREATED_AT, group: { id: "group-1", name: "Research" } });
    expect(result.stdout).not.toContain("SENSITIVE_MESSAGE");
    expect(server.received).toEqual([expect.objectContaining({ type: "whoami", callerContext })]);
  });

  it("does not let --from-main or inherited Pi identity impersonate a caller", async () => {
    for (const env of [
      { PICKY_CLI_CONTEXT: "", PI_SESSION_ID: "" },
      { ...callerEnv, PI_SESSION_ID: "subagent-session" },
      { ...callerEnv, PICKY_CLI_CONTEXT: "not-json" },
    ]) {
      expect((await runCli(["whoami", "--from-main"], env)).code).toBe(1);
    }
    expect((await runCli(["whoami", "--from-main"], callerEnv)).code).toBe(1);
    expect(server.received).toEqual([]);
  });

  it("renames a bound Pickle without looking up or steering another session", async () => {
    server.onCommand("renamePickle", (command, send) => {
      const cmd = command as { id: string; sessionId: string; title: string };
      send({ type: "pickleSessionUpdated", commandId: cmd.id, session: sessionFixture({ id: cmd.sessionId, title: cmd.title, titleOrigin: "user", revision: 8, archived: true, logs: ["SENSITIVE_LOG"] }) });
    });
    const result = await runCli(["pickle-rename", "--self", "  New name  ", "--json"], callerEnv);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ schemaVersion: 1, id: "pickle-self", name: "New name", revision: 8 });
    expect(server.received).toEqual([expect.objectContaining({ type: "renamePickle", sessionId: "pickle-self", title: "New name", callerContext })]);
    expect(result.stdout).not.toContain("SENSITIVE_LOG");
  });

  it.each(["🥒".repeat(200), "--from-main", "\u200bResearch\u200b"])("allows an explicit target from an ordinary terminal and preserves the literal name %#", async (title) => {
    server.onCommand("renamePickle", (command, send) => {
      const cmd = command as { id: string; sessionId: string; title: string };
      send({ type: "pickleSessionUpdated", commandId: cmd.id, session: sessionFixture({ id: cmd.sessionId, title: cmd.title, titleOrigin: "user" }) });
    });
    const result = await runCli(["pickle-rename", "--json", "--", "archived-pickle", title], { PICKY_CLI_CONTEXT: "", PI_SESSION_ID: "" });
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).name).toBe(title);
    expect(server.received[0]).not.toHaveProperty("callerContext");
  });

  it("rejects invalid names and ambiguous self targets before sending a command", async () => {
    for (const args of [
      ["pickle-rename", "--self", "pickle-other", "Name"],
      ["pickle-rename", "pickle-other", "   "],
      ["pickle-rename", "pickle-other", "line\nname"],
      ["pickle-rename", "pickle-other", "x".repeat(201)],
      ["pickle-rename", "pickle-other", "\u001b[31mName"],
      ["pickle-rename", "picky", "Name"],
    ]) expect((await runCli(args, callerEnv)).code).not.toBe(0);
    expect(server.received).toEqual([]);
  }, CLI_SEQUENCE_TIMEOUT_MS);

  it("does not report success when a rename response contains a stale title", async () => {
    server.onCommand("renamePickle", (command, send) => {
      send({ type: "pickleSessionUpdated", commandId: (command as { id: string }).id, session: sessionFixture({ id: "pickle-self", title: "Old name" }) });
    });
    const result = await runCli(["pickle-rename", "--self", "New name"], callerEnv);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("did not confirm");
    expect(server.received).toHaveLength(1);
  });

  it("submit forwards text and resolves on externalEntryAck", async () => {
    server.onCommand("submitMainFromExternal", (command, send) => {
      send({
        type: "externalEntryAck",
        commandId: (command as { id: string }).id,
        kind: "submitMain",
        sessionId: "main-1",
      });
    });

    const result = await runCli(["submit", "hello", "--no-context", "--cwd", appSupportDir]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Submitted to main session (session=main-1)");
    expect(server.received).toHaveLength(1);
    expect(server.received[0]).toMatchObject({ type: "submitMainFromExternal", text: "hello", captureContext: false, cwd: appSupportDir });
  });

  it("submit defaults captureContext to true when --no-context not passed", async () => {
    server.onCommand("submitMainFromExternal", (command, send) => {
      send({ type: "externalEntryAck", commandId: (command as { id: string }).id, kind: "submitMain" });
    });
    const result = await runCli(["submit", "hi"]);
    expect(result.code).toBe(0);
    expect(server.received[0]).toMatchObject({ captureContext: true });
  });

  it("submit says on stderr that no screen context went with it when the app was not open", async () => {
    server.onCommand("submitMainFromExternal", (command, send) => {
      send({ type: "externalEntryAck", commandId: (command as { id: string }).id, kind: "submitMain", sessionId: "main-1", contextOmitted: true });
    });
    const result = await runCli(["submit", "hi"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Submitted to main session");
    expect(result.stderr).toContain("sent without screen context");
  });

  it("submit prints raw ack JSON when --json is passed", async () => {
    server.onCommand("submitMainFromExternal", (command, send) => {
      send({ type: "externalEntryAck", commandId: (command as { id: string }).id, kind: "submitMain", sessionId: "main-9" });
    });
    const result = await runCli(["submit", "json please", "--json"]);
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(parsed).toMatchObject({ type: "externalEntryAck", kind: "submitMain", sessionId: "main-9" });
  });

  it("pickle-create requires title and --instructions when not --empty", async () => {
    const missingTitle = await runCli(["pickle-create"]);
    expect(missingTitle.code).toBe(64);
    expect(missingTitle.stderr).toContain("Missing required <title>");

    const missingInstructions = await runCli(["pickle-create", "scope"]);
    expect(missingInstructions.code).toBe(64);
    expect(missingInstructions.stderr).toContain("Missing required --instructions");
  });

  it("pickle-create with --empty rejects title/instructions and acks ok", async () => {
    server.onCommand("createPickleFromExternal", (command, send) => {
      send({ type: "externalEntryAck", commandId: (command as { id: string }).id, kind: "createPickle", sessionId: "pickle-empty-1" });
    });

    const conflict = await runCli(["pickle-create", "scope", "--empty"]);
    expect(conflict.code).toBe(64);
    expect(conflict.stderr).toContain("--empty cannot be combined");

    const ok = await runCli(["pickle-create", "--empty"]);
    expect(ok.code).toBe(0);
    expect(ok.stdout).toContain("Created empty Pickle (session=pickle-empty-1)");
    // The daemon is told the Pickle is blank, so it runs nothing until its first message.
    expect(server.received.at(-1)).toMatchObject({ type: "createPickleFromExternal", empty: true });

    // Nothing runs in a blank Pickle, so there is no answer to wait for.
    const sentBefore = server.received.length;
    const waiting = await runCli(["pickle-create", "--empty", "--wait"]);
    expect(waiting.code).toBe(64);
    expect(waiting.stderr).toContain("--wait cannot be combined with --empty");
    expect(server.received).toHaveLength(sentBefore);
  });

  it("pickle-create forwards instructions, cwd, captureContext, and trimmed group", async () => {
    server.onCommand("createPickleFromExternal", (command, send) => {
      send({ type: "externalEntryAck", commandId: (command as { id: string }).id, kind: "createPickle", sessionId: "pickle-2" });
    });
    const result = await runCli([
      "pickle-create",
      "Audit",
      "--instructions",
      "Check things",
      "--cwd",
      appSupportDir,
      "--group",
      "  Research  ",
      "--no-context",
    ]);
    expect(result.code).toBe(0);
    expect(server.received[0]).toMatchObject({
      type: "createPickleFromExternal",
      title: "Audit",
      instructions: "Check things",
      cwd: appSupportDir,
      group: "Research",
      captureContext: false,
    });
  });

  it("pickle-create sends only the notification channels the caller chose", async () => {
    server.onCommand("createPickleFromExternal", (command, send) => {
      send({ type: "externalEntryAck", commandId: (command as { id: string }).id, kind: "createPickle", sessionId: "pickle-notify" });
    });
    const both = await runCli(["pickle-create", "Audit", "--instructions", "Check things", "--notify-main", "off", "--notify-macos", "ON", "--no-context"]);
    const onlyMain = await runCli(["pickle-create", "--empty", "--notify-main", "on", "--no-context"]);
    const neither = await runCli(["pickle-create", "Audit", "--instructions", "Check things", "--no-context"]);
    expect([both.code, onlyMain.code, neither.code]).toEqual([0, 0, 0]);
    expect(server.received[0]).toMatchObject({ notifyMainOnCompletion: false, notifyMacOSOnCompletion: true });
    expect(server.received[1]).toMatchObject({ notifyMainOnCompletion: true });
    expect(server.received[1]).not.toHaveProperty("notifyMacOSOnCompletion");
    expect(server.received[2]).not.toHaveProperty("notifyMainOnCompletion");
    expect(server.received[2]).not.toHaveProperty("notifyMacOSOnCompletion");
  });

  it("pickle-create rejects an invalid notification value before contacting the daemon", async () => {
    const result = await runCli(["pickle-create", "Audit", "--instructions", "Check things", "--notify-macos", "maybe", "--no-context"]);
    expect(result.code).toBe(64);
    expect(result.stderr).toContain("--notify-macos must be on or off");
    expect(server.received).toHaveLength(0);
  });

  it.each([
    ["pickle-create", "Audit", "--instructions", "Check things"],
    ["pickle-create", "--empty"],
    ["submit", "hello"],
  ])("%s rejects a missing --cwd before contacting the daemon", async (...args) => {
    const result = await runCli([...args, "--cwd", "/nonexistent/picky-missing-cwd", "--no-context"]);
    expect(result.code).toBe(66);
    expect(result.stderr).toContain("--cwd: Working directory does not exist or is not a folder: /nonexistent/picky-missing-cwd");
    expect(server.received).toHaveLength(0);
  });

  it("pickle-create sends a relative --cwd as an absolute path from the caller's directory", async () => {
    server.onCommand("createPickleFromExternal", (command, send) => {
      send({ type: "externalEntryAck", commandId: (command as { id: string }).id, kind: "createPickle", sessionId: "pickle-rel" });
    });
    const result = await runCli(["pickle-create", "Audit", "--instructions", "Check things", "--cwd", ".", "--no-context"]);
    expect(result.code).toBe(0);
    expect(server.received[0]).toMatchObject({ type: "createPickleFromExternal", cwd: process.cwd() });
  });

  it("pickle-create rejects a blank --group", async () => {
    const result = await runCli(["pickle-create", "Audit", "--instructions", "Check things", "--group", "   "]);
    expect(result.code).toBe(64);
    expect(result.stderr).toContain("--group cannot be empty");
    expect(server.received).toHaveLength(0);
  });

  it("pickle-create --empty forwards a trimmed group", async () => {
    server.onCommand("createPickleFromExternal", (command, send) => {
      send({ type: "externalEntryAck", commandId: (command as { id: string }).id, kind: "createPickle", sessionId: "pickle-empty-group" });
    });
    const result = await runCli(["pickle-create", "--empty", "--group", "  Research  "]);
    expect(result.code).toBe(0);
    expect(server.received[0]).toMatchObject({
      type: "createPickleFromExternal",
      group: "Research",
    });
  });

  describe("pickle-create --worktree", () => {
    let home: string;
    let repo: string;
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();

    beforeEach(async () => {
      home = realpathSync(await mkdtemp(join(tmpdir(), "picky-cli-home-")));
      repo = join(home, "product");
      mkdirSync(repo);
      git(repo, "init", "-q", "-b", "main");
      git(repo, "commit", "-q", "--allow-empty", "-m", "init");
    });
    afterEach(() => rmSync(home, { recursive: true, force: true }));

    it("starts the Pickle in a new worktree under ~/.worktrees and reports it", async () => {
      server.onCommand("createPickleFromExternal", (command, send) => {
        send({ type: "externalEntryAck", commandId: (command as { id: string }).id, kind: "createPickle", sessionId: "pickle-wt" });
      });
      const result = await runCli(["pickle-create", "Login fix", "--instructions", "Fix it", "--worktree", repo, "--branch", "fix/login", "--no-context", "--json"], { HOME: home });

      const worktreePath = join(home, ".worktrees", "product", "login");
      expect(result.code).toBe(0);
      expect(server.received[0]).toMatchObject({ type: "createPickleFromExternal", cwd: worktreePath });
      expect(JSON.parse(result.stdout)).toMatchObject({ sessionId: "pickle-wt", worktree: { path: worktreePath, branch: "fix/login", base: "HEAD" } });
      expect(git(worktreePath, "branch", "--show-current")).toBe("fix/login");
    });

    it("removes the new worktree and branch when the daemon refuses the Pickle", async () => {
      server.onCommand("createPickleFromExternal", (command, send) => {
        send({ type: "externalEntryAck", commandId: (command as { id: string }).id, kind: "createPickle", errorMessage: "creation refused" });
      });
      const result = await runCli(["pickle-create", "Login fix", "--instructions", "Fix it", "--worktree", repo, "--no-context"], { HOME: home });

      expect(result.code).toBe(1);
      expect(result.stderr).toContain("creation refused");
      expect(result.stderr).toContain("Removed the new worktree");
      expect(existsSync(join(home, ".worktrees", "product", "login-fix"))).toBe(false);
      expect(git(repo, "branch", "--list", "login-fix")).toBe("");
    });

    it("removes the new worktree when the daemon cannot be reached, since nothing was sent", async () => {
      await server.stop();
      const result = await runCli(["pickle-create", "Login fix", "--instructions", "Fix it", "--worktree", repo, "--no-context"], { HOME: home });

      expect(result.code).toBe(2);
      expect(result.stderr).toContain("Removed the new worktree");
      expect(existsSync(join(home, ".worktrees", "product", "login-fix"))).toBe(false);
      expect(git(repo, "branch", "--list", "login-fix")).toBe("");
    });

    it.each([
      [["--cwd", "/tmp"], "--worktree cannot be combined with --cwd"],
      [["--empty"], "--worktree cannot be combined with --empty"],
    ])("rejects %j before contacting the daemon", async (extra, message) => {
      const result = await runCli(["pickle-create", ...(extra[0] === "--empty" ? [] : ["Audit", "--instructions", "Check"]), "--worktree", repo, ...extra], { HOME: home });
      expect(result.code).toBe(64);
      expect(result.stderr).toContain(message);
      expect(server.received).toHaveLength(0);
    });

    it("refuses an existing branch without creating anything", async () => {
      git(repo, "branch", "taken");
      const result = await runCli(["pickle-create", "Audit", "--instructions", "Check", "--worktree", repo, "--branch", "taken"], { HOME: home });
      expect(result.code).toBe(73);
      expect(result.stderr).toContain("Branch taken already exists");
      expect(server.received).toHaveLength(0);
      expect(existsSync(join(home, ".worktrees"))).toBe(false);
    });
  });

  it("pickle-list includes each visible session's dock group id and name", async () => {
    server.onCommand("listPickles", (command, send) => {
      void command;
      send({
        type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id,
        sessions: [
          sessionFixture({ id: "p-1", title: "First", status: "running", cwd: "/tmp/a" }),
          sessionFixture({ id: "p-2", title: "Second", status: "completed", archived: true }),
        ],
      });
    });
    server.onCommand("listDockGroups", (_, send) => {
      send({
        type: "dockGroupsSnapshot",
        groups: [{ id: "group-1", name: "Research", color: 6, memberSessionIds: ["p-1"], collapsed: false }],
      });
    });
    const result = await runCli(["pickle-list"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("p-1\trunning\tFirst cwd=/tmp/a groupId=group-1 group=Research");
    expect(result.stdout).not.toContain("p-2\tcompleted\tSecond");
  });

  it("pickle-list --include-archived includes archived sessions", async () => {
    server.onCommand("listPickles", (command, send) => {
      void command;
      send({
        type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id,
        sessions: [
          sessionFixture({ id: "p-1", title: "First", status: "running" }),
          sessionFixture({ id: "p-2", title: "Second", status: "completed", archived: true }),
        ],
      });
    });
    const result = await runCli(["pickle-list", "--include-archived"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("p-1\trunning\tFirst");
    expect(result.stdout).toContain("p-2\tcompleted\tSecond");
  });

  it("pickle-list --json emits only the stable compact allowlist", async () => {
    server.onCommand("listPickles", (command, send) => {
      send({
        type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id,
        sessions: [sensitiveSessionFixture(), sessionFixture({ id: "archived", archived: true })],
      });
    });
    server.onCommand("listDockGroups", (_, send) => {
      send({
        type: "dockGroupsSnapshot",
        groups: [{ id: "group-json", name: "JSON group", color: 4, memberSessionIds: ["visible"], collapsed: true }],
      });
    });

    const result = await runCli(["pickle-list", "--json"]);

    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      type: "pickleList",
      schemaVersion: 1,
      sessions: [{
        id: "visible",
        title: "Visible Pickle",
        status: "completed",
        cwd: "/workspace",
        createdAt: FIXTURE_CREATED_AT,
        updatedAt: FIXTURE_UPDATED_AT,
        archived: false,
        artifacts: [
          {
            id: "link-github-123",
            kind: "github",
            title: "#5101",
            url: "https://github.com/example/repo/pull/5101",
            updatedAt: FIXTURE_UPDATED_AT,
          },
          { id: "report-1", kind: "report", title: "Report", updatedAt: FIXTURE_UPDATED_AT },
        ],
        dockGroup: { id: "group-json", name: "JSON group", color: 4, collapsed: true },
      }],
      total: 1,
      nextCursor: null,
    });
    expect(result.stdout).not.toContain("SENSITIVE_");
    expect(result.stdout).not.toContain("memberSessionIds");
  });

  it("pickle-list --raw-json preserves the legacy filtered snapshot", async () => {
    server.onCommand("listPickles", (command, send) => {
      send({
        type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id,
        sessions: [sensitiveSessionFixture(), sessionFixture({ id: "archived", archived: true })],
      });
    });
    server.onCommand("listDockGroups", (_, send) => {
      send({
        type: "dockGroupsSnapshot",
        groups: [{ id: "group-raw", name: "Raw group", color: 5, memberSessionIds: ["visible"], collapsed: false }],
      });
    });

    const result = await runCli(["pickle-list", "--raw-json"]);

    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.type).toBe("pickleSessionsSnapshot");
    expect(parsed.sessions).toHaveLength(1);
    expect(parsed.sessions[0]).toMatchObject({
      id: "visible",
      piSessionFilePath: "/private/SENSITIVE_PI_SESSION.jsonl",
      finalAnswer: "SENSITIVE_FINAL_ANSWER",
      logs: ["SENSITIVE_LOG"],
      messages: [expect.objectContaining({ text: "SENSITIVE_MESSAGE" })],
      artifacts: [expect.objectContaining({ path: "/private/SENSITIVE_ARTIFACT_PATH.md" }), expect.any(Object)],
      dockGroup: { id: "group-raw", name: "Raw group", color: 5, collapsed: false },
    });
    expect(parsed.sessions[0].dockGroup).not.toHaveProperty("memberSessionIds");
  });

  it("pickle-list --json returns an exact empty compact envelope", async () => {
    server.onCommand("listPickles", (command, send) => {
      send({ type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id, sessions: [] });
    });

    const result = await runCli(["pickle-list", "--json"]);

    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ type: "pickleList", schemaVersion: 1, sessions: [], total: 0, nextCursor: null });
  });

  it("pickle-list --archived prints only archived sessions with archive metadata", async () => {
    server.onCommand("listPickles", (command, send) => {
      void command;
      send({
        type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id,
        sessions: [
          sessionFixture({ id: "visible", title: "Visible", status: "running" }),
          sessionFixture({ id: "archived", title: "Archived", status: "completed", archived: true, archivedAt: "2026-07-01T00:00:00.000Z" }),
        ],
      });
    });
    const result = await runCli(["pickle-list", "--archived"]);
    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain("visible\trunning\tVisible");
    expect(result.stdout).toContain("archived\tcompleted\tArchived archived=true archivedAt=2026-07-01T00:00:00.000Z");
  });

  it("pickle-list --query filters the selected session set", async () => {
    server.onCommand("listPickles", (command, send) => {
      void command;
      send({
        type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id,
        sessions: [
          sessionFixture({ id: "p-1", title: "Sentry audit", status: "completed", archived: true }),
          sessionFixture({ id: "p-2", title: "Release notes", status: "completed", archived: true }),
        ],
      });
    });
    const result = await runCli(["pickle-list", "--archived", "--query", "sentry"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("p-1\tcompleted\tSentry audit");
    expect(result.stdout).not.toContain("p-2\tcompleted\tRelease notes");
  });

  it("pickle-list filters hidden summary fields before compact projection and applies limit last", async () => {
    server.onCommand("listPickles", (command, send) => {
      send({
        type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id,
        sessions: [
          sessionFixture({ id: "unmatched", title: "No match", createdAt: "2026-08-28T03:00:00.000Z" }),
          sessionFixture({ id: "summary-match", title: "First match", createdAt: "2026-08-28T02:00:00.000Z", lastSummary: "hidden needle summary" }),
          sessionFixture({ id: "answer-match", title: "Second match", createdAt: "2026-08-28T01:00:00.000Z", finalAnswer: "hidden needle answer" }),
        ],
      });
    });

    const result = await runCli(["pickle-list", "--json", "--query", "needle", "--limit", "1"]);

    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.sessions).toHaveLength(1);
    expect(parsed.sessions[0].id).toBe("summary-match");
    expect(parsed.sessions[0]).not.toHaveProperty("lastSummary");
    expect(parsed.sessions[0]).not.toHaveProperty("finalAnswer");
  });

  it("pickle-list rejects conflicting JSON and archive modes", async () => {
    const archiveConflict = await runCli(["pickle-list", "--archived", "--include-archived"]);
    expect(archiveConflict.code).toBe(64);
    expect(archiveConflict.stderr).toContain("--archived cannot be combined with --include-archived");

    const jsonConflict = await runCli(["pickle-list", "--json", "--raw-json"]);
    expect(jsonConflict.code).toBe(64);
    expect(jsonConflict.stderr).toContain("--json cannot be combined with --raw-json");
  });

  // Most of these walk every page with one runCli per page.
  describe("pickle-list totals and paging", { timeout: CLI_SEQUENCE_TIMEOUT_MS }, () => {
    // 30 active + 5 archived Pickles. createdAt descends with the index, so
    // the creation order is active-01, active-02, ... Like the app, the
    // snapshot is sorted by updatedAt desc, and updatedAt changes on every
    // call the way running Pickles move.
    const activeIds = Array.from({ length: 30 }, (_, index) => `active-${String(index + 1).padStart(2, "0")}`);
    const archivedIds = Array.from({ length: 5 }, (_, index) => `archived-${index + 1}`);
    let listCalls = 0;
    let archivedMidWalk = new Set<string>();

    function fixtureSessions(): Record<string, unknown>[] {
      const sessions = [
        ...activeIds.map((id, index) => sessionFixture({
          id,
          title: index % 3 === 0 ? `Sentry triage ${id}` : `Release ${id}`,
          archived: archivedMidWalk.has(id),
          createdAt: new Date(Date.UTC(2026, 8, 1) - index * 60_000).toISOString(),
          updatedAt: new Date(Date.UTC(2026, 8, 2) + ((index * 7 + listCalls * 11) % 30) * 1_000 + index).toISOString(),
        })),
        ...archivedIds.map((id, index) => sessionFixture({
          id,
          title: `Sentry archived ${id}`,
          archived: true,
          createdAt: new Date(Date.UTC(2026, 7, 1) - index * 60_000).toISOString(),
          updatedAt: new Date(Date.UTC(2026, 7, 2) + ((index * 3 + listCalls) % 5) * 1_000).toISOString(),
        })),
      ];
      return sessions.sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)));
    }

    beforeEach(() => {
      listCalls = 0;
      archivedMidWalk = new Set();
      server.onCommand("listPickles", (command, send) => {
        listCalls += 1;
        send({ type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id, sessions: fixtureSessions() });
      });
    });

    interface JsonPage { sessions: Array<{ id: string }>; total: number; nextCursor: string | null }

    async function jsonPage(args: string[]): Promise<JsonPage> {
      const result = await runCli(["pickle-list", "--json", ...args]);
      expect(result.code).toBe(0);
      return JSON.parse(result.stdout) as JsonPage;
    }

    async function walkJson(baseArgs: string[], betweenPages?: (page: number) => void): Promise<{ ids: string[]; totals: number[]; pages: number }> {
      const ids: string[] = [];
      const totals: number[] = [];
      let cursor: string | null | undefined;
      let pages = 0;
      do {
        const parsed = await jsonPage([...baseArgs, ...(cursor ? ["--cursor", cursor] : [])]);
        ids.push(...parsed.sessions.map((session) => session.id));
        totals.push(parsed.total);
        cursor = parsed.nextCursor;
        pages += 1;
        betweenPages?.(pages);
        expect(pages).toBeLessThan(20);
      } while (cursor);
      return { ids, totals, pages };
    }

    it("keeps the app's recent-activity order on the first page", async () => {
      listCalls = 1;
      const appOrder = fixtureSessions().filter((session) => session.archived !== true).map((session) => session.id);
      listCalls = 0;

      const first = await jsonPage(["--limit", "7"]);

      expect(first.sessions.map((session) => session.id)).toEqual(appOrder.slice(0, 7));
      expect(first.total).toBe(30);
    });

    it("walks every non-archived Pickle exactly once with a stable total", async () => {
      const walk = await walkJson(["--limit", "7"]);

      expect(walk.ids).toHaveLength(30);
      expect([...walk.ids].sort()).toEqual(activeIds);
      expect(walk.pages).toBe(5);
      expect(new Set(walk.totals)).toEqual(new Set([30]));
    });

    it("counts and pages the archived and included scopes separately", async () => {
      const archived = await walkJson(["--archived", "--limit", "2"]);
      expect([...archived.ids].sort()).toEqual(archivedIds);
      expect(archived.ids).toHaveLength(5);
      expect(new Set(archived.totals)).toEqual(new Set([5]));

      const all = await walkJson(["--include-archived", "--limit", "20"]);
      expect([...all.ids].sort()).toEqual([...activeIds, ...archivedIds].sort());
      expect(all.ids).toHaveLength(35);
      expect(new Set(all.totals)).toEqual(new Set([35]));
    });

    it("applies --query before counting and paging", async () => {
      const sentryActive = activeIds.filter((_, index) => index % 3 === 0);
      const walk = await walkJson(["--query", "sentry", "--limit", "4"]);

      expect([...walk.ids].sort()).toEqual(sentryActive);
      expect(walk.ids).toHaveLength(10);
      expect(new Set(walk.totals)).toEqual(new Set([10]));
    });

    it("ends exactly on a full last page without an extra empty page", async () => {
      const walk = await walkJson(["--limit", "10"]);

      expect(walk.pages).toBe(3);
      expect(walk.ids).toHaveLength(30);
    });

    it("walks every Pickle once when the first page is larger than the cursor can remember", async () => {
      activeIds.push(...Array.from({ length: 220 }, (_, index) => `active-x${String(index).padStart(3, "0")}`));
      try {
        const walk = await walkJson(["--limit", "201"]);
        expect(walk.ids).toHaveLength(250);
        expect(new Set(walk.ids).size).toBe(250);
      } finally {
        activeIds.splice(30);
      }
    });

    it("lets the main agent count and list every Pickle through bounded text pages", async () => {
      const rows: string[] = [];
      const footers: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10; page += 1) {
        const result = await runCli(["pickle-list", "--from-main", "--limit", "50", ...(cursor ? ["--cursor", cursor] : [])]);
        expect(result.code).toBe(0);
        const lines = result.stdout.trim().split("\n");
        const footer = lines.at(-1)!;
        footers.push(footer);
        const pageRows = lines.slice(0, -1);
        expect(pageRows.length).toBeLessThanOrEqual(20);
        rows.push(...pageRows);
        cursor = footer.match(/--cursor (\S+)$/)?.[1];
        if (!cursor) break;
      }

      const ids = rows.map((row) => row.split("\t")[0]);
      expect(ids).toHaveLength(30);
      expect([...ids].sort()).toEqual(activeIds);
      expect(footers).toEqual([
        expect.stringMatching(/^# total=30 scope=active \(not archived\) showing=1-20; next: /),
        "# total=30 scope=active (not archived) showing=21-30; end of list",
      ]);
      expect(footers[0]!.length).toBeLessThan(600);
      expect(server.received.every((command) => (command as { type: string; caller?: string }).caller === "mainAgent")).toBe(true);
    });

    it("keeps plain text rows unchanged unless paging is requested", async () => {
      listCalls = 1;
      const appOrder = fixtureSessions().filter((session) => session.archived !== true).map((session) => session.id);
      listCalls = 0;

      const plain = await runCli(["pickle-list"]);
      expect(plain.code).toBe(0);
      expect(plain.stdout.trim().split("\n").map((row) => row.split("\t")[0])).toEqual(appOrder);
      expect(plain.stdout).not.toContain("# total=");

      const paged = await runCli(["pickle-list", "--archived", "--query", "sentry", "--limit", "3"]);
      expect(paged.stdout.trim().split("\n").at(-1)).toMatch(/^# total=5 scope=archived \(archived only\) query=applied showing=1-3; next: /);
    });

    it("neither repeats nor skips surviving Pickles when others are archived mid-walk", async () => {
      let shownBeforeArchive: string[] = [];
      const walk = await walkJson(["--limit", "8"], (page) => {
        if (page !== 1) return;
        listCalls = 1;
        shownBeforeArchive = fixtureSessions().filter((session) => session.archived !== true).slice(0, 8).map((session) => String(session.id));
        listCalls = page;
        // One Pickle already shown and one not yet reached leave the active set.
        archivedMidWalk = new Set([shownBeforeArchive[0]!, activeIds.find((id) => !shownBeforeArchive.includes(id))!]);
      });

      const survivors = activeIds.filter((id) => !archivedMidWalk.has(id));
      const unreached = [...archivedMidWalk].find((id) => !shownBeforeArchive.includes(id))!;
      expect(walk.ids).not.toContain(unreached);
      expect(new Set(walk.ids).size).toBe(walk.ids.length);
      expect(survivors.every((id) => walk.ids.includes(id))).toBe(true);
      expect(walk.totals.slice(1).every((total) => total === 28)).toBe(true);
    });

    it("reports the total on an empty page", async () => {
      const walk = await runCli(["pickle-list", "--from-main", "--query", "no-such-pickle"]);

      expect(walk.code).toBe(0);
      expect(walk.stdout).toBe("(no sessions)\n# total=0 scope=active (not archived) query=applied showing=none; end of list\n");
    });

    it("rejects a cursor reused with different filters or a malformed cursor", async () => {
      const first = await jsonPage(["--limit", "5"]);
      const reused = await runCli(["pickle-list", "--json", "--archived", "--limit", "5", "--cursor", first.nextCursor!]);
      expect(reused.code).toBe(64);
      expect(reused.stderr).toContain("repeat the original options");

      const malformed = await runCli(["pickle-list", "--cursor", "not-a-cursor"]);
      expect(malformed.code).toBe(64);
      expect(malformed.stderr).toContain("--cursor is not a valid pickle-list cursor");
    });
  });

  it("main-agent pickle-archive sends a caller-tagged setSessionArchived(true) and waits for the authoritative event", async () => {
    server.onCommand("getPickle", (command, send) => {
      const sessionId = (command as { sessionId: string }).sessionId;
      send({ type: "pickleSessionUpdated", commandId: (command as { id: string }).id, session: sessionFixture({ id: sessionId, title: "Archive me", status: "completed" }) });
    });
    server.onCommand("setPickleArchived", (command, send) => {
      const cmd = command as { sessionId: string; archived: boolean };
      send({ type: "pickleSessionUpdated", commandId: (command as { id: string }).id, session: sessionFixture({ id: cmd.sessionId, archived: cmd.archived }) });
    });
    const result = await runCli(["pickle-archive", "p-1", "--from-main"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Archived Pickle p-1");
    expect(server.received.find((command) => (command as { type?: string }).type === "setPickleArchived")).toMatchObject({ type: "setPickleArchived", caller: "mainAgent", sessionId: "p-1", archived: true });
  });

  it("pickle-notify prints the current channels without changing them", async () => {
    server.onCommand("listPickles", (command, send) => {
      send({ type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id, sessions: [sessionFixture({ id: "p-1", notifyMainOnCompletion: true })] });
    });
    const text = await runCli(["pickle-notify", "p-1"]);
    expect(text.code).toBe(0);
    expect(text.stdout).toBe("Pickle p-1 notifications: main=on macos=off\n");

    const json = await runCli(["pickle-notify", "p-1", "--json"]);
    expect(JSON.parse(json.stdout)).toEqual({ schemaVersion: 1, id: "p-1", notifications: { main: true, macos: false }, changed: false });
    expect(server.received.some((command) => (command as { type?: string }).type === "setPickleNotifications")).toBe(false);
  });

  it("main-agent pickle-notify sends only the changed channels and reports the confirmed result", async () => {
    server.onCommand("getPickle", (command, send) => {
      send({ type: "pickleSessionUpdated", commandId: (command as { id: string }).id, session: sessionFixture({ id: "p-1", notifyMainOnCompletion: true }) });
    });
    server.onCommand("setPickleNotifications", (command, send) => {
      const cmd = command as { id: string; sessionId: string; notifyMainOnCompletion?: boolean; notifyMacOSOnCompletion?: boolean };
      send({ type: "pickleSessionUpdated", commandId: cmd.id, session: sessionFixture({ id: cmd.sessionId, notifyMainOnCompletion: cmd.notifyMainOnCompletion ?? true, notifyMacOSOnCompletion: cmd.notifyMacOSOnCompletion ?? false }) });
    });
    const result = await runCli(["pickle-notify", "p-1", "--main", "on", "--macos", "ON", "--json", "--from-main"]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ schemaVersion: 1, id: "p-1", notifications: { main: true, macos: true }, changed: true });
    const sent = server.received.filter((command) => (command as { type?: string }).type === "setPickleNotifications");
    expect(sent).toEqual([expect.objectContaining({ caller: "mainAgent", sessionId: "p-1", notifyMacOSOnCompletion: true })]);
    expect(sent[0]).not.toHaveProperty("notifyMainOnCompletion");
  });

  it("pickle-notify rejects invalid values, the main agent, and unknown Pickles", async () => {
    const invalid = await runCli(["pickle-notify", "p-1", "--macos", "maybe"]);
    expect(invalid.code).toBe(64);
    expect(invalid.stderr).toContain("--macos must be on or off");

    const main = await runCli(["pickle-notify", "picky", "--main", "on"]);
    expect(main.code).toBe(64);

    const missing = await runCli(["pickle-notify", "p-missing", "--main", "off"]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("Pickle session not found: p-missing");
    expect(server.received.some((command) => (command as { type?: string }).type === "setPickleNotifications")).toBe(false);
  });

  it("pickle-archive is a safe no-op for an already archived session", async () => {
    server.onCommand("listPickles", (command, send) => {
      void command;
      send({ type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id, sessions: [sessionFixture({ id: "p-archived", title: "Archived", status: "completed", archived: true })] });
    });
    const result = await runCli(["pickle-archive", "p-archived"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Pickle already archived: p-archived");
    expect(server.received.some((command) => (command as { type?: string }).type === "setPickleArchived")).toBe(false);
  });

  it("pickle-unarchive sends setSessionArchived(false) and waits for the authoritative event", async () => {
    server.onCommand("listPickles", (command, send) => {
      void command;
      send({ type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id, sessions: [sessionFixture({ id: "p-1", title: "Restore me", status: "completed", archived: true })] });
    });
    server.onCommand("setPickleArchived", (command, send) => {
      const cmd = command as { sessionId: string; archived: boolean };
      send({ type: "pickleSessionUpdated", commandId: (command as { id: string }).id, session: sessionFixture({ id: cmd.sessionId, archived: cmd.archived }) });
    });
    const result = await runCli(["pickle-unarchive", "p-1"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Restored Pickle p-1");
    expect(server.received.find((command) => (command as { type?: string }).type === "setPickleArchived")).toMatchObject({ type: "setPickleArchived", sessionId: "p-1", archived: false });
  });

  it("pickle-unarchive refuses an unknown session id", async () => {
    server.onCommand("listPickles", (command, send) => {
      void command;
      send({ type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id, sessions: [sessionFixture({ id: "p-1", title: "Known", status: "completed", archived: true })] });
    });
    const result = await runCli(["pickle-unarchive", "missing"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Pickle session not found: missing");
    expect(server.received.some((command) => (command as { type?: string }).type === "setPickleArchived")).toBe(false);
  });

  it("pickle-group-list prints dock groups", async () => {
    server.onCommand("listDockGroups", (command, send) => {
      void command;
      send({
        type: "dockGroupsSnapshot",
        groups: [
          { id: "group-1", name: "Research", color: 6, memberSessionIds: ["p-1", "p-2"], collapsed: false },
        ],
      });
    });
    const result = await runCli(["pickle-group-list"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("group-1\tResearch\tmembers=2");
  });

  it.each([
    { format: "text", flags: [] },
    { format: "json", flags: ["--json"] },
    { format: "main-agent", flags: ["--from-main"] },
  ])("group list excludes archived members unless explicitly included ($format)", async ({ flags }) => {
    server.onCommand("listDockGroups", (_, send) => {
      send({
        type: "dockGroupsSnapshot",
        groups: [{
          id: "group-1",
          name: "Research",
          color: 6,
          memberSessionIds: ["p-active", "p-archived"],
          collapsed: false,
        }],
      });
    });
    server.onCommand("listPickles", (command, send) => {
      send({
        type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id,
        sessions: [
          sessionFixture({ id: "p-active", archived: false }),
          sessionFixture({ id: "p-archived", archived: true }),
        ],
      });
    });

    const visible = await runCli(["pickle-group-list", ...flags]);
    const withArchived = await runCli(["pickle-group-list", ...flags, "--include-archived"]);

    expect(visible.code).toBe(0);
    expect(withArchived.code).toBe(0);
    if (flags.includes("--json")) {
      expect(JSON.parse(visible.stdout)[0].memberSessionIds).toEqual(["p-active"]);
      expect(JSON.parse(withArchived.stdout)[0].memberSessionIds).toEqual(["p-active", "p-archived"]);
    } else if (flags.includes("--from-main")) {
      expect(visible.stdout).toContain("members=p-active");
      expect(visible.stdout).not.toContain("p-archived");
      expect(withArchived.stdout).toContain("members=p-active,p-archived");
    } else {
      expect(visible.stdout).toContain("members=1");
      expect(withArchived.stdout).toContain("members=2");
    }
  });

  it("main-agent group list normalizes and bounds user-controlled fields", async () => {
    const longMemberId = `member-${"x".repeat(200)}`;
    server.onCommand("listDockGroups", (_, send) => {
      send({
        type: "dockGroupsSnapshot",
        groups: [{
          id: "group-1\nspoofed-row",
          name: `Research\t${"y".repeat(240)}`,
          color: 6,
          memberSessionIds: ["p-1\nspoofed-member", longMemberId],
          collapsed: false,
        }],
      });
    });
    server.onCommand("listPickles", (command, send) => {
      send({ type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id, sessions: [] });
    });

    const result = await runCli(["pickle-group-list", "--from-main"]);

    expect(result.code).toBe(0);
    expect(result.stdout.trim().split("\n")).toHaveLength(1);
    expect(result.stdout).toContain("group-1 spoofed-row\tResearch");
    expect(result.stdout).toContain("members=p-1 spoofed-member,member-");
    expect(result.stdout).toContain("…");
  });

  it("pickle-group-list --json emits dock groups JSON", async () => {
    server.onCommand("listDockGroups", (command, send) => {
      void command;
      send({ type: "dockGroupsSnapshot", groups: [{ id: "group-1", name: "Research", color: 6, memberSessionIds: [], collapsed: false }] });
    });
    const result = await runCli(["pickle-group-list", "--json"]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject([{ id: "group-1", name: "Research" }]);
  });

  it("main-agent pickle-create is redirected to pickle_delegation without contacting the daemon", async () => {
    const result = await runCli([
      "pickle-create", "Audit", "--instructions", "Inspect the release", "--cwd", appSupportDir, "--from-main",
    ]);

    expect(result.code).toBe(64);
    expect(result.stderr).toContain("pickle_delegation");
    expect(server.received).toEqual([]);
  });

  it("ignores ambient PICKY_CLI_CALLER env so co-hosted sessions never inherit the main-agent identity", async () => {
    // Regression: the primary daemon prepends a shared `picky` wrapper to PATH for
    // every in-process session. When the wrapper exported PICKY_CLI_CALLER=mainAgent,
    // a Pickle running `picky pickle-create --no-context` was routed to
    // createPickleFromMain and rejected with "No active Picky main context to hand off".
    server.onCommand("createPickleFromExternal", (command, send) => {
      send({ type: "externalEntryAck", commandId: (command as { id: string }).id, kind: "createPickle", sessionId: "pickle-ext-env" });
    });

    const result = await runCli(
      ["pickle-create", "Orchestrator", "--instructions", "Rewrite setup", "--no-context"],
      { PICKY_CLI_CALLER: "mainAgent" },
    );

    expect(result.code).toBe(0);
    expect(server.received[0]).toMatchObject({ type: "createPickleFromExternal", captureContext: false });
    expect(server.received[0]).not.toHaveProperty("caller");
  });

  it("accepts --from-main before the subcommand name", async () => {
    server.onCommand("listPickles", (command, send) => {
      send({ type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id, sessions: [] });
    });

    const result = await runCli(["--from-main", "pickle-list"]);

    expect(result.code).toBe(0);
    expect(server.received[0]).toMatchObject({ type: "listPickles", caller: "mainAgent" });
  });

  it("main-agent list bounds rows and normalizes user-controlled fields", async () => {
    const firstSessionId = `p-1\nspoofed-row-${"x".repeat(160)}`;
    server.onCommand("listPickles", (command, send) => {
      send({
        type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id,
        sessions: Array.from({ length: 25 }, (_, index) => sessionFixture({
          id: index === 0 ? firstSessionId : `p-${index + 1}`,
          createdAt: FIXTURE_CREATED_AT,
          title: index === 0 ? `Pickle\t${"y".repeat(240)}` : `Pickle ${index + 1}`,
          cwd: index === 0 ? `/tmp\n${"z".repeat(240)}` : undefined,
          ...(index === 0 ? { lastSummary: "Found a\nrelease risk", changedFiles: [{ path: "src/a.ts", status: "M" }] } : {}),
        })),
      });
    });
    server.onCommand("listDockGroups", (_, send) => {
      send({
        type: "dockGroupsSnapshot",
        groups: [{
          id: "group-1\nspoofed-group-id",
          name: `Research\t${"g".repeat(240)}`,
          color: 6,
          memberSessionIds: [firstSessionId],
          collapsed: false,
        }],
      });
    });

    const result = await runCli(["pickle-list", "--from-main"]);
    expect(result.code).toBe(0);
    const lines = result.stdout.trim().split("\n");
    expect(lines).toHaveLength(11);
    expect(lines[10]).toMatch(/^# total=25 scope=active .* showing=1-10; next: repeat the same options with --cursor \S+$/);
    expect(result.stdout).toContain("p-1 spoofed-row-");
    expect(result.stdout).toContain("Pickle y");
    expect(result.stdout).toContain("cwd=/tmp z");
    expect(result.stdout).toContain("updatedAt=");
    expect(result.stdout).toContain("groupId=group-1 spoofed-group-id");
    expect(result.stdout).toContain("group=Research g");
    expect(result.stdout).toContain("changedFiles=1");
    expect(result.stdout).toContain("summary=Found a release risk");
    expect(result.stdout).toContain("…");
    expect(server.received[0]).toMatchObject({ type: "listPickles", caller: "mainAgent" });

    const json = await runCli(["pickle-list", "--json", "--from-main"]);
    expect(json.code).toBe(64);
    expect(json.stderr).toContain("--json is not available");

    const rawJson = await runCli(["pickle-list", "--raw-json", "--from-main"]);
    expect(rawJson.code).toBe(64);
    expect(rawJson.stderr).toContain("--raw-json is not available");
  });

  it("main-agent CLI rejects recursive submit, PTT, wait, and any Pickle creation", async () => {
    expect((await runCli(["submit", "recurse", "--from-main"])).code).toBe(64);
    expect((await runCli(["ptt", "press", "--from-main"])).code).toBe(64);
    expect((await runCli(["pickle-create", "Audit", "--instructions", "Inspect", "--wait", "--from-main"])).code).toBe(64);
    expect((await runCli(["pickle-create", "--empty", "--from-main"])).code).toBe(64);
    expect(server.received).toEqual([]);
  });

  it("main-agent pickle-steer uses child-aware preflight and sends a caller-tagged control", async () => {
    server.onCommand("getPickle", (command, send) => {
      send({ type: "pickleSessionUpdated", commandId: (command as { id: string }).id, session: sessionFixture({ id: (command as { sessionId: string }).sessionId, title: "T", status: "running" }) });
    });
    server.onCommand("controlPickle", (command, send) => {
      send({ type: "pickleSessionUpdated", commandId: (command as { id: string }).id, session: sessionFixture({ id: (command as { sessionId: string }).sessionId, title: "T", status: "running" }) });
    });

    const result = await runCli(["pickle-steer", "p-1", "focus on tests", "--from-main"]);

    expect(result.code).toBe(0);
    expect(server.received.find((command) => (command as { type?: string }).type === "controlPickle")).toMatchObject({
      type: "controlPickle",
      pickleAction: "steer",
      caller: "mainAgent",
      sessionId: "p-1",
      text: "focus on tests",
    });
  });

  it("group CLI commands map to explicit app-owned mutations", async () => {
    server.onCommand("manageDockGroups", (_, send) => {
      send({ type: "dockGroupsSnapshot", groups: [] });
    });
    expect((await runCli(["pickle-group-create", "Research", "p-1", "p-2", "--from-main"])).code).toBe(0);
    expect((await runCli(["pickle-group-add", "group-1", "p-3", "--from-main"])).code).toBe(0);
    expect((await runCli(["pickle-group-remove-members", "group-1", "p-1", "--from-main"])).code).toBe(0);
    expect((await runCli(["pickle-group-remove", "group-1", "--from-main"])).code).toBe(0);
    expect((await runCli(["pickle-group-delete", "group-1", "--from-main"])).code).toBe(64);
    expect((await runCli(["pickle-group-delete", "group-1", "--archive-members", "--confirm", "--from-main"])).code).toBe(0);

    const mutations = server.received.filter((command) => (command as { type?: string }).type === "manageDockGroups");
    expect(mutations).toEqual([
      expect.objectContaining({ caller: "mainAgent", groupAction: "create", name: "Research", sessionIds: ["p-1", "p-2"] }),
      expect.objectContaining({ caller: "mainAgent", groupAction: "addMembers", groupId: "group-1", sessionIds: ["p-3"] }),
      expect.objectContaining({ caller: "mainAgent", groupAction: "removeMembers", groupId: "group-1", sessionIds: ["p-1"] }),
      expect.objectContaining({ caller: "mainAgent", groupAction: "removeGroup", groupId: "group-1" }),
      expect.objectContaining({ caller: "mainAgent", groupAction: "archiveGroup", groupId: "group-1" }),
    ]);
  }, CLI_SEQUENCE_TIMEOUT_MS);

  it("submit surfaces server errorMessage with exit code 1", async () => {
    server.onCommand("submitMainFromExternal", (command, send) => {
      send({ type: "externalEntryAck", commandId: (command as { id: string }).id, kind: "submitMain", errorMessage: "boom" });
    });
    const result = await runCli(["submit", "fail me"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("boom");
  });

  it("exits 2 when connection info is missing", async () => {
    await server.stop();
    const empty = await mkdtemp(join(tmpdir(), "picky-cli-empty-"));
    const { execFile } = await import("node:child_process");
    const exec = promisify(execFile);
    let stderr = "";
    let code = 0;
    try {
      await exec(process.execPath, [cliBundle, "submit", "hi"], {
        env: { ...process.env, PICKY_APP_SUPPORT_DIR: empty },
      });
    } catch (error) {
      const err = error as { stderr?: string; code?: number };
      stderr = err.stderr ?? "";
      code = err.code ?? 1;
    }
    expect(code).toBe(2);
    expect(stderr).toContain("Picky daemon is not reachable");
  });

  it("pickle-followup sends a child-aware follow-up control and prints queued message", async () => {
    server.onCommand("listPickles", (command, send) => {
      send({ type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id, sessions: [sessionFixture({ id: "p-1", title: "T", status: "running" })] });
    });
    server.onCommand("controlPickle", (command, send) => {
      const cmd = command as { sessionId: string };
      send({
        type: "pickleSessionUpdated",
        commandId: (command as { id: string }).id,
        session: sessionFixture({ id: cmd.sessionId, title: "T", status: "running" }),
      });
    });
    const result = await runCli(["pickle-followup", "p-1", "more please"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Queued follow-up for p-1");
    expect(server.received.find((command) => (command as { type?: string }).type === "controlPickle")).toMatchObject({ type: "controlPickle", pickleAction: "followUp", sessionId: "p-1", text: "more please" });
  });

  it("pickle-followup refuses to steer an archived Pickle and never sends followUp", async () => {
    server.onCommand("listPickles", (command, send) => {
      send({ type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id, sessions: [sessionFixture({ id: "p-archived", title: "A", status: "completed", archived: true })] });
    });
    const result = await runCli(["pickle-followup", "p-archived", "hey"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("is archived");
    expect(server.received.some((command) => (command as { type?: string }).type === "controlPickle")).toBe(false);
  });

  it("pickle-followup refuses an unknown session id and never sends followUp", async () => {
    server.onCommand("listPickles", (command, send) => {
      send({ type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id, sessions: [sessionFixture({ id: "p-1", title: "T", status: "running" })] });
    });
    const result = await runCli(["pickle-followup", "p-missing", "hey"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Pickle session not found: p-missing");
    expect(server.received.some((command) => (command as { type?: string }).type === "controlPickle")).toBe(false);
  });

  it("pickle-abort sends a child-aware abort control and prints requested message", async () => {
    server.onCommand("listPickles", (command, send) => {
      send({ type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id, sessions: [sessionFixture({ id: "p-1", title: "T", status: "running" })] });
    });
    server.onCommand("controlPickle", (command, send) => {
      const cmd = command as { sessionId: string };
      send({
        type: "pickleSessionUpdated",
        commandId: (command as { id: string }).id,
        session: sessionFixture({ id: cmd.sessionId, title: "T", status: "cancelled" }),
      });
    });
    const result = await runCli(["pickle-abort", "p-1"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Abort requested for p-1");
  });

  it("pickle-abort allows archived work and waits for the returned owner state", async () => {
    server.onCommand("listPickles", (command, send) => {
      send({ type: "pickleSessionsSnapshot", commandId: (command as { id: string }).id, sessions: [sessionFixture({ id: "p-archived", title: "A", status: "running", archived: true })] });
    });
    server.onCommand("controlPickle", (command, send) => {
      send({ type: "pickleSessionUpdated", commandId: (command as { id: string }).id, session: sessionFixture({ id: "p-archived", status: "cancelled", archived: true }) });
    });
    const result = await runCli(["pickle-abort", "p-archived"]);
    expect(result.code).toBe(0);
    expect(server.received.find((command) => (command as { type?: string }).type === "controlPickle")).toMatchObject({ pickleAction: "abort", sessionId: "p-archived" });
  });

  it.each(["continue", "stopThenArchive"])("pickle-archive forwards the explicit %s choice", async (archiveMode) => {
    server.onCommand("getPickle", (command, send) => {
      send({ type: "pickleSessionUpdated", commandId: (command as { id: string }).id, session: sessionFixture({ id: "p-1", status: "running" }) });
    });
    server.onCommand("setPickleArchived", (command, send) => {
      send({ type: "pickleSessionUpdated", commandId: (command as { id: string }).id, session: sessionFixture({ id: "p-1", archived: true }) });
    });
    const result = await runCli(["pickle-archive", "p-1", "--archive-mode", archiveMode, "--from-main"]);
    expect(result.code).toBe(0);
    expect(server.received.find((command) => (command as { type?: string }).type === "setPickleArchived")).toMatchObject({ archiveMode });
  });

  it("ptt press and release send push-to-talk control commands", async () => {
    server.onCommand("controlPushToTalkFromExternal", (command, send) => {
      const cmd = command as { id: string; action: "press" | "release" };
      send({ type: "pushToTalkControlAck", commandId: cmd.id, action: cmd.action });
    });

    const press = await runCli(["ptt", "press"]);
    const release = await runCli(["ptt", "release"]);

    expect(press.code).toBe(0);
    expect(press.stdout).toContain("PTT press sent");
    expect(release.code).toBe(0);
    expect(release.stdout).toContain("PTT release sent");
    expect(server.received[0]).toMatchObject({ type: "controlPushToTalkFromExternal", action: "press" });
    expect(server.received[1]).toMatchObject({ type: "controlPushToTalkFromExternal", action: "release" });
  });

  it("settings commands request catalog values and preserve typed boolean and toggle inputs", async () => {
    server.onCommand("listPickySettings", (command, send) => {
      send({
        type: "pickySettingsAck",
        commandId: (command as { id: string }).id,
        result: { entries: [{ key: "cursor.visible", currentValue: true }] },
      });
    });
    server.onCommand("getPickySettings", (command, send) => {
      send({
        type: "pickySettingsAck",
        commandId: (command as { id: string }).id,
        result: { key: "cursor.visible", value: true },
      });
    });
    server.onCommand("setPickySettings", (command, send) => {
      const cmd = command as { id: string; key: string; value: unknown };
      send({
        type: "pickySettingsAck",
        commandId: cmd.id,
        result: { key: cmd.key, value: cmd.value, persisted: true, applied: true, restartRequired: false, revision: 4 },
      });
    });

    const list = await runCli(["settings-list"]);
    const get = await runCli(["settings-get", "cursor.visible", "--json"]);
    const boolSet = await runCli(["settings-set", "cursor.visible", "off"]);
    const toggleSet = await runCli(["settings-set", "hud.dockVisible", "toggle", "--display", "display-1"]);

    expect(list).toMatchObject({ code: 0 });
    expect(list.stdout).toContain("cursor.visible\ttrue");
    expect(get.code).toBe(0);
    expect(JSON.parse(get.stdout)).toMatchObject({ type: "pickySettingsAck", result: { key: "cursor.visible", value: true } });
    expect(boolSet.stdout).toContain("Updated cursor.visible=false");
    expect(toggleSet.stdout).toContain("Updated hud.dockVisible=toggle");
    expect(server.received).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "setPickySettings", key: "cursor.visible", value: false }),
      expect.objectContaining({ type: "setPickySettings", key: "hud.dockVisible", value: "toggle", toggle: true, displayId: "display-1" }),
    ]));
  });

  it("settings-set reports a persisted setting that could not be applied", async () => {
    server.onCommand("setPickySettings", (command, send) => {
      const cmd = command as { id: string; key: string; value: unknown };
      send({
        type: "pickySettingsAck",
        commandId: cmd.id,
        result: {
          key: cmd.key,
          value: cmd.value,
          persisted: true,
          applied: false,
          errorMessage: "Picky agent command acknowledgement timed out",
          restartRequired: false,
          revision: 4,
        },
      });
    });

    const result = await runCli(["settings-set", "mainAgent.model", "model/a"]);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Updated mainAgent.model=model/a");
    expect(result.stdout).toContain("saved but not applied: Picky agent command acknowledgement timed out");
  });

  it("settings-set rejects display targeting for settings other than hud.dockVisible", async () => {
    const result = await runCli(["settings-set", "cursor.visible", "true", "--display", "display-1"]);
    expect(result.code).toBe(64);
    expect(result.stderr).toContain("--display is available only for hud.dockVisible");
    expect(server.received).toHaveLength(0);
  });

  it("settings commands surface daemon error codes as CLI failures", async () => {
    server.onCommand("getPickySettings", (command, send) => {
      send({
        type: "error",
        commandId: (command as { id: string }).id,
        code: "SETTINGS_KEY_NOT_FOUND",
        message: "Unknown Picky setting: does.not.exist",
      });
    });
    const result = await runCli(["settings-get", "does.not.exist"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Unknown Picky setting: does.not.exist");
  });

  it("--help exits 0 and prints command list", async () => {
    const result = await runCli(["--help"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("submit");
    expect(result.stdout).toContain("pickle-create");
    expect(result.stdout).toContain("pickle-list");
    expect(result.stdout).toContain("pickle-archive");
    expect(result.stdout).not.toContain("pickle-remove");
    expect(result.stdout).not.toContain("pickle-delete");
    expect(result.stdout).toContain("pickle-followup");
    expect(result.stdout).toContain("pickle-abort");
    expect(result.stdout).toContain("ptt");
    expect(result.stdout).toContain("Examples:");
  });

  it("submit --wait stays connected and prints the quick reply", async () => {
    server.onCommand("submitMainFromExternal", (command, send) => {
      const id = (command as { id: string }).id;
      const contextId = "context-wait-1";
      send({ type: "externalEntryAck", commandId: id, kind: "submitMain", contextId });
      // Simulate the agent's downstream quickReply landing after the ack.
      setTimeout(() => send({ type: "quickReply", contextId, text: "hi from agent", replyKind: "main", originSource: "cli" }), 30);
    });
    const result = await runCli(["submit", "hi", "--wait"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Submitted to main session");
    expect(result.stdout).toContain("hi from agent");
  });

  it("submit --wait --json emits ack + reply payload", async () => {
    server.onCommand("submitMainFromExternal", (command, send) => {
      const id = (command as { id: string }).id;
      const contextId = "context-wait-json";
      send({ type: "externalEntryAck", commandId: id, kind: "submitMain", contextId, sessionId: "main-9" });
      setTimeout(() => send({ type: "quickReply", contextId, text: "json reply", replyKind: "main" }), 30);
    });
    const result = await runCli(["submit", "json mode", "--wait", "--json"]);
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.stdout) as { ack: { contextId: string; sessionId?: string }; reply: string };
    expect(parsed.ack.contextId).toBe("context-wait-json");
    expect(parsed.reply).toBe("json reply");
  });

  it("pickle-create --wait stays connected until the session reaches a terminal status", async () => {
    server.onCommand("createPickleFromExternal", (command, send) => {
      const id = (command as { id: string }).id;
      send({ type: "externalEntryAck", commandId: id, kind: "createPickle", sessionId: "pickle-wait-1", contextId: "context-pickle-wait" });
    });
    server.onCommand("awaitPickleSessionTerminal", (command, send) => {
      const id = (command as { id: string }).id;
      // The daemon replies only once the session is terminal.
      setTimeout(() => send({
        type: "pickleSessionUpdated",
        commandId: id,
        session: { ...sessionFixture({ id: "pickle-wait-1", title: "Wait pickle", status: "completed" }), finalAnswer: "pickle done" } as Record<string, unknown>,
      }), 50);
    });
    const result = await runCli(["pickle-create", "Wait pickle", "--instructions", "do it", "--wait"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Created Pickle (session=pickle-wait-1)");
    expect(result.stdout).toContain("pickle done");
    expect(server.received.find((received) => (received as { type?: string }).type === "awaitPickleSessionTerminal")).toMatchObject({ sessionId: "pickle-wait-1" });
  });

  it("--version prints the cli version", async () => {
    const result = await runCli(["--version"]);
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe("0.1.0");
  });
});

describe("picky mcp commands", () => {
  it("mcp-add sends the server entry with its scope and exits non-zero when the daemon rejects it", async () => {
    server.onCommand("addMcpServer", (command, send) => {
      const cmd = command as { id: string; name: string };
      if (cmd.name === "sentry") {
        send({ type: "mcpServerOperationCompleted", requestId: cmd.id, operation: "add", name: cmd.name, ok: false, errorCode: "duplicate", errorMessage: "MCP server \"sentry\" already exists" });
      } else {
        send({ type: "mcpServerOperationCompleted", requestId: cmd.id, operation: "add", name: cmd.name, ok: true });
      }
    });

    const added = await runCli(["mcp-add", "context7", '{"command":"npx","args":["-y","@upstash/context7-mcp"]}', "--scope", "main"]);
    const rejected = await runCli(["mcp-add", "sentry", '{"url":"https://mcp.sentry.dev/mcp"}']);

    expect(added.code).toBe(0);
    expect(added.stdout).toContain('Added MCP server "context7" (scope=main)');
    expect(rejected.code).toBe(1);
    expect(rejected.stderr).toContain("already exists");
    expect(server.received).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "addMcpServer", name: "context7", configJson: '{"command":"npx","args":["-y","@upstash/context7-mcp"]}', pickyScope: "main" }),
      expect.objectContaining({ type: "addMcpServer", name: "sentry", pickyScope: "all" }),
    ]));
  });

  it("mcp-list prints each server's state and the reason a failed one did not connect", async () => {
    server.onCommand("listMcpServers", (command, send) => {
      send({
        type: "mcpServerList", commandId: (command as { id: string }).id, ok: true, configPath: "/home/.pi/agent/mcp.json", configErrors: [],
        servers: [
          { name: "docs", pickyScope: "all", enabled: true, exposure: "codemode", transport: "https://docs.example/mcp", state: "connected", tools: ["search", "fetch"], usesOAuth: false },
          { name: "sentry", pickyScope: "main", enabled: true, exposure: "codemode", transport: "https://mcp.sentry.dev/mcp", state: "needs-auth", tools: [], error: "Sign-in required", usesOAuth: true },
        ],
      });
    });

    const list = await runCli(["mcp-list"]);

    expect(list.code).toBe(0);
    expect(list.stdout).toContain("docs\tstate=connected\tscope=all\ttools=2");
    expect(list.stdout).toContain("sentry\tstate=needs-auth\tscope=main\ttools=0");
    expect(list.stdout).toContain("error: Sign-in required");
  });
});

describe("picky CLI parity commands", () => {
  // The command files register themselves on the program; this checks the wiring in cli.ts: --from-main reaches them, and a Task worker's policy applies.
  it("refuses waits and JSON to the main agent, and Task workers anything but reading", async () => {
    expect((await runCli(["pickle-wait", "p-1", "--from-main"])).code).toBe(64);
    expect((await runCli(["--from-main", "status", "--json"])).code).toBe(64);
    const worker = await runCli(["pickle-answer", "p-1", "yes"], { PICKY_TASK_WORKER: "1" });
    expect(worker.code).toBe(77);
    expect(server.received).toEqual([]);
  }, CLI_SEQUENCE_TIMEOUT_MS);

  it("submit --stdin sends standard input as the text", async () => {
    server.onCommand("submitMainFromExternal", (command, send) => {
      send({ type: "externalEntryAck", commandId: (command as { id: string }).id, kind: "submitMain", contextId: "ctx-1" });
    });
    const child = execFile(process.execPath, [cliBundle, "submit", "--stdin", "--no-context"], { env: { ...process.env, PICKY_APP_SUPPORT_DIR: appSupportDir } });
    child.stdin?.end("line one\nline two\n");
    const code = await new Promise<number | null>((resolve) => child.on("exit", resolve));
    expect(code).toBe(0);
    expect(server.received).toEqual([expect.objectContaining({ type: "submitMainFromExternal", text: "line one\nline two", captureContext: false })]);
  });
});
