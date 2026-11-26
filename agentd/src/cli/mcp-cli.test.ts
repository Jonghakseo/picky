import { describe, expect, it } from "vitest";
import { registerMcpCommands } from "./mcp-cli.js";
import { runFakeCli, type FakeHandler } from "./__tests__/fake-cli-deps.js";

const completed = (ok = true): FakeHandler => (frame) => ({
  type: "mcpServerOperationCompleted",
  operation: frame.type === "removeMcpServer" ? "remove" : frame.type === "signInMcpServer" ? "signIn" : frame.type === "signOutMcpServer" ? "signOut" : "update",
  name: String(frame.name),
  ok,
  ...(ok ? {} : { errorCode: "notFound", errorMessage: `No MCP server named ${String(frame.name)}` }),
});
const listed: FakeHandler = () => ({ type: "mcpServerList", ok: true, configPath: "/mcp.json", servers: [{ name: "sentry" }], configErrors: [] });
const handlers = { removeMcpServer: completed(), updateMcpServer: completed(), signInMcpServer: completed(), signOutMcpServer: completed(), listMcpServers: listed };

describe("picky mcp-* server management", () => {
  it("removes a server only with --yes, and otherwise says what it would remove, or that there is no such server", async () => {
    const dry = await runFakeCli(registerMcpCommands, ["mcp-remove", "sentry"], handlers);
    expect(dry.frames).toEqual([{ type: "listMcpServers" }]);
    expect(dry.out).toContain("Would remove MCP server \"sentry\" from Pi's shared mcp.json");
    const missing = await runFakeCli(registerMcpCommands, ["mcp-remove", "sentyr"], handlers);
    expect(missing.failure).toEqual({ code: 1, message: 'No MCP server named "sentyr" in mcp.json' });
    expect(missing.out).toBe("");
    const missingJson = await runFakeCli(registerMcpCommands, ["mcp-remove", "sentyr", "--json"], handlers);
    expect(missingJson.failure?.code).toBe(1);
    expect(JSON.parse(missingJson.out)).toEqual({ schemaVersion: 1, name: "sentyr", removed: false, errorCode: "notFound", errorMessage: 'No MCP server named "sentyr" in mcp.json' });

    const removed = await runFakeCli(registerMcpCommands, ["mcp-remove", "sentry", "--yes", "--json"], handlers);
    expect(removed.frames).toEqual([{ type: "removeMcpServer", name: "sentry" }]);
    expect(JSON.parse(removed.out)).toMatchObject({ schemaVersion: 1, operation: "remove", name: "sentry", ok: true });
  });

  it("sends enable, disable, scope, and sign-in changes as the Hub does, with a long wait for a sign-in", async () => {
    const frames = [];
    for (const argv of [["mcp-enable", "s"], ["mcp-disable", "s"], ["mcp-scope", "s", "main"], ["mcp-login", "s"], ["mcp-logout", "s"]]) {
      const result = await runFakeCli(registerMcpCommands, argv, handlers);
      expect(result.failure, argv.join(" ")).toBeUndefined();
      frames.push(...result.frames);
      if (argv[0] === "mcp-login") expect(result.sendOptions[0]).toEqual({ timeoutMs: 300_000 });
    }
    expect(frames).toEqual([
      { type: "updateMcpServer", name: "s", enabled: true },
      { type: "updateMcpServer", name: "s", enabled: false },
      { type: "updateMcpServer", name: "s", pickyScope: "main" },
      { type: "signInMcpServer", name: "s" },
      { type: "signOutMcpServer", name: "s" },
    ]);
    expect((await runFakeCli(registerMcpCommands, ["mcp-scope", "s", "everyone"], handlers)).failure?.code).toBe(64);
  });

  it("opens no sign-in page for a request that began on the phone", async () => {
    const binding = { bindingId: "b", sessionId: "picky", piSessionId: "pi-1", generation: 0 };
    const remote = await runFakeCli(registerMcpCommands, ["mcp-login", "s"], { ...handlers, whoami: () => ({ type: "cliIdentity", identity: { schemaVersion: 1, kind: "picky", id: "picky", name: "Picky", status: "idle", cwd: null, createdAt: null, group: null, remote: true } }) }, { env: { PICKY_CLI_CONTEXT: JSON.stringify(binding), PI_SESSION_ID: "pi-1" } });
    expect(remote.failure).toEqual({ code: 1, message: "This request began on the phone, so it does not change what the Mac shows. The sign-in page was not opened." });
    expect(remote.frames.map((frame) => frame.type)).toEqual(["whoami"]);
  });

  it("fails with the daemon's reason when it refuses", async () => {
    const result = await runFakeCli(registerMcpCommands, ["mcp-disable", "nope"], { updateMcpServer: completed(false) });
    expect(result.error?.message).toBe("No MCP server named nope");
  });
});
