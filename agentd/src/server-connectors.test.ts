import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { afterEach, expect, it, vi } from "vitest";
import { InMemoryConnectorMemory } from "./features/connectors/connector-state-file.js";
import { ConnectorsService, NOTION_MCP_URL, type NotionMcpAdminPort } from "./features/connectors/connectors-service.js";
import { GmailClientStore } from "./features/connectors/gmail-client.js";
import { GoogleAccount } from "./features/connectors/google-account.js";
import { GoogleOAuthCancelledError, type GoogleSignInResult } from "./features/connectors/google-oauth.js";
import { InMemorySecretStore } from "./platform/keychain.js";
import { PROTOCOL_VERSION, type EventEnvelope } from "./protocol.js";
import { MockRuntime } from "./runtime/mock-runtime.js";
import { McpServerAdmin } from "./runtime/mcp-server-admin.js";
import { AgentdServer } from "./server.js";
import { SessionStore } from "./session-store.js";
import { SessionSupervisor } from "./session-supervisor.js";

const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const CAL = ["https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/calendar.calendarlist.readonly"];

async function startPrimary(signIn: (request: { signal?: AbortSignal; onAuthUrl(url: string): void }) => Promise<GoogleSignInResult>) {
  const root = await mkdtemp(join(tmpdir(), "picky-connectors-server-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const agentDir = join(root, "home/.pi/agent");
  await mkdir(agentDir, { recursive: true });
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  const supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(join(root, "sessions")));
  await supervisor.load();

  // The real admin validates and writes `mcp.json`; only the parts that would reach Notion's server are replaced.
  const admin = new McpServerAdmin({ getAgentDir: () => agentDir });
  const added: string[] = [];
  const notion: NotionMcpAdminPort = {
    list: async () => ({ servers: added.map((name) => ({ name, enabled: true, transport: NOTION_MCP_URL, state: "connected", tools: [] })) }),
    add: async (name, configJson, scope) => { await admin.add(name, configJson, scope); added.push(name); },
    update: async () => undefined,
    signIn: async () => undefined,
    signOut: async () => undefined,
    operationErrorCode: (error) => admin.operationErrorCode(error),
  };
  const broker = { signIn: vi.fn(signIn), refresh: vi.fn(), revoke: vi.fn(async () => undefined) };
  const secrets = new InMemorySecretStore();
  const client = () => ({ clientId: "client-1" });
  const gmailSecrets = new InMemorySecretStore();
  const gmailClientSecrets = new InMemorySecretStore();
  const gmailClients = new GmailClientStore(() => gmailClientSecrets);
  const connectors = new ConnectorsService({
    notion, memory: new InMemoryConnectorMemory(),
    google: { account: new GoogleAccount({ secrets: () => secrets, broker, client }), broker, client },
    gmail: { account: new GoogleAccount({ id: "gmail", services: ["gmail"], secrets: () => gmailSecrets, broker, client: () => gmailClients.client() }), clients: gmailClients },
  });
  const server = new AgentdServer({ port: 0, token: "test-token", supervisor, mcpServerAdmin: admin, watchMcpConfig: true, connectors });
  const port = await server.start();
  cleanups.push(() => server.stop());
  return { port, mcpConfigPath: join(agentDir, "mcp.json") };
}

async function connect(port: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}?token=test-token`);
  const events: EventEnvelope[] = [];
  ws.on("message", (data) => { events.push(JSON.parse(data.toString()) as EventEnvelope); });
  await once(ws, "open");
  await vi.waitFor(() => expect(events.some((event) => event.type === "hello")).toBe(true));
  cleanups.push(() => ws.close());
  const send = (command: Record<string, unknown>) => ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, ...command }));
  const next = <T extends EventEnvelope["type"]>(type: T, match: (event: Extract<EventEnvelope, { type: T }>) => boolean = () => true) => vi.waitFor(() => {
    const found = events.find((event): event is Extract<EventEnvelope, { type: T }> => event.type === type && match(event as Extract<EventEnvelope, { type: T }>));
    if (!found) throw new Error(`no ${type} yet`);
    return found;
  });
  return { ws, events, send, next };
}

const signedIn = async (request: { onAuthUrl(url: string): void }): Promise<GoogleSignInResult> => {
  request.onAuthUrl("https://accounts.example/auth?x=1");
  return { accessToken: "access-1", refreshToken: "refresh-1", expiresAt: 9e12, scope: `openid email ${CAL.join(" ")}`, email: "user@example.com" };
};

it("connects Google over the socket, tells every client, and then hands a Pickle's daemon a token", async () => {
  const { port } = await startPrimary(signedIn);
  const app = await connect(port);
  const other = await connect(port);

  app.send({ id: "c1", type: "connectConnector", connectorId: "google", googleServices: ["calendar"] });
  expect(await app.next("connectorAuthUrlRequested")).toMatchObject({ requestId: "c1", connectorId: "google", url: "https://accounts.example/auth?x=1" });
  expect(await app.next("connectorOperationCompleted")).toMatchObject({ ok: true, connector: { state: "connected", account: "user@example.com" } });
  await other.next("connectorsChanged", (event) => event.connectorId === "google");
  // Only the asking socket gets the browser URL.
  expect(other.events.some((event) => event.type === "connectorAuthUrlRequested")).toBe(false);

  const tool = await connect(port);
  tool.send({ id: "a1", type: "getConnectorAccess", connectorId: "google", withToken: true });
  expect(await tool.next("connectorAccess")).toMatchObject({ commandId: "a1", ok: true, accessToken: "access-1", grantedServices: ["calendar"] });
  // The token goes to the socket that asked and to no one else.
  expect(JSON.stringify(app.events) + JSON.stringify(other.events)).not.toContain("access-1");

  app.send({ id: "l1", type: "listConnectors" });
  const list = await app.next("connectorList", (event) => event.commandId === "l1");
  expect(list.connectors.map((c: { id: string; state: string }) => `${c.id}:${c.state}`)).toEqual(["notion:disconnected", "google:connected", "gmail:disconnected"]);

  app.send({ id: "d1", type: "disconnectConnector", connectorId: "google" });
  expect(await app.next("connectorOperationCompleted", (event) => event.requestId === "d1")).toMatchObject({ ok: true, connector: { state: "disconnected" } });
});

it("cancels a waiting sign-in when the app's connection drops", async () => {
  let cancelled = false;
  const { port } = await startPrimary((request) => new Promise<GoogleSignInResult>((_resolve, reject) => {
    request.onAuthUrl("https://accounts.example/auth");
    request.signal?.addEventListener("abort", () => { cancelled = true; reject(new GoogleOAuthCancelledError()); });
  }));
  const app = await connect(port);
  app.send({ id: "c1", type: "connectConnector", connectorId: "google" });
  await app.next("connectorAuthUrlRequested");
  app.ws.close();
  await vi.waitFor(() => expect(cancelled).toBe(true));
});

it("adds the Notion preset to mcp.json in a form Pi accepts, announces it, and adds it only once", async () => {
  const { port, mcpConfigPath } = await startPrimary(signedIn);
  const app = await connect(port);

  app.send({ id: "n1", type: "connectConnector", connectorId: "notion" });
  expect(await app.next("connectorOperationCompleted", (event) => event.requestId === "n1")).toMatchObject({ ok: true, connector: { state: "connected" } });
  const written = JSON.parse(await readFile(mcpConfigPath, "utf8")) as { mcpServers: Record<string, unknown> };
  expect(written.mcpServers.notion).toEqual({ url: NOTION_MCP_URL, oauth: { clientName: "Picky" } });
  expect(app.events.some((event) => event.type === "mcpServersChanged")).toBe(true);

  app.send({ id: "n2", type: "connectConnector", connectorId: "notion" });
  expect(await app.next("connectorOperationCompleted", (event) => event.requestId === "n2")).toMatchObject({ ok: true });
  expect(Object.keys(JSON.parse(await readFile(mcpConfigPath, "utf8")).mcpServers)).toEqual(["notion"]);
});

it("saves the Gmail confirmation choice over the socket, tells every client, and shows it to a Pickle's daemon", async () => {
  const { port } = await startPrimary(signedIn);
  const app = await connect(port);
  const other = await connect(port);

  app.send({ id: "s1", type: "updateConnectorSettings", connectorId: "gmail", confirmGmail: true });
  const answer = await app.next("connectorList", (event) => event.commandId === "s1");
  expect(answer).toMatchObject({ ok: true, connectors: [{ id: "notion" }, { id: "google" }, { id: "gmail", confirmGmail: true }] });
  await other.next("connectorsChanged", (event) => event.connectorId === "gmail");

  const tool = await connect(port);
  tool.send({ id: "a1", type: "getConnectorAccess", connectorId: "google" });
  expect(await tool.next("connectorAccess", (event) => event.commandId === "a1")).toMatchObject({ ok: true, confirmGmail: true });

  app.send({ id: "s2", type: "updateConnectorSettings", connectorId: "gmail", confirmGmail: false });
  await app.next("connectorList", (event) => event.commandId === "s2" && event.connectors[2]?.confirmGmail === false);
  tool.send({ id: "a2", type: "getConnectorAccess", connectorId: "google" });
  expect(await tool.next("connectorAccess", (event) => event.commandId === "a2")).toMatchObject({ confirmGmail: false });
});
