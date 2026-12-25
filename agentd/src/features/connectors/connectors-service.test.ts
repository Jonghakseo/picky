import type { WebSocket } from "ws";
import { describe, expect, it, vi } from "vitest";
import { EventEnvelopeSchema, PROTOCOL_VERSION } from "../../protocol.js";
import { InMemorySecretStore } from "../../platform/keychain.js";
import type { EventPayload } from "../slice-contract.js";
import { InMemoryConnectorMemory } from "./connector-state-file.js";
import { ConnectorsService, NOTION_MCP_URL, type NotionMcpAdminPort } from "./connectors-service.js";
import { GmailClientStore } from "./gmail-client.js";
import { GoogleAccount } from "./google-account.js";
import { GMAIL_SERVICES, scopesForServices, WORKSPACE_SERVICES } from "./google-services.js";
import { GoogleInvalidClientError, GoogleInvalidGrantError, GoogleOAuthCancelledError, type GoogleSignInRequest, type GoogleSignInResult } from "./google-oauth.js";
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
  const account = new GoogleAccount({ id: "google", services: WORKSPACE_SERVICES, secrets: () => secrets, broker, client: () => client });
  const gmailSecrets = new InMemorySecretStore();
  const gmailClientSecrets = new InMemorySecretStore();
  const gmailClients = new GmailClientStore(() => gmailClientSecrets);
  const gmailAccount = new GoogleAccount({ id: "gmail", services: GMAIL_SERVICES, secrets: () => gmailSecrets, broker, client: () => gmailClients.client() });
  const memory = new InMemoryConnectorMemory();
  const hooks = { changed: vi.fn(), mcpConfigWritten: vi.fn() };
  const service = new ConnectorsService({ notion, google: { account, broker, client: () => client }, gmail: { account: gmailAccount, clients: gmailClients }, memory });
  service.attach(hooks);
  return { service, notion, broker, account, memory, hooks, secrets, gmailSecrets, gmailClientSecrets };
}

const notionStatus = async (service: ConnectorsService) => (await service.list()).find((c) => c.id === "notion")!;
const googleStatus = async (service: ConnectorsService) => (await service.list()).find((c) => c.id === "google")!;
const gmailStatus = async (service: ConnectorsService) => (await service.list()).find((c) => c.id === "gmail")!;

