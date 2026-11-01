import type { WebSocket } from "ws";
import { describe, expect, it, vi } from "vitest";
import { EventEnvelopeSchema, PROTOCOL_VERSION } from "../../protocol.js";
import { InMemorySecretStore } from "../../platform/keychain.js";
import type { EventPayload } from "../slice-contract.js";
import { InMemoryConnectorMemory } from "./connector-state-file.js";
import { ConnectorsService, NOTION_MCP_URL, type NotionMcpAdminPort } from "./connectors-service.js";
import { GoogleAccount } from "./google-account.js";
import { scopesForServices } from "./google-services.js";
import { GoogleInvalidGrantError, GoogleOAuthCancelledError, type GoogleSignInRequest, type GoogleSignInResult } from "./google-oauth.js";
import { connectorsCommandHandlers } from "./handlers.js";

interface FakeServer { name: string; enabled: boolean; transport: string; state: string; tools: string[]; error?: string }

class FakeMcpAdmin implements NotionMcpAdminPort {
  servers: FakeServer[] = [];
  added: Array<{ name: string; config: unknown; scope: string }> = [];
  signInCalls: string[] = [];
  signedOut: string[] = [];
  /** What a successful sign-in does to the server. */
  signIn = vi.fn(async (name: string) => { this.signInCalls.push(name); this.setState(name, "connected", ["search", "fetch"]); });

  async list() { return { servers: this.servers.map((server) => ({ ...server })) }; }
  async add(name: string, configJson: string, scope: "all" | "main") {
    if (this.servers.some((server) => server.name === name)) throw Object.assign(new Error(`MCP server "${name}" already exists`), { code: "duplicate" });
    const config = JSON.parse(configJson) as { url: string };
    this.added.push({ name, config, scope });
    this.servers.push({ name, enabled: true, transport: config.url, state: "needs-auth", tools: [] });
  }
  async update(name: string, patch: { enabled?: boolean }) { const server = this.servers.find((s) => s.name === name)!; if (patch.enabled !== undefined) server.enabled = patch.enabled; }
  async signOut(name: string) { this.signedOut.push(name); this.setState(name, "needs-auth", []); }
  operationErrorCode(error: unknown) { return (error as { code?: "duplicate" }).code; }
  setState(name: string, state: string, tools: string[]) { const server = this.servers.find((s) => s.name === name)!; server.state = state; server.tools = tools; }
}

const CAL = ["https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/calendar.calendarlist.readonly"];

function setup(options: { googleClient?: { clientId: string } | undefined; signIn?: (request: GoogleSignInRequest) => Promise<GoogleSignInResult> } = {}) {
  const notion = new FakeMcpAdmin();
  const secrets = new InMemorySecretStore();
  const client = "googleClient" in options ? options.googleClient : { clientId: "client-1" };
  const broker = {
    signIn: vi.fn(options.signIn ?? (async (request) => {
      request.onAuthUrl("https://accounts.example/auth");
      return { accessToken: "a", refreshToken: "r", expiresAt: 9e12, scope: `openid email ${CAL.join(" ")}`, email: "user@example.com" };
    })),
    refresh: vi.fn(), revoke: vi.fn(async () => undefined),
  };
  const account = new GoogleAccount({ secrets: () => secrets, broker, client: () => client });
  const memory = new InMemoryConnectorMemory();
  const hooks = { changed: vi.fn(), mcpConfigWritten: vi.fn() };
  const service = new ConnectorsService({ notion, google: { account, broker, client: () => client }, memory });
  service.attach(hooks);
  return { service, notion, broker, account, memory, hooks, secrets };
}

const notionStatus = async (service: ConnectorsService) => (await service.list()).find((c) => c.id === "notion")!;
const googleStatus = async (service: ConnectorsService) => (await service.list()).find((c) => c.id === "google")!;

