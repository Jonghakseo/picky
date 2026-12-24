/**
 * The settings service in a real Host (mock runtime, Node only), started the way a client without the Mac app starts it: in a folder of
 * its own, with `PICKY_HOST_APP_SETTINGS=host`.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startRealHost, type RealHost } from "./__tests__/real-host.js";

let host: RealHost | undefined;
afterEach(async () => {
  await host?.stop();
  host = undefined;
});

/** Runs the real `picky` against the Host, which it finds by the connection file. */
async function picky(supportDir: string, ...args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, ["--import", "tsx", path.join(process.cwd(), "src", "cli.ts"), ...args], { env: { ...process.env, PICKY_APP_SUPPORT_DIR: supportDir }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
  child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
  return { code, stdout, stderr };
}

describe("a Host that owns the app settings", () => {
  it("keeps what a window and picky settings change, and serves it again after a restart", async () => {
    host = await startRealHost({ env: { PICKY_HOST_APP_SETTINGS: "host" } });
    const { supportDir } = host;
    const window = await host.open();
    await window.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "appSettings"], profile: "desktop" });
    expect(window.frames.find((frame) => frame.type === "appSettingsSnapshot")).toMatchObject({ file: "fresh", settings: { appearance: "dark" } });

    const from = window.frames.length;
    expect(await picky(supportDir, "settings-set", "appearance", "light")).toMatchObject({ code: 0, stdout: "Updated appearance=light\n" });
    expect(await window.waitFor((frame) => frame.type === "appSettingsSnapshot", from, 10_000)).toMatchObject({ file: "saved", settings: { appearance: "light" } });
    await window.request({ type: "changeAppSettings", changes: [{ path: ["remoteAccess", "keepAwake"], value: true }] });
    expect((await picky(supportDir, "settings-get", "appearance")).stdout).toBe("appearance=light\n");

    // The app's keys from the Host and the core keys from the primary, in one list.
    const listed = (await picky(supportDir, "settings-list")).stdout.split("\n").map((line) => line.split("\t")[0]);
    expect(listed).toEqual(expect.arrayContaining(["appearance", "text.size", "mainAgent.thinkingLevel", "virtualMeeting.model"]));

    // The next Host takes over the folder, and its `stop` removes it.
    await host.terminate();
    host = await startRealHost({ env: { PICKY_HOST_APP_SETTINGS: "host" }, supportDir });
    const again = await host.open();
    await again.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "appSettings"], profile: "desktop" });
    expect(again.frames.find((frame) => frame.type === "appSettingsSnapshot")).toMatchObject({ file: "saved", settings: { appearance: "light", remoteAccess: { keepAwake: true } } });
  }, 300_000);
});
