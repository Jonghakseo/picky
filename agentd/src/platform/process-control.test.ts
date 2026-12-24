import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { controlPipePath, forceKill, identifyProcess, isHostProcess, requestTermination, TERMINATED_BEFORE_HANDLER_EXIT_CODE, type ProcessControlSeams } from "./process-control.js";

/** The Windows endpoint in a real second process. A Unix socket stands in for the named pipe, except on Windows itself. */
describe("the Windows control endpoint", () => {
  const TOKEN = "shared-daemon-token";
  let dir: string;
  let seams: ProcessControlSeams;
  const children: ChildProcess[] = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "picky-ctl-"));
    seams = { platform: "win32", timeoutMs: 2_000, ...(process.platform === "win32" ? {} : { pipePath: (role, pid) => join(dir, `${role}-${pid}`) }) };
  });
  afterEach(() => {
    for (const child of children.splice(0)) child.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });

  /** `body` runs after the endpoint opened, with `control` (the module) and `seams` in scope. */
  async function start(role: "host" | "daemon", body: string): Promise<{ pid: number; entry: string; lines: () => string[]; exited: Promise<number | null> }> {
    const entry = join(dir, "entry.mjs");
    writeFileSync(entry, `import { join } from "node:path";
const control = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, "process-control.ts")).href)});
const seams = { platform: "win32", ...(process.platform === "win32" ? {} : { pipePath: (role, pid) => join(${JSON.stringify(dir)}, role + "-" + pid) }) };
control.openProcessControl({ role: ${JSON.stringify(role)}, token: () => ${JSON.stringify(TOKEN)}, details: () => ({ mode: "child", sessionId: "s1", supportDir: "/support", buildId: "b1" }) }, seams);
setInterval(() => {}, 1_000);
${body}
console.log("up");
`);
    const child = spawn(process.execPath, [entry], { stdio: ["ignore", "pipe", "inherit"] });
    children.push(child);
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    const exited = new Promise<number | null>((done) => child.once("exit", (code) => done(code)));
    await expect.poll(() => output, { timeout: 10_000 }).toContain("up");
    return { pid: child.pid as number, entry, lines: () => output.trim().split("\n"), exited };
  }

  it("says who runs behind the pid, without the token", async () => {
    const child = await start("daemon", "");
    const identity = await identifyProcess("daemon", child.pid, seams);
    expect(identity).toMatchObject({ role: "daemon", pid: child.pid, entryPath: child.entry, execPath: process.execPath, mode: "child", sessionId: "s1", supportDir: "/support", buildId: "b1" });
    expect(JSON.stringify(identity)).not.toContain(TOKEN);
    expect(await isHostProcess(child.pid, seams)).toBe(false);
  });

  it("refuses to terminate for a wrong token, and runs the handler once for the right one", async () => {
    const child = await start("host", `control.installTerminationHandler(() => { console.log("handler"); setTimeout(() => process.exit(0), 300); }, seams);`);
    expect(await requestTermination({ role: "host", pid: child.pid, token: "wrong" }, seams)).toBe("refused");
    expect(await isHostProcess(child.pid, seams)).toBe(true);
    expect(child.lines()).toEqual(["up"]);

    expect(await requestTermination({ role: "host", pid: child.pid, token: TOKEN }, seams)).toBe("delivered");
    expect(await requestTermination({ role: "host", pid: child.pid, token: TOKEN }, seams)).toBe("delivered");
    expect(await child.exited).toBe(0);
    expect(child.lines()).toEqual(["up", "handler"]);
  });

  it("ends a process that has no handler yet, as SIGTERM's default action does", async () => {
    const child = await start("daemon", "");
    expect(await requestTermination({ role: "daemon", pid: child.pid, token: TOKEN }, seams)).toBe("delivered");
    expect(await child.exited).toBe(TERMINATED_BEFORE_HANDLER_EXIT_CODE);
  });

  it("reports a dead process at once, not after the answer timeout", async () => {
    const child = await start("host", "");
    forceKill(child.pid);
    await child.exited;
    const startedAt = Date.now();
    expect(await identifyProcess("host", child.pid, seams)).toBe("no-endpoint");
    expect(await requestTermination({ role: "host", pid: child.pid, token: TOKEN }, seams)).toBe("no-endpoint");
    expect(await isHostProcess(child.pid, seams)).toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("takes a Host that is too busy to answer for a Host, but does not vouch for who it is", async () => {
    const child = await start("host", `setTimeout(() => { for (const end = Date.now() + 5_000; Date.now() < end;); }, 50);`);
    await new Promise((done) => setTimeout(done, 300));
    const impatient = { ...seams, timeoutMs: 200 };
    expect(await identifyProcess("host", child.pid, impatient)).toBe("unanswered");
    expect(await isHostProcess(child.pid, impatient)).toBe(true);
  });

  it("is named by role and pid", () => {
    expect(controlPipePath("daemon", 42)).toBe("\\\\.\\pipe\\picky-agentd-daemon-42");
  });
});
