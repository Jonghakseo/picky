/**
 * The Host's connection file with real processes (mock runtime, Node only) (docs/multi-platform-plan.md 6.7, step 2f, F10): the file
 * names the Host, and everything that reads it works through the Host: the `picky` CLI, `picky-debug`, the Pi handoff extension, and
 * the Edge Read Aloud route at the primary's HTTP base.
 */
import { execFile, spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { buildTopicFile } from "../features/memory/memory-store.js";
import { isPidAlive } from "./process.js";
import { startRealHost, type Peer, type RealHost } from "./__tests__/real-host.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const connectionFile = (real: RealHost): string => join(real.supportDir, "agentd-connection.json");
const readInfo = async (real: RealHost) => JSON.parse(await readFile(connectionFile(real), "utf8")) as Record<string, unknown>;

let host: RealHost | undefined;
afterEach(async () => {
  await host?.stop();
  host = undefined;
});

type Run = { stdout: string; stderr: string; code: number };

function run(real: RealHost, entry: string, args: string[]): Promise<Run> {
  return new Promise((done) => {
    execFile("node", ["--import", "tsx", join(packageRoot, "src", entry), ...args], {
      cwd: packageRoot,
      // Only the isolated directory crosses into the process, and the caller is neither a Pickle's shell nor the main agent.
      env: { PATH: process.env.PATH, HOME: real.supportDir, PICKY_APP_SUPPORT_DIR: real.supportDir },
      timeout: 120_000,
    }, (error, stdout, stderr) => done({ stdout, stderr, code: error ? (typeof error.code === "number" ? error.code : 1) : 0 }));
  });
}
const picky = (real: RealHost, ...args: string[]) => run(real, "cli.ts", args);
const pickyDebug = (real: RealHost, ...args: string[]) => run(real, "debug-cli.ts", args);

/** The app: it keeps the dock and a projection view, and answers what the daemons ask of it, the way the Mac app does. */
async function app(real: RealHost): Promise<{ peer: Peer; stop: () => void }> {
  const peer = await real.open();
  await peer.request({ type: "registerAppCapabilities", capabilities: ["externalEntry", "pushToTalkControl", "settingsControl", "debugControl", "sessionProjectionV2", "dockLayout"], profile: "desktop" }, 60_000);
  await peer.request({ type: "seedDockLayout", layout: { entries: [] } }, 60_000);
  let seen = peer.frames.length;
  const timer = setInterval(() => {
    for (const frame of peer.frames.slice(seen)) {
      if (frame.type === "pushToTalkControlRequested") peer.fire({ type: "completePushToTalkControlRequest", requestId: frame.requestId });
      if (frame.type === "pickySettingsRequested") peer.fire({ type: "completePickySettingsRequest", requestId: frame.requestId, result: frame.action === "list" ? { entries: [{ key: "hud.dockVisible", currentValue: true }] } : { key: frame.key, value: true } });
      if (frame.type === "debugAppRequested") peer.fire({ type: "completeDebugApp", requestId: frame.requestId, result: { accepted: true, action: frame.action } });
    }
    seen = peer.frames.length;
  }, 20);
  return { peer, stop: () => clearInterval(timer) };
}

describe("the file the Host writes", () => {
  it("names the Host, the primary's HTTP base, and the user's folder, replaces a stale file, and keeps the folder current", async () => {
    host = await startRealHost({ seed: async (dir) => writeFile(join(dir, "agentd-connection.json"), JSON.stringify({ protocolVersion: "2026-08-25", url: "ws://127.0.0.1:1", token: "stale", port: 1, pid: 1, appSupportDir: dir, defaultCwd: "/stale", startedAt: "2026-01-01T00:00:00.000Z" })) });
    const control = await host.open("/host");
    const primaryPort = ((await control.request({ type: "listPickleDaemons" })).primary as { port: number }).port;

    const info = await readInfo(host);

    // The Host's own endpoint and process, not the stale file's and not the primary's.
    expect(info).toMatchObject({ protocolVersion: "2026-08-25", url: `ws://127.0.0.1:${host.port}`, token: host.token, port: host.port, pid: host.pid, appSupportDir: host.supportDir });
    expect(info.token).not.toBe("stale");
    expect(info).not.toHaveProperty("hostUrl");
    expect(statSync(connectionFile(host)).mode & 0o777).toBe(0o600);
    // The primary this Host started leaves the file alone: it never writes it, so there is no moment when the file names the primary.
    expect(host.output()).not.toContain("connection info written");
    await expect(readFile(connectionFile(host), "utf8")).resolves.not.toContain("/stale");
    // The Host listens on its own port, which is not the primary's.
    expect(info.primaryHttpUrl).toBe(`http://127.0.0.1:${primaryPort}`);
    expect(primaryPort).not.toBe(host.port);

    // The Host answers plain HTTP with 426; the Edge Read Aloud route is served at the primary's base.
    expect((await fetch(`http://127.0.0.1:${host.port}/v1/edge-tts/speech`, { method: "POST", headers: { Authorization: `Bearer ${host.token}` }, body: "{}" })).status).toBe(426);
    const edge = await fetch(`${info.primaryHttpUrl as string}/v1/edge-tts/speech`, { method: "POST", headers: { Authorization: `Bearer ${host.token}`, "Content-Type": "application/json" }, body: "{}" });
    expect(edge.status).toBe(400);

    // The default folder follows the user's setting: the app changes it, and the file says so.
    const settings = await app(host);
    const other = join(host.supportDir, "Elsewhere");
    await settings.peer.request({ type: "updateCoreSettings", value: { "pickleAgent.defaultCwd": other } }, 60_000);
    const deadline = Date.now() + 15_000;
    while ((await readInfo(host)).defaultCwd !== other && Date.now() < deadline) await new Promise((done) => setTimeout(done, 50));
    settings.stop();
    expect((await readInfo(host)).defaultCwd).toBe(other);
  }, 300_000);

  it("is removed when the Host shuts down, so a client is told nothing runs instead of being sent to a closed port", async () => {
    host = await startRealHost();
    expect(existsSync(connectionFile(host))).toBe(true);
    const hostPid = host.pid;

    await host.terminate();

    expect(isPidAlive(hostPid)).toBe(false);
    expect(existsSync(connectionFile(host))).toBe(false);
    const result = await picky(host, "pickle-list");
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("Picky daemon is not reachable");
  }, 300_000);

  it("is still written by a primary that no Host started, with its own endpoint and no HTTP base of its own", async () => {
    const support = join((await import("node:os")).tmpdir(), `picky-standalone-${process.pid}-${Date.now()}`);
    const port = await freePort();
    const child = spawn("node", ["--import", "tsx", join(packageRoot, "src", "index.ts")], {
      cwd: packageRoot,
      env: { ...process.env, NODE_ENV: "development", PICKY_AGENTD_RUNTIME: "mock", PICKY_AGENTD_MODE: "primary", PICKY_AGENTD_PORT: String(port), PICKY_AGENTD_TOKEN: "standalone-token", PICKY_APP_SUPPORT_DIR: support, PICKY_DEFAULT_CWD: support, PICKY_MAIN_AGENT_CWD: support, PI_CODING_AGENT_DIR: join(support, "pi-agent"), PICKY_AGENTD_PARENT_PID: String(process.pid) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      await new Promise<void>((ready, fail) => {
        child.stdout?.on("data", (chunk: Buffer) => { if (/^picky-agentd listening on 127\.0\.0\.1:\d+$/m.test(chunk.toString())) ready(); });
        child.once("exit", (code) => fail(new Error(`the primary exited (${code}) before it was ready`)));
      });
      const file = join(support, "agentd-connection.json");
      const info = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
      expect(info).toMatchObject({ url: `ws://127.0.0.1:${port}`, token: "standalone-token", port, pid: child.pid });
      expect(info).not.toHaveProperty("primaryHttpUrl");
      expect(info).not.toHaveProperty("hostUrl");
      expect(statSync(file).mode & 0o777).toBe(0o600);

      child.kill("SIGTERM");
      await new Promise<void>((exited) => child.once("exit", () => exited()));
      expect(existsSync(file)).toBe(false);
    } finally {
      child.kill("SIGKILL");
    }
  }, 120_000);
});

describe("what reads the file works through the Host", () => {
  it("runs every `picky` subcommand that needs no desktop, and the ones the app answers", async () => {
    host = await startRealHost();
    const answering = await app(host);
    const real = host;
    const ok = async (...args: string[]): Promise<string> => {
      const result = await picky(real, ...args);
      expect(result, `picky ${args.join(" ")}: ${result.stderr}`).toMatchObject({ code: 0 });
      return result.stdout;
    };

    const created = JSON.parse(await ok("pickle-create", "From the CLI", "--instructions", "say hi", "--no-context", "--cwd", real.supportDir, "--json")) as { sessionId: string };
    const id = created.sessionId;
    expect(await ok("submit", "queue this", "--no-context", "--cwd", real.supportDir)).toContain("Submitted to main session");
    expect(await ok("pickle-list")).toContain(id);
    expect(JSON.parse(await ok("pickle-list", "--json"))).toMatchObject({ total: 1 });
    expect(await ok("pickle-rename", id, "Renamed from the CLI")).toContain("Renamed Pickle");
    expect(await ok("pickle-notify", id, "--main", "on")).toContain("main=on");
    expect(await ok("pickle-steer", id, "steer text")).toContain("Steering sent");
    expect(await ok("pickle-followup", id, "follow-up text")).toContain("follow-up");
    expect(await ok("pickle-abort", id)).toContain("Abort requested");
    const groupLine = (await ok("pickle-group-create", "Research", id)).trim();
    expect(groupLine).toBe("Updated Pickle dock groups (1 groups)");
    const groups = await ok("pickle-group-list");
    expect(groups).toContain("Research\tmembers=1");
    const groupId = groups.split("\t")[0]!;
    expect(await ok("pickle-group-remove-members", groupId, id)).toContain("(1 groups)");
    expect(await ok("pickle-group-add", groupId, id)).toContain("(1 groups)");
    expect(await ok("pickle-group-remove", groupId)).toContain("(0 groups)");
    expect(await ok("pickle-archive", id, "--archive-mode", "stopThenArchive")).toContain("Archived Pickle");
    expect(await ok("pickle-list", "--include-archived")).toContain("archived=true");
    expect(await ok("ptt", "press")).toContain("PTT press sent");
    expect(await ok("ptt", "release")).toContain("PTT release sent");
    expect(await ok("alarm-add", "stretch", "--in", "10m")).toContain("Alarm set for");
    expect(await ok("alarm-list")).toContain("stretch");
    // The inbox is the Host's own: the CLI's commands are answered from picky.db with no daemon involved.
    const added = JSON.parse(await ok("inbox-add", "PR 812 follow-up", "--in", "2h", "--body", "turn off the flag", "--source", "e2e", "--json")) as { item: { id: string } };
    expect(added.item).toMatchObject({ state: "scheduled", source: { kind: "cli", label: "e2e" } });
    expect(await ok("inbox-list", "--scheduled")).toContain("PR 812 follow-up");
    expect(await ok("inbox-reschedule", added.item.id, "--now")).toContain("Inbox item rescheduled");
    expect(await ok("inbox-read", `picky://inbox/${added.item.id}`)).toContain("turn off the flag");
    // Scripts written while the inbox was called reminders (0.20.7, 0.20.8-beta.1) keep working: the old names and links still answer.
    expect(await ok("reminder-read", `picky://reminder/${added.item.id}`)).toContain("turn off the flag");
    const legacy = JSON.parse(await ok("reminder-add", "Weekly report", "--in", "1h", "--key", "weekly", "--source", "e2e", "--json")) as { item: { id: string } };
    expect(legacy.item).toMatchObject({ state: "scheduled", topic: expect.any(String), source: { kind: "cli", label: "e2e" } });
    expect(await ok("inbox-remove", legacy.item.id)).toContain("Inbox item removed");
    expect(await ok("inbox-done", added.item.id)).toContain("Inbox item handled");
    expect(await ok("inbox-remove", added.item.id)).toContain("Inbox item removed");
    expect(await ok("inbox-list")).toContain("(no inbox items)");
    // So are the calendar events kept in Picky, with no Google calendar connected.
    const { event } = JSON.parse(await ok("calendar-add", "Dentist", "--at", "2027-01-05 14:00", "--location", "3F", "--json")) as { event: { id: string } };
    expect(await ok("calendar-edit", event.id, "--at", "2027-01-05 15:00")).toContain("2027-01-05 15:00 - 16:00  Dentist  at 3F");
    expect(await ok("calendar-list", "--from", "2027-01-05", "--to", "2027-01-05")).toContain(event.id);
    expect(await ok("calendar-delete", event.id, "--yes")).toContain("Event deleted");
    expect(await ok("calendar-list", "--from", "2027-01-05")).toContain("No events kept in Picky on these days");
    // The list is the app's keys and the daemon's own, in the order the CLI always printed them.
    expect(await ok("settings-list")).toMatch(/hud\.dockVisible\ttrue[\s\S]*notifications\./);
    expect(await ok("settings-get", "hud.dockVisible")).toContain("hud.dockVisible=true");
    expect(await ok("settings-get", "notifications.newPicklesNotifyMainOnCompletion")).toContain("notifications.newPicklesNotifyMainOnCompletion");
    expect(await ok("mcp-list")).toBeDefined();
    answering.stop();
  }, 600_000);

  it("reads, edits, and deletes a memory with `picky memory-*`, changing the files only with --yes", async () => {
    const memoryFile = (dir: string, topic: string) => join(dir, "pi-agent", "memory", "user", `${topic}.md`);
    host = await startRealHost({
      seed: async (dir) => {
        await mkdir(dirname(memoryFile(dir, "release")), { recursive: true });
        await writeFile(memoryFile(dir, "release"), buildTopicFile("Release", [{ title: "Steps", content: "Tag, then upload", tier: "profile" }, { title: "Owner", content: "Me", tier: "profile" }]));
      },
    });
    const real = host;
    const json = async (code: number, ...args: string[]): Promise<Record<string, unknown>> => {
      const result = await picky(real, ...args, "--json");
      expect(result, `picky ${args.join(" ")}: ${result.stderr}`).toMatchObject({ code });
      return JSON.parse(result.stdout) as Record<string, unknown>;
    };
    const release = () => readFile(memoryFile(real.supportDir, "release"), "utf8");

    const before = await release();
    const found = (await json(0, "memory-search", "upload")).memories as Array<{ memoryId: string; title: string }>;
    expect(found.map((memory) => memory.title)).toEqual(["Steps"]);
    const id = found[0]!.memoryId;
    expect(await json(0, "memory-edit", id, "--content", "Upload, then tag")).toMatchObject({ edited: false, needsConfirmation: true });
    expect(await json(0, "memory-remove", id)).toMatchObject({ removed: false, needsConfirmation: true });
    expect(await release()).toBe(before);
    expect(await json(1, "memory-edit", id, "--title", "Owner", "--yes")).toMatchObject({ edited: false, errorCode: "duplicateTitle" });
    expect(await release()).toBe(before);

    const edited = await json(0, "memory-edit", id, "--content", "Upload, then tag", "--yes");
    expect(edited).toMatchObject({ edited: true, previousMemoryId: id });
    const newId = edited.memoryId as string;
    expect(newId).not.toBe(id);
    expect(await json(0, "memory-show", newId)).toMatchObject({ memory: { title: "Steps", content: "Upload, then tag", tier: "profile", usage: { recallCount: 0 } } });
    expect(await json(1, "memory-remove", id, "--yes")).toMatchObject({ removed: false, errorCode: "notFound" });
    expect(await json(0, "memory-remove", newId, "--yes")).toMatchObject({ removed: true });
    expect(((await json(0, "memory-list")).memories as Array<{ title: string }>).map((memory) => memory.title)).toEqual(["Owner"]);
  }, 600_000);

  it("runs every documented `picky-debug` command, including the one that streams, through the Host", async () => {
    host = await startRealHost();
    const answering = await app(host);
    const real = host;
    const json = async (...args: string[]): Promise<Record<string, unknown>> => {
      const result = await pickyDebug(real, ...args);
      expect(result, `picky-debug ${args.join(" ")}: ${result.stderr}`).toMatchObject({ code: 0 });
      return JSON.parse(result.stdout.trim().split("\n")[0]!) as Record<string, unknown>;
    };

    expect(await json("state")).toMatchObject({ type: "debugAppResult", result: { accepted: true, action: "snapshot" } });
    expect(await json("trace")).toMatchObject({ type: "debugTrace" });
    expect(await json("timeline")).toMatchObject({ type: "debugTrace" });
    // The one that streams: pages of the trace, polled on one connection, until its duration is over.
    const watch = await pickyDebug(real, "watch", "--duration", "2", "--interval", "100");
    expect(watch.code).toBe(0);
    expect(JSON.parse(watch.stdout.trim().split("\n")[0]!)).toMatchObject({ type: "debugTrace" });
    expect(await json("text", "Reply briefly", "--execute")).toMatchObject({ type: "debugAppResult", result: { action: "text" } });
    expect(await json("ptt", "press", "--execute")).toMatchObject({ result: { action: "pttPress" } });
    expect(await json("ptt", "release", "--execute")).toMatchObject({ result: { action: "pttRelease" } });
    answering.stop();
  }, 600_000);

  it("lets the Pi handoff extension pin an idle task, hand off a busy one (stopping its turn first), and report what the Host says", async () => {
    host = await startRealHost();
    const control = await host.open("/host");
    const originalFile = process.env.PICKY_AGENTD_CONNECTION_FILE;
    process.env.PICKY_AGENTD_CONNECTION_FILE = connectionFile(host);
    try {
      const extension = await import(pathToFileURL(join(packageRoot, "..", "pi-extensions", "picky-handoff", "index.ts")).href) as { default(pi: unknown): void };
      let handler: ((args: string, ctx: Record<string, unknown>) => Promise<void>) | undefined;
      extension.default({ getSessionName: () => "Pi Session", registerCommand: (_name: string, options: { handler: typeof handler }) => { handler = options.handler; } });
      const notes: string[] = [];
      const context = (idle: boolean, order: string[]) => ({
        cwd: host!.supportDir,
        ui: { notify: (message: string) => { notes.push(message); } },
        isIdle: () => idle,
        abort: () => { order.push("abort"); },
        waitForIdle: async () => { order.push("waitForIdle"); },
        sessionManager: { getSessionFile: () => undefined, getBranch: () => [] },
      });

      const pinOrder: string[] = [];
      await handler!("Pin the idle task", context(true, pinOrder));
      expect(pinOrder).toEqual([]);
      expect(notes.at(-1)).toContain("Picky Pickle pinned");

      const busyOrder: string[] = [];
      await handler!("", context(false, busyOrder));
      expect(busyOrder).toEqual(["abort", "waitForIdle"]);
      expect(notes.at(-1)).toContain("Picky Pickle started");

      const resumedOrder: string[] = [];
      await handler!("write the report and stop", context(false, resumedOrder));
      expect(notes.at(-1)).toContain("Picky Pickle started");

      // The idle pin starts no process; each busy handoff made its own child, in the Host.
      const children = ((await control.request({ type: "listPickleDaemons" })).children as unknown[]).length;
      expect(children).toBe(2);
    } finally {
      if (originalFile === undefined) delete process.env.PICKY_AGENTD_CONNECTION_FILE;
      else process.env.PICKY_AGENTD_CONNECTION_FILE = originalFile;
    }
  }, 300_000);
});

async function freePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const probe = createServer();
    probe.once("error", rejectPort);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const found = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolvePort(found));
    });
  });
}

