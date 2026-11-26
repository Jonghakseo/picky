import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { McpServerAdmin } from "./mcp-server-admin.js";
import { loadPiMcpInternals } from "./picky-mcp.js";

const echoServer = fileURLToPath(new URL("./fixtures/mcp-echo-server.mjs", import.meta.url));
const roots: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function admin(openUrl?: (url: string) => void) {
  const root = await mkdtemp(join(tmpdir(), "picky-mcp-admin-")); roots.push(root);
  const agentDir = join(root, "home/.pi/agent");
  await mkdir(agentDir, { recursive: true });
  vi.stubEnv("HOME", join(root, "home")); vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  const configPath = join(agentDir, "mcp.json");
  // The real `pi mcp` runner, with the browser replaced so a sign-in never opens one.
  const loadInternals = async () => {
    const internals = await loadPiMcpInternals();
    return openUrl ? { ...internals, runMcpCommand: (args: string[], options: Parameters<typeof internals.runMcpCommand>[1]) => internals.runMcpCommand(args, { ...options, openUrl } as typeof options) } : internals;
  };
  return { admin: new McpServerAdmin({ getAgentDir: () => agentDir, loadInternals }), configPath };
}

/** An HTTP MCP server that wants an OAuth sign-in: every MCP request is answered 401. */
async function oauthServer(): Promise<string> {
  const server = createServer((request, response) => {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const json = (body: unknown, status = 200) => { response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body)); };
    if (request.url?.startsWith("/.well-known/oauth-protected-resource")) return json({ resource: `${base}/mcp`, authorization_servers: [base] });
    if (request.url === "/.well-known/oauth-authorization-server") {
      return json({ issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, response_types_supported: ["code"], code_challenge_methods_supported: ["S256"] });
    }
    if (request.url === "/register") {
      let body = "";
      request.on("data", (chunk: Buffer) => { body += chunk.toString(); });
      request.on("end", () => { json({ ...JSON.parse(body) as object, client_id: "picky-test" }, 201); });
      return;
    }
    response.writeHead(401, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` }).end();
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`;
}

function accepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1", () => { socket.destroy(); resolve(true); });
    socket.on("error", () => { resolve(false); });
  });
}

const stdio = (name: string) => JSON.stringify({ command: process.execPath, args: [echoServer, name] });

it("adds servers with their Picky scope and reports their live state", async () => {
  const { admin: mcp, configPath } = await admin();
  await mcp.add("shared", stdio("shared"), "all");
  await mcp.add("picky_only", JSON.stringify({ url: "https://example.com/mcp", enabled: false }), "main");

  const file = JSON.parse(await readFile(configPath, "utf8"));
  expect(file.mcpServers.shared.pickyScope).toBeUndefined();
  expect(file.mcpServers.picky_only.pickyScope).toBe("main");

  const listing = await mcp.list();
  expect(listing.configPath).toBe(configPath);
  expect(listing.servers).toEqual([
    expect.objectContaining({ name: "shared", pickyScope: "all", enabled: true, state: "connected", tools: ["echo"], usesOAuth: false }),
    expect.objectContaining({ name: "picky_only", pickyScope: "main", enabled: false, state: "disabled", usesOAuth: true }),
  ]);
}, 20_000);

it("changes scope and enablement without dropping the entry's other settings", async () => {
  const { admin: mcp, configPath } = await admin();
  await writeFile(configPath, `{\n    "mcpServers": {\n        "docs": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer \${DOCS}" }, "exposure": "direct" }\n    },\n    "autoEnableCodemode": false\n}\n`);

  await mcp.update("docs", { pickyScope: "main", enabled: false });
  let text = await readFile(configPath, "utf8");
  expect(JSON.parse(text)).toEqual({
    mcpServers: { docs: { url: "https://example.com/mcp", headers: { Authorization: "Bearer ${DOCS}" }, exposure: "direct", pickyScope: "main", enabled: false } },
    autoEnableCodemode: false,
  });
  expect(text).toContain('\n    "mcpServers"');

  await mcp.update("docs", { pickyScope: "all", enabled: true });
  text = await readFile(configPath, "utf8");
  expect(JSON.parse(text).mcpServers.docs).toEqual({ url: "https://example.com/mcp", headers: { Authorization: "Bearer ${DOCS}" }, exposure: "direct" });
  expect((await mcp.list()).servers[0]).toEqual(expect.objectContaining({ usesOAuth: false }));
});

