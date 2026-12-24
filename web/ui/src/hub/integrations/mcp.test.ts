/** MCP servers: rows, errors, drafts, proposals and what is asked for them (`PickyHubMcpServersTests`). */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import { setLocale, t } from "../../i18n";
import { DONE } from "../plugins/shared/result";
import { configFileError, connectionError, isNotionServer, mcpRow, mcpState, runSummary, type McpProposal, type McpServer } from "./model/mcp";
import { formText, parsePasted, readForm, SECRET_MASK } from "./model/mcp-draft";
import { lacksSecret, manualText, proposalView } from "./model/mcp-proposal";
import { createMcp, isLate, proposalSince, requestMessage, type McpPort } from "./model/mcp-store";

beforeEach(() => {
  (globalThis as any).__STRINGS__ = hubStrings();
  setLocale("en");
});
afterEach(() => { vi.useRealTimers(); });

const flush = async (): Promise<void> => { for (let turn = 0; turn < 20; turn += 1) await Promise.resolve(); };
const server = (part: Partial<McpServer> = {}): McpServer => ({ name: "s", pickyScope: "all", enabled: true, exposure: "codemode", transport: "npx x", state: "connected", tools: [], usesOAuth: false, ...part });
const proposal = (part: Partial<McpProposal> = {}): McpProposal => ({ id: "p", name: "s", kind: "add", configJson: "{}", secrets: [], summary: "", createdAt: "2026-11-09T09:00:00.000Z", ...part });

describe("a server's row", () => {
  // parity: P09-151
  it("says in one line how it runs", () => {
    const run = (config: object) => runSummary(server({ configJson: JSON.stringify(config), transport: "raw" }));
    expect([run({ command: "docker", args: ["run", "-i", "--rm", "ghcr.io/github/github-mcp-server:latest"] }), run({ command: "npx", args: ["-y", "@sentry/mcp-server@1.2.3"] }), run({ command: "npx", args: ["-y"] }), run({ command: "node", args: ["."] }), run({ url: "https://mcp.linear.app/sse?x=1" }), run({})]).toEqual(["docker \u00b7 github-mcp-server", "npx \u00b7 mcp-server", "npx", "node", "mcp.linear.app", "raw"]);
    expect([runSummary(server({ transport: "https://a.b/mcp" })), runSummary(server({ transport: "uvx tool-x --flag" }))]).toEqual(["a.b", "uvx \u00b7 tool-x"]);
  });

  // parity: P09-152, P09-153, P09-155, P09-156
  it("offers what the server can do", () => {
    expect(mcpRow(server({ tools: ["a"], usesOAuth: true, configJson: "{}" }))).toMatchObject({ menu: ["viewTools", "scope", "signOut", "edit", "remove"], offersSignIn: false, isDimmed: false });
    expect(mcpRow(server()).scope).toBeUndefined();
    expect(mcpRow(server({ pickyScope: "main", state: "needs-auth", usesOAuth: true }))).toMatchObject({ scope: "Main agent only", offersSignIn: true, menu: ["scope", "remove"] });
    expect([mcpRow(server({ state: "needs-auth" })).offersSignIn, mcpRow(server({ enabled: false })).isDimmed, mcpRow(server({ state: "disabled" })).isDimmed]).toEqual([false, true, true]);
  });

  // parity: P09-150
  it("has a sign and words for each state, a newer daemon's included", () => {
    expect((["connected", "connecting", "needs-auth", "failed", "disconnected", "closed", "dreaming"] as any[]).map((state) => mcpState(server({ state, tools: ["a", "b"] })).text)).toEqual(["Connected \u00b7 2 tools", "Connecting", "Sign-in required", "Connection failed", "Disconnected", "Disconnected", "Disconnected"]);
  });

  // parity: P09-149
  it("is left to Notion's card by its address", () => {
    expect(["https://mcp.notion.com/mcp", "HTTPS://MCP.notion.com/mcp//", "https://mcp.notion.com/other"].map((transport) => isNotionServer(server({ transport })))).toEqual([true, true, false]);
  });

  // parity: P09-159
  it("reads a connection error in plain words and keeps the original", () => {
    expect(connectionError("spawn npx ENOENT")).toEqual({ summary: t("hub.mcp.error.npxMissing"), details: "spawn npx ENOENT" });
    expect(connectionError("Error: spawn /usr/local/bin/uvx ENOENT").summary).toBe(t("hub.mcp.error.commandMissing", "uvx"));
    expect(["HTTP 401", "Unauthorized", "port 4010 closed"].map((raw) => connectionError(raw).summary)).toEqual([t("hub.mcp.error.unauthorized"), t("hub.mcp.error.unauthorized"), t("hub.mcp.error.generic")]);
  });

  // parity: P09-160
  it("names the place in a broken file only when the parser did", () => {
    expect(["Unexpected token } in JSON at position 42", "bad (char 7)", "Unexpected end of JSON input"].map((raw) => configFileError(raw).summary)).toEqual([t("hub.mcp.configError.position", 42), t("hub.mcp.configError.position", 7), t("hub.mcp.configError.generic")]);
  });
});

