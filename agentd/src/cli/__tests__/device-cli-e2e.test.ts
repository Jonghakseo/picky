import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeConnectionInfo } from "../../connection-info-store.js";
import type { DeviceControlRequest, DeviceControlRunResult } from "../../features/device-control/schema.js";
import { PROTOCOL_VERSION } from "../../protocol.js";
import { MockRuntime } from "../../runtime/mock-runtime.js";
import { createPickyCliCallerBinding, type PickyCliCallerBinding } from "../../runtime/picky-cli-context.js";
import { AgentdServer } from "../../server.js";
import { SessionStore } from "../../session-store.js";
import { SessionSupervisor } from "../../session-supervisor.js";

const execFileAsync = promisify(execFile);
const here = fileURLToPath(new URL(".", import.meta.url));
const cliEntry = resolve(here, "..", "..", "cli.ts");
const tsxBin = resolve(here, "..", "..", "..", "node_modules", ".bin", "tsx");
const TOKEN = "device-cli-e2e-token";

let server: AgentdServer;
let supervisor: SessionSupervisor;
let appSupportDir: string;
let port: number;
let sockets: WebSocket[];
let bindings: PickyCliCallerBinding[];

beforeEach(async () => {
  appSupportDir = await mkdtemp(join(tmpdir(), "picky-device-cli-e2e-"));
  supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(appSupportDir));
  await supervisor.load();
  server = new AgentdServer({ port: 0, token: TOKEN, supervisor });
  port = await server.start();
  sockets = [];
  bindings = [];
  await writeConnectionInfo(appSupportDir, {
    protocolVersion: PROTOCOL_VERSION,
    url: `ws://127.0.0.1:${port}`,
    token: TOKEN,
    port,
    pid: process.pid,
    appSupportDir,
    defaultCwd: appSupportDir,
    startedAt: new Date().toISOString(),
  });
});

afterEach(async () => {
  for (const binding of bindings) binding.dispose();
  for (const socket of sockets) socket.close();
  await Promise.all(sockets.map(async (socket) => { if (socket.readyState !== WebSocket.CLOSED) await once(socket, "close"); }));
  await server.stop();
});

interface CliRun { stdout: string; stderr: string; code: number }

function cliEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { ...process.env, PICKY_CLI_CONTEXT: undefined, PI_SESSION_ID: undefined, PICKY_APP_SUPPORT_DIR: appSupportDir, ...extra };
}

async function runCli(args: string[], env: NodeJS.ProcessEnv = {}): Promise<CliRun> {
  try {
    const result = await execFileAsync(tsxBin, [cliEntry, ...args], { env: cliEnv(env), timeout: 30_000 });
    return { stdout: result.stdout, stderr: result.stderr, code: 0 };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: failure.stdout ?? "", stderr: failure.stderr ?? "", code: failure.code ?? 1 };
  }
}

async function runCliWithStdin(args: string[], stdin: string): Promise<CliRun> {
  const child = spawn(tsxBin, [cliEntry, ...args], { env: cliEnv() });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += String(chunk); });
  child.stderr.on("data", (chunk) => { stderr += String(chunk); });
  child.stdin.end(stdin);
  const [code] = await once(child, "close") as [number | null];
  return { stdout, stderr, code: code ?? 1 };
}

