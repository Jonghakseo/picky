import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { posixShell } from "../cli/__tests__/posix-shell.js";
import { withPath } from "./env.js";
import { batchScript, launcherImport, msysPath, nodeLauncherCommand, writeWindowsNodeLauncher } from "./node-launcher.js";
import { execFile, windowsSystemProgram } from "./spawn.js";

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "picky-launcher-")); });
afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

/** A program that writes what it was given to `seen.json` and exits with 7. */
async function writeEntry(): Promise<string> {
  const entry = path.join(root, "entry.mjs");
  await writeFile(entry, `
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(path.join(root, "seen.json"))}, JSON.stringify({ args: process.argv.slice(2), entry: process.argv[1], conversion: process.env.MSYS2_ARG_CONV_EXCL ?? null,
  root: process.env.PICKY_MSYS_ROOT, tmp: process.env.PICKY_MSYS_TMP, set: process.env.PICKY_SET }));
process.exit(7);
`);
  return entry;
}
const seen = async () => JSON.parse(await readFile(path.join(root, "seen.json"), "utf8")) as { args: string[]; [key: string]: unknown };

/** Runs a program to its end and resolves to its exit code. */
const run = (command: string, args: string[], options: Parameters<typeof execFile>[2] = {}) => new Promise<{ code: unknown; stderr: string }>((resolve) => {
  execFile(command, args, options, (error, _stdout, stderr) => resolve({ code: error?.code ?? 0, stderr: String(stderr) }));
});

describe("a Node launcher for Windows", () => {
  it("runs the entry as the program itself: its arguments, environment, and exit code", async () => {
    const entry = await writeEntry();
    const launcher = await writeWindowsNodeLauncher({
      binDir: path.join(root, "피클 bin"), name: "tool", execPath: process.execPath,
      body: `process.env.PICKY_SET = "yes";\n${launcherImport(entry, ["--first"])}`,
    });
    expect(path.basename(launcher)).toBe("tool.cmd");
    const [node, ...args] = nodeLauncherCommand(launcher)!;

    expect((await run(node!, [...args, "line one\nline two", 'say "hi"', "R&D 100%", ""])).code).toBe(7);

    expect(await seen()).toMatchObject({ args: ["--first", "line one\nline two", 'say "hi"', "R&D 100%", ""], entry, set: "yes" });
  });

  it("is not taken for a launcher when another program wrote the .cmd", async () => {
    await writeFile(path.join(root, "pi.cmd"), "@echo off\r\n");
    expect(nodeLauncherCommand(path.join(root, "pi.cmd"))).toBeUndefined();
    await writeFile(path.join(root, "pi.mjs"), "console.log(1);\n");
    expect(nodeLauncherCommand(path.join(root, "pi.cmd"))).toBeUndefined();
    expect(nodeLauncherCommand(process.execPath)).toBeUndefined();
  });

  it("keeps text that is not ASCII out of the .cmd, which cmd.exe reads in the console's code page", () => {
    const user = "C:\\Users\\김피클\\AppData\\Local";
    const script = batchScript({ binDir: `${user}\\Picky\\bin`, name: "picky", execPath: `${user}\\Programs\\100%\\node.exe` });
    expect(script).toMatch(/^[\x20-\x7e\r\n]*$/);
    expect(script).toContain('"%~dp0..\\..\\Programs\\100%%\\node.exe" "%~dp0picky.mjs" %* & call exit /b %%errorlevel%%\r\n');
  });

  it("reads a path it cannot write in ASCII as UTF-8, and sets the console's code page back before Node starts", () => {
    const lines = batchScript({ binDir: "C:\\Picky\\bin", name: "picky", execPath: "D:\\프로그램\\node.exe" }).split("\r\n");
    const at = (text: string) => lines.findIndex((line) => line.includes(text));
    expect(at("chcp 65001")).toBeGreaterThan(-1);
    expect(at("D:\\프로그램\\node.exe")).toBeGreaterThan(at("chcp 65001"));
    expect(at("chcp %PICKY_LAUNCHER_CP%")).toBeGreaterThan(at("D:\\프로그램\\node.exe"));
    expect(at("%*")).toBeGreaterThan(at("chcp %PICKY_LAUNCHER_CP%"));
  });
});

