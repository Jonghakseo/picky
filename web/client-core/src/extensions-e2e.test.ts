/**
 * Plugins, integrations, memory, and remote access on the real Host in mock runtime, with a temporary support folder and Pi folder: what
 * the Host and its primary daemon really answer, and that a change of theirs reaches a page by itself.
 */
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { freePort, startDevHost, type DevHost } from "@src/gateway/dev/host-process";
import { connectInProcess, type InProcessPage } from "./bridge/in-process";
import { ClientCore } from "./client-core";
import { run } from "./testing/core-page";
import { until } from "./testing/fake-host";
import { FakeShell } from "./testing/fake-shell";

const WAIT = 60_000;
let supportDir: string;
let agentDir: string;
let host: DevHost;
let core: ClientCore;
let page: InProcessPage;

beforeAll(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-extensions-e2e-"));
  agentDir = join(supportDir, "pi-agent");
  await mkdir(agentDir, { recursive: true });
  host = await startDevHost({
    packageRoot: fileURLToPath(new URL("../../../agentd/", import.meta.url)),
    token: randomBytes(24).toString("base64url"),
    supportDir,
    hostPort: 0,
    env: { PICKY_HOST_APP_SETTINGS: "host", PI_CODING_AGENT_DIR: agentDir },
  });
  core = new ClientCore({ supportDir, seedHostStores: true, shell: new FakeShell(), presenter: { onUnacknowledged: () => {} } });
  page = connectInProcess(core);
  for (const topic of ["connection", "settings", "plugins", "connectors", "mcp", "githubConnector", "memory", "remote", "remoteActivity"] as const) page.client.subscribe(topic, () => {});
  core.start();
  await until("the Host is ready", () => page.client.state("connection")?.status === "connected" && page.client.state("connection")?.sessions === "complete", WAIT);
}, 150_000);

afterAll(async () => {
  await core?.stop();
  await host?.stop();
  await rm(supportDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}, 30_000);

// parity: P09-216
it("keeps memories: what a page changes is what the daemon lists next", async () => {
  await run(page, "memory.save", { draft: { scope: "user", topic: "general", title: "Reply in Korean", content: "Always.", tier: "note" } });
  const { entries } = await run(page, "memory.list", {});
  expect(entries).toMatchObject([{ title: "Reply in Korean", content: "Always." }]);
  const again = await page.client.command("memory.save", { draft: { scope: "user", topic: "general", title: "Reply in Korean", content: "Twice.", tier: "note" } });
  expect(again).toMatchObject({ ok: false, error: { code: "duplicateTitle", uncertain: false } });
  await run(page, "memory.setLocks", { memoryId: entries[0]!.memoryId, locks: { move: false, edit: false, delete: true } });
  expect((await run(page, "memory.list", {})).entries[0]!.locks).toEqual({ move: false, edit: false, delete: true });
  await run(page, "memory.delete", { memoryId: entries[0]!.memoryId });
  expect((await run(page, "memory.list", {})).entries).toEqual([]);
  // Only the real runtime cleans up. The page shows no card then.
  expect(await page.client.command("memory.cleanup.read", {})).toMatchObject({ ok: false, error: { uncertain: false } });
  expect(page.client.state("memory")).toMatchObject({ cleanup: null });
}, 120_000);

// parity: P10-119, P22-237, P22-239, P23-199
it("keeps MCP servers: a page's change is in mcp.json, and a change by somebody else reaches the page and the conversations", async () => {
  const file = join(agentDir, "mcp.json");
  const entry = JSON.stringify({ command: "definitely-not-a-program", env: { API_TOKEN: "s3cret" } });
  await run(page, "mcp.add", { name: "one", configJson: entry, scope: "main" });
  expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ mcpServers: { one: { command: "definitely-not-a-program" } } });
  const listing = await run(page, "mcp.list", {});
  expect(listing.servers).toMatchObject([{ name: "one", pickyScope: "main" }]);
  expect(page.received.join("")).not.toContain("s3cret");
  await until("the first change was told", () => page.client.state("mcp")!.changes > 0, WAIT);
  const { changes } = page.client.state("mcp")!;
  const reloads = page.client.state("plugins")!.reload.finished;
  await writeFile(file, JSON.stringify({ mcpServers: {} }));
  await until("the page hears of the edit", () => page.client.state("mcp")!.changes > changes, WAIT);
  await until("the conversations have it", () => page.client.state("plugins")!.reload.finished > reloads, WAIT);
  expect((await run(page, "mcp.list", {})).servers).toEqual([]);
}, 180_000);

// parity: P22-235, P23-199
it("answers for services: a refused sign-in names its reason, and GitHub's card has a state", async () => {
  const outcome = await page.client.command("connectors.connect", { id: "gmail" });
  // The mock runtime has no connectors, and says so.
  expect(outcome).toMatchObject({ ok: false, error: { code: "failed", uncertain: false } });
  await until("GitHub was looked at", () => (page.client.state("githubConnector")?.connector?.state ?? "checking") !== "checking", WAIT);
  await run(page, "githubConnector.setWatching", { enabled: false });
  await until("the switch is off", () => page.client.state("githubConnector")?.connector?.watching === false, WAIT);
}, 120_000);

// parity: P24-001, P24-002
it("runs remote access: the Host's state is on the page, and a command changes it", async () => {
  await until("the Host sent it", () => page.client.state("remote")?.access != null, WAIT);
  expect(page.client.state("remote")!.access).toMatchObject({ gateway: { kind: "stopped" }, devices: [], telegram: { hasToken: false } });
  expect(await page.client.command("remote.telegram.saveToken", { token: "no token" })).toMatchObject({ ok: false, error: { code: "remoteAccessTokenInvalid" } });
  await run(page, "remote.activity.reload", {});
  expect(page.client.state("remoteActivity")?.activity).toEqual({ entries: [], hasMore: false, isLoading: false });
  const gateway = () => page.client.state("remote")?.access?.gateway.kind;
  await run(page, "settings.change", { changes: [{ path: ["remoteAccess", "port"], value: await freePort() }, { path: ["remoteAccess", "telegram", "enabled"], value: true }] });
  await until("the gateway runs", () => gateway() === "running", WAIT);
  await run(page, "settings.change", { changes: [{ path: ["remoteAccess", "telegram", "enabled"], value: false }] });
  await until("it is off again", () => gateway() === "stopped", WAIT);
}, 120_000);

// parity: P09-011, P09-045
it("offers plugins: what Pi's settings name is installed, and what the user keeps comes back as a patch", async () => {
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({ packages: ["npm:@ryan_nookpi/pi-extension-auto-name@1.0.0"] }));
  await run(page, "plugins.refresh", {});
  const states = () => page.client.state("plugins")!.states!;
  expect(states().plugins.find(({ id }) => id === "auto-name")).toMatchObject({ isInstalled: true, isPinned: true, canInstall: false });
  expect(states().advice).toMatchObject([{ id: "auto-name-builtin-v1", isKept: false }]);
  await run(page, "plugins.keepRecommendation", { recommendationId: "auto-name-builtin-v1" });
  await until("it is kept", () => states().advice[0]?.isKept === true, WAIT);
  expect((await run(page, "connectors.gmailSetup", {})).pages).toHaveLength(4);
}, 60_000);
