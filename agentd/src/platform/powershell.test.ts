import { describe, expect, it } from "vitest";
import { windowsPowerShellCommand } from "./powershell.js";

describe("windowsPowerShellCommand", () => {
  it("is Windows' own PowerShell without the user's profile or PowerShell 7's module folders", () => {
    const { command, args, env } = windowsPowerShellCommand("exit 0", { SystemRoot: "D:\\Windows", PSModulePath: "C:\\pwsh7\\Modules", Path: "C:\\tools" });
    expect(command).toBe("D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(args).toEqual(["-NoProfile", "-NonInteractive", "-Command", "exit 0"]);
    expect(env).toEqual({ SystemRoot: "D:\\Windows", PATH: "C:\\tools" });
  });

  it("refuses a script the command line would change", () => {
    expect(() => windowsPowerShellCommand('Write-Output "x"', {})).toThrow(/double quote/);
  });
});