describe("pasted text", () => {
  const entry = { command: "npx", args: ["x"] };
  const names = (name: string, value: unknown) => { const parsed = parsePasted(name, JSON.stringify(value)); return "servers" in parsed ? parsed.servers.map((one) => one.name) : parsed.error; };

  // parity: P09-178
  it("may be one entry or another app's block", () => {
    expect([names("mine", entry), names("", { mcpServers: { b: entry, a: { url: "https://x" }, note: 1 } }), names("", { servers: { vs: entry } }), names("", { x: entry }), names("mine", { mcpServers: { a: entry } }), names("mine", { a: entry, b: entry })]).toEqual([["mine"], ["a", "b"], ["vs"], ["x"], ["mine"], ["a", "b"]]);
  });

  // parity: P09-179
  it("is refused with what is wrong", () => {
    expect([parsePasted("a", " "), parsePasted("a", "{"), parsePasted("a", "[]"), parsePasted("", JSON.stringify(entry)), parsePasted("a", "{\"x\":1}")]).toEqual(["empty", "json", "json", "name", "noServer"].map((key) => ({ error: t(`hub.mcp.add.error.${key}`) })));
  });
});

describe("the edit form", () => {
  // parity: P09-181, P09-182
  it("keeps stored secrets and settings it does not show", () => {
    expect(readFileSync(path.join(process.cwd(), "src/domain/mcp-server-config.ts"), "utf8")).toContain(`"${SECRET_MASK}"`);
    const form = readForm(JSON.stringify({ command: "npx", args: ["-y", "x"], env: { TOKEN: SECRET_MASK, REGION: "eu" }, timeout: 5, exposure: "codemode" }))!;
    expect(form).toMatchObject({ isRemote: false, args: "-y\nx", env: [{ key: "REGION", value: "eu", isStored: false }, { key: "TOKEN", value: "", isStored: true }] });
    const saved = (part: object) => JSON.parse(formText({ ...form, ...part }));
    expect(saved({})).toEqual({ command: "npx", args: ["-y", "x"], env: { TOKEN: SECRET_MASK, REGION: "eu" }, timeout: 5, exposure: "codemode" });
    expect(saved({ args: " \n one \n", env: [{ ...form.env[1]!, value: "new" }, { id: 9, key: " ", value: "lost", isStored: false }] })).toMatchObject({ args: ["one"], env: { TOKEN: "new" } });
    expect(saved({ args: "", env: [] })).toEqual({ command: "npx", timeout: 5, exposure: "codemode" });
  });

  // parity: P09-183
  it("does not take text that is no JSON object", () => {
    expect([readForm("{"), readForm("[1]"), readForm("{\"url\":\"https://x\"}")?.isRemote]).toEqual([undefined, undefined, true]);
  });
});

