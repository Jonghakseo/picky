import { execFileSync } from "node:child_process";
import { getShellConfig } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { findGitBash, gitBashInvocation } from "./git-bash.js";

const env = { ProgramFiles: "C:\\Program Files", Path: "C:\\Windows\\System32;D:\\tools\\Git\\cmd;D:\\msys\\bin", PATHEXT: ".EXE" };
const having = (...files: string[]) => (file: string) => files.some((known) => known.toLowerCase() === file.toLowerCase());

describe("findGitBash", () => {
  it("takes the user's shell, then Git's usual folder, then the Git on PATH, then another bash that is not WSL's", () => {
    const usual = "C:\\Program Files\\Git\\bin\\bash.exe";
    const all = having("E:\\bash.exe", usual, "C:\\Windows\\System32\\bash.exe", "D:\\tools\\Git\\cmd\\git.exe", "D:\\tools\\Git\\bin\\bash.exe", "D:\\msys\\bin\\bash.exe");
    const gitShellPath = () => "D:/tools/Git/usr/bin/sh.exe\n";
    expect(findGitBash("E:\\bash.exe", { env, exists: all, gitShellPath })).toBe("E:\\bash.exe");
    expect(findGitBash(undefined, { env, exists: all, gitShellPath })).toBe(usual);
    const elsewhere = having("C:\\Windows\\System32\\bash.exe", "D:\\tools\\Git\\cmd\\git.exe", "D:\\tools\\Git\\bin\\bash.exe", "D:\\msys\\bin\\bash.exe");
    expect(findGitBash(undefined, { env, exists: elsewhere, gitShellPath })).toBe("D:\\tools\\Git\\bin\\bash.exe");
    expect(findGitBash(undefined, { env, exists: having("C:\\Windows\\System32\\bash.exe", "D:\\msys\\bin\\bash.exe") })).toBe("D:\\msys\\bin\\bash.exe");
    expect(findGitBash(undefined, { env, exists: having("C:\\Windows\\System32\\bash.exe") })).toBeUndefined();
  });

  it("finds nothing for a shell the user named that is not there, as the agent's own shell tool does", () => {
    expect(findGitBash("E:\\gone.exe", { env, exists: having("C:\\Program Files\\Git\\bin\\bash.exe") })).toBeUndefined();
  });
});

describe.runIf(process.platform === "win32")("Git Bash on this Windows", () => {
  it("is the bash the Pi SDK gives the agent, and runs a long command with quotes and Korean text", () => {
    const bash = findGitBash(undefined);
    expect(bash?.toLowerCase()).toBe(getShellConfig().shell.toLowerCase());
    const text = "가나다 'x' \"y\" ".repeat(1_500);
    const { command, args, env: childEnv } = gitBashInvocation(bash!, `printf %s '${text.replaceAll("'", `'\\''`)}'; test -z "$PI_BASH_COMMAND" && printf :clean`, process.env);
    expect(execFileSync(command, args, { env: childEnv, encoding: "utf8", maxBuffer: 1 << 24 })).toBe(`${text}:clean`);
  });
});
