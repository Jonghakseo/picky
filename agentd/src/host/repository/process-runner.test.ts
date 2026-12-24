import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OS_PID_FUNCTION, writeFakeCommand } from "../__tests__/fake-command.js";
import { copyEnvironment } from "../../platform/env.js";
import { hasSignalableProcessGroups, isPidAlive as isAlive } from "../../platform/process-control.js";
import { ProcessRunner, type ProcessLane, type ProcessRequest } from "./process-runner.js";

/** A timeout that ends a script after it has written its pid file; Git's shell takes over a second to get there on Windows. */
const SCRIPT_STARTED_MS = hasSignalableProcessGroups() ? 300 : 4_000;

/** How long after its timeout a command may take to be gone: a kill runs two programs on Windows. */
const KILL_ALLOWANCE_MS = hasSignalableProcessGroups() ? 3_000 : 20_000;

if (!hasSignalableProcessGroups()) vi.setConfig({ testTimeout: 60_000 });

let dir: string;
let runner: ProcessRunner;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), "picky-process-runner-")));
  runner = new ProcessRunner({ killGraceMs: 150, drainGraceMs: 150 });
});

afterEach(async () => {
  await runner.killAll();
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** A shell script under the temp folder, run through a git alias so the runner starts a real `git`. */
async function script(name: string, body: string): Promise<string> {
  const file = path.join(dir, name);
  await writeFile(file, name.endsWith(".sh") ? OS_PID_FUNCTION + body : body);
  return file;
}

function aliasRequest(scriptFile: string, overrides: Partial<ProcessRequest> = {}): ProcessRequest {
  return {
    lane: "review",
    command: "git",
    cwd: dir,
    args: ["-c", `alias.probe=!sh "${scriptFile}"`, "probe"],
    timeoutMs: 10_000,
    ...overrides,
  };
}

async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs = hasSignalableProcessGroups() ? 5_000 : 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function readPid(file: string): Promise<number> {
  await waitFor(() => existsSync(file));
  await waitFor(async () => (await readFile(file, "utf8")).trim().length > 0);
  return Number((await readFile(file, "utf8")).trim());
}

describe("ProcessRunner", () => {
  it("returns exit code, stdout bytes, and stderr text", async () => {
    const file = await script("ok.sh", `echo out; echo err >&2; exit 3\n`);
    const result = await runner.run(aliasRequest(file));
    expect(result.exitCode).toBe(3);
    expect(Buffer.from(result.stdout).toString()).toBe("out\n");
    expect(result.stderr).toBe("err\n");
    expect([result.timedOut, result.cancelled, result.outputTruncated]).toEqual([false, false, false]);
  });

  it("keeps bytes that are not UTF-8 intact", async () => {
    const file = await script("bytes.sh", `printf '\\377\\376ab\\000c'\n`);
    const result = await runner.run(aliasRequest(file));
    expect([...result.stdout]).toEqual([0xff, 0xfe, 0x61, 0x62, 0x00, 0x63]);
  });

  it("reports a folder that is gone as a git failure, not a spawn failure", async () => {
    const result = await runner.run({ lane: "summary", command: "git", cwd: path.join(dir, "missing"), args: ["status"], timeoutMs: 5_000 });
    expect(result.spawnError).toBeUndefined();
    expect(result.exitCode).toBe(128);
  });

  it("ends a hung command at the timeout and leaves no grandchild behind", async () => {
    const pidFile = path.join(dir, "grandchild.pid");
    const file = await script("hang.sh", `sleep 30 &\nos_pid $! > "${pidFile}"\nwait\n`);
    const started = Date.now();
    const result = await runner.run(aliasRequest(file, { timeoutMs: SCRIPT_STARTED_MS }));
    const grandchild = await readPid(pidFile);
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(SCRIPT_STARTED_MS + KILL_ALLOWANCE_MS);
    await waitFor(() => !isAlive(grandchild));
  }, 60_000);

  it("ends a command that ignores SIGTERM, with SIGKILL where there are signals", async () => {
    const pidFile = path.join(dir, "stubborn.pid");
    const file = await script("stubborn.sh", `trap '' TERM\nsleep 30 &\nos_pid $! > "${pidFile}"\nwait\nsleep 30\n`);
    const result = await runner.run(aliasRequest(file, { timeoutMs: SCRIPT_STARTED_MS }));
    const grandchild = await readPid(pidFile);
    expect(result.timedOut).toBe(true);
    expect(result.signal).toBe(hasSignalableProcessGroups() ? "SIGKILL" : null);
    await waitFor(() => !isAlive(grandchild));
  }, 60_000);

  it("ends a member that ignored SIGTERM even though the leader exited on it", async () => {
    // A stand-in `gh`: the leader dies on SIGTERM, and the member it started ignores SIGTERM. A git alias cannot set this
    // up, because git waits for the alias's shell after passing the signal on.
    const bin = path.join(dir, "bin");
    const pidFile = path.join(dir, "stubborn.pid");
    // The member writes its pid only after it ignores SIGTERM, so the cancel below never lands before the handler.
    const memberSource = `process.on("SIGTERM", () => {}); require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 30000);`;
    writeFakeCommand(bin, "gh", `import { spawn } from "node:child_process";
if (process.argv[2] === "--version") {
  console.log("gh version 2.103.3");
} else {
  spawn(process.execPath, ["-e", ${JSON.stringify(memberSource)}], { stdio: "ignore" });
  setTimeout(() => {}, 30_000);
}
`);
    const controller = new AbortController();
    const pending = runner.run({
      lane: "summary",
      command: "gh",
      cwd: dir,
      args: [],
      timeoutMs: 10_000,
      env: { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` },
      signal: controller.signal,
    });
    const member = await readPid(pidFile);
    try {
      controller.abort();
      const result = await pending;
      expect(result.cancelled).toBe(true);
      expect(result.signal).toBe(hasSignalableProcessGroups() ? "SIGTERM" : null);
      // Well inside the test's own budget, so a member left alive is cleaned up below rather than outliving the run.
      await waitFor(() => !isAlive(member), 2_000);
    } finally {
      if (isAlive(member)) process.kill(member, "SIGKILL");
    }
  }, 60_000);

  it("stops a command once its output holds more records than the record cap", async () => {
    const file = await script("records.sh", `while :; do printf 'a\\0'; done\n`);
    const result = await runner.run(aliasRequest(file, { maxStdoutRecords: { separator: 0, count: 5 } }));
    expect(result.outputTruncated).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(result.stdout.filter((byte) => byte === 0).length).toBeGreaterThan(5);
    // Stopped near the cap, not at the byte cap (64 MiB) much later.
    expect(result.stdout.length).toBeLessThan(1024 * 1024);
  });

  it("stops a command whose output passes the cap and reports it", async () => {
    const file = await script("flood.sh", `yes\n`);
    const result = await runner.run(aliasRequest(file, { maxStdoutBytes: 1_000, timeoutMs: 10_000 }));
    expect(result.outputTruncated).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(result.stdout.length).toBe(1_000);
  });

  it("cancels a running request through its abort signal and ends its processes", async () => {
    const pidFile = path.join(dir, "cancelled.pid");
    const file = await script("cancel.sh", `sleep 30 &\nos_pid $! > "${pidFile}"\nwait\n`);
    const controller = new AbortController();
    const pending = runner.run(aliasRequest(file, { signal: controller.signal }));
    const grandchild = await readPid(pidFile);
    controller.abort();
    const result = await pending;
    expect(result.cancelled).toBe(true);
    expect(result.timedOut).toBe(false);
    await waitFor(() => !isAlive(grandchild));
  }, 60_000);

  it("never starts a queued request that was cancelled, and starts the others in arrival order", async () => {
    const hold = await script("hold.sh", `sleep 30\n`);
    const orderLog = path.join(dir, "order.log");
    const mark = async (name: string) => script(`${name}.sh`, `echo ${name} >> "${orderLog}"\n`);
    const blockers = [new AbortController(), new AbortController()];
    const running = blockers.map((controller) => runner.run(aliasRequest(hold, { signal: controller.signal })));
    const cancelledController = new AbortController();
    const cancelled = runner.run(aliasRequest(await mark("cancelled"), { signal: cancelledController.signal }));
    const first = runner.run(aliasRequest(await mark("first")));
    const second = runner.run(aliasRequest(await mark("second")));

    cancelledController.abort();
    expect(await cancelled).toMatchObject({ cancelled: true, exitCode: null });
    expect(existsSync(orderLog)).toBe(false);

    // One place frees, so the two left run one after the other and their order shows.
    blockers[0].abort();
    await running[0];
    await Promise.all([first, second]);
    expect((await readFile(orderLog, "utf8")).trim().split("\n")).toEqual(["first", "second"]);

    blockers[1].abort();
    await running[1];
  }, 60_000);

  it("starts an already aborted request as cancelled without spawning", async () => {
    const file = await script("never.sh", `echo started > "${path.join(dir, "never.started")}"\n`);
    const controller = new AbortController();
    controller.abort();
    const result = await runner.run(aliasRequest(file, { signal: controller.signal }));
    expect(result.cancelled).toBe(true);
    expect(existsSync(path.join(dir, "never.started"))).toBe(false);
  });

  it("runs at most two processes at once in a lane, without blocking the other lanes", async () => {
    const log = path.join(dir, "concurrency.log");
    const timed = await script("timed.sh", `echo start >> "${log}"\nsleep 0.3\necho end >> "${log}"\n`);
    const results = await Promise.all(Array.from({ length: 5 }, () => runner.run(aliasRequest(timed))));
    expect(results.every((result) => result.exitCode === 0)).toBe(true);
    let running = 0;
    let peak = 0;
    for (const line of (await readFile(log, "utf8")).trim().split("\n")) {
      running += line === "start" ? 1 : -1;
      peak = Math.max(peak, running);
    }
    expect(peak).toBe(2);

    const hold = await script("hold-lane.sh", `sleep 30\n`);
    const controller = new AbortController();
    const lane: ProcessLane = "review";
    const blockers = [0, 1, 2].map(() => runner.run(aliasRequest(hold, { lane, signal: controller.signal })));
    const quick = await script("quick.sh", `echo quick\n`);
    const other = await runner.run(aliasRequest(quick, { lane: "summary" }));
    expect(Buffer.from(other.stdout).toString()).toBe("quick\n");
    controller.abort();
    expect((await Promise.all(blockers)).every((result) => result.cancelled)).toBe(true);
  }, 60_000);

  it("disables optional locks for a read probe and leaves push and pull environments unchanged", async () => {
    const file = await script("locks.sh", `echo "locks=\${GIT_OPTIONAL_LOCKS-unset}"\n`);
    const inherited = new ProcessRunner({ baseEnv: () => ({ PATH: process.env.PATH }) });
    const read = await inherited.run(aliasRequest(file));
    const push = await inherited.run(aliasRequest(file, { lane: "remote", disablesOptionalLocks: false }));
    expect(Buffer.from(read.stdout).toString()).toBe("locks=0\n");
    expect(Buffer.from(push.stdout).toString()).toBe("locks=unset\n");
  });

  it("finds `gh` through the appended directories and reports a missing executable as a spawn failure", async () => {
    const bin = path.join(dir, "bin");
    writeFakeCommand(bin, "gh", 'console.log(["gh", ...process.argv.slice(2)].join(" "));');
    const request: ProcessRequest = { lane: "summary", command: "gh", cwd: dir, args: ["pr", "list"], timeoutMs: 5_000, env: { PATH: "/usr/bin:/bin" } };

    const appended = new ProcessRunner({ extraPathDirectories: [bin] });
    expect(Buffer.from((await appended.run(request)).stdout).toString()).toBe("gh pr list\n");

    const bare = new ProcessRunner({ extraPathDirectories: [] });
    expect(await bare.run(request)).toMatchObject({ exitCode: null, stderr: "", spawnError: expect.stringContaining("ENOENT") });
  });

  it("finds git in a Windows environment copy, where the search path is spelled `Path`", async () => {
    const { PATH, ...rest } = copyEnvironment(process.env);
    // On POSIX `Path` is another variable, so only the real spelling is given there.
    const spelled = new ProcessRunner({ baseEnv: () => ({ ...rest, ...(hasSignalableProcessGroups() ? { PATH } : { Path: PATH }) }), extraPathDirectories: [] });
    const result = await spelled.run({ lane: "summary", command: "git", cwd: dir, args: ["--version"], timeoutMs: 10_000 });
    expect(Buffer.from(result.stdout).toString()).toMatch(/^git version /);
  });

  it("reports the pid of each process it starts, and again when that process has exited", async () => {
    const started: number[] = [];
    const ended: number[] = [];
    const reporting = new ProcessRunner({ onGroupStarted: (pid) => started.push(pid), onGroupEnded: (pid) => ended.push(pid) });
    await reporting.run({ lane: "summary", command: "git", cwd: dir, args: ["--version"], timeoutMs: 10_000 });
    expect(started).toHaveLength(1);
    expect(ended).toEqual(started);
  });

  it("settles when a process outside the group keeps the pipes open", async () => {
    const pidFile = path.join(dir, "outside.pid");
    const spawner = await script(
      "outside.mjs",
      `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30_000)"], { detached: true, stdio: ["ignore", "inherit", "inherit"] });
writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
child.unref();
`,
    );
    const request: ProcessRequest = {
      lane: "review",
      command: "git",
      cwd: dir,
      args: ["-c", `alias.probe=!${JSON.stringify(process.execPath)} "${spawner}"`, "probe"],
      timeoutMs: 10_000,
    };
    const started = Date.now();
    const result = await runner.run(request);
    const outsider = await readPid(pidFile);
    try {
      expect(result.exitCode).toBe(0);
      expect(result.timedOut).toBe(false);
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally {
      process.kill(outsider, "SIGKILL");
    }
  });

  it("killAll ends live processes, drops queued ones, and leaves nothing running", async () => {
    const pidFiles = [0, 1].map((index) => path.join(dir, `all-${index}.pid`));
    const live = await Promise.all(
      pidFiles.map(async (pidFile, index) => aliasRequest(await script(`all-${index}.sh`, `sleep 30 &\nos_pid $! > "${pidFile}"\nwait\n`))),
    );
    const queuedMarker = path.join(dir, "queued.started");
    const queued = aliasRequest(await script("queued.sh", `echo started > "${queuedMarker}"\n`));
    const results = [...live, queued].map((request) => runner.run(request));
    const grandchildren = await Promise.all(pidFiles.map(readPid));

    await runner.killAll();

    expect((await Promise.all(results)).every((result) => result.cancelled)).toBe(true);
    expect(existsSync(queuedMarker)).toBe(false);
    await waitFor(() => grandchildren.every((pid) => !isAlive(pid)));
  }, 60_000);
});