describe("a proposal", () => {
  // parity: P09-168, P09-169
  it("says what it is, where it goes and how it signs in", () => {
    const view = (part: Partial<McpProposal>) => proposalView(proposal(part));
    expect([view({}).badge, view({ kind: "update" }).badge, view({ error: "x" }).badge]).toEqual(["Suggested Addition", "Suggested Change", "Couldn't Apply"]);
    expect(view({ configJson: "{\"command\":\"npx\",\"args\":[\"-y\",\"x\"]}" })).toMatchObject({ isRemote: false, target: "npx -y x", signsInWithBrowser: false });
    expect(view({ configJson: "{\"url\":\"https://x\"}" })).toMatchObject({ target: "https://x", signsInWithBrowser: true });
    expect(view({ configJson: "{\"url\":\"https://x\",\"headers\":{\"authorization\":\"y\"}}" }).signsInWithBrowser).toBe(false);
  });

  // parity: P09-170, P09-171
  it("lists a change in plain lines without a secret's value, and per key behind them", () => {
    const view = proposalView(proposal({
      kind: "update", secrets: [{ path: "env.TOKEN" }], previousConfigJson: JSON.stringify({ command: "npx", args: ["a"], env: { TOKEN: "old", REGION: "eu", GONE: "1" }, pickyScope: "all" }),
      configJson: JSON.stringify({ command: "npx", args: ["b"], env: { TOKEN: "new", REGION: "us" }, headers: { Key: SECRET_MASK }, timeout: 5, pickyScope: "main" }),
    }));
    expect(view.lines).toEqual(["Command: npx a \u2192 npx b", "Environment variable GONE: 1 (removed)", "Environment variable REGION: eu \u2192 us", `Environment variable TOKEN: ${SECRET_MASK} \u2192 ${SECRET_MASK}`, "Header Key: added", "timeout: 5 (added)"]);
    expect(view.changes.map(({ field }) => field)).toEqual(["args", "env.GONE", "env.REGION", "env.TOKEN", "headers.Key", "timeout"]);
    expect(proposalView(proposal({ kind: "update", previousConfigJson: "{\"command\":\"x\"}", configJson: "{\"url\":\"https://x\"}" })).lines[0]).toBe("Type: Runs on this Mac \u2192 Remote server");
    expect(proposalView(proposal({ previousConfigJson: "{\"command\":\"x\"}", configJson: "{\"command\":\"y\"}" })).lines).toEqual([]);
  });

  // parity: P09-172
  it("needs every secret for an addition; for a change an empty one keeps what is saved", () => {
    const secrets = [{ path: "env.A" }, { path: "env.B" }];
    expect([lacksSecret(proposal({ secrets }), { "env.A": "x", "env.B": " " }), lacksSecret(proposal({ secrets }), { "env.A": "x", "env.B": "y" }), lacksSecret(proposal({ secrets, kind: "update" }), {})]).toEqual([true, false, false]);
  });

  // parity: P09-176
  it("goes on by hand with the typed secrets, and never with the mask as a value", () => {
    const base = { configJson: JSON.stringify({ url: "https://x", headers: { Authorization: SECRET_MASK, Other: SECRET_MASK } }), secrets: [{ path: "headers.Authorization", template: "Bearer {secret}" }, { path: "headers.Other" }] };
    const headers = (part: Partial<McpProposal>, typed = {}) => JSON.parse(manualText(proposal({ ...base, ...part }), typed)).headers;
    expect(headers({}, { "headers.Authorization": " abc " })).toEqual({ Authorization: "Bearer abc", Other: "" });
    expect(headers({})).toEqual({ Authorization: "Bearer {secret}", Other: "" });
    expect(headers({ kind: "update" })).toEqual({ Authorization: SECRET_MASK, Other: SECRET_MASK });
  });

  // parity: P09-167
  it("answers a request when it was made after it, the newest first", () => {
    const list = [proposal({ id: "old", createdAt: "2026-11-09T08:00:00.000Z" }), proposal({ id: "new", createdAt: "2026-11-09T10:00:00.000Z" }), proposal({ id: "mid", name: "other", createdAt: "2026-11-09T09:30:00.000Z" })];
    const since = Date.parse("2026-11-09T09:00:00.000Z");
    expect([proposalSince(list, since)?.id, proposalSince(list, since, "other")?.id, proposalSince(list, since, "none")]).toEqual(["new", "mid", undefined]);
  });
});