/** A stand-in for the Mac app: registers `deviceControl` and answers each request with `answer`. */
async function connectApp(answer: (request: DeviceControlRequest) => DeviceControlRunResult): Promise<DeviceControlRequest[]> {
  const requests: DeviceControlRequest[] = [];
  const socket = new WebSocket(`ws://127.0.0.1:${port}?token=${TOKEN}`);
  sockets.push(socket);
  let registered = false;
  socket.on("message", (data) => {
    const event = JSON.parse(data.toString()) as { type: string; commandId?: string; requestId?: string; request?: DeviceControlRequest };
    if (event.type === "ack" && event.commandId === "app-register") registered = true;
    if (event.type !== "deviceControlRequested" || !event.request || !event.requestId) return;
    requests.push(event.request);
    socket.send(JSON.stringify({ id: `complete-${event.requestId}`, protocolVersion: PROTOCOL_VERSION, type: "completeDeviceControl", requestId: event.requestId, result: answer(event.request) }));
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

const step = { index: 0, dispatched: false, retrySafe: true, elapsedMs: 3 } as const;
const completed: DeviceControlRunResult = {
  status: "completed",
  steps: [
    { ...step, op: "snapshot", effect: "observed", snapshot: "w1:s00000001:1 window \"Untitled\"\nw1:s00000001:4 button \"Save\"" },
    { ...step, index: 1, op: "click", dispatched: true, effect: "confirmed", evidence: "verified_change", detail: "Saved." },
  ],
};

let stepFileCount = 0;

async function writeSteps(body: unknown): Promise<string> {
  stepFileCount += 1;
  const path = join(appSupportDir, `steps-${stepFileCount}.json`);
  await writeFile(path, typeof body === "string" ? body : JSON.stringify(body));
  return path;
}

const snapshotAndClick = { steps: [{ op: "snapshot", app: "com.apple.TextEdit" }, { op: "click", target: { app: "com.apple.TextEdit", role: "button", name: "Save" } }] };

describe("picky device", () => {
  it("runs a request file, prints one line per step then the last snapshot, and exits 0 when completed", async () => {
    const requests = await connectApp(() => completed);

    const result = await runCli(["device", "run", "--file", await writeSteps(snapshotAndClick)]);

    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout.split("\n").slice(0, 3)).toEqual(["0\tsnapshot\tobserved", "1\tclick\tconfirmed\tSaved.", "status=completed"]);
    expect(result.stdout).toContain('w1:s00000001:4 button "Save"');
    expect(requests).toEqual([{
      version: 1,
      caller: { surface: "cli", origin: "external" },
      steps: snapshotAndClick.steps,
      limits: { maxDurationMs: 60_000 },
    }]);
  });

  it("exits 1 for a stopped run and 2 for a refused one, and prints the result as is with --json", async () => {
    const stopped: DeviceControlRunResult = { status: "stopped", steps: [{ ...step, op: "click", dispatched: true, effect: "suspected_noop", retrySafe: false, next: "observe_before_retry", detail: "No change." }] };
    const refused: DeviceControlRunResult = { status: "refused", steps: [{ ...step, op: "click", effect: "refused", next: "needs_approval", detail: "Not approved." }] };
    let answer = stopped;
    await connectApp(() => answer);
    const file = await writeSteps(snapshotAndClick);

    const first = await runCli(["device", "run", "--file", file]);
    expect(first.code).toBe(1);
    expect(first.stdout).toContain("0\tclick\tsuspected_noop\tnext=observe_before_retry\tNo change.");

    answer = refused;
    const second = await runCli(["device", "run", "--file", file, "--json"]);
    expect(second.code).toBe(2);
    expect(JSON.parse(second.stdout)).toEqual(refused);
  });

  it("reads the request from standard input", async () => {
    const requests = await connectApp(() => completed);

    const result = await runCliWithStdin(["device", "run", "--stdin", "--json"], JSON.stringify({ steps: [{ op: "confirm", label: "Go" }], limits: { maxDurationMs: 90_000 } }));

    expect(result.code, result.stderr).toBe(0);
    expect(requests[0]).toMatchObject({ steps: [{ op: "confirm", label: "Go" }], limits: { maxDurationMs: 90_000 } });
  });

  it("builds a one-step snapshot request from its options", async () => {
    const requests = await connectApp(() => completed);

    const result = await runCli(["device", "snapshot", "--app", "com.apple.TextEdit", "--window", "Untitled", "--query", "Save", "--max", "120"]);

    expect(result.code, result.stderr).toBe(0);
    // 2026-10-30: an agent asked for `--max`, which the request had but the command did not take.
    expect(requests[0]?.steps).toEqual([{ op: "snapshot", app: "com.apple.TextEdit", window: "Untitled", query: "Save", max: 120 }]);
  });

  it("asks for row frames with --frames, and a screenshot prints where it saved the window", async () => {
    const saved = "/var/folders/T/PickyDeviceScreenshots/window-1.png";
    const shot: DeviceControlRunResult = { status: "completed", steps: [{ ...step, op: "screenshot", effect: "observed", detail: "Saved window 1 as a 640×480 image.", imagePath: saved }] };
    const requests = await connectApp(() => shot);

    const frames = await runCli(["device", "snapshot", "--app", "com.openai.codex", "--frames"]);
    expect(frames.code, frames.stderr).toBe(0);
    expect(requests[0]?.steps).toEqual([{ op: "snapshot", app: "com.openai.codex", frames: true }]);

    const result = await runCli(["device", "screenshot", "--app", "com.openai.codex", "--window", "Settings"]);
    expect(result.code, result.stderr).toBe(0);
    expect(requests[1]?.steps).toEqual([{ op: "screenshot", app: "com.openai.codex", window: "Settings" }]);
    expect(result.stdout.split("\n")[0]).toBe(`0\tscreenshot\tobserved\tSaved window 1 as a 640×480 image.\timage=${saved}`);
  });

  it("exits 64 without contacting the app when the request is not valid", async () => {
    const requests = await connectApp(() => completed);
    const cases: Array<[string, string[]]> = [
      ["not json", ["device", "run", "--file", await writeSteps("{ steps")]],
      ["a short ref", ["device", "run", "--file", await writeSteps({ steps: [{ op: "click", target: { ref: "e4" } }] })]],
      ["no steps", ["device", "run", "--file", await writeSteps({ steps: [] })]],
      ["a missing file", ["device", "run", "--file", join(appSupportDir, "missing.json")]],
      ["no source", ["device", "run"]],
      ["two sources", ["device", "run", "--file", await writeSteps(snapshotAndClick), "--stdin"]],
      ["a blank app", ["device", "snapshot", "--app", " "]],
      ["a max that is not a row count", ["device", "snapshot", "--app", "com.apple.TextEdit", "--max", "lots"]],
    ];

    // Eight CLI processes: about 2 s on an idle Mac, past vitest's 5 s default under a loaded full run. They are independent, so
    // they run together, and the budget follows runCli's own 30 s limit per process.
    const results = await Promise.all(cases.map(async ([label, args]) => [label, await runCli(args)] as const));
    for (const [label, result] of results) {
      expect(result.code, label).toBe(64);
      expect(result.stdout, label).toBe("");
      expect(result.stderr, label).toContain("picky:");
    }
    expect(requests).toEqual([]);
  }, 60_000);

  it("lets the main agent run it, with or without --from-main, and stamps its task number", async () => {
    const binding = createPickyCliCallerBinding("picky");
    bindings.push(binding);
    binding.bindPiSession("pi-main");
    binding.beginTurn();
    binding.beginTurn();
    const env = { PICKY_CLI_CONTEXT: JSON.stringify(binding.current()), PI_SESSION_ID: "pi-main" };
    const requests = await connectApp(() => completed);

    const plain = await runCli(["device", "snapshot", "--app", "com.apple.TextEdit"], env);
    const flagged = await runCli(["device", "snapshot", "--app", "com.apple.TextEdit", "--from-main"], env);

    expect(plain.code, plain.stderr).toBe(0);
    expect(flagged.code, flagged.stderr).toBe(0);
    expect(requests).toHaveLength(2);
    for (const request of requests) expect(request.caller).toMatchObject({ surface: "cli", origin: "desktop", sessionId: "picky", turn: 2 });
  });

  it("answers refused with app_unavailable and exits 2 when the Picky app is not connected", async () => {
    const result = await runCli(["device", "run", "--file", await writeSteps(snapshotAndClick), "--json"]);

    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({ status: "refused", steps: [{ next: "app_unavailable" }] });
  });

  it("names a live Picky session as a desktop caller and refuses a stale context", async () => {
    const created = await supervisor.createEmptyPickleSession({ id: "ctx-device", source: "text", capturedAt: new Date().toISOString(), transcript: "device", screenshots: [], inkMarks: [], warnings: [] });
    const binding = createPickyCliCallerBinding(created.id);
    bindings.push(binding);
    binding.bindPiSession("pi-device");
    const env = { PICKY_CLI_CONTEXT: JSON.stringify(binding.current()), PI_SESSION_ID: "pi-device" };
    const requests = await connectApp(() => completed);

    const live = await runCli(["device", "snapshot", "--app", "com.apple.TextEdit"], env);
    expect(live.code, live.stderr).toBe(0);
    expect(requests[0]?.caller).toEqual({ surface: "cli", origin: "desktop", sessionId: created.id, label: created.title });

    binding.invalidate();
    const stale = await runCli(["device", "snapshot", "--app", "com.apple.TextEdit"], env);
    expect(stale.code).toBe(1);
    expect(stale.stderr).toContain("replaced");
    expect(requests).toHaveLength(1);
  });

  it("reports whether the app is connected, and is refused inside a Task worker", async () => {
    const offline = await runCli(["device", "status", "--json"]);
    expect(offline.code).toBe(2);
    expect(JSON.parse(offline.stdout)).toEqual({ appConnected: false });

    await connectApp(() => completed);
    const online = await runCli(["device", "status"]);
    expect(online.code, online.stderr).toBe(0);
    expect(online.stdout).toContain("app\tconnected");

    // A Task worker carries no caller identity, so it gets the same refusal as the other control commands.
    const worker = await runCli(["device", "status"], { PICKY_TASK_WORKER: "1" });
    expect(worker.code).not.toBe(0);
    expect(worker.stderr).toContain("not available inside a Picky Task");
  });
});