describe("connector list", () => {
  it("shows Notion as disconnected when no server uses its URL", async () => {
    const { service, notion } = setup();
    notion.servers.push({ name: "sentry", enabled: true, transport: "https://mcp.sentry.dev/mcp", state: "connected", tools: ["x"] });
    expect(await notionStatus(service)).toEqual({ id: "notion", state: "disconnected" });
  });

  it("recognises Notion under any server name, and reports its tool count when connected", async () => {
    const { service, notion } = setup();
    notion.servers.push({ name: "my-notes", enabled: true, transport: `${NOTION_MCP_URL}/`, state: "connected", tools: ["a", "b", "c"] });
    expect(await notionStatus(service)).toEqual({ id: "notion", state: "connected", toolCount: 3 });
  });

  it("tells a sign-in that was never made from one that has to be made again", async () => {
    const { service, notion, memory } = setup();
    notion.servers.push({ name: "notion", enabled: true, transport: NOTION_MCP_URL, state: "needs-auth", tools: [] });
    expect((await notionStatus(service)).state).toBe("disconnected");
    memory.setNotionEverConnected(true);
    expect((await notionStatus(service)).state).toBe("needsReauth");
  });

  it("keeps listing when Notion's server list cannot be read", async () => {
    const { service, notion } = setup();
    notion.list = async () => { throw new Error("pi mcp list returned no JSON"); };
    expect(await notionStatus(service)).toMatchObject({ id: "notion", state: "disconnected", error: "pi mcp list returned no JSON" });
    expect((await googleStatus(service)).state).toBe("disconnected");
  });

  it("marks Google unavailable when the build has no OAuth client", async () => {
    const { service } = setup({ googleClient: undefined });
    expect(await googleStatus(service)).toEqual({ id: "google", state: "unavailable", unavailableReason: "clientNotConfigured", confirmGmail: false });
  });
});

describe("connect Notion", () => {
  const connect = (service: ConnectorsService) => service.connect({ connectorId: "notion", owner: {}, onAuthUrl: () => {} });

  it("adds the preset once and signs in", async () => {
    const { service, notion, hooks, memory } = setup();
    const status = await connect(service);
    expect(notion.added).toEqual([{ name: "notion", config: { url: NOTION_MCP_URL, oauth: { clientName: "Picky" } }, scope: "all" }]);
    expect(notion.signInCalls).toEqual(["notion"]);
    expect(status).toEqual({ id: "notion", state: "connected", toolCount: 2 });
    expect(memory.notionEverConnected()).toBe(true);
    expect(hooks.mcpConfigWritten).toHaveBeenCalled();
  });

  it("does not add a second server when connecting again", async () => {
    const { service, notion } = setup();
    await connect(service);
    notion.setState("notion", "needs-auth", []);
    await connect(service);
    expect(notion.added).toHaveLength(1);
    expect(notion.signInCalls).toEqual(["notion", "notion"]);
  });

  it("uses a server the user already has for the same URL instead of adding one", async () => {
    const { service, notion } = setup();
    notion.servers.push({ name: "my-notes", enabled: true, transport: NOTION_MCP_URL, state: "needs-auth", tools: [] });
    await connect(service);
    expect(notion.added).toEqual([]);
    expect(notion.signInCalls).toEqual(["my-notes"]);
  });

  it("adds the preset under another name when `notion` is taken by a different server", async () => {
    const { service, notion } = setup();
    notion.servers.push({ name: "notion", enabled: true, transport: "https://example.com/other-mcp", state: "connected", tools: [] });
    await connect(service);
    expect(notion.added.map((entry) => entry.name)).toEqual(["picky-notion"]);
    expect(notion.signInCalls).toEqual(["picky-notion"]);
  });

  it("turns a disabled server back on before signing in", async () => {
    const { service, notion } = setup();
    notion.servers.push({ name: "notion", enabled: false, transport: NOTION_MCP_URL, state: "disabled", tools: [] });
    await connect(service);
    expect(notion.servers[0]!.enabled).toBe(true);
  });

  it("stops waiting when cancelled, and a failed sign-in does not mark Notion as ever connected", async () => {
    const { service, notion, memory } = setup();
    notion.signIn.mockImplementationOnce(() => new Promise<void>(() => {}));
    const pending = connect(service);
    await vi.waitFor(() => expect(notion.signIn).toHaveBeenCalled());
    expect((await notionStatus(service)).state).toBe("connecting");
    expect(service.cancel("notion")).toBe(true);
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
    expect(memory.notionEverConnected()).toBe(false);
  });

  it("refuses a second sign-in while one is waiting", async () => {
    const { service, notion } = setup();
    notion.signIn.mockImplementationOnce(() => new Promise<void>(() => {}));
    void connect(service).catch(() => undefined);
    await vi.waitFor(() => expect(notion.signIn).toHaveBeenCalled());
    await expect(connect(service)).rejects.toMatchObject({ code: "alreadyConnecting" });
    service.cancel("notion");
  });

  it("disconnect signs out but keeps the server entry", async () => {
    const { service, notion } = setup();
    await connect(service);
    const status = await service.disconnect("notion");
    expect(notion.signedOut).toEqual(["notion"]);
    expect(notion.servers).toHaveLength(1);
    expect(status.state).toBe("disconnected");
  });
});

