import { describe, expect, it } from "vitest";
import { cloudflaredCandidatePaths, stopLeftoverCloudflared } from "./cloudflared.js";

describe("cloudflared on Windows", () => {
  it("is looked for where its installer and WinGet put it", () => {
    const env = { programfiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" };
    expect(cloudflaredCandidatePaths("C:\\Users\\me", "win32", env)).toEqual([
      "C:\\Program Files\\cloudflared\\cloudflared.exe",
      "C:\\Program Files (x86)\\cloudflared\\cloudflared.exe",
      "C:\\Users\\me\\AppData\\Local\\Microsoft\\WinGet\\Links\\cloudflared.exe",
      "C:\\Program Files\\WinGet\\Links\\cloudflared.exe",
    ]);
  });

  // parity: P24-055
  it("is ended as a leftover only when the pid still runs it, not a program that merely names it", async () => {
    const killed: number[] = [];
    const stop = (pid: number, commandLine: string | undefined) =>
      stopLeftoverCloudflared(pid, "win32", async () => (commandLine === undefined ? undefined : { commandLine }), async (target) => { killed.push(target); });
    await stop(101, '"C:\\Program Files (x86)\\cloudflared\\cloudflared.exe" tunnel --url http://127.0.0.1:1');
    await stop(102, "C:\\tools\\CLOUDFLARED.EXE tunnel");
    await stop(103, "notepad.exe C:\\logs\\cloudflared.exe");
    await stop(104, undefined);
    expect(killed).toEqual([101, 102]);
  });
});
