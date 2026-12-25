/**
 * The command a `vault_run_command` call runs (docs/vault-implementation.md 14), with a real shell: the token reaches the command
 * through the named variable, and nothing the command prints brings it back.
 */
import { isPidAlive } from "../platform/process-control.js";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { toForwardSlashes } from "../platform/paths.js";
import { clampVaultCommandTimeout, runVaultCommand, VAULT_COMMAND_MAX_OUTPUT_CHARS } from "./vault-command-runner.js";

const TOKEN = "tok_live_9f8e7d6c5b4a";
const cwd = realpathSync.native(mkdtempSync(path.join(tmpdir(), "picky-vault-command-")));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));
const run = (command: string, extra: { timeoutSeconds?: number; signal?: AbortSignal } = {}) => runVaultCommand({ command, cwd, env: { name: "PICKY_TEST_KEY", value: TOKEN }, ...extra });

describe("runVaultCommand", () => {
  it("runs the command in the given folder with the token in the named variable", async () => {
    // Git Bash prints its own spelling of a folder; `-W` asks for Windows'.
    const result = await run(`${process.platform === "win32" ? "pwd -W" : "pwd"}; test "$PICKY_TEST_KEY" = "tok_live_9f8e7d6c5b4a" && echo has-token; echo to-stderr >&2; exit 3`);
    expect(result.exitCode).toBe(3);
    expect(result.output).toContain(toForwardSlashes(cwd));
    expect(result.output).toContain("has-token");
    expect(result.output).toContain("to-stderr");
    expect(result.stopped).toBeUndefined();
  });

  it("takes the token out of what the command prints: as it is, in the environment listing, and encoded", async () => {
    const result = await run('echo "key=$PICKY_TEST_KEY"; env | grep PICKY_TEST_KEY; printf %s "$PICKY_TEST_KEY" | base64; printf %s "$PICKY_TEST_KEY" | xxd -p');
    expect(result.exitCode).toBe(0);
    expect(result.output).not.toContain(TOKEN);
    expect(result.output).not.toContain(Buffer.from(TOKEN).toString("base64"));
    expect(result.output).not.toContain(Buffer.from(TOKEN).toString("hex"));
    expect(result.output).toContain("key=[redacted]");
  });

  it("does not leave the variable in this process", async () => {
    await run("true");
    expect(process.env.PICKY_TEST_KEY).toBeUndefined();
  });

  it("returns the end of a long output and says the start was dropped", async () => {
    const result = await run(`head -c ${VAULT_COMMAND_MAX_OUTPUT_CHARS + 5000} /dev/zero | tr '\\0' a; echo; echo the-end`);
    expect(result.truncated).toBe(true);
    expect(result.output.length).toBeLessThanOrEqual(VAULT_COMMAND_MAX_OUTPUT_CHARS);
    expect(result.output.trimEnd().endsWith("the-end")).toBe(true);
  });

  it("stops a command at its time limit, and what it started with it", async () => {
    const started = Date.now();
    const result = await run("echo before; sleep 30 & wait", { timeoutSeconds: 1 });
    expect(result.stopped).toBe("timeout");
    expect(result.output).toContain("before");
    expect(Date.now() - started).toBeLessThan(6_000);
  });

  it("ends a program that the command started in a shell of its own", async () => {
    const node = process.execPath.replaceAll("\\", "/");
    // Windows needs a moment for two shells and Node before the limit.
    const result = await run(`bash -c '"${node}" -e "console.log(\\"pid=\\" + process.pid + \\";\\"); setInterval(() => {}, 1000)"; true'`, { timeoutSeconds: process.platform === "win32" ? 10 : 2 });
    expect(result.stopped).toBe("timeout");
    const pid = Number(/pid=(\d+);/.exec(result.output)?.[1]);
    await expect.poll(() => isPidAlive(pid), { timeout: 10_000 }).toBe(false);
  }, 40_000);

  it("does not wait for a process that left the command's tree and still holds the output", async () => {
    // Its parent ends first, so on Windows no tree reaches it; on POSIX it stays in the group.
    const started = Date.now();
    const result = await run("(sleep 20 &) ; echo before; sleep 20", { timeoutSeconds: 1 });
    expect(result.stopped).toBe("timeout");
    expect(result.output).toContain("before");
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 30_000);

  it("stops when the turn is stopped, and does not start at all when it already was", async () => {
    const controller = new AbortController();
    const running = run("sleep 30", { signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    expect((await running).stopped).toBe("aborted");

    const already = new AbortController();
    already.abort();
    expect(await run("echo should-not-run", { signal: already.signal })).toEqual({ exitCode: null, output: "", truncated: false, stopped: "aborted" });
  });

  it("says the command could not be started without repeating the command or the token", async () => {
    const failure = await runVaultCommand({ command: `echo ${TOKEN}`, cwd: path.join(cwd, "missing"), env: { name: "PICKY_TEST_KEY", value: TOKEN } }).catch((error: Error) => error.message);
    expect(failure).toMatch(/could not be started/);
    expect(failure).not.toContain(TOKEN);
  });

  it("keeps the time limit between one second and ten minutes", () => {
    expect([undefined, 0, 30.4, 10_000, Number.NaN].map(clampVaultCommandTimeout)).toEqual([120, 1, 30, 600, 120]);
  });
});
