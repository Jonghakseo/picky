import { describe, expect, it } from "vitest";
import { locateTailscale, tailscaleAppCommand, tailscaleDownloadUrl, tailscaleEnvironment } from "./tailscale.js";
import { readClipboardText, telegramAppInstalled } from "./telegram-app.js";

const only = (...files: string[]) => (file: string): boolean => files.includes(file);
const windows = { Path: "C:\\Windows;D:\\tools", PATHEXT: ".COM;.EXE", ProgramFiles: "C:\\Program Files", ProgramW6432: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)" };

describe("where Tailscale is", () => {
  it("is found on Windows by PATH first, then in the installer's folder", () => {
    const installed = "C:\\Program Files\\Tailscale\\tailscale.exe";
    expect(locateTailscale({ platform: "win32", env: windows, isExecutable: only(installed) })).toBe(installed);
    expect(locateTailscale({ platform: "win32", env: windows, isExecutable: only(installed, "D:\\tools\\tailscale.exe") })?.toLowerCase()).toBe("d:\\tools\\tailscale.exe");
    expect(locateTailscale({ platform: "win32", env: windows, isExecutable: only() })).toBeUndefined();
    expect(locateTailscale({ platform: "win32", env: {}, isExecutable: () => true })).toBeUndefined();
  });

  it("is found on macOS inside its app before any other command line", () => {
    const app = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
    expect(locateTailscale({ platform: "darwin", env: {}, home: "/Users/x", isExecutable: only("/opt/homebrew/bin/tailscale", app) })).toBe(app);
    expect(locateTailscale({ platform: "darwin", env: {}, home: "/Users/x", isExecutable: only("/opt/homebrew/bin/tailscale") })).toBe("/opt/homebrew/bin/tailscale");
  });

  it("has an app to open only where one is installed", () => {
    const app = "C:\\Program Files\\Tailscale\\tailscale-ipn.exe";
    expect(tailscaleAppCommand({ platform: "win32", env: windows, isExecutable: only(app) })).toEqual({ command: app, args: [] });
    expect(tailscaleAppCommand({ platform: "win32", env: windows, isExecutable: only("C:\\Program Files\\Tailscale\\tailscale.exe") })).toBeUndefined();
    expect(tailscaleAppCommand({ platform: "darwin", env: {}, home: "/Users/x", isExecutable: only("/Users/x/Applications/Tailscale.app/Contents/MacOS/Tailscale") })).toEqual({ command: "/usr/bin/open", args: ["/Users/x/Applications/Tailscale.app"] });
    expect(tailscaleAppCommand({ platform: "darwin", env: {}, home: "/Users/x", isExecutable: only("/opt/homebrew/bin/tailscale") })).toBeUndefined();
  });

  it("is downloaded from the system's own page", () => {
    expect([tailscaleDownloadUrl("win32"), tailscaleDownloadUrl("darwin")]).toEqual(["https://tailscale.com/download/windows", "https://tailscale.com/download/mac"]);
  });
});

it("gives Tailscale the Host's environment without any of Picky's own values", () => {
  expect(tailscaleEnvironment({ PATH: "/bin", HOME: "/Users/x", PICKY_AGENTD_TOKEN: "secret", PICKY_GATEWAY_HUB_TOKEN: "secret" }, "darwin")).toEqual({ PATH: "/bin", HOME: "/Users/x", TAILSCALE_BE_CLI: "1" });
  expect(tailscaleEnvironment({ Path: "C:\\", picky_agentd_token: "secret" }, "win32")).toEqual({ PATH: "C:\\", TAILSCALE_BE_CLI: "1" });
});

describe("the user's session", () => {
  it("gives the clipboard as text, and nothing when it cannot", async () => {
    const commands: string[] = [];
    const run = async (command: string): Promise<string> => { commands.push(command); return "\uFEFFtext\r\n"; };
    expect(await readClipboardText("darwin", run)).toBe("text\r\n");
    expect(await readClipboardText("win32", run)).toBe("text\r\n");
    expect(commands[0]).toBe("/usr/bin/pbpaste");
    expect(commands[1]).toMatch(/\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
    expect(await readClipboardText("linux", run)).toBeUndefined();
    expect(await readClipboardText("win32", () => Promise.reject(new Error("no")))).toBeUndefined();
  });

  it("asks Windows whether an app opens tg://, and says no elsewhere", async () => {
    const asked: string[][] = [];
    expect(await telegramAppInstalled("win32", async (_command, args) => { asked.push(args); return ""; })).toBe(true);
    expect(asked).toEqual([["query", "HKCR\\tg", "/v", "URL Protocol"]]);
    expect(await telegramAppInstalled("win32", () => Promise.reject(new Error("not found")))).toBe(false);
    expect(await telegramAppInstalled("darwin", async () => "")).toBe(false);
  });
});
