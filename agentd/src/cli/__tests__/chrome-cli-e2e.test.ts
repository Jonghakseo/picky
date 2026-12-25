import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeConnectionInfo } from "../../connection-info-store.js";
import type { DeviceControlRequest, DeviceControlRunResult } from "../../features/device-control/schema.js";
import { PROTOCOL_VERSION } from "../../protocol.js";
import { chromeSessionID, CHROME_DAEMON_ARGS, PINNED_ENGINE_VERSION, requiredDaemonSwitches } from "../../features/chrome/engine.js";
import { MockRuntime } from "../../runtime/mock-runtime.js";
import { AgentdServer } from "../../server.js";
import { SessionStore } from "../../session-store.js";
import { SessionSupervisor } from "../../session-supervisor.js";
import { openChromeHint } from "../../platform/chrome-browser.js";
import { writeWindowsNodeLauncher } from "../../platform/node-launcher.js";
import { CLI_TEST_CONFIG, sourceCliArgs } from "./source-cli.js";

/**
 * `picky chrome` end to end (design 8.10): the CLI process, a real daemon, a stand-in app that answers the check,
 * and a stand-in engine script that records what it was run with, so no real Chrome is touched.
 */
const execFileAsync = promisify(execFile);
const TOKEN = "chrome-cli-e2e-token";

let server: AgentdServer;
let appSupportDir: string;
let port: number;
let sockets: WebSocket[];
let engineLog: string;
let engineScript: string;
let chromeLocalState: string;
let urlOpener: string;
let openedUrlsLog: string;

beforeEach(async () => {
  appSupportDir = await mkdtemp(join(tmpdir(), "picky-chrome-cli-e2e-"));
  const supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(appSupportDir));
  await supervisor.load();
  server = new AgentdServer({ port: 0, token: TOKEN, supervisor });
  port = await server.start();
  sockets = [];
  await writeConnectionInfo(appSupportDir, {
    protocolVersion: PROTOCOL_VERSION, url: `ws://127.0.0.1:${port}`, token: TOKEN, port, pid: process.pid,
    appSupportDir, defaultCwd: appSupportDir, startedAt: new Date().toISOString(),
  });
  engineLog = join(appSupportDir, "engine.log");
  engineScript = join(appSupportDir, "engine.mjs");
  await writeEngine({});
  // Chrome's Local State and the URL opener are stand-ins too: no test reads the user's Chrome settings or opens a tab.
  chromeLocalState = join(appSupportDir, "Local State");
  openedUrlsLog = join(appSupportDir, "opened-urls.log");
  urlOpener = await writeUrlOpener();
});

afterEach(async () => {
  for (const socket of sockets) socket.close();
  await Promise.all(sockets.map(async (socket) => { if (socket.readyState !== WebSocket.CLOSED) await once(socket, "close"); }));
  await server.stop();
});

/** A program that adds the URL it is given to `openedUrlsLog`. */
async function writeUrlOpener(): Promise<string> {
  if (process.platform === "win32") {
    return await writeWindowsNodeLauncher({
      binDir: appSupportDir, name: "open-url", execPath: process.execPath,
      body: `(await import("node:fs")).appendFileSync(${JSON.stringify(openedUrlsLog)}, process.argv[2] + "\\n");`,
    });
  }
  const file = join(appSupportDir, "open-url.sh");
  await writeFile(file, `#!/bin/sh\nprintf '%s\\n' "$1" >> '${openedUrlsLog}'\n`, { mode: 0o755 });
  return file;
}

interface EngineScript {
  /** What `status` reports: running with these args (default: Picky's own), or not running (`null`). */
  statusArgs?: string[] | null;
  /** `start` fails, as when Chrome refuses the connection. */
  startFails?: boolean;
  /** What every other command prints (default: "engine ran <command>"). */
  output?: string;
  /** What `status` reports once a command has run, as when the engine started a daemon of its own (default: unchanged). */
  statusArgsAfterCommand?: string[];
  /** Every other command fails with this on stderr, exit 1. */
  commandError?: string;
  /** What a given command prints instead of `output` (and never fails with `commandError`), by command name. */
  outputs?: Record<string, string>;
  /** How long a given command waits before it prints, in milliseconds, by command name (a hung engine). */
  delays?: Record<string, number>;
  /** What a given command prints once Picky has started a daemon (a reconnect), instead of `outputs`. */
  outputsAfterStart?: Record<string, string>;
}

