import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { batchCommandLine, execFile, execFileSync, prepareCommand, spawn } from "./spawn.js";

const processEnv = { SystemRoot: "C:\\Windows", Path: "C:\\nodejs", PATHEXT: ".COM;.EXE;.BAT;.CMD" };
const files = ["C:\\nodejs\\npm.cmd", "C:\\nodejs\\node.exe", "C:\\Program Files\\t\\run.bat"];
const prepare = (command: string, args: string[], options: Parameters<typeof prepareCommand>[2] = {}) =>
  prepareCommand(command, args, options, { platform: "win32", processEnv, isExecutable: (file) => files.includes(file) });

describe("a command on Windows", () => {
  it("starts a program directly, without a console window", () => {
    expect(prepare("node", ["-v"], { windowsHide: false })).toEqual({ command: "node", args: ["-v"], options: { windowsHide: true } });
  });

  it("starts a .cmd found through PATHEXT with cmd.exe", () => {
    expect(prepare("npm", ["install", "a b"], { cwd: "C:\\work" })).toEqual({
      command: "C:\\Windows\\System32\\cmd.exe",
      args: ["/d", "/e:on", "/v:off", "/s", "/c", '""C:\\nodejs\\npm.cmd" "install" "a b""'],
      options: { cwd: "C:\\work", windowsHide: true, windowsVerbatimArguments: true },
    });
  });

  it("searches the PATH the child gets, and gives it one PATH", () => {
    expect(prepare("npm", [], { env: { Path: "C:\\nodejs", PATH: "C:\\empty" } })).toEqual({
      command: "npm", args: [], options: { env: { PATH: "C:\\empty" }, windowsHide: true },
    });
  });

  it("leaves a call that brings its own shell alone", () => {
    expect(prepare("npm", ["a b"], { shell: true })).toEqual({ command: "npm", args: ["a b"], options: { shell: true, windowsHide: true } });
  });
});

describe("the command line of a batch file", () => {
  it.each([
    ["a b", '"a b"'],
    ["", '""'],
    ['say "hi"', '"say ""hi"""'],
    ["a&calc", '"a&calc"'],
    ["a^b|c>d", '"a^b|c>d"'],
    ['"&calc&"', '"""&calc&"""'],
    ["%PATH%", '"%%cd:~,%PATH%%cd:~,%"'],
    ["C:\\dir\\", '"C:\\dir\\\\"'],
    ['a\\"b', '"a\\\\""b"'],
    ["C:\\a\\b", '"C:\\a\\b"'],
    ["한글", '"한글"'],
  ])("quotes %j", (argument, expected) => {
    expect(batchCommandLine("C:\\x.cmd", [argument])).toBe(`"C:\\x.cmd" ${expected}`);
  });

  it("refuses a line break, which would end the command", () => {
    expect(() => batchCommandLine("C:\\x.cmd", ["a\r\ncalc"])).toThrow(TypeError);
  });
});

describe.runIf(process.platform === "win32")("a real batch file", () => {
  it("hands every argument on unchanged and runs none of them", () => {
    const root = mkdtempSync(join(tmpdir(), "picky-batch-"));
    try {
      const folder = join(root, "a & b %PATH%");
      mkdirSync(folder);
      writeFileSync(join(folder, "print.mjs"), "process.stdout.write(JSON.stringify(process.argv.slice(2)))");
      // The way npm's own shims pass their arguments on.
      writeFileSync(join(folder, "tool.cmd"), `@"${process.execPath}" "%~dp0print.mjs" %*\r\n`);
      const args = ["a b", "", 'say "hi"', "a&echo owned", '"&echo owned&"', "a^b|c>d", "%PATH%", "!x!", "C:\\dir\\", 'a\\"b', "한글"];
      const env = { ...process.env, PATH: folder };
      expect(JSON.parse(execFileSync(join(folder, "tool.cmd"), args, { encoding: "utf8" }))).toEqual(args);
      expect(JSON.parse(execFileSync("tool", args, { encoding: "utf8", env }))).toEqual(args);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the functions themselves", () => {
  const script = "process.stdout.write(process.argv.slice(1).join('|'))";

  it("pass arguments, options, and output through like Node's", async () => {
    expect(execFileSync(process.execPath, ["-e", script, "a b", '"q"'], { encoding: "utf8" })).toBe('a b|"q"');
    expect(await promisify(execFile)(process.execPath, ["-e", script, "x"])).toEqual({ stdout: "x", stderr: "" });
    expect(await new Promise((resolve) => { execFile(process.execPath, ["-e", script, "y"], (_error, stdout) => resolve(stdout)); })).toBe("y");
    const child = spawn(process.execPath, ["-e", "process.exit(3)"], { stdio: "ignore" });
    expect(await once(child, "exit")).toEqual([3, null]);
  });

  it("report a missing program as ENOENT", async () => {
    const [error] = await once(spawn("picky-no-such-program"), "error") as [NodeJS.ErrnoException];
    expect(error.code).toBe("ENOENT");
  });
});
