import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeConnectionInfo } from "../../connection-info-store.js";
import { AlarmService } from "../../features/alarms/alarm-service.js";
import { PROTOCOL_VERSION, type EventEnvelope } from "../../protocol.js";
import { MockRuntime } from "../../runtime/mock-runtime.js";
import { AgentdServer } from "../../server.js";
import { SessionStore } from "../../session-store.js";
import { SessionSupervisor } from "../../session-supervisor.js";

const execFileAsync = promisify(execFile);
const here = fileURLToPath(new URL(".", import.meta.url));
const cliEntry = resolve(here, "..", "..", "cli.ts");
const tsxBin = resolve(here, "..", "..", "..", "node_modules", ".bin", "tsx");
const TOKEN = "alarm-cli-e2e-token";

let server: AgentdServer;
let alarms: AlarmService;
let appSupportDir: string;
let port: number;

beforeEach(async () => {
  appSupportDir = await mkdtemp(join(tmpdir(), "picky-alarm-cli-e2e-"));
  const supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(appSupportDir));
  await supervisor.load();
  alarms = new AlarmService(join(appSupportDir, "Core", "alarms.json"));
  server = new AgentdServer({ port: 0, token: TOKEN, supervisor, alarms });
  port = await server.start();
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
  alarms.close();
  await server.stop();
});

async function runCli(args: string[]): Promise<{ stdout: string; stderr: string; code: number }> {
  try {
    const result = await execFileAsync(tsxBin, [cliEntry, ...args], { env: { ...process.env, PICKY_APP_SUPPORT_DIR: appSupportDir } });
    return { stdout: result.stdout, stderr: result.stderr, code: 0 };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: failure.stdout ?? "", stderr: failure.stderr ?? "", code: failure.code ?? 1 };
  }
}

/** A connected app: collects every `alarmsUpdated` it receives. */
async function connectApp(): Promise<{ updates: EventEnvelope[]; close: () => Promise<void> }> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}?token=${TOKEN}`);
  const updates: EventEnvelope[] = [];
  socket.on("message", (data) => {
    const event = JSON.parse(data.toString()) as EventEnvelope;
    if (event.type === "alarmsUpdated") updates.push(event);
  });
  await once(socket, "open");
  return { updates, close: async () => { socket.close(); await once(socket, "close"); } };
}

describe("picky alarm-*", () => {
  it("sets, lists, and cancels an alarm by label, and the app sees each change", async () => {
    const app = await connectApp();

    const added = await runCli(["alarm-add", "퇴근 10분 전이에요", "--in", "30m", "--label", "퇴근", "--json"]);
    expect(added.code, added.stderr).toBe(0);
    const { alarm } = JSON.parse(added.stdout);
    expect(alarm).toMatchObject({ message: "퇴근 10분 전이에요", label: "퇴근", state: "scheduled" });
    expect(Date.parse(alarm.fireAt) - Date.now()).toBeGreaterThan(29 * 60_000);

    const listed = await runCli(["alarm-list"]);
    expect(listed.stdout).toContain(alarm.id);
    expect(listed.stdout).toContain("[퇴근] 퇴근 10분 전이에요");

    const cancelled = await runCli(["alarm-cancel", "--label", "퇴근", "--from-main"]);
    expect(cancelled.code, cancelled.stderr).toBe(0);
    expect(cancelled.stdout).toContain(`Alarm removed (${alarm.id})`);
    expect((await runCli(["alarm-list"])).stdout.trim()).toBe("(no alarms)");

    await expect.poll(() => app.updates.map((event) => event.type === "alarmsUpdated" ? event.alarms.length : -1)).toEqual([0, 1, 0]);
    await app.close();
  });

  it("refuses a time that already passed and an unknown alarm without changing anything", async () => {
    const passed = await runCli(["alarm-add", "늦음", "--at", "2020-01-01 09:00"]);
    expect(passed.code).toBe(64);
    expect(passed.stderr).toContain("already passed");

    const unknown = await runCli(["alarm-cancel", "alarm-none"]);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("Alarm not found: alarm-none");

    const both = await runCli(["alarm-add", "둘 다", "--at", "23:59", "--in", "5m"]);
    expect(both.code).toBe(64);
    expect(alarms.snapshot()).toEqual([]);
  });

  it("snoozes an alarm by the given duration", async () => {
    const alarm = await alarms.add({ fireAt: new Date(Date.now() + 60_000).toISOString(), message: "회의" });
    const snoozed = await runCli(["alarm-snooze", alarm.id, "10m", "--json"]);
    expect(snoozed.code, snoozed.stderr).toBe(0);
    const fireAt = Date.parse(JSON.parse(snoozed.stdout).alarm.fireAt);
    expect(fireAt - Date.now()).toBeGreaterThan(9 * 60_000);
    expect(fireAt - Date.now()).toBeLessThanOrEqual(10 * 60_000);
  });
});
