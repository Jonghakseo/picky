/** The `picky` program itself, through a real Host and its primary, to client-core with a shell: what the Mac app answers, answered here. */
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { startDevHost } from "@src/gateway/dev/host-process";
import { connectInProcess } from "../bridge/in-process";
import { ClientCore } from "../client-core";
import { run, state } from "../testing/core-page";
import { until } from "../testing/fake-host";
import { FakeShell } from "../testing/fake-shell";

const WAIT = 90_000;
const AGENTD = fileURLToPath(new URL("../../../../agentd/", import.meta.url));

// parity: P19-071, P19-072, P19-073, P19-074, P19-075, P19-076, P20-106, P20-215, P21-218, P23-156
it("opens, stops, starts anew, and changes the settings of the running app from a terminal", async () => {
  const supportDir = await mkdtemp(join(tmpdir(), "picky-cli-core-"));
  const host = await startDevHost({ packageRoot: AGENTD, token: randomBytes(24).toString("base64url"), supportDir, hostPort: 0, env: { PICKY_HOST_APP_SETTINGS: "host" } });
  const shell = new FakeShell();
  // On a new installation first-run setup would open the Hub of its own.
  const core = new ClientCore({ supportDir, seedHostStores: true, shell, presenter: { onUnacknowledged: () => {} }, environment: { ...process.env, PICKY_SKIP_ONBOARDING: "1" } });
  const page = connectInProcess(core);
  for (const topic of ["connection", "dock", "ui", "settings", "main"] as const) page.client.subscribe(topic, () => {});
  const picky = async (...args: string[]) => {
    const { PICKY_CLI_CONTEXT: _, ...environment } = process.env;
    try {
      const { stdout } = await promisify(execFile)(process.execPath, ["--import=tsx", join(AGENTD, "src", "cli.ts"), ...args], { cwd: AGENTD, env: { ...environment, PICKY_APP_SUPPORT_DIR: supportDir }, timeout: WAIT });
      return { code: 0, stdout, stderr: "" };
    } catch (error) {
      return error as { code: number; stdout: string; stderr: string };
    }
  };
  const windows = () => shell.calls.filter(([name]) => name === "openWindow").map(([, window]) => window);
  const app = () => state(page, "settings").app!.values as unknown as { appearance: string; fontScales: { app: number }; hudDockVisible: boolean; hudDockVisibilityByDisplayID: Record<string, boolean> };
  try {
    core.start();
    await until("the client is ready", () => page.client.state("connection")?.sessions === "complete" && page.client.state("dock")?.canEdit === true && page.client.state("settings")?.app != null, WAIT);
    const { sessionId } = await run(page, "pickle.create", { cwd: supportDir });
    await until("the Pickle is there", () => state(page, "dock").rows[sessionId] !== undefined, WAIT);

    for (const link of ["picky://hub", "picky://meeting/m1?t=01:05"]) expect(await picky("open", link), link).toMatchObject({ code: 0 });
    expect(windows()).toEqual([{ kind: "hub" }, { kind: "hub", page: "meetings", itemId: "m1", atMs: 65_000 }]);
    expect(await picky("open", `picky://pickle/${sessionId}`)).toMatchObject({ code: 0 });
    // The answer to the terminal and the state of the page go two ways.
    await until("its card opens", () => state(page, "ui").cardRequest?.sessionId === sessionId && state(page, "ui").cardRequest?.action === "open");
    expect((await picky("open", "picky://nowhere")).stderr).toMatch(/Picky cannot open picky:\/\/nowhere\. Use picky:\/\/hub, .* or picky:\/\/pickle\/<session id>/);
    expect((await picky("open", "picky://pickle/none")).stderr).toContain("No Pickle with id none");
    await run(page, "session.archive", { sessionId });
    expect((await picky("open", `picky://pickle/${sessionId}`)).stderr).toContain(`Run picky pickle-unarchive ${sessionId} first`);
    expect(windows()).toHaveLength(2);
    expect(await picky("stop")).toMatchObject({ code: 0 });
    expect(await picky("main-new")).toMatchObject({ code: 0 });

    expect(await picky("settings-set", "appearance", "light")).toMatchObject({ code: 0 });
    expect(await picky("settings-set", "text.size", "120")).toMatchObject({ code: 0 });
    expect(await picky("settings-set", "hud.dockVisible", "false", "--display", "7")).toMatchObject({ code: 0 });
    await until("the windows know", () => app().hudDockVisibilityByDisplayID["7"] === false);
    expect(app()).toMatchObject({ appearance: "light", fontScales: { app: 1.2 }, hudDockVisible: true });
    expect((await picky("settings-set", "text.size", "115")).code).not.toBe(0);
    expect(app().fontScales.app).toBe(1.2);
    expect((await picky("settings-get", "text.size")).stdout).toContain("120");
  } finally {
    await core.stop();
    await host.stop();
    await rm(supportDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}, 300_000);