/** A stand-in engine that records its arguments and privacy switches, so no real Chrome is touched. */
async function writeEngine(options: EngineScript): Promise<void> {
  const config = { statusArgs: options.statusArgs === undefined ? ["--viaCli", ...requiredDaemonSwitches()] : options.statusArgs, startFails: options.startFails ?? false, output: options.output ?? null, after: options.statusArgsAfterCommand ?? null, commandError: options.commandError ?? null, outputs: options.outputs ?? {}, delays: options.delays ?? {}, afterStart: options.outputsAfterStart ?? {} };
  await writeFile(engineScript, `
import { appendFileSync, existsSync, unlinkSync, writeFileSync } from "node:fs";
const config = ${JSON.stringify(config)};
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(engineLog)}, JSON.stringify({ args, stats: process.env.CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS, updates: process.env.CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS }) + "\\n");
if (config.delays[args[0]]) await new Promise((resolve) => setTimeout(resolve, config.delays[args[0]]));
const flag = (name) => ${JSON.stringify(engineLog)} + "." + name;
const running = (pid, daemonArgs) => console.log("chrome-devtools-mcp daemon is running.\\npid=" + pid + " socket=/tmp/s start-date=x version=${PINNED_ENGINE_VERSION}\\nargs=" + JSON.stringify(daemonArgs));
if (args[0] === "status") {
  if (config.after && existsSync(flag("ran"))) running(2, config.after);
  else if (existsSync(flag("started"))) running(3, ${JSON.stringify(["--viaCli", ...requiredDaemonSwitches()])});
  else if (config.statusArgs === null || existsSync(flag("stopped"))) console.log("chrome-devtools-mcp daemon is not running.");
  else running(1, config.statusArgs);
} else if (args[0] === "start" && config.startFails) {
  console.error("connect ECONNREFUSED 127.0.0.1:9222");
  process.exit(1);
} else if (args[0] === "start") {
  writeFileSync(flag("started"), "1");
  console.log("started");
} else if (args[0] === "stop") {
  if (existsSync(flag("started"))) unlinkSync(flag("started"));
  writeFileSync(flag("stopped"), "1");
  console.log("stopped");
} else if (existsSync(flag("started")) && config.afterStart[args[0]] !== undefined) {
  console.log(config.afterStart[args[0]]);
} else if (config.outputs[args[0]] !== undefined) {
  console.log(config.outputs[args[0]]);
} else {
  writeFileSync(flag("ran"), "1");
  if (config.commandError) { console.error(config.commandError); process.exit(1); }
  console.log(config.output ?? "engine ran " + args[0]);
}
`);
}

async function runChrome(args: string[]): Promise<{ stdout: string; stderr: string; code: number }> {
  const env = { ...process.env, PICKY_CLI_CONTEXT: undefined, PI_SESSION_ID: undefined, PICKY_APP_SUPPORT_DIR: appSupportDir, PICKY_CHROME_ENGINE_SCRIPT: engineScript, PICKY_CHROME_LOCAL_STATE: chromeLocalState, PICKY_CHROME_URL_OPENER: urlOpener };
  try {
    const result = await execFileAsync(process.execPath, sourceCliArgs(["chrome", ...args]), { env, timeout: 30_000, cwd: appSupportDir });
    return { stdout: result.stdout, stderr: result.stderr, code: 0 };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: failure.stdout ?? "", stderr: failure.stderr ?? "", code: failure.code ?? 1 };
  }
}

async function engineCalls(): Promise<Array<{ args: string[]; stats?: string; updates?: string }>> {
  try {
    return (await readFile(engineLog, "utf8")).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { args: string[] });
  } catch {
    return [];
  }
}

