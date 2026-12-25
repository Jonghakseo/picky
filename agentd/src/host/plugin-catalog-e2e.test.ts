/** The plugin catalog in a real Host: the wiring in `main.ts`, the bundled files of this repository, and the primary's core settings. */
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startRealHost, type RealHost } from "./__tests__/real-host.js";
import type { PluginStates } from "./plugin-catalog-protocol.js";

let host: RealHost | undefined;
let agentDir: string | undefined;
afterEach(async () => {
  await host?.stop();
  if (agentDir) await rm(agentDir, { recursive: true, force: true, maxRetries: 5 });
});

describe("a Host without the Mac app", () => {
  // parity: P19-180, P19-185
  it("puts the subagent skills in place by itself and installs a bundled skill for a page", async () => {
    agentDir = await mkdtemp(path.join(tmpdir(), "picky-plugin-agent-"));
    host = await startRealHost({ env: { PICKY_HOST_APP_SETTINGS: "host", PI_CODING_AGENT_DIR: agentDir } });
    const page = await host.open();
    await page.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "pluginCatalog"], profile: "desktop" });
    // Changes run one at a time, so this answer comes after the ones made at the start.
    const installed = await page.request({ type: "installBundledPlugin", name: "picky-cli" });
    expect(installed).toMatchObject({ type: "pluginCatalogResult", result: { kind: "bundled", bundled: { name: "picky-cli", state: "installed" } } });
    expect(await readFile(path.join(agentDir, "skills", "picky-cli", "SKILL.md"), "utf8")).toContain("name: picky-cli");
    for (const name of ["self-healing", "stress-interview", "dynamic-workflow"]) expect((await stat(path.join(agentDir, "skills", name, "SKILL.md"))).isFile()).toBe(true);
    // Nothing else of the catalog is there: only the user asks for it.
    expect((await readdir(path.join(agentDir, "skills"))).filter((name) => !name.startsWith(".")).sort()).toEqual(["dynamic-workflow", "picky-cli", "self-healing", "stress-interview"]);
    expect(await readdir(path.join(agentDir, "extensions")).catch(() => [])).toEqual([]);
    const { result } = (await page.request({ type: "readPluginStates", language: "en" })) as unknown as { result: { states: PluginStates } };
    const states = new Map(result.states.plugins.map((state) => [state.id, state]));
    expect(states.get("picky-cli")).toMatchObject({ isInstalled: true, canRemove: true });
    expect(states.get("picky-auto-delivery")).toMatchObject({ isInstalled: false, canInstall: true });
  }, 120_000);
});
