import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { batchCommandLine, execFile, execFileSync, prepareCommand, spawn, windowsSystemProgram } from "./spawn.js";

const processEnv = { SystemRoot: "C:\\Windows", Path: "C:\\nodejs", PATHEXT: ".COM;.EXE;.BAT;.CMD" };
const files = ["C:\\nodejs\\npm.cmd", "C:\\nodejs\\node.exe", "C:\\Program Files\\t\\run.bat"];
const prepare = (command: string, args: string[], options: Parameters<typeof prepareCommand>[2] = {}) =>
  prepareCommand(command, args, options, { platform: "win32", processEnv, isExecutable: (file) => files.includes(file) });

describe("a command on Windows", () => {
  it("starts a program directly, without a console window", () => {
    expect(prepare("node", ["-v"], { windowsHide: false })).toEqual({ command: "C:\\nodejs\\node.exe", args: ["-v"], options: { windowsHide: true } });
  });

  it("starts a .cmd found through PATHEXT with cmd.exe", () => {
    expect(prepare("npm", ["install", "a b"], { cwd: "C:\\work" })).toEqual({
      command: "C:\\Windows\\System32\\cmd.exe",
      args: ["/d", "/e:on", "/v:off", "/s", "/c", '""C:\\nodejs\\npm.cmd" "install" "a b""'],
      options: { cwd: "C:\\work", env: { SystemRoot: "C:\\Windows", PATH: "C:\\nodejs", PATHEXT: ".COM;.EXE;.BAT;.CMD", NoDefaultCurrentDirectoryInExePath: "1" }, windowsHide: true, windowsVerbatimArguments: true },
    });
  });

  it("searches the PATH the child gets, and gives it one PATH", () => {
    expect(prepare("npm", [], { env: { Path: "C:\\nodejs", PATH: "C:\\empty" } })).toEqual({
      command: "C:\\Windows\\program not found\\npm.exe", args: [], options: { env: { PATH: "C:\\empty" }, windowsHide: true },
    });
  });

  it("never takes a program from the child's folder for a bare name", () => {
    const isExecutable = (file: string) => ["C:\\project\\git.exe", "C:\\Git\\cmd\\git.exe", "C:\\project\\evil.exe"].includes(file);
    const commandFor = (command: string, cwd: string | URL = "C:\\project") =>
      prepareCommand(command, [], { cwd }, { platform: "win32", processEnv: { Path: "C:\\Git\\cmd" }, isExecutable }).command;
    expect(commandFor("git")).toBe("C:\\Git\\cmd\\git.exe");
    expect(commandFor("git.exe")).toBe("C:\\Git\\cmd\\git.exe");
    // Not the bare name, which Node would look for in the project.
    expect(commandFor("evil")).toBe("C:\\Windows\\program not found\\evil.exe");
    expect(commandFor("evil.exe")).toBe("C:\\Windows\\program not found\\evil.exe.exe");
    // A path says which file is meant.
    expect(commandFor(".\\git")).toBe("C:\\project\\git.exe");
    expect(commandFor("C:\\gone\\tool.exe")).toBe("C:\\gone\\tool.exe");
  });

  it("uses this process's PATH for a child whose environment has none, as Node does", () => {
    expect(prepare("node", [], { env: { TOKEN: "x" } }).command).toBe("C:\\nodejs\\node.exe");
  });

  it("refuses what cmd.exe would run in another folder or cut off", () => {
    for (const cwd of ["\\\\server\\share\\project", "//server/share/project"]) {
      expect(() => prepare("npm", ["install"], { cwd })).toThrow(/network folder/);
      expect(prepare("node", [], { cwd }).command).toBe("C:\\nodejs\\node.exe");
    }
    expect(() => prepare("npm", ["x".repeat(8_191)])).toThrow(/8191/);
    expect(() => prepare("npm", ["%".repeat(1_100)])).toThrow(/8191/);
    expect(prepare("npm", ["x".repeat(8_000)]).command).toBe("C:\\Windows\\System32\\cmd.exe");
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
      const folder = join(root, "한글 폴더 a & b %PATH%");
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

describe.runIf(process.platform === "win32")("a program in the project's folder", () => {
  it("is not run for its bare name, by Picky or by a batch file Picky runs", () => {
    const root = mkdtempSync(join(tmpdir(), "picky-cwd-"));
    try {
      const [project, tools] = [join(root, "project"), join(root, "tools")];
      for (const folder of [project, tools]) mkdirSync(folder);
      copyFileSync(windowsSystemProgram("hostname.exe"), join(project, "picky-planted.exe"));
      writeFileSync(join(tools, "tool.cmd"), "@picky-planted\r\n");
      const options = { cwd: project, encoding: "utf8", stdio: "pipe", env: { ...process.env, PATH: tools } } as const;
      expect(() => execFileSync("picky-planted", [], options)).toThrow(expect.objectContaining({ code: "ENOENT" }));
      expect(() => execFileSync("tool", [], options)).toThrow(expect.objectContaining({ stdout: "" }));
      // It is a program that runs: by its path, and for its bare name where Windows searches the way it does by default.
      expect(execFileSync(".\\picky-planted.exe", [], options).trim()).not.toBe("");
      expect(execFileSync("picky-planted", [], { ...options, shell: true }).trim()).not.toBe("");
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10 });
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
    const [batchError] = await once(spawn("picky-no-such-program.cmd"), "error") as [NodeJS.ErrnoException];
    expect(batchError.code).toBe("ENOENT");
  });
});