describe("connect Google", () => {
  it("defaults to Calendar, Docs, and Drive, never Gmail", async () => {
    const { service, broker } = setup();
    await service.connect({ connectorId: "google", owner: {}, onAuthUrl: () => {} });
    expect(broker.signIn.mock.calls[0]![0].services).toEqual(["calendar", "docs", "drive"]);
  });

  it("passes the browser URL to the app and ends connected, with the account email", async () => {
    const { service } = setup();
    const urls: string[] = [];
    const status = await service.connect({ connectorId: "google", owner: {}, googleServices: ["calendar"], onAuthUrl: (url) => urls.push(url) });
    expect(urls).toEqual(["https://accounts.example/auth"]);
    expect(status).toMatchObject({ state: "connected", account: "user@example.com", grantedServices: ["calendar"] });
  });

  it("ends partial when Google granted fewer services than asked", async () => {
    const { service } = setup();
    const status = await service.connect({ connectorId: "google", owner: {}, googleServices: ["calendar", "gmail"], onAuthUrl: () => {} });
    expect(status).toMatchObject({ state: "partial", grantedServices: ["calendar"], requestedServices: ["calendar", "gmail"] });
  });

  it("refuses without a client, and without any service", async () => {
    await expect(setup({ googleClient: undefined }).service.connect({ connectorId: "google", owner: {}, onAuthUrl: () => {} })).rejects.toMatchObject({ code: "clientNotConfigured" });
    await expect(setup().service.connect({ connectorId: "google", owner: {}, googleServices: [], onAuthUrl: () => {} })).rejects.toMatchObject({ code: "failed" });
  });

  it("reports a cancel as cancelled, and a dropped connection cancels the sign-in too", async () => {
    const hang = (request: GoogleSignInRequest) => new Promise<GoogleSignInResult>((_resolve, reject) => {
      request.signal?.addEventListener("abort", () => reject(new GoogleOAuthCancelledError()));
    });
    const { service } = setup({ signIn: hang });
    const owner = {};
    const first = service.connect({ connectorId: "google", owner, onAuthUrl: () => {} });
    expect((await googleStatus(service)).state).toBe("connecting");
    expect(service.cancel("google")).toBe(true);
    await expect(first).rejects.toMatchObject({ code: "cancelled" });

    const second = service.connect({ connectorId: "google", owner, onAuthUrl: () => {} });
    expect(service.cancelOwnedBy(owner)).toBe(1);
    await expect(second).rejects.toMatchObject({ code: "cancelled" });
    expect((await googleStatus(service)).state).toBe("disconnected");
  });

  it("dropping a service in a later connect revokes the older grant, and the new connection does not include it", async () => {
    // Google answers with exactly the scopes asked for, as it does without `include_granted_scopes`.
    const { service, broker } = setup({
      signIn: async (request) => ({ accessToken: "a", refreshToken: `r-${request.services.join("+")}`, expiresAt: 9e12, scope: scopesForServices(request.services).join(" "), email: "user@example.com" }),
    });
    const first = await service.connect({ connectorId: "google", owner: {}, googleServices: ["calendar", "gmail"], onAuthUrl: () => {} });
    expect(first).toMatchObject({ state: "connected", grantedServices: ["calendar", "gmail"] });

    const second = await service.connect({ connectorId: "google", owner: {}, googleServices: ["calendar"], onAuthUrl: () => {} });
    expect(broker.revoke).toHaveBeenCalledWith("r-calendar+gmail");
    expect(second).toMatchObject({ state: "connected", grantedServices: ["calendar"], requestedServices: ["calendar"] });
    expect(await service.googleAccessState()).toEqual({ state: "connected", grantedServices: ["calendar"], confirmGmail: false });
  });

  it("a narrowing connect that is cancelled leaves a card that says the items changed and offers the new choice", async () => {
    let first = true;
    const { service } = setup({
      signIn: async (request) => {
        if (first) { first = false; return { accessToken: "a", refreshToken: "r1", expiresAt: 9e12, scope: scopesForServices(request.services).join(" "), email: "user@example.com" }; }
        throw new GoogleOAuthCancelledError();
      },
    });
    await service.connect({ connectorId: "google", owner: {}, googleServices: ["calendar", "gmail"], onAuthUrl: () => {} });
    await expect(service.connect({ connectorId: "google", owner: {}, googleServices: ["calendar"], onAuthUrl: () => {} })).rejects.toMatchObject({ code: "cancelled" });
    expect(await googleStatus(service)).toMatchObject({ state: "needsReauth", needsReauthReason: "servicesChanged", requestedServices: ["calendar"], account: "user@example.com" });
  });

  it("reports a sign-in the secret store cannot keep as failed, and revokes the grant it just made", async () => {
    const { service, broker, secrets } = setup();
    secrets.write = async () => { throw new Error("Keychain write failed (exit 1)"); };
    await expect(service.connect({ connectorId: "google", owner: {}, onAuthUrl: () => {} })).rejects.toMatchObject({ code: "failed" });
    expect(broker.revoke).toHaveBeenCalledWith("r");
  });

  it("adding a service does not revoke anything", async () => {
    const { service, broker } = setup({
      signIn: async (request) => ({ accessToken: "a", refreshToken: "r", expiresAt: 9e12, scope: scopesForServices(request.services).join(" ") }),
    });
    await service.connect({ connectorId: "google", owner: {}, googleServices: ["calendar"], onAuthUrl: () => {} });
    await service.connect({ connectorId: "google", owner: {}, googleServices: ["calendar", "docs"], onAuthUrl: () => {} });
    expect(broker.revoke).not.toHaveBeenCalled();
  });

  it("disconnect revokes and leaves the card disconnected", async () => {
    const { service, broker } = setup();
    await service.connect({ connectorId: "google", owner: {}, onAuthUrl: () => {} });
    expect((await service.disconnect("google")).state).toBe("disconnected");
    expect(broker.revoke).toHaveBeenCalledWith("r");
  });
});

