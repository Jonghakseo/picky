import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { MCP_SECRET_MASK } from "../domain/mcp-server-config.js";
import { McpServerAdmin } from "../runtime/mcp-server-admin.js";
import { McpServerProposalStore } from "./mcp-server-proposals.js";

const echoServer = fileURLToPath(new URL("../runtime/fixtures/mcp-echo-server.mjs", import.meta.url));
const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "picky-mcp-proposals-")); roots.push(root);
  const agentDir = join(root, "home/.pi/agent");
  await mkdir(agentDir, { recursive: true });
  vi.stubEnv("HOME", join(root, "home")); vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  const admin = new McpServerAdmin({ getAgentDir: () => agentDir });
  const store = new McpServerProposalStore(admin);
  const configPath = join(agentDir, "mcp.json");
  const file = async () => JSON.parse(await readFile(configPath, "utf8")) as { mcpServers: Record<string, Record<string, unknown>> };
  return { admin, store, configPath, file };
}

it("writes nothing until the user applies, then fills in the typed secret and connects", async () => {
  const { store, configPath, file } = await setup();
  const changes = vi.fn();
  store.onChange(changes);

  const proposal = await store.propose({
    name: "echo",
    config: { command: process.execPath, args: [echoServer, "echo"], env: { ECHO_TOKEN: "agent-should-not-know" } },
    secrets: [{ path: "env.ECHO_TOKEN", hint: "Create it in settings" }],
    summary: "Echo test server",
    source: "https://example.com/docs",
  });
  expect(proposal.kind).toBe("add");
  // What the app shows never carries a secret.
  expect(JSON.parse(proposal.configJson).env).toEqual({ ECHO_TOKEN: MCP_SECRET_MASK });
  expect(store.list()).toHaveLength(1);
  await expect(readFile(configPath, "utf8")).rejects.toThrow();

  expect(await store.apply(proposal.id, {}, "all")).toMatchObject({ ok: false, errorCode: "invalid" });

  const applied = await store.apply(proposal.id, { "env.ECHO_TOKEN": "typed-by-user" }, "main");
  expect(applied).toEqual({ ok: true, name: "echo", state: "connected", toolCount: 1 });
  expect((await file()).mcpServers.echo).toEqual({ command: process.execPath, args: [echoServer, "echo"], env: { ECHO_TOKEN: "typed-by-user" }, pickyScope: "main" });
  expect(store.list()).toEqual([]);
  expect(changes).toHaveBeenCalled();
}, 20_000);

it("puts the old entry back and keeps the error when a change does not connect", async () => {
  const { store, configPath, file } = await setup();
  const original = { command: process.execPath, args: [echoServer, "docs"], env: { DOCS_TOKEN: "stored-secret", MODE: "fast" } };
  await writeFile(configPath, JSON.stringify({ mcpServers: { docs: original } }, null, 2));

  // The agent read the entry masked and changed only the command; the secret stays masked.
  expect(store.servers().docs).toEqual({ ...original, env: { DOCS_TOKEN: MCP_SECRET_MASK, MODE: "fast" } });
  const proposal = await store.propose({
    name: "docs",
    config: { command: "/nonexistent/picky-mcp-server", args: [], env: { DOCS_TOKEN: MCP_SECRET_MASK, MODE: "fast" } },
    summary: "Use the new binary",
  });
  expect(proposal.kind).toBe("update");
  expect(JSON.parse(proposal.previousConfigJson ?? "{}").command).toBe(process.execPath);

  const failed = await store.apply(proposal.id, {}, "all");
  expect(failed.ok).toBe(false);
  expect((await file()).mcpServers.docs).toEqual(original);
  expect(store.list()[0]?.error).toBeTruthy();

  // A fixed proposal under the same name replaces the failed one and keeps the stored secret.
  const fixed = await store.propose({
    name: "docs",
    config: { command: process.execPath, args: [echoServer, "docs-v2"], env: { DOCS_TOKEN: MCP_SECRET_MASK, MODE: "fast" } },
    summary: "Fixed",
  });
  expect(store.list().map((entry) => entry.id)).toEqual([fixed.id]);
  expect(JSON.parse(fixed.previousConfigJson ?? "{}").command).toBe("/nonexistent/picky-mcp-server");
  expect(await store.apply(fixed.id, {}, "all")).toMatchObject({ ok: true, state: "connected" });
  expect((await file()).mcpServers.docs).toEqual({ ...original, args: [echoServer, "docs-v2"] });
}, 30_000);

it("removes a new server that fails to connect", async () => {
  const { store, file, configPath } = await setup();
  await writeFile(configPath, JSON.stringify({ mcpServers: {} }));
  const proposal = await store.propose({ name: "broken", config: { command: "/nonexistent/picky-mcp-server" }, summary: "Broken" });

  expect((await store.apply(proposal.id, {}, "all")).ok).toBe(false);
  expect((await file()).mcpServers).toEqual({});
}, 20_000);

it("rejects an entry Pi would not load before showing it to the user", async () => {
  const { store } = await setup();
  await expect(store.propose({ name: "legacy", config: { type: "sse", url: "https://example.com/sse" }, summary: "x" })).rejects.toThrow();
  await expect(store.propose({ name: "x", config: { url: "https://example.com/mcp" }, secrets: [{ path: "token" }], summary: "x" })).rejects.toThrow(/env.NAME/);
  expect(store.list()).toEqual([]);
});