const USER_CLIENT_ID = "123456789-abcdef.apps.googleusercontent.com";
function desktopClientFile(clientId = USER_CLIENT_ID, projectId = "picky-gmail-4821"): string {
  return JSON.stringify({ installed: { client_id: clientId, project_id: projectId, client_secret: "GOCSPX-user", redirect_uris: ["http://localhost"] } });
}
/** What Google answers for a Gmail-only consent with the user's own client. */
const gmailSignIn = async (request: GoogleSignInRequest): Promise<GoogleSignInResult> => {
  request.onAuthUrl("https://accounts.example/auth");
  return { accessToken: "g", refreshToken: `rg-${request.client.clientId}`, expiresAt: 9e12, scope: scopesForServices(request.services).join(" "), email: "me@gmail.example" };
};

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
    expect(await googleStatus(service)).toEqual({ id: "google", state: "unavailable", unavailableReason: "clientNotConfigured" });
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

  it("never asks Picky's shared client for Gmail, even when the request names it", async () => {
    const { service, broker } = setup();
    const status = await service.connect({ connectorId: "google", owner: {}, googleServices: ["calendar", "gmail"], onAuthUrl: () => {} });
    expect(broker.signIn.mock.calls[0]![0].services).toEqual(["calendar"]);
    expect(status).toMatchObject({ state: "connected", requestedServices: ["calendar"] });
    await expect(service.connect({ connectorId: "google", owner: {}, googleServices: ["gmail"], onAuthUrl: () => {} })).rejects.toMatchObject({ code: "failed" });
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
    const status = await service.connect({ connectorId: "google", owner: {}, googleServices: ["calendar", "docs"], onAuthUrl: () => {} });
    expect(status).toMatchObject({ state: "partial", grantedServices: ["calendar"], requestedServices: ["calendar", "docs"] });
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
    const first = await service.connect({ connectorId: "google", owner: {}, googleServices: ["calendar", "docs"], onAuthUrl: () => {} });
    expect(first).toMatchObject({ state: "connected", grantedServices: ["calendar", "docs"] });

    const second = await service.connect({ connectorId: "google", owner: {}, googleServices: ["calendar"], onAuthUrl: () => {} });
    expect(broker.revoke).toHaveBeenCalledWith("r-calendar+docs");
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
    await service.connect({ connectorId: "google", owner: {}, googleServices: ["calendar", "docs"], onAuthUrl: () => {} });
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

describe("Gmail through the user's own client", () => {
  it("offers the setup until a client is saved, and refuses to connect without one", async () => {
    const { service, broker } = setup({ signIn: gmailSignIn });
    expect(await gmailStatus(service)).toEqual({ id: "gmail", state: "disconnected", clientConfigured: false, confirmGmail: false });
    await expect(service.connect({ connectorId: "gmail", owner: {}, onAuthUrl: () => {} })).rejects.toMatchObject({ code: "clientNotConfigured" });
    expect(broker.signIn).not.toHaveBeenCalled();
  });

  it("accepts only a desktop app client file, and says which kind of file was wrong", async () => {
    const { service } = setup();
    await expect(service.setGmailClient(JSON.stringify({ web: { client_id: USER_CLIENT_ID } }))).rejects.toMatchObject({ code: "wrongClientType" });
    await expect(service.setGmailClient("not json")).rejects.toMatchObject({ code: "invalidClientFile" });
    await expect(service.setGmailClient(JSON.stringify({ installed: { client_id: "nope" } }))).rejects.toMatchObject({ code: "invalidClientFile" });
    expect((await gmailStatus(service)).clientConfigured).toBe(false);

    const status = await service.setGmailClient(desktopClientFile());
    expect(status).toMatchObject({ id: "gmail", state: "disconnected", clientConfigured: true, clientProjectId: "picky-gmail-4821" });
  });

  // parity: P22-233
  it("signs in with the user's client for Gmail alone, and Gmail tools get Gmail's token while Workspace keeps its own", async () => {
    const { service, broker } = setup({ signIn: async (request) => request.services.includes("gmail") ? gmailSignIn(request) : { accessToken: "w", refreshToken: "rw", expiresAt: 9e12, scope: scopesForServices(request.services).join(" "), email: "work@example.com" } });
    await service.connect({ connectorId: "google", owner: {}, googleServices: ["calendar"], onAuthUrl: () => {} });
    await service.setGmailClient(desktopClientFile());
    const status = await service.connect({ connectorId: "gmail", owner: {}, onAuthUrl: () => {} });

    const gmailCall = broker.signIn.mock.calls[1]![0];
    expect(gmailCall.services).toEqual(["gmail"]);
    expect(gmailCall.client).toEqual({ clientId: USER_CLIENT_ID, clientSecret: "GOCSPX-user" });
    expect(status).toMatchObject({ id: "gmail", state: "connected", account: "me@gmail.example", clientConfigured: true });
    expect(await googleStatus(service)).toMatchObject({ state: "connected", account: "work@example.com", grantedServices: ["calendar"] });
    expect((await service.googleAccessState()).grantedServices).toEqual(["calendar", "gmail"]);
    expect((await service.getGoogleAccess({}, "gmail")).accessToken).toBe("g");
    expect((await service.getGoogleAccess({}, "google")).accessToken).toBe("w");
  });

  it("a different client ends the Gmail sign-in made with the old one", async () => {
    const { service, broker } = setup({ signIn: gmailSignIn });
    await service.setGmailClient(desktopClientFile());
    await service.connect({ connectorId: "gmail", owner: {}, onAuthUrl: () => {} });
    await service.setGmailClient(desktopClientFile(USER_CLIENT_ID));
    expect(broker.revoke).not.toHaveBeenCalled();

    const other = "987654321-zyxwvu.apps.googleusercontent.com";
    expect(await service.setGmailClient(desktopClientFile(other, "other-project"))).toMatchObject({ state: "disconnected", clientProjectId: "other-project" });
    expect(broker.revoke).toHaveBeenCalledWith(`rg-${USER_CLIENT_ID}`);
  });

  it("asks for a new setup when Google no longer knows the user's client", async () => {
    const { service, broker } = setup({ signIn: gmailSignIn });
    await service.setGmailClient(desktopClientFile());
    await service.connect({ connectorId: "gmail", owner: {}, onAuthUrl: () => {} });
    broker.refresh.mockRejectedValueOnce(new GoogleInvalidClientError());
    await expect(service.getGoogleAccess({ forceRefresh: true }, "gmail")).rejects.toMatchObject({ code: "needsReauth" });
    expect(await gmailStatus(service)).toMatchObject({ state: "needsReauth", needsReauthReason: "clientRejected" });
    expect((await service.googleAccessState()).grantedServices).toEqual([]);
  });

  it("a Workspace sign-in from before the split keeps working without Gmail, and the Gmail card says Gmail moved", async () => {
    const { service, secrets } = setup();
    const all = ["calendar", "docs", "drive", "gmail"] as const;
    await secrets.write(JSON.stringify({
      version: 1, clientId: "client-1", email: "user@example.com", refreshToken: "r-old",
      scope: scopesForServices(all).join(" "), requestedServices: all, grantedServices: all,
    }));
    expect(await googleStatus(service)).toMatchObject({ state: "connected", grantedServices: ["calendar", "docs", "drive"], requestedServices: ["calendar", "docs", "drive"], legacyGmailGrant: true });
    expect(await gmailStatus(service)).toMatchObject({ state: "needsReauth", needsReauthReason: "connectionMoved", clientConfigured: false });
    // The old grant is not a way back into Gmail for the tools.
    expect((await service.googleAccessState()).grantedServices).toEqual(["calendar", "docs", "drive"]);
  });

  it("keeps saying Gmail moved after a refresh rewrote the old Workspace record", async () => {
    const { service, secrets, broker } = setup();
    const all = ["calendar", "docs", "drive", "gmail"] as const;
    await secrets.write(JSON.stringify({
      version: 1, clientId: "client-1", email: "user@example.com", refreshToken: "r-old", accessToken: "old-access", expiresAt: 1,
      scope: scopesForServices(all).join(" "), requestedServices: all, grantedServices: all,
    }));
    broker.refresh.mockResolvedValueOnce({ accessToken: "fresh", expiresAt: 9e12 });
    await service.getGoogleAccess({ forceRefresh: true }, "google");
    expect(JSON.parse((await secrets.read())!)).not.toHaveProperty("accessToken");
    expect(await googleStatus(service)).toMatchObject({ state: "connected", grantedServices: ["calendar", "docs", "drive"] });
    expect(await gmailStatus(service)).toMatchObject({ state: "needsReauth", needsReauthReason: "connectionMoved" });
  });
});

describe("an older Workspace sign-in that still allows Gmail", () => {
  const all = ["calendar", "docs", "drive", "gmail"] as const;

  it("keeps the Workspace card warning about the old grant after the user saves their own Gmail client", async () => {
    const { service, secrets } = setup();
    await secrets.write(JSON.stringify({
      version: 1, clientId: "client-1", email: "user@example.com", refreshToken: "r-old",
      scope: scopesForServices(all).join(" "), requestedServices: all, grantedServices: all,
    }));
    await service.setGmailClient(desktopClientFile());
    expect(await googleStatus(service)).toMatchObject({ state: "connected", legacyGmailGrant: true });
    expect(await gmailStatus(service)).toMatchObject({ state: "disconnected", clientConfigured: true });
    expect(await gmailStatus(service)).not.toHaveProperty("needsReauthReason");
  });

  it("does not claim a legacy grant for a plain Workspace sign-in", async () => {
    const { service } = setup();
    await service.connect({ connectorId: "google", owner: {}, googleServices: ["calendar"], onAuthUrl: () => {} });
    expect(await googleStatus(service)).not.toHaveProperty("legacyGmailGrant");
  });

  it("shows a sign-in that allowed only Gmail as disconnected on the Workspace card, and connecting Workspace still revokes it first", async () => {
    const { service, secrets, broker } = setup();
    await secrets.write(JSON.stringify({
      version: 1, clientId: "client-1", email: "user@example.com", refreshToken: "r-gmail-only",
      scope: scopesForServices(["gmail"]).join(" "), requestedServices: ["gmail"], grantedServices: ["gmail"],
    }));
    expect(await googleStatus(service)).toMatchObject({ state: "disconnected", legacyGmailGrant: true });
    expect(await gmailStatus(service)).toMatchObject({ state: "needsReauth", needsReauthReason: "connectionMoved", clientConfigured: false });

    await service.connect({ connectorId: "google", owner: {}, googleServices: ["calendar"], onAuthUrl: () => {} });
    expect(broker.revoke).toHaveBeenCalledWith("r-gmail-only");
    expect(await googleStatus(service)).toMatchObject({ state: "connected", grantedServices: ["calendar"] });
    expect(await googleStatus(service)).not.toHaveProperty("legacyGmailGrant");
    expect(await gmailStatus(service)).toMatchObject({ state: "disconnected" });
  });
});

describe("Gmail confirmation setting", () => {
  it("is off until the user turns it on, and the choice outlives a disconnect", async () => {
    const { service, hooks } = setup({ signIn: gmailSignIn });
    expect((await gmailStatus(service)).confirmGmail).toBe(false);
    expect((await service.googleAccessState()).confirmGmail).toBe(false);

    service.setGoogleConfirmGmail(true);
    expect(hooks.changed).toHaveBeenCalledWith("gmail");
    expect((await gmailStatus(service)).confirmGmail).toBe(true);

    await service.setGmailClient(desktopClientFile());
    await service.connect({ connectorId: "gmail", owner: {}, onAuthUrl: () => {} });
    await service.disconnect("gmail");
    expect(await gmailStatus(service)).toMatchObject({ state: "disconnected", confirmGmail: true });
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
    expect((sent[0] as { connectors: Array<{ id: string }> }).connectors.map((c) => c.id)).toEqual(["notion", "google", "gmail"]);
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
    await handlers.updateConnectorSettings({ ...base, id: "s1", type: "updateConnectorSettings", connectorId: "gmail", confirmGmail: true });
    expect(sent.at(-1)).toMatchObject({ type: "connectorList", commandId: "s1", ok: true });
    const gmail = (sent.at(-1) as { connectors: Array<{ id: string; confirmGmail?: boolean }> }).connectors.find((c) => c.id === "gmail");
    expect(gmail?.confirmGmail).toBe(true);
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

  it("answers a Gmail client file with the new card or a code the app can explain, in wire-valid events", async () => {
    const { handlers, sent } = commands();
    await handlers.setGmailClient({ ...base, id: "g1", type: "setGmailClient", clientJson: JSON.stringify({ web: { client_id: USER_CLIENT_ID } }) });
    expect(sent.at(-1)).toMatchObject({ type: "connectorOperationCompleted", requestId: "g1", operation: "setClient", connectorId: "gmail", ok: false, errorCode: "wrongClientType" });
    await handlers.setGmailClient({ ...base, id: "g2", type: "setGmailClient", clientJson: desktopClientFile() });
    expect(sent.at(-1)).toMatchObject({ requestId: "g2", operation: "setClient", ok: true, connector: { id: "gmail", clientConfigured: true } });
    for (const event of sent) EventEnvelopeSchema.parse({ id: "e", protocolVersion: PROTOCOL_VERSION, timestamp: "2026-10-31T00:00:00.000Z", ...event });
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