/** The arguments of the last command that was not a status check: the one the caller asked for. */
async function lastCommand(): Promise<string[] | undefined> {
  return (await engineCalls()).filter((call) => call.args[0] !== "status").at(-1)?.args;
}

/**
 * A stand-in for the Mac app that answers every device control request: completed, or refused as the app does when the
 * setting is off or Chrome is blocked. A function decides per request, and may leave one unanswered ("none").
 */
/** consent_watch runs the CLI sent, in order (`true` begins a watch, `false` ends one). connectApp keeps them out of its list. */
let consentWatches: boolean[] = [];

async function connectApp(answer: "completed" | "refused" | ((request: DeviceControlRequest) => "completed" | "refused" | "none")): Promise<DeviceControlRequest[]> {
  const requests: DeviceControlRequest[] = [];
  consentWatches = [];
  const socket = new WebSocket(`ws://127.0.0.1:${port}?token=${TOKEN}`);
  sockets.push(socket);
  let registered = false;
  socket.on("message", (data) => {
    const event = JSON.parse(data.toString()) as { type: string; commandId?: string; requestId?: string; request?: DeviceControlRequest };
    if (event.type === "ack" && event.commandId === "app-register") registered = true;
    if (event.type !== "deviceControlRequested" || !event.request || !event.requestId) return;
    const watch = event.request.steps[0];
    if (watch?.op === "consent_watch") {
      consentWatches.push(watch.active);
      const done: DeviceControlRunResult = { status: "completed", steps: [{ index: 0, op: "consent_watch", dispatched: false, effect: "confirmed", retrySafe: true, elapsedMs: 1 }] };
      socket.send(JSON.stringify({ id: `complete-${event.requestId}`, protocolVersion: PROTOCOL_VERSION, type: "completeDeviceControl", requestId: event.requestId, result: done }));
      return;
    }
    requests.push(event.request);
    const status = typeof answer === "function" ? answer(event.request) : answer;
    if (status === "none") return;
    const result: DeviceControlRunResult = status === "completed"
      ? { status, steps: [{ index: 0, op: "authorize", dispatched: false, effect: "confirmed", retrySafe: true, elapsedMs: 1 }] }
      : { status, steps: [{ index: 0, op: "authorize", dispatched: false, effect: "refused", next: "turned_off", retrySafe: true, elapsedMs: 1, detail: "Device control is turned off in Picky settings." }] };
    socket.send(JSON.stringify({ id: `complete-${event.requestId}`, protocolVersion: PROTOCOL_VERSION, type: "completeDeviceControl", requestId: event.requestId, result }));
  });
  await once(socket, "open");
  socket.send(JSON.stringify({ id: "app-register", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["deviceControl"] }));
  const deadline = Date.now() + 5_000;
  while (!registered) {
    if (Date.now() > deadline) throw new Error("The app never registered");
    await new Promise((resolveWait) => setTimeout(resolveWait, 10));
  }
  return requests;
}

vi.setConfig(CLI_TEST_CONFIG);