describe("a path from Git Bash", () => {
  const env = { PICKY_MSYS_ROOT: "C:/Program Files/Git/", PICKY_MSYS_TMP: "C:/Users/me/AppData/Local/Temp" };
  it.each([
    ["/c/Users/me/a.txt", "C:\\Users\\me\\a.txt"],
    ["/tmp/a b.txt", "C:\\Users\\me\\AppData\\Local\\Temp\\a b.txt"],
    ["/tmpfile", "C:\\Program Files\\Git\\tmpfile"],
    ["/usr/share/x", "C:\\Program Files\\Git\\usr\\share\\x"],
    ["C:\\a", "C:\\a"], ["notes/a.md", "notes/a.md"], ["//server/share", "//server/share"],
  ])("%s", (value, expected) => expect(msysPath(value, env, "win32")).toBe(expected));

  it("is left as it is without Git Bash, and on a Mac", () => {
    expect(msysPath("/tmp/a", {}, "win32")).toBe("/tmp/a");
    expect(msysPath("/c/a", env, "darwin")).toBe("/c/a");
  });
});

// The rules of three shells, which only Windows can check.
describe.runIf(process.platform === "win32")("a launcher started from a Windows shell", () => {
  const TEXTS = ["a b", "R&D | x > y", "100%", "%NOT_SET%", "한글 피클", "caret^ bang!", "trailing\\"];
  /** `node` relative to the launcher's folder decides how the .cmd names it: `tools` in ASCII, `노드` through code page 65001. */
  async function install(nodeFolder: string, name = "tool"): Promise<string> {
    const node = path.join(root, "김 피클", nodeFolder, "node.exe");
    await mkdir(path.dirname(node), { recursive: true });
    await copyFile(process.execPath, node);
    return await writeWindowsNodeLauncher({ binDir: path.join(root, "김 피클", "bin"), name, execPath: node, body: launcherImport(await writeEntry()), keepArguments: true });
  }

  it.each(["tools", "노드"])("cmd.exe, with Node in %s", async (nodeFolder) => {
    const launcher = await install(nodeFolder);
    const line = [launcher, ...TEXTS.slice(0, -1), "say \"\"hi\"\""].map((word) => `"${word}"`).join(" ");
    const result = await run(windowsSystemProgram("cmd.exe"), ["/d", "/s", "/c", `"${line}"`], { windowsVerbatimArguments: true });
    expect(result).toEqual({ code: 7, stderr: "" });
    expect((await seen()).args).toEqual([...TEXTS.slice(0, -1), 'say "hi"']);
  }, 60_000);

  it.each(["tools", "노드"])("Windows PowerShell by name, with Node in %s", async (nodeFolder) => {
    const launcher = await install(nodeFolder);
    // PowerShell quotes an argument with a space itself; one without needs its own quotes when cmd.exe would read a sign in it.
    const words = ["a b", "R&D | x > y", '"R&D"', "100%", "한글 피클"];
    const script = `tool ${words.map((word) => `'${word}'`).join(" ")}; exit $LASTEXITCODE`;
    const result = await run(windowsSystemProgram("WindowsPowerShell\\v1.0\\powershell.exe"), ["-NoProfile", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      { env: withPath(process.env, `${path.dirname(launcher)};${process.env.PATH}`) });
    expect(result.code, result.stderr).toBe(7);
    expect((await seen()).args).toEqual(["a b", "R&D | x > y", "R&D", "100%", "한글 피클"]);
  }, 60_000);

  it("Git Bash by name, with every argument as written", async () => {
    const launcher = await install("tools");
    const args = [...TEXTS, 'say "hi"', "it's", "", "line one\nline two", "/compact", "/tmp/a.txt", "--cwd=/c/work", "$HOME `x`"];
    // In a file, because bash.exe reads quotes on a Windows command line by rules of its own.
    const script = path.join(root, "call.sh");
    await writeFile(script, `tool ${args.map((arg) => `'${arg.replaceAll("'", `'\\''`)}'`).join(" ")}\n`);
    const result = await run(posixShell(), [script], { env: withPath(process.env, `${path.dirname(launcher)};${path.dirname(posixShell())}`) });
    expect(result).toEqual({ code: 7, stderr: "" });
    const got = await seen();
    expect(got.args).toEqual(args);
    // The programs below the launcher keep Git Bash's translation, and the launcher's program can find Git Bash's folders.
    expect(got.conversion).toBeNull();
    const probe = await run(posixShell(), ["-c", 'printf x > /tmp/picky-launcher-probe && rm /tmp/picky-launcher-probe']);
    expect(probe.code).toBe(0);
    expect(path.win32.isAbsolute(msysPath("/tmp/a.txt", { PICKY_MSYS_TMP: String(got.tmp) }))).toBe(true);
    expect(await readFile(path.join(msysPath("/usr", { PICKY_MSYS_ROOT: String(got.root) }), "bin", "sh.exe")).then((file) => file.length)).toBeGreaterThan(0);
  }, 60_000);

  it("Picky itself, without a shell", async () => {
    const launcher = await install("tools");
    const args = [...TEXTS, "line one\nline two", 'say "hi"', "/compact"];
    expect(await run(launcher, args)).toEqual({ code: 7, stderr: "" });
    expect((await seen()).args).toEqual(args);
  }, 60_000);
});