it("rejects invalid, duplicate, and unknown servers without touching the file", async () => {
  const { admin: mcp, configPath } = await admin();
  await mcp.add("docs", JSON.stringify({ url: "https://example.com/mcp" }), "all");
  const before = await readFile(configPath, "utf8");

  await expect(mcp.add("bad name", stdio("x"), "all")).rejects.toMatchObject({ code: "invalid" });
  await expect(mcp.add("legacy", JSON.stringify({ type: "sse", url: "https://example.com/sse" }), "all")).rejects.toMatchObject({ code: "invalid" });
  await expect(mcp.add("broken", "{", "all")).rejects.toMatchObject({ code: "invalid" });
  await expect(mcp.add("docs", stdio("docs"), "all")).rejects.toMatchObject({ code: "duplicate" });
  await expect(mcp.update("missing", { enabled: false })).rejects.toMatchObject({ code: "notFound" });
  await expect(mcp.remove("missing")).rejects.toMatchObject({ code: "notFound" });
  expect(await readFile(configPath, "utf8")).toBe(before);

  await mcp.remove("docs");
  expect(JSON.parse(await readFile(configPath, "utf8")).mcpServers).toEqual({});
});

it("lists each entry with secrets masked and keeps them when an edited entry comes back masked", async () => {
  const { admin: mcp, configPath } = await admin();
  await writeFile(configPath, JSON.stringify({ mcpServers: {
    docs: { url: "https://example.com/mcp", headers: { Authorization: "Bearer real", "X-Team": "core" }, pickyScope: "main", enabled: false },
  } }, null, 2));

  const listed = (await mcp.list()).servers[0]!;
  expect(JSON.parse(listed.configJson!)).toEqual({ url: "https://example.com/mcp", headers: { Authorization: "••••••••", "X-Team": "core" }, enabled: false });

  await mcp.replace("docs", JSON.stringify({ url: "https://example.com/v2/mcp", headers: { Authorization: "••••••••", "X-Team": "web" }, enabled: false }));
  expect(JSON.parse(await readFile(configPath, "utf8")).mcpServers.docs).toEqual({
    url: "https://example.com/v2/mcp", headers: { Authorization: "Bearer real", "X-Team": "web" }, enabled: false, pickyScope: "main",
  });

  await expect(mcp.replace("docs", JSON.stringify({ type: "sse", url: "https://example.com/sse" }))).rejects.toMatchObject({ code: "invalid" });
  await expect(mcp.replace("missing", JSON.stringify({ url: "https://example.com/mcp" }))).rejects.toMatchObject({ code: "notFound" });
});

it("cancels a browser sign-in in progress and closes its callback listener", async () => {
  let authorizationUrl: URL | undefined;
  const { admin: mcp } = await admin((url) => { authorizationUrl = new URL(url); });
  await mcp.add("docs", JSON.stringify({ url: await oauthServer() }), "all");

  const signIn = mcp.signIn("docs");
  await vi.waitFor(() => { expect(authorizationUrl).toBeDefined(); }, { timeout: 10_000 });
  const callbackPort = Number(new URL(authorizationUrl!.searchParams.get("redirect_uri")!).port);
  expect(await accepts(callbackPort)).toBe(true);

  mcp.cancelSignIn("docs");
  await expect(signIn).rejects.toMatchObject({ code: "cancelled" });
  expect(await accepts(callbackPort)).toBe(false);
  expect(() => { mcp.cancelSignIn("docs"); }).toThrow(expect.objectContaining({ code: "notFound" }));
});
