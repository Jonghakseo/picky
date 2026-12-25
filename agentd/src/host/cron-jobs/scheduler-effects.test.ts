import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CronDeliveryDeferredError } from "../../features/cron-jobs/cron-scheduler.js";
import type { CronJob } from "../../features/cron-jobs/cron-store.js";
import { isPidAlive } from "../../platform/process-control.js";
import { DaemonNotStartedError } from "../session-commands.js";
import { PiSessionOwners } from "./pi-session-owners.js";
import { hostCronEffects } from "./scheduler-effects.js";

let root: string;
let sent: { to: string; body: Record<string, unknown> }[];
let refuse: Error | undefined;
let mainBusy: boolean;
let sessionFile: string;
const signal = new AbortController().signal;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-cron-effects-"));
  [sent, refuse, mainBusy, sessionFile] = [[], undefined, false, path.join(root, "2026-09-01T00-00-00-000Z_pi-1.jsonl")];
  await writeFile(sessionFile, `${JSON.stringify({ type: "session", id: "pi-1" })}\n`);
});
afterEach(async () => { await rm(root, { recursive: true, force: true, maxRetries: 5 }); });

function effects() {
  const send = async (to: string, body: Record<string, unknown>): Promise<void> => {
    if (refuse) throw refuse;
    sent.push({ to, body });
  };
  return hostCronEffects({
    appSupportDir: root, agentDir: root, cronDir: path.join(root, "cron"), env: process.env, owners: new PiSessionOwners(root),
    sendToPickle: send, sendToPrimary: (body) => send("primary", body), isMainBusy: async () => mainBusy,
  });
}
const job = (fields: Partial<CronJob> = {}): CronJob => ({ id: "a", name: "a", enabled: true, kind: "cron", promptFile: "x", scope: "session", sessionId: "pi-1", sessionFile, ...fields });
async function pickle(fields: object = {}): Promise<void> {
  await mkdir(path.join(root, "sessions", "session-1"), { recursive: true });
  await writeFile(path.join(root, "sessions", "session-1", "session-1.json"), JSON.stringify({ id: "session-1", piSessionFilePath: sessionFile, ...fields }));
}

describe("delivering a session's job", () => {
  it("sends a follow-up to the Pickle that keeps the session, as the system's and not as the user's reply", async () => {
    await pickle();
    expect(await effects().deliver(job(), "Look again", signal)).toBe("queued");
    expect(sent).toMatchObject([{ to: "session-1", body: { type: "followUp", sessionId: "session-1", text: "Look again", context: { source: "system" } } }]);
  });

  it("leaves the job due when the Pickle's daemon did not start, and fails it when the daemon refused", async () => {
    await pickle();
    refuse = new DaemonNotStartedError();
    await expect(effects().deliver(job(), "x", signal)).rejects.toThrow(CronDeliveryDeferredError);
    refuse = new Error("refused");
    await expect(effects().deliver(job(), "x", signal)).rejects.not.toThrow(CronDeliveryDeferredError);
  });

  it("goes to the main conversation only between its turns", async () => {
    await writeFile(path.join(root, "picky.json"), JSON.stringify({ sessionFilePath: sessionFile }));
    mainBusy = true;
    await expect(effects().deliver(job(), "x", signal)).rejects.toThrow(CronDeliveryDeferredError);
    mainBusy = false;
    expect(await effects().deliver(job(), "Look", signal)).toBe("queued");
    expect(sent).toMatchObject([{ to: "primary", body: { type: "routeTask", context: { source: "system", transcript: "Look", screenshots: [] } } }]);
  });

  it.each([["gone", { sessionFile: "/nowhere/x_pi-1.jsonl" }, "ENOENT"], ["another session's", { sessionId: "pi-2" }, "does not belong"], ["not named", { sessionFile: undefined }, "missing persisted session"]])("refuses a session file that is %s", async (_name, fields, problem) => {
    await expect(effects().deliver(job(fields as Partial<CronJob>), "x", signal)).rejects.toThrow(problem);
  });
});

// The launcher is a `.cmd` on Windows and a script elsewhere; the Host starts whichever `launcherPath` names.
describe.runIf(process.platform === "win32")("on Windows", () => {
  const launcher = async (script: string): Promise<void> => {
    await mkdir(path.join(root, "bin"), { recursive: true });
    await writeFile(path.join(root, "bin", "picky-pi.cmd"), `@echo off\r\n${script}\r\n`);
    await chmod(path.join(root, "bin", "picky-pi.cmd"), 0o755);
  };
  const guard = (command: string, timeoutMs = 30_000) => effects().runGuard({ command, cwd: root, timeoutMs, signal });

  it("continues a session nobody has open with Picky's Pi", async () => {
    await pickle({ archived: true });
    await launcher("exit /b 0");
    expect(await effects().deliver(job({ cwd: root }), "x", signal)).toBe("settled");
    await launcher("echo broken 1>&2\r\nexit /b 3");
    await expect(effects().deliver(job({ cwd: root }), "x", signal)).rejects.toThrow(/exit code 3.*broken/s);
  });

  it("runs a guard in Git Bash with the tools of Git for Windows", async () => {
    expect(await guard("printf 'a b\\n한글' | grep 한")).toMatchObject({ exit: 0, stdout: "한글\n" });
    expect(await guard("exit 1")).toMatchObject({ exit: 1 });
  });

  it("reports a guard whose tool is not there", async () => {
    expect(await guard("no-such-tool --x")).toMatchObject({ exit: 127, error: expect.stringMatching(/code 127: .*no-such-tool/s) });
  });

  it("ends a guard that takes too long, with what it started", async () => {
    // `bash -c '...; true'` is a shell of its own, whose program Windows does not see as the guard's.
    const pidFile = path.join(root, "pid").replaceAll("\\", "/");
    const node = process.execPath.replaceAll("\\", "/");
    const program = `require("fs").writeFileSync("${pidFile}", String(process.pid)); setInterval(() => {}, 1000)`;
    expect(await guard(`bash -c '"${node}" -e "${program.replaceAll('"', '\\"')}"; true'`, 10_000)).toMatchObject({ exit: "timeout" });
    const pid = Number(await readFile(pidFile, "utf8"));
    await expect.poll(() => isPidAlive(pid), { timeout: 10_000 }).toBe(false);
  }, 40_000);

  it("lets one Host schedule a folder", async () => {
    const release = await effects().claimFolder();
    expect(await effects().claimFolder()).toBeUndefined();
    release!();
  });
});