describe("picky chrome", () => {
  it("runs a look through Picky's own daemon with usage statistics and update checks off", async () => {
    const requests = await connectApp("completed");
    const result = await runChrome(["take_snapshot", "3"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("engine ran take_snapshot");
    // The app is asked first, so its turned-off setting and block list apply. It never asks the user.
    expect(requests.map((request) => request.steps)).toEqual([[{ op: "authorize", app: "com.google.Chrome" }]]);
    const calls = await engineCalls();
    // The daemon is this app support folder's own: a test never reaches the running app's connection.
    const session = chromeSessionID({ PICKY_APP_SUPPORT_DIR: appSupportDir });
    expect(session).toMatch(/^c0de-[0-9a-f]{8}$/);
    expect(session).not.toBe(chromeSessionID({ PICKY_APP_SUPPORT_DIR: join(appSupportDir, "other") }));
    expect(await lastCommand()).toEqual(["take_snapshot", "3", "--sessionId", session]);
    expect(calls.every((call) => call.stats === "1" && call.updates === "1")).toBe(true);
  });

  it("sends the same check before a command that changes the page, then runs it", async () => {
    const requests = await connectApp("completed");
    const result = await runChrome(["click", "3", "1_12"]);
    expect(result.code, result.stderr).toBe(0);
    // The stand-in's list_pages answer is not the engine's JSON, so no tab title is known and no mark is asked for.
    expect(requests.map((request) => request.steps)).toEqual([[{ op: "authorize", app: "com.google.Chrome" }]]);
    expect((await engineCalls()).map((call) => call.args)).toContainEqual(["click", "3", "1_12", "--sessionId", chromeSessionID({ PICKY_APP_SUPPORT_DIR: appSupportDir })]);
  });

  const tabs = JSON.stringify({ pages: [
    { id: 1, url: "https://mail.example.com/", title: "Inbox - Mail", selected: false },
    { id: 3, url: "https://www.notion.so/team/roadmap", title: "Roadmap", selected: true },
  ] });

  it.each([
    ["open_devtools", [], true],
    ["get_devtools_comments", ["--timeout", "0", "--includeTransmitted"], false],
    ["resolve_devtools_comment", ["comment-1", "--replyText", "Fixed the spacing"], true],
    ["reveal_in_devtools", ["--uid", "1_12"], true],
  ] as const)("authorizes %s for the named tab and marks actions but not reads", async (command, args, marks) => {
    const requests = await connectApp("completed");
    const comments = [{ text: "Failed to open DevTools: this is comment text" }];
    await writeEngine({ outputs: { list_pages: tabs, open_devtools: tabs, get_devtools_comments: JSON.stringify({ comments }) } });
    const input = [command, "3", ...args, "--output-format", "json"];
    const result = await runChrome(input);
    expect(result.code, result.stderr).toBe(0);
    expect(requests.map((r) => r.steps[0]?.op)).toEqual(marks ? ["authorize", "indicate"] : ["authorize"]);
    expect((await engineCalls()).find((call) => call.args[0] === command)?.args.slice(0, -2)).toEqual(input);
    if (command === "open_devtools") expect(result.stdout).not.toContain("mail.example.com");
    if (command === "get_devtools_comments") expect(JSON.parse(result.stdout)).toEqual({ comments });
  });

  it("reports the Chrome requirement even when the engine returned success, without suggesting a different channel", async () => {
    await connectApp("completed");
    const message = "DevTools comments are not supported by the connected browser. They require Chrome 159 or later. Try --channel=canary.";
    await writeEngine({ outputs: { get_devtools_comments: message, reveal_in_devtools: JSON.stringify({ message }) } });
    const read = await runChrome(["get_devtools_comments", "3"]);
    expect(read.code).toBe(1);
    expect(read.stdout).toContain("Chrome 159");
    expect(read.stdout).not.toContain("--channel");
    const reveal = await runChrome(["reveal_in_devtools", "3", "--reqid", "4", "--output-format", "json"]);
    expect(reveal.code).toBe(1);
    expect(JSON.parse(reveal.stdout)).toEqual({ message: read.stdout.trim() });
    expect((await engineCalls()).some((call) => call.args[0] === "list_pages")).toBe(false);
  });

  it("does not report a missing thread as resolved or mark its tab", async () => {
    const requests = await connectApp("completed");
    await writeEngine({ output: 'Failed to resolve comment thread "comment-1". Thread not found.' });
    const result = await runChrome(["resolve_devtools_comment", "3", "comment-1"]);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("Thread not found");
    expect(requests.map((r) => r.steps[0]?.op)).toEqual(["authorize"]);
  });

  it("after a command acts on a tab, asks the app to mark the window showing it, by the tab's title read after the command", async () => {
    const requests = await connectApp("completed");
    await writeEngine({ outputs: { list_pages: tabs } });
    const result = await runChrome(["click", "3", "1_12"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("engine ran click");
    expect(requests.map((request) => request.steps)).toEqual([
      [{ op: "authorize", app: "com.google.Chrome" }],
      [{ op: "indicate", app: "com.google.Chrome", title: "Roadmap" }],
    ]);
    // The title is read after the command (a navigation changes it), and the daemon check that follows covers both runs.
    expect((await engineCalls()).map((call) => call.args[0])).toEqual(["status", "click", "list_pages", "status"]);
    expect((await engineCalls()).find((call) => call.args[0] === "list_pages")?.args.slice(0, 3)).toEqual(["list_pages", "--output-format", "json"]);
  });

  it("tells the app when the tab's title came cut, so the window is found by how its title begins", async () => {
    const requests = await connectApp("completed");
    await writeEngine({ outputs: { list_pages: JSON.stringify({ pages: [{ id: 3, url: "https://gw.example.com/certificates/new", title: "Request a Certificate of Employment · Haneul Sh...", selected: true }] }) } });
    const result = await runChrome(["click", "3", "1_12"]);
    expect(result.code, result.stderr).toBe(0);
    expect(requests.map((request) => request.steps)).toEqual([
      [{ op: "authorize", app: "com.google.Chrome" }],
      [{ op: "indicate", app: "com.google.Chrome", title: "Request a Certificate of Employment · Haneul Sh", titleCut: true }],
    ]);
  });

  it("leaves no mark after a look, a failed command, or a command that names no tab", async () => {
    const requests = await connectApp("completed");
    await writeEngine({ outputs: { list_pages: tabs } });
    expect((await runChrome(["take_snapshot", "3"])).code).toBe(0);
    expect((await runChrome(["new_page", "https://example.com/", "--background"])).code).toBe(0);
    await writeEngine({ outputs: { list_pages: tabs }, commandError: "Error: No element with uid 1_99" });
    expect((await runChrome(["click", "3", "1_99"])).code).toBe(1);
    expect(requests.flatMap((request) => request.steps).map((step) => step.op)).toEqual(["authorize", "authorize", "authorize"]);
    expect((await engineCalls()).some((call) => call.args[0] === "list_pages")).toBe(false);
  });

  it("keeps the command's answer and exit code when the app refuses the mark", async () => {
    const requests = await connectApp((request) => (request.steps[0]?.op === "indicate" ? "refused" : "completed"));
    await writeEngine({ outputs: { list_pages: tabs } });
    const result = await runChrome(["fill", "3", "1_4", "hello"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("engine ran fill");
    expect(result.stdout).not.toContain("turned_off");
    expect(requests.map((request) => request.steps[0]?.op)).toEqual(["authorize", "indicate"]);
  });

  it("prints the answer and exits 0 within seconds when the title lookup hangs, and asks for no mark", async () => {
    const requests = await connectApp("completed");
    await writeEngine({ outputs: { list_pages: tabs }, delays: { list_pages: 20_000 } });
    const started = Date.now();
    const result = await runChrome(["click", "3", "1_12"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("engine ran click");
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(requests.map((request) => request.steps[0]?.op)).toEqual(["authorize"]);
  }, 20_000);

  it("prints the answer and exits 0 within seconds when the app never answers the mark", async () => {
    const requests = await connectApp((request) => (request.steps[0]?.op === "indicate" ? "none" : "completed"));
    await writeEngine({ outputs: { list_pages: tabs } });
    const started = Date.now();
    const result = await runChrome(["click", "3", "1_12"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("engine ran click");
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(requests.map((request) => request.steps[0]?.op)).toEqual(["authorize", "indicate"]);
  }, 20_000);

  it("runs nothing when the app refuses, because Operate apps is off or Chrome is blocked", async () => {
    await connectApp("refused");
    const result = await runChrome(["navigate_page", "3", "--url", "https://example.com/"]);
    expect(result.code).toBe(2);
    expect(result.stdout).toContain("turned_off");
    expect((await engineCalls()).some((call) => call.args[0] === "navigate_page")).toBe(false);
  });

  it("names an upload's files, absolute, in the check", async () => {
    const requests = await connectApp("completed");
    const result = await runChrome(["upload_file", "3", "1_4", "report.pdf"]);
    expect(result.code, result.stderr).toBe(0);
    // The CLI ran in appSupportDir; macOS may name it through /private, so only the absolute form is checked.
    const sent = requests[0]?.steps[0] as { files?: string[] } | undefined;
    expect(sent?.files?.length).toBe(1);
    expect(isAbsolute(sent?.files?.[0] ?? "") && basename(sent?.files?.[0] ?? "") === "report.pdf").toBe(true);
    const engine = (await engineCalls()).find((call) => call.args[0] === "upload_file")?.args ?? [];
    expect(engine.slice(0, 3)).toEqual(["upload_file", "3", "1_4"]);
    expect(engine[3]).toBe(sent?.files?.[0]);
  });

  it("prints only the matching tabs for list_pages --query, so the user's other tabs stay out of the answer", async () => {
    await connectApp("completed");
    await writeEngine({ output: "## Pages\n1: Inbox - Mail (https://mail.example.com/) [selected]\n2: Bug reports | Notion (https://app.notion.com/p/x)\n3: Private (https://private.example/)" });
    const result = await runChrome(["list_pages", "--query", "notion"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("2: Bug reports | Notion");
    expect(result.stdout).not.toContain("mail.example.com");
    expect(result.stdout).not.toContain("private.example");
    expect(result.stdout).toContain("2 other tabs not shown");
  });

  it("shows only the tab a new_page answer is about, not the user's other tabs", async () => {
    await connectApp("completed");
    await writeEngine({ output: "# new_page response\n## Pages\n1: Inbox - Mail (https://mail.example.com/)\n2: Example Domain (https://example.com/) [selected]\n3: Private (https://private.example/)" });
    const result = await runChrome(["new_page", "https://example.com/", "--background"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("2: Example Domain");
    expect(result.stdout).not.toContain("mail.example.com");
    expect(result.stdout).not.toContain("private.example");
    expect(result.stdout).toContain("2 other tabs not shown");
  });

  it("runs nothing, not even the engine's status, when the app refuses a look", async () => {
    const requests = await connectApp("refused");
    const result = await runChrome(["take_snapshot", "3"]);
    expect(result.code).toBe(2);
    expect(requests.map((request) => request.steps)).toEqual([[{ op: "authorize", app: "com.google.Chrome" }]]);
    expect(await engineCalls()).toEqual([]);
  });

  it("lets the app watch for Chrome's allow dialog only while a command can reach Chrome", async () => {
    let answer: "completed" | "refused" = "completed";
    await connectApp(() => answer);
    const look = await runChrome(["take_snapshot", "3"]);
    expect(look.code, look.stderr).toBe(0);
    expect(consentWatches).toEqual([true, false]);

    consentWatches = [];
    await writeEngine({ statusArgs: null, startFails: true });
    const unreachable = await runChrome(["list_pages"]);
    expect(unreachable.code).toBe(1);
    // A failed connection still ends the watch, so the app never stays ready to press Allow.
    expect(consentWatches).toEqual([true, false]);

    consentWatches = [];
    answer = "refused";
    await writeEngine({});
    const refused = await runChrome(["take_snapshot", "3"]);
    expect(refused.code).toBe(2);
    expect(consentWatches).toEqual([]);
  });

  it("prints the help of the command or of picky chrome without checking with the app, starting, or running anything for a tab", async () => {
    const requests = await connectApp("completed");
    const command = await runChrome(["click", "--help"]);
    expect(command.code, command.stderr).toBe(0);
    const calls = await engineCalls();
    expect(calls.map((call) => call.args.slice(0, 2))).toEqual([["click", "--help"]]);
    expect(requests).toEqual([]);
    for (const args of [["--help"], ["-h"], ["help"], []]) {
      const overview = await runChrome(args);
      expect(overview.code, `${args.join(" ")}: ${overview.stderr}`).toBe(0);
      expect(overview.stdout).toContain("list_pages");
      expect(overview.stdout).toContain("upload_file");
    }
    expect((await engineCalls()).length).toBe(1);
    expect(requests).toEqual([]);
  });

  it("exits 1 and names the Chrome setting when Chrome cannot be reached", async () => {
    await connectApp("completed");
    await writeEngine({ statusArgs: null, startFails: true });
    const result = await runChrome(["list_pages"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("chrome://inspect/#remote-debugging");
  });

  it("opens Chrome's remote debugging page once when Chrome's setting is off, and names it instead of asking to open it", async () => {
    await connectApp("completed");
    await writeFile(chromeLocalState, JSON.stringify({ devtools: { remote_debugging: { "user-enabled": false } } }));
    await writeEngine({ statusArgs: null, startFails: true });
    const first = await runChrome(["list_pages"]);
    expect(first.code).toBe(1);
    expect(first.stderr).toContain("Picky opened chrome://inspect/#remote-debugging");
    const retry = await runChrome(["list_pages"]);
    expect(retry.code).toBe(1);
    expect(retry.stderr).toContain("Picky already opened chrome://inspect/#remote-debugging");
    expect((await readFile(openedUrlsLog, "utf8")).trim().split("\n")).toEqual(["chrome://inspect/#remote-debugging"]);
  });

  it("opens nothing when remote debugging is already on, since the failure has another reason", async () => {
    await connectApp("completed");
    await writeFile(chromeLocalState, JSON.stringify({ devtools: { remote_debugging: { "user-enabled": true } } }));
    await writeEngine({ commandError: "Error: Could not connect to Chrome. Check if Chrome is running and remote debugging is enabled." });
    const result = await runChrome(["list_pages"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("press Allow");
    await expect(readFile(openedUrlsLog, "utf8")).rejects.toThrow();
  });

  it("drops the answer and stops the daemon when the engine started one of its own without Picky's switches", async () => {
    await connectApp("completed");
    await writeEngine({ statusArgsAfterCommand: ["--viaCli"] });
    const result = await runChrome(["take_snapshot", "3"]);
    expect(result.code).toBe(1);
    expect(result.stdout).not.toContain("engine ran");
    expect(result.stderr).toContain("lost while the command ran");
    expect((await engineCalls()).map((call) => call.args[0])).toEqual(["status", "take_snapshot", "status", "stop"]);
  });

  it("answers a failed connection to Chrome with Picky's guidance", async () => {
    await connectApp("completed");
    await writeEngine({ commandError: "Error: Could not connect to Chrome. Check if Chrome is running and remote debugging is enabled." });
    const result = await runChrome(["list_pages"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("chrome://inspect/#remote-debugging");
    expect(result.stderr).toContain(openChromeHint());
  });

  it("refuses a page id from before a daemon restart without running the command, and runs one that names none", async () => {
    await connectApp("completed");
    await writeEngine({ statusArgs: null });
    const stale = await runChrome(["close_page", "3"]);
    expect(stale.code).toBe(1);
    expect(stale.stderr).toContain("list_pages");
    expect((await engineCalls()).some((call) => call.args[0] === "close_page")).toBe(false);
    const fresh = await runChrome(["list_pages"]);
    expect(fresh.code, fresh.stderr).toBe(0);
    expect((await engineCalls()).some((call) => call.args[0] === "list_pages")).toBe(true);
  });

  it("restarts a daemon that does not carry Picky's switches, with Picky's", async () => {
    await connectApp("completed");
    await writeEngine({ statusArgs: ["--viaCli", "--auto-connect"] });
    const result = await runChrome(["take_snapshot"]);
    expect(result.code, result.stderr).toBe(0);
    const calls = (await engineCalls()).map((call) => call.args.slice(0, -2));
    // The last status is the check after the command: the daemon is Picky's by then, so it is left running.
    expect(calls).toEqual([["status"], ["stop"], ["start", ...CHROME_DAEMON_ARGS], ["take_snapshot"], ["status"]]);
  });

  it("refuses arguments to start, status, and stop as input mistakes", async () => {
    await connectApp("completed");
    expect((await runChrome(["status", "--verbose"])).code).toBe(64);
    expect(await engineCalls()).toEqual([]);
  });

  it("passes JSON output to the engine and still shows only the tab the answer is about", async () => {
    await connectApp("completed");
    await writeEngine({ output: JSON.stringify({ pages: [
      { id: 1, url: "https://mail.example.com/", title: "Inbox - Mail", selected: false },
      { id: 2, url: "https://example.com/", title: "Example Domain", selected: true },
    ] }) });
    const result = await runChrome(["new_page", "https://example.com/", "--output-format", "json"]);
    expect(result.code, result.stderr).toBe(0);
    expect(await lastCommand()).toEqual(["new_page", "https://example.com/", "--output-format", "json", "--sessionId", expect.any(String)]);
    expect(JSON.parse(result.stdout)).toEqual({ pages: [{ id: 2, url: "https://example.com/", title: "Example Domain", selected: true }], pagesNotShown: 1 });
  });

  it("refuses a command it does not offer without running the engine", async () => {
    await connectApp("completed");
    const result = await runChrome(["install_extension", "/tmp/x"]);
    expect(result.code).toBe(64);
    expect(result.stderr).toContain("does not offer");
    expect(await engineCalls()).toEqual([]);
  });

  it("names which page ids changed when start reconnects, by id only", async () => {
    await connectApp("completed");
    const page = (id: number, url: string, title: string) => ({ id, url, title, selected: false });
    await writeEngine({
      outputs: { list_pages: JSON.stringify({ pages: [page(13, "https://pension.example/", "Pension"), page(14, "https://auth.example/", "Auth")] }) },
      outputsAfterStart: { list_pages: JSON.stringify({ pages: [page(8, "https://pension.example/", "Pension"), page(16, "https://auth.example/", "Auth")] }) },
    });
    const result = await runChrome(["start"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("Picky's Chrome connection is running.");
    expect(result.stdout).toContain("Page ids changed: 13 -> 8, 14 -> 16.");
    expect(result.stdout).not.toContain("pension.example");
    // The tabs are read from the old daemon before it stops and from the new one after it starts.
    expect((await engineCalls()).map((call) => call.args[0])).toEqual(["status", "list_pages", "stop", "status", "start", "status", "list_pages"]);
  });

  it("waits for a tab with wait_for, through read-only engine commands only", async () => {
    await connectApp("completed");
    await writeEngine({ outputs: { list_pages: JSON.stringify({ pages: [{ id: 1, url: "https://other.example/", title: "Other", selected: true }] }) } });
    const closed = await runChrome(["wait_for", "3", "--closed", "--timeout", "5000"]);
    expect(closed.code, closed.stderr).toBe(0);
    expect(closed.stdout).toBe("Page 3 closed.\n");
    await writeEngine({ outputs: {
      list_pages: JSON.stringify({ pages: [{ id: 3, url: "https://auth.example/", title: "Auth", selected: true }] }),
      take_snapshot: "# Open dialog\nalert: Verified.\nCall handle_dialog to handle it before continuing.",
    } });
    const dialog = await runChrome(["wait_for", "3", "--text", "Done", "--timeout", "5000"]);
    expect(dialog.code).toBe(1);
    expect(dialog.stderr).toContain("Page 3 shows a dialog (alert: Verified)");
    expect((await engineCalls()).every((call) => ["status", "list_pages", "take_snapshot"].includes(call.args[0] ?? ""))).toBe(true);
  });

  it("explains a daemon that stopped answering instead of passing on the engine's timeout", async () => {
    await connectApp("completed");
    await writeEngine({ commandError: "Error: Timeout waiting for daemon response" });
    const result = await runChrome(["list_pages"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("handle_dialog <pageId> accept|dismiss");
    expect(result.stderr).toContain("picky chrome start");
  });
});