describe("the list", () => {
  const world = () => {
    let servers = [server({ name: "a" }), server({ name: "b", pickyScope: "main" })];
    const port = {
      list: vi.fn(async (): Promise<any> => ({ ok: true, value: { servers, configErrors: [] } })), add: vi.fn(async (): Promise<any> => DONE), update: vi.fn(async (): Promise<any> => DONE), remove: vi.fn(async (): Promise<any> => DONE), signIn: vi.fn(async (): Promise<any> => DONE), cancelSignIn: vi.fn(), signOut: vi.fn(async (): Promise<any> => DONE),
      apply: vi.fn(async (): Promise<any> => ({ ok: true, value: { name: "a", needsSignIn: false, toolCount: 3 } })), dismiss: vi.fn(async (): Promise<any> => DONE), ask: vi.fn(async () => undefined), openFile: () => undefined,
    } satisfies McpPort;
    const clock = { now: Date.parse("2026-11-09T09:00:00.000Z") };
    return { port, clock, model: createMcp(port, () => clock.now), setServers: (next: McpServer[]) => { servers = next; } };
  };

  // parity: P09-161
  it("follows changes made elsewhere, once it has loaded", async () => {
    const { model, port, setServers } = world();
    model.changed();
    expect(port.list).not.toHaveBeenCalled();
    model.open();
    await flush();
    model.open();
    setServers([server({ name: "new" })]);
    model.changed();
    await flush();
    expect([port.list.mock.calls.length, model.state.value.servers.map(({ name }) => name)]).toEqual([2, ["new"]]);
  });

  // parity: P09-154
  it("changes a scope at once after the daemon took it, and holds the row meanwhile", async () => {
    const { model, port } = world();
    await model.refresh();
    const changing = model.setScope(model.state.value.servers[0]!, "main");
    expect(model.state.value.busy).toEqual(["a"]);
    await changing;
    expect([port.update.mock.calls, model.state.value.servers[0]!.pickyScope, model.state.value.busy]).toEqual([[["a", { pickyScope: "main" }]], "main", []]);
    port.update.mockResolvedValue({ ok: false, failure: { kind: "rejected", detail: "Locked." } });
    await model.setEnabled(model.state.value.servers[0]!, false);
    expect([model.state.value.servers[0]!.enabled, model.state.value.feedback]).toEqual([true, { text: "Couldn't change a. Locked.", isError: true }]);
  });

  // parity: P09-158
  it("takes a success back after five seconds and leaves an error", async () => {
    vi.useFakeTimers();
    const { model, port } = world();
    await model.refresh();
    await model.remove(model.state.value.servers[0]!);
    expect(model.state.value.feedback).toEqual({ text: "Removed a.", isError: false });
    vi.advanceTimersByTime(4_999);
    expect(model.state.value.feedback).toBeDefined();
    vi.advanceTimersByTime(1);
    expect(model.state.value.feedback).toBeUndefined();
    port.signOut.mockResolvedValue({ ok: false, failure: { kind: "disconnected" } });
    await model.signOut("b");
    vi.advanceTimersByTime(60_000);
    expect(model.state.value.feedback?.isError).toBe(true);
  });

  // parity: P09-156
  it("ends a cancelled sign-in without an error", async () => {
    const { model, port } = world();
    let end: (result: any) => void = () => undefined;
    port.signIn.mockImplementation(() => new Promise((resolve) => { end = resolve; }));
    const signing = model.signIn("a");
    model.cancelSignIn("b");
    model.cancelSignIn("a");
    expect([port.cancelSignIn.mock.calls, model.state.value.signingIn]).toEqual([[["a"]], "a"]);
    end({ ok: false, failure: { kind: "rejected", code: "cancelled", detail: "x" } });
    await signing;
    expect([model.state.value.feedback, model.state.value.signingIn]).toEqual([undefined, undefined]);
  });

  // parity: P09-164, P09-184, P11-260
  it("asks in the main conversation with an ordinary message", async () => {
    const { model, port } = world();
    await model.ask({ kind: "add", text: "connect Sentry" });
    expect(port.ask).toHaveBeenCalledWith(t("hub.mcp.ask.message.add", "connect Sentry"));
    expect(requestMessage({ kind: "edit", server: "a", text: "use eu" })).toBe(t("hub.mcp.ask.message.edit", "a", "use eu"));
    port.ask.mockRejectedValue(new Error("Busy."));
    expect(await model.ask({ kind: "add", text: "x" })).toBe("Couldn't send this to Picky. Busy.");
  });

  // parity: P09-166
  it("waits until a proposal comes or the user stops; one that comes later still shows", async () => {
    const { model, clock } = world();
    await model.ask({ kind: "add", text: "x" });
    expect([isLate(clock.now, clock.now + 179_999), isLate(clock.now, clock.now + 180_000)]).toEqual([false, true]);
    model.receiveProposals([proposal({ id: "old", createdAt: "2026-11-09T08:00:00.000Z" })]);
    expect(model.state.value.waitingSince).toBe(clock.now);
    model.receiveProposals([proposal({ id: "new", createdAt: "2026-11-09T09:01:00.000Z" })]);
    expect(model.state.value.waitingSince).toBeUndefined();
    await model.ask({ kind: "add", text: "x" });
    clock.now += 120_000;
    await model.ask({ kind: "add", text: "y" });
    model.stopWaiting();
    model.receiveProposals([proposal({ id: "late", createdAt: "2026-11-09T09:05:00.000Z" })]);
    expect([model.state.value.waitingSince, model.state.value.proposals.map(({ id }) => id)]).toEqual([undefined, ["late"]]);
  });

  // parity: P09-173, P09-175
  it("signs in right after applying when the server asks, and keeps it when that fails", async () => {
    const { model, port, setServers } = world();
    expect(await model.apply(proposal({ name: "a" }), { "env.A": "x", "env.B": " " }, "main")).toEqual({ kind: "connected", name: "a", toolCount: 3 });
    expect(port.apply).toHaveBeenCalledWith("p", { "env.A": "x" }, "main");
    port.apply.mockResolvedValue({ ok: true, value: { name: "a", needsSignIn: true, toolCount: 0 } });
    setServers([server({ name: "a", tools: ["x", "y"] })]);
    expect(await model.apply(proposal({ name: "a" }), {}, "all")).toEqual({ kind: "connected", name: "a", toolCount: 2 });
    port.signIn.mockResolvedValue({ ok: false, failure: { kind: "rejected", code: "cancelled", detail: "x" } });
    expect(await model.signInAgain("a")).toEqual({ kind: "needsSignIn", name: "a" });
    port.signIn.mockResolvedValue({ ok: false, failure: { kind: "rejected", detail: "Denied" } });
    expect(await model.signInAgain("a")).toEqual({ kind: "needsSignIn", name: "a", message: "Denied" });
  });

  // parity: P09-178, P09-179
  it("adds one server after the other and stops at the first that fails", async () => {
    const { model, port } = world();
    port.add.mockResolvedValueOnce(DONE).mockResolvedValueOnce({ ok: false, failure: { kind: "rejected", code: "duplicate", detail: "x" } });
    expect(await model.add(["a", "b", "c"].map((name) => ({ name, configJson: "{}" })), "all")).toBe(t("hub.mcp.add.error.duplicate", "b"));
    expect(port.add).toHaveBeenCalledTimes(2);
  });
});
