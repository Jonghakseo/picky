/**
 * The primary tidies the flat copies older primaries left next to a Pickle child's file, with real
 * processes: a Host and its primary (mock runtime) start on a support folder that already holds one
 * such pair, and by the time the primary is listening the pair is one file. A primary that is told its
 * child is alive (the Host's list of live children) leaves that child's session file untouched.
 *
 * Everything is throwaway: free ports, a temporary support directory, `PICKY_AGENTD_PARENT_PID` set to
 * this test process. It never touches the user's Picky (17631, 17640) or its support folder.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PickyAgentSession } from "../protocol.js";
import { SessionStore } from "../session-store.js";
import { registryPath } from "./registry.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const token = randomBytes(24).toString("base64url");
const SESSION_ID = "pickle-earlier-run";

let supportDir: string;
let host: ChildProcess | undefined;

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-consolidation-e2e-"));
});

afterEach(async () => {
  host?.kill("SIGKILL");
  host = undefined;
  for (const pid of registryPids()) killIfDaemon(pid);
  await rm(supportDir, { recursive: true, force: true }).catch(() => {});
});

describe("a primary starting on a support folder with a flat copy beside a child's file", () => {
  it("leaves one file for the session, the newer copy, and keeps the retired flat copy under backups/", async () => {
    const session = (overrides: Partial<PickyAgentSession>): PickyAgentSession => ({
      id: SESSION_ID, title: "Earlier run", status: "completed", cwd: supportDir,
      createdAt: "2026-05-01T00:00:00.000Z", updatedAt: "2026-05-01T00:00:10.000Z",
      logs: [], tools: [], artifacts: [], changedFiles: [],
      activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
      revision: 0, ...overrides,
    });
    // The flat copy is the newer one (a primary ran the Pickle after its child exited), so it must win.
    await new SessionStore(supportDir).save(session({ title: "Flat, newer", updatedAt: "2026-05-02T00:00:00.000Z" }));
    await new SessionStore(supportDir, { scopeSessionId: SESSION_ID }).save(session({ title: "Scoped, older" }));
    const flatText = readFileSync(join(supportDir, "sessions", `${SESSION_ID}.json`), "utf8");

    await startHost();

    expect(readdirSync(join(supportDir, "sessions"))).toEqual([SESSION_ID]);
    expect(JSON.parse(readFileSync(join(supportDir, "sessions", SESSION_ID, `${SESSION_ID}.json`), "utf8")).title).toBe("Flat, newer");
    const [backupFolder] = readdirSync(join(supportDir, "backups"));
    expect(backupFolder).toMatch(/^sessions-pre-2c-\d{4}-\d{2}-\d{2}$/);
    expect(readFileSync(join(supportDir, "backups", backupFolder!, `${SESSION_ID}.json`), "utf8")).toBe(flatText);
    expect(existsSync(join(supportDir, "sessions", "backups"))).toBe(false);
  }, 120_000);

  it("leaves a session alone when the primary is told its child is alive, even though the session looks orphaned", async () => {
    const session: PickyAgentSession = {
      id: "pickle-live-child", title: "Live child", status: "running", cwd: supportDir,
      createdAt: "2026-05-01T00:00:00.000Z", updatedAt: "2026-05-01T00:00:10.000Z",
      logs: ["Picky handoff: work"], tools: [], artifacts: [], changedFiles: [],
      activitySummary: { read: 0, bash: 0, edit: 0, write: 0, thinking: 0, other: 0 },
      revision: 0,
    };
    await new SessionStore(supportDir, { scopeSessionId: session.id }).save(session);
    const file = join(supportDir, "sessions", session.id, `${session.id}.json`);
    const before = readFileSync(file, "utf8");

    // The primary as the Host starts it after a restart that left this child running.
    await startHost(["index.ts"], { PICKY_AGENTD_PORT: "0", PICKY_AGENTD_LIVE_CHILD_SESSION_IDS: JSON.stringify([session.id]) });
    // Past load, and well past the point where an orphaned session would have been committed as blocked.
    await new Promise((done) => setTimeout(done, 500));

    expect(readFileSync(file, "utf8")).toBe(before);
    expect(readdirSync(join(supportDir, "sessions"))).toEqual([session.id]);
  }, 120_000);
});

/** Starts the Host (and through it the primary), or with `entry` the primary daemon directly, and waits for the ready line. */
async function startHost(entry: string[] = ["host", "index.ts"], extraEnv: NodeJS.ProcessEnv = {}): Promise<void> {
  const child = spawn("node", ["--import", "tsx", join(packageRoot, "src", ...entry)], {
    cwd: packageRoot,
    env: {
      // Nothing PICKY_* the caller has set (PICKY_HOST_PORT, PICKY_AGENTD_CONNECTION_FILE, PICKY_GATEWAY_PORT, ...)
      // may reach the Host or its primary: only the values below decide where they listen and write.
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("PICKY_"))),
      NODE_ENV: "development",
      PICKY_AGENTD_RUNTIME: "mock",
      PICKY_AGENTD_PORT: String(await freePort()),
      PICKY_AGENTD_TOKEN: token,
      PICKY_APP_SUPPORT_DIR: supportDir,
      PICKY_DEFAULT_CWD: supportDir,
      PICKY_MAIN_AGENT_CWD: supportDir,
      PI_CODING_AGENT_DIR: join(supportDir, "pi-agent"),
      PICKY_AGENTD_PARENT_PID: String(process.pid),
      PICKY_APP_RUN_ID: "e2e-app-run",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  host = child;
  const lines: string[] = [];
  let buffer = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index !== -1) {
      lines.push(buffer.slice(0, index));
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
    }
  });
  const stderr: string[] = [];
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => stderr.push(chunk));
  const deadline = Date.now() + 100_000;
  while (Date.now() < deadline) {
    if (lines.some((line) => /^picky-agentd listening on 127\.0\.0\.1:\d+$/.test(line))) return;
    if (child.exitCode !== null) throw new Error(`the Host exited (${child.exitCode}) before it was ready\n${stderr.join("")}`);
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error(`the primary did not become ready (saw ${lines.slice(-5).join(" | ")})\n${stderr.join("")}`);
}

function registryPids(): number[] {
  try {
    const parsed = JSON.parse(readFileSync(registryPath(supportDir), "utf8")) as { primary?: { pid: number }; children?: Array<{ pid: number }> };
    return [...(parsed.primary ? [parsed.primary.pid] : []), ...(parsed.children ?? []).map((entry) => entry.pid)];
  } catch {
    return [];
  }
}

/** Only ever kills a process that is still one of this test's daemons, never a pid the OS reused. */
function killIfDaemon(pid: number): void {
  try {
    const command = execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
    if (command.includes(join(packageRoot, "src", "index.ts"))) process.kill(pid, "SIGKILL");
  } catch {
    // ps found nothing: already gone.
  }
}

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