describe("Gmail confirmation setting", () => {
  it("is off until the user turns it on, and the choice outlives a disconnect", async () => {
    const { service, hooks } = setup();
    expect((await googleStatus(service)).confirmGmail).toBe(false);
    expect((await service.googleAccessState()).confirmGmail).toBe(false);

    service.setGoogleConfirmGmail(true);
    expect(hooks.changed).toHaveBeenCalledWith("google");
    expect((await googleStatus(service)).confirmGmail).toBe(true);

    await service.connect({ connectorId: "google", owner: {}, googleServices: ["gmail"], onAuthUrl: () => {} });
    await service.disconnect("google");
    expect(await googleStatus(service)).toMatchObject({ state: "disconnected", confirmGmail: true });
    expect((await service.googleAccessState()).confirmGmail).toBe(true);
  });

  it("is kept in the connector memory file, and a file that cannot be read counts as on", async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { FileConnectorMemory } = await import("./connector-state-file.js");
    const dir = mkdtempSync(join(tmpdir(), "picky-connector-memory-"));
    try {
      const path = join(dir, "Core", "connectors.json");
      expect(new FileConnectorMemory(path).googleConfirmGmail()).toBe(false);
      new FileConnectorMemory(path).setGoogleConfirmGmail(true);
      new FileConnectorMemory(path).setNotionEverConnected(true);
      const reread = new FileConnectorMemory(path);
      expect(reread.googleConfirmGmail()).toBe(true);
      expect(reread.notionEverConnected()).toBe(true);
      reread.setGoogleConfirmGmail(false);
      expect(new FileConnectorMemory(path).googleConfirmGmail()).toBe(false);

      writeFileSync(path, "{ not json");
      expect(new FileConnectorMemory(path).googleConfirmGmail()).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("connector commands", () => {
  const socket = {} as WebSocket;
  const base = { protocolVersion: PROTOCOL_VERSION } as const;

  function commands() {
    const parts = setup();
    const sent: EventPayload[] = [];
    const handlers = connectorsCommandHandlers({ socket, connectors: parts.service, send: (_socket, event) => { sent.push(event); } });
    return { ...parts, handlers, sent };
  }

  it("answers a connect with the URL to open and then the new status, in wire-valid events", async () => {
    const { handlers, sent } = commands();
    await handlers.connectConnector({ ...base, id: "c1", type: "connectConnector", connectorId: "google", googleServices: ["calendar"] });
    expect(sent.map((event) => event.type)).toEqual(["connectorAuthUrlRequested", "connectorOperationCompleted"]);
    expect(sent[1]).toMatchObject({ requestId: "c1", operation: "connect", connectorId: "google", ok: true, connector: { state: "connected" } });
    for (const event of sent) EventEnvelopeSchema.parse({ id: "e", protocolVersion: PROTOCOL_VERSION, timestamp: "2026-10-31T00:00:00.000Z", ...event });
  });

  it("answers a failed connect with a code the app can act on", async () => {
    const sent: EventPayload[] = [];
    const { service } = setup({ googleClient: undefined });
    const unconfigured = connectorsCommandHandlers({ socket, connectors: service, send: (_s, event) => { sent.push(event); } });
    await unconfigured.connectConnector({ ...base, id: "c2", type: "connectConnector", connectorId: "google" });
    expect(sent.at(-1)).toMatchObject({ type: "connectorOperationCompleted", ok: false, errorCode: "clientNotConfigured" });
  });

  it("lists both connectors, and rejects the command on a daemon without connectors", async () => {
    const { handlers, sent } = commands();
    await handlers.listConnectors({ ...base, id: "l1", type: "listConnectors" });
    expect(sent[0]).toMatchObject({ type: "connectorList", commandId: "l1", ok: true });
    expect((sent[0] as { connectors: Array<{ id: string }> }).connectors.map((c) => c.id)).toEqual(["notion", "google"]);
    const childSent: EventPayload[] = [];
    const child = connectorsCommandHandlers({ socket, connectors: undefined, send: (_s, event) => { childSent.push(event); } });
    await child.listConnectors({ ...base, id: "l2", type: "listConnectors" });
    expect(childSent[0]).toMatchObject({ type: "connectorList", commandId: "l2", ok: false, connectors: [], errorMessage: expect.stringMatching(/primary daemon/) });
    // A connect still gets an answer the app can show, instead of leaving it waiting.
    await child.connectConnector({ ...base, id: "l3", type: "connectConnector", connectorId: "notion" });
    expect(childSent.at(-1)).toMatchObject({ type: "connectorOperationCompleted", requestId: "l3", ok: false, errorCode: "failed", errorMessage: expect.stringMatching(/not available here/) });
    // So does a Google tool asking a daemon that has no connectors.
    await child.getConnectorAccess({ ...base, id: "l4", type: "getConnectorAccess", connectorId: "google", withToken: true });
    expect(childSent.at(-1)).toMatchObject({ type: "connectorAccess", commandId: "l4", ok: false, grantedServices: [], errorCode: "notConnected" });
  });

  it("saves the Gmail confirmation setting, answers with the new list, and tells a Google tool what the user chose", async () => {
    const { handlers, sent } = commands();
    await handlers.updateConnectorSettings({ ...base, id: "s1", type: "updateConnectorSettings", connectorId: "google", confirmGmail: true });
    expect(sent.at(-1)).toMatchObject({ type: "connectorList", commandId: "s1", ok: true });
    const google = (sent.at(-1) as { connectors: Array<{ id: string; confirmGmail?: boolean }> }).connectors.find((c) => c.id === "google");
    expect(google?.confirmGmail).toBe(true);
    await handlers.getConnectorAccess({ ...base, id: "s2", type: "getConnectorAccess", connectorId: "google" });
    expect(sent.at(-1)).toMatchObject({ type: "connectorAccess", confirmGmail: true });
    for (const event of sent) EventEnvelopeSchema.parse({ id: "e", protocolVersion: PROTOCOL_VERSION, timestamp: "2026-10-31T00:00:00.000Z", ...event });

    const childSent: EventPayload[] = [];
    const child = connectorsCommandHandlers({ socket, connectors: undefined, send: (_s, event) => { childSent.push(event); } });
    await child.updateConnectorSettings({ ...base, id: "s3", type: "updateConnectorSettings", connectorId: "google", confirmGmail: false });
    expect(childSent[0]).toMatchObject({ type: "connectorList", commandId: "s3", ok: false });
    // A daemon that cannot say what the user chose reports "ask".
    await child.getConnectorAccess({ ...base, id: "s4", type: "getConnectorAccess", connectorId: "google" });
    expect(childSent.at(-1)).toMatchObject({ ok: false, confirmGmail: true });
  });

  it("hands a token to a Google tool only after Google is connected, and says why when it cannot", async () => {
    const { handlers, sent, service } = commands();
    await handlers.getConnectorAccess({ ...base, id: "a1", type: "getConnectorAccess", connectorId: "google", withToken: true });
    expect(sent.at(-1)).toMatchObject({ type: "connectorAccess", ok: false, errorCode: "notConnected", grantedServices: [] });

    await service.connect({ connectorId: "google", owner: {}, googleServices: ["calendar"], onAuthUrl: () => {} });
    await handlers.getConnectorAccess({ ...base, id: "a2", type: "getConnectorAccess", connectorId: "google" });
    expect(sent.at(-1)).toMatchObject({ ok: true, grantedServices: ["calendar"] });
    expect(sent.at(-1)).not.toHaveProperty("accessToken");
    await handlers.getConnectorAccess({ ...base, id: "a3", type: "getConnectorAccess", connectorId: "google", withToken: true });
    expect(sent.at(-1)).toMatchObject({ ok: true, accessToken: "a" });
  });

  it("answers a forced refresh of a rejected token with a new one, and reports a revoked sign-in as needing a new connect", async () => {
    const { handlers, sent, service, broker } = commands();
    await service.connect({ connectorId: "google", owner: {}, googleServices: ["calendar"], onAuthUrl: () => {} });
    broker.refresh.mockResolvedValueOnce({ accessToken: "b", expiresAt: 9e12, scope: "" });
    await handlers.getConnectorAccess({ ...base, id: "f1", type: "getConnectorAccess", connectorId: "google", withToken: true, forceRefresh: true, rejectedToken: "a" });
    expect(sent.at(-1)).toMatchObject({ ok: true, accessToken: "b" });
    // The fresh token was rejected too, and Google no longer accepts the refresh token either.
    broker.refresh.mockRejectedValueOnce(new GoogleInvalidGrantError());
    await handlers.getConnectorAccess({ ...base, id: "f2", type: "getConnectorAccess", connectorId: "google", withToken: true, forceRefresh: true, rejectedToken: "b" });
    expect(sent.at(-1)).toMatchObject({ ok: false, state: "needsReauth", grantedServices: [], errorCode: "needsReauth" });
    expect((await googleStatus(service)).state).toBe("needsReauth");
  });
});
