import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { afterEach, expect, it, vi } from "vitest";
import { PROTOCOL_VERSION, type EventEnvelope } from "./protocol.js";
import { MockRuntime } from "./runtime/mock-runtime.js";
import { McpServerAdmin } from "./runtime/mcp-server-admin.js";
import { McpServerProposalStore } from "./application/mcp-server-proposals.js";
import { AgentdServer } from "./server.js";
import { SessionStore } from "./session-store.js";
import { SessionSupervisor } from "./session-supervisor.js";

const cleanups: (() => Promise<unknown> | void)[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function startPrimary() {
  const root = await mkdtemp(join(tmpdir(), "picky-mcp-config-server-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const agentDir = join(root, "home/.pi/agent");
  await mkdir(agentDir, { recursive: true });
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  const supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(join(root, "sessions")));
  await supervisor.load();
  const mcpServerAdmin = new McpServerAdmin({ getAgentDir: () => agentDir });
  const proposals = new McpServerProposalStore(mcpServerAdmin);
  const server = new AgentdServer({
    port: 0,
    token: "test-token",
    supervisor,
    mcpServerAdmin,
    mcpServerProposals: proposals,
    watchMcpConfig: true,
  });
  const port = await server.start();
  cleanups.push(() => server.stop());
  return { port, configPath: join(agentDir, "mcp.json"), proposals };
}

async function connect(port: number): Promise<{ ws: WebSocket; events: EventEnvelope[] }> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}?token=test-token`);
  const events: EventEnvelope[] = [];
  ws.on("message", (data) => { events.push(JSON.parse(data.toString()) as EventEnvelope); });
  await once(ws, "open");
  await vi.waitFor(() => expect(events.some((event) => event.type === "hello")).toBe(true));
  cleanups.push(() => ws.close());
  return { ws, events };
}

const changes = (events: EventEnvelope[]) => events.filter((event) => event.type === "mcpServersChanged");

it("tells every client about an MCP server added through the daemon before replying to the caller", async () => {
  const { port } = await startPrimary();
  const caller = await connect(port);
  const app = await connect(port);

  caller.ws.send(JSON.stringify({
    id: "cli-add", protocolVersion: PROTOCOL_VERSION, type: "addMcpServer",
    name: "docs", configJson: JSON.stringify({ url: "https://docs.example/mcp" }), pickyScope: "all",
  }));

  await vi.waitFor(() => expect(caller.events.some((event) => event.type === "mcpServerOperationCompleted")).toBe(true));
  const types = caller.events.map((event) => event.type);
  expect(types.indexOf("mcpServersChanged")).toBeGreaterThanOrEqual(0);
  expect(types.indexOf("mcpServersChanged")).toBeLessThan(types.indexOf("mcpServerOperationCompleted"));
  await vi.waitFor(() => expect(changes(app.events)).toHaveLength(1));

  // The file system watcher sees the same write afterwards and does not announce it again.
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(changes(app.events)).toHaveLength(1);
});

it("tells clients when mcp.json is edited outside Picky", async () => {
  const { port, configPath } = await startPrimary();
  const app = await connect(port);

  await writeFile(configPath, JSON.stringify({ mcpServers: { docs: { url: "https://docs.example/mcp" } } }));

  await vi.waitFor(() => expect(changes(app.events)).toHaveLength(1), { timeout: 3_000 });
});

it("shows the agent's proposal to every client and applies it with the user's secret", async () => {
  const { port, configPath, proposals } = await startPrimary();
  const app = await connect(port);

  const proposal = await proposals.propose({
    name: "docs", config: { url: "http://127.0.0.1:1/mcp", headers: { Authorization: "placeholder" } },
    secrets: [{ path: "headers.Authorization", template: "Bearer {secret}" }], summary: "Docs",
  });
  await vi.waitFor(() => expect(app.events.some((event) => event.type === "mcpServerProposalsChanged" && event.proposals[0]?.id === proposal.id)).toBe(true));

  app.ws.send(JSON.stringify({ id: "list-1", protocolVersion: PROTOCOL_VERSION, type: "listMcpServers" }));
  await vi.waitFor(() => expect(app.events.find((event) => event.type === "mcpServerList")).toMatchObject({ proposals: [{ id: proposal.id, kind: "add" }] }), { timeout: 10_000 });

  app.ws.send(JSON.stringify({
    id: "apply-1", protocolVersion: PROTOCOL_VERSION, type: "applyMcpServerProposal",
    proposalId: proposal.id, secrets: { "headers.Authorization": "abc" }, pickyScope: "all",
  }));
  // An unreachable HTTP server fails to connect, so the entry is removed again and the error is reported.
  await vi.waitFor(() => expect(app.events.find((event) => event.type === "mcpServerOperationCompleted" && event.requestId === "apply-1"))
    .toMatchObject({ operation: "applyProposal", name: "docs", ok: false }), { timeout: 20_000 });
  expect(JSON.parse(await readFile(configPath, "utf8")).mcpServers).toEqual({});
  expect(proposals.list()[0]?.error).toBeTruthy();
}, 30_000);
