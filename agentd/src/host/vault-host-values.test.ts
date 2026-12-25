/**
 * The Vault on a Host without the Mac app: the Host keeps the values itself. Everything goes through the session endpoint, as the Windows
 * client sends it, or through the Vault service, as a daemon's link does; only the system's secret store, the browser, and the network
 * are stood in for.
 */
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SecretFolder } from "../platform/keychain.js";
import { FakeClient, FakeNetwork, FakeTopology, type FakeDaemon } from "./__tests__/session-testkit.js";
import { PickyDatabase } from "./picky-db.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";
import type { VaultBrowserPort } from "./vault-browser.js";
import { VaultHostValues } from "./vault-host-values.js";
import { VaultSnapshotEventSchema } from "./vault-protocol.js";
import { VaultService } from "./vault-service.js";
import { VaultStore } from "./vault-store.js";
import { parseVaultTotp, vaultTotpCode, type VaultTotp } from "./vault-totp.js";

const SECRET = "sekret-1f2e3d";
const KEY = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const NOW = Date.parse("2026-12-25T03:00:10.000Z");
const picture = (name: string): string => fileURLToPath(new URL(`./__tests__/otp-qr/${name}`, import.meta.url));

/** The system's store, in memory. */
class FakeFolder implements SecretFolder {
  readonly kept = new Map<string, string | undefined>();
  runs = 0;
  failure: Error | undefined;
  private async answer<T>(work: () => T): Promise<T> {
    await Promise.resolve();
    if (this.failure) throw this.failure;
    return work();
  }
  read(names: readonly string[]) { this.runs += 1; return this.answer(() => new Map(names.filter((name) => this.kept.has(name)).map((name) => [name, this.kept.get(name)] as const))); }
  write(secrets: ReadonlyMap<string, string>) { this.runs += 1; return this.answer(() => { for (const [name, secret] of secrets) this.kept.set(name, secret); }); }
  held(names: readonly string[]) { return this.answer(() => new Set(names.filter((name) => this.kept.has(name)))); }
  keepOnly(names: readonly string[]) { return this.answer(() => { const others = [...this.kept.keys()].filter((name) => !names.includes(name)); for (const name of others) this.kept.delete(name); return others.length; }); }
}

let root: string;
let database: PickyDatabase;
let vault: VaultService;
let folder: FakeFolder;
let holder: VaultHostValues;
let network: FakeNetwork;
let primary: FakeDaemon;
let endpoint: SessionEndpoint;
let logged: string[];
let requests: Array<string | null>;
let typed: string[];
let qr: string;
let onScreenshot: () => void;

const log = (event: string, fields?: object): void => { logged.push(JSON.stringify({ event, fields })); };
const browser = {
  pageUrl: async () => "https://github.com/settings",
  fill: async (_page: string, _uid: string, value: string) => { typed.push(value); },
  screenshot: async (_page: string, _uid: string | undefined, file: string) => { copyFileSync(qr, file); onScreenshot(); },
  click: async () => undefined,
  pressEnter: async () => undefined,
} as unknown as VaultBrowserPort;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "picky-host-values-"));
  logged = [];
  requests = [];
  typed = [];
  qr = picture("setup.png");
  onScreenshot = () => undefined;
  database = new PickyDatabase(":memory:");
  folder = new FakeFolder();
  open(true);
});
afterEach(() => {
  vault.stop();
  database.close();
  rmSync(root, { recursive: true, force: true });
});

/** A Host as it starts on this database, with or without a system store of its own. */
function open(keepsValues: boolean): void {
  vault = new VaultService({
    store: new VaultStore(database), log, browser, tmpDir: path.join(root, "tmp"), now: () => NOW,
    fetch: (async (_url: unknown, init?: RequestInit) => { requests.push(new Headers(init?.headers).get("authorization")); return new Response("{}"); }) as typeof fetch,
  });
  holder = new VaultHostValues({ vault, folder, log, now: () => NOW, attachGraceMs: 20 });
  if (keepsValues) vault.attachHostHolder(holder);
  const topology = new FakeTopology();
  network = new FakeNetwork();
  primary = network.addDaemon(1000);
  topology.setPrimary(1000);
  endpoint = new SessionEndpoint({ topology, connector: network.connector, directory: new SessionDirectory("host-test"), vault, log, timing: { backoff: { initialMs: 1, maxMs: 4 } } });
}

type Json = Record<string, unknown>;
let ids = 0;
async function connect(capabilities: string[], profile = "desktop") {
  const client = new FakeClient();
  const connection = endpoint.connect(client);
  const send = (type: string, fields: object = {}): string => {
    const id = `command-${(ids += 1)}`;
    connection.receive(JSON.stringify({ id, protocolVersion: "2026-08-25", type, ...fields }));
    return id;
  };
  const register = (names: string[], as = profile): void => { send("registerAppCapabilities", { capabilities: ["sessionProjectionV2", ...names], profile: as }); };
  /** What a command was answered with before its ack, or its error. */
  const ask = async (type: string, fields: object = {}): Promise<Json> => {
    const id = send(type, fields);
    const answers = (): Json[] => client.frames.filter((frame) => frame.commandId === id);
    await vi.waitFor(() => expect(answers().some((frame) => frame.type === "ack" || frame.type === "error")).toBe(true));
    return answers()[0]!;
  };
  register(capabilities);
  await network.quiesce();
  return { client, ask, register, snapshot: () => VaultSnapshotEventSchema.parse(client.framesOfType("vaultSnapshot").at(-1)) };
}
const page = () => connect(["vault", "vaultImport", "vaultHostValues"]);
const login = { id: "gh", name: "GitHub", kind: "login", target: { hosts: ["github.com"], username: "me" }, approval: "direct" };
const token = { id: "api", name: "API", kind: "token", target: { hosts: ["api.example"] }, approval: "direct" };
const requester = { externalTurn: false, hasUI: true };
const useToken = () => vault.begin("picky", requester, { route: "http", item: "API", method: "GET", url: "https://api.example/", callId: "call" });
const fillCode = () => vault.begin("picky", requester, { route: "browser", item: "GitHub", pageId: "1", callId: "fill", fields: { otp: "uid" } });
async function enroll(): Promise<unknown> {
  const asked = await vault.begin("picky", requester, { route: "otpEnroll", item: "GitHub", pageId: "1", callId: "enroll" });
  if (asked.status !== "needsApproval") throw new Error("not asked");
  return vault.resolve("picky", asked.ticketId, "once");
}
/** Everything that left the Host by the endpoint or the log. */
const outside = (...clients: FakeClient[]): string => JSON.stringify([clients.map((client) => client.sent), primary.current.frames, logged]);

describe("a Host that keeps the Vault's values", () => {
  // parity: P25-038, P25-050, P25-064
  it("takes an item with its value from a page, uses it, and gives the value to nobody", async () => {
    const [one, bystander] = [await page(), await page()];
    expect(await one.ask("createVaultItemWithValue", { item: token, value: SECRET })).toMatchObject({ type: "vaultCommandResult", item: { id: "api", enabled: true } });
    expect(await one.ask("createVaultItemWithValue", { item: login, value: `${SECRET} ` })).toMatchObject({ item: { id: "gh", enabled: true } });
    expect(folder.kept).toEqual(new Map([["api.token", SECRET], ["gh.password", `${SECRET} `]]));
    expect(await useToken()).toMatchObject({ status: "done" });
    expect(requests).toEqual([`Bearer ${SECRET}`]);
    // At no time did a list say that a value was missing.
    for (const frame of bystander.client.framesOfType("vaultSnapshot")) expect(frame).toMatchObject({ withoutValue: [] });
    expect(outside(one.client, bystander.client)).not.toContain(SECRET);
  });

  // parity: P25-040, P25-016, P23-295
  it("takes the item back when the store fails, and tells a missing value from an unreadable one", async () => {
    const { ask, client, snapshot } = await page();
    folder.failure = new Error(`store said ${SECRET}`);
    expect(await ask("createVaultItemWithValue", { item: token, value: SECRET })).toMatchObject({ type: "error", code: "vaultKeychainFailed" });
    expect(snapshot().items).toEqual([]);
    folder.failure = undefined;

    await ask("createVaultItem", { item: token });
    await expect(useToken()).rejects.toMatchObject({ code: "vaultValueMissing", message: expect.not.stringContaining("secret store") });
    folder.kept.set("api.token", undefined);
    await expect(useToken()).rejects.toMatchObject({ code: "vaultValueMissing", message: "The credential could not be read from Windows' secret store." });
    expect(outside(client)).not.toContain(SECRET);
  });

  // parity: P25-029, P25-031, P25-037, P24-129
  it("imports a file from start to end, and compares the passwords when it is imported again", async () => {
    const { ask, client, snapshot } = await page();
    const file = path.join(root, "Passwords.csv");
    const rows = (changed: string): string => `url,username,password\n${Array.from({ length: 120 }, (_, index) => `https://s${index}.example/,me,${index === 7 ? changed : `${SECRET}-${index}`}\n`).join("")}`;
    const state = (): Json => client.framesOfType("vaultImportUpdated").at(-1)!.state as Json;

    writeFileSync(file, rows(`${SECRET}-7`));
    await ask("readVaultImportFile", { path: file });
    await vi.waitFor(() => expect(state()).toMatchObject({ kind: "review", review: { added: 120 } }));
    folder.runs = 0;
    await ask("startVaultImport", { trashesFile: false });
    await vi.waitFor(() => expect(state()).toMatchObject({ kind: "done", outcome: { created: 120, updated: 0, failed: 0 } }));
    // One program for each group, not for each password.
    expect(folder.runs).toBe(5);
    expect(snapshot()).toMatchObject({ withoutValue: [], withoutOtp: [] });
    expect(folder.kept.size).toBe(120);

    writeFileSync(file, rows(`${SECRET}-new`));
    await ask("readVaultImportFile", { path: file });
    await vi.waitFor(() => expect(state()).toMatchObject({ kind: "review", review: { added: 0, unchanged: 119, updates: { count: 1 } } }));
    await ask("startVaultImport", { trashesFile: false });
    await vi.waitFor(() => expect(state()).toMatchObject({ kind: "done", outcome: { created: 0, updated: 1, failed: 0 } }));
    const seventh = snapshot().items.find(({ name }) => name === "s7.example")!;
    expect(folder.kept.get(`${seventh.id}.password`)).toBe(`${SECRET}-new`);
    expect(outside(client)).not.toContain(SECRET);
  });

  // parity: P25-009, P25-011, P25-026
  it("says which items have no value, and takes another value for one", async () => {
    const { ask, client, snapshot } = await page();
    // `createVaultItems` alone brings no value.
    await ask("createVaultItems", { items: [token, login] });
    await vi.waitFor(() => expect(snapshot()).toMatchObject({ withoutValue: ["api", "gh"], withoutOtp: [] }));
    expect(await ask("replaceVaultItemValue", { itemId: "api", value: ` ${SECRET}\n` })).toMatchObject({ type: "vaultHostValuesResult" });
    await ask("replaceVaultItemValue", { itemId: "gh", value: ` ${SECRET}` });
    expect(folder.kept).toEqual(new Map([["api.token", SECRET], ["gh.password", ` ${SECRET}`]]));
    await vi.waitFor(() => expect(snapshot().withoutValue).toEqual([]));

    folder.kept.delete("gh.password");
    expect(await ask("getVaultValuePresence")).toMatchObject({ withoutValue: ["gh"], withoutOtp: [] });
    expect(snapshot().withoutValue).toEqual(["gh"]);

    expect(await ask("replaceVaultItemValue", { itemId: "none", value: SECRET })).toMatchObject({ type: "error", code: "vaultNotFound" });
    expect(await ask("replaceVaultItemValue", { itemId: "api", value: " \n" })).toMatchObject({ type: "error", code: "vaultInvalid" });
    folder.failure = new Error(SECRET);
    expect(await ask("replaceVaultItemValue", { itemId: "api", value: SECRET })).toMatchObject({ type: "error", code: "vaultKeychainFailed" });
    expect(outside(client)).not.toContain(SECRET);
  });

  // parity: P25-024, P25-058, P25-062
  it("removes the values of removed items, and at the start those nobody knows", async () => {
    const { ask } = await page();
    await ask("createVaultItemWithValue", { item: token, value: SECRET });
    await ask("createVaultItemWithValue", { item: login, value: SECRET });
    await ask("registerVaultOtp", { itemId: "gh", key: KEY });
    expect([...folder.kept.keys()]).toEqual(["api.token", "gh.password", "gh.otp"]);
    await ask("removeVaultItem", { itemId: "gh" });
    await vi.waitFor(() => expect([...folder.kept.keys()]).toEqual(["api.token"]));

    vault.stop();
    folder.kept.set("left-by-a-crash.password", SECRET);
    open(true);
    await vi.waitFor(() => expect([...folder.kept.keys()]).toEqual(["api.token"]));
  });
});

describe("a store that does not do what it is told", () => {
  // parity: P24-104
  it("leaves the values that could not be removed, and goes on answering", async () => {
    const { ask, snapshot } = await page();
    await ask("createVaultItemWithValue", { item: token, value: SECRET });
    await ask("createVaultItemWithValue", { item: login, value: SECRET });
    folder.keepOnly = async () => { throw new Error("the file is in use"); };
    expect(await ask("removeVaultItem", { itemId: "gh" })).not.toMatchObject({ type: "error" });
    await vi.waitFor(() => expect(logged.some((line) => line.includes("vault values without an item stay"))).toBe(true));
    expect([snapshot().items.map(({ id }) => id), snapshot().withoutValue, folder.kept.has("gh.password")]).toEqual([["api"], [], true]);
    expect(await useToken()).toMatchObject({ status: "done" });
  });
});

describe("one-time codes on a Host that keeps the keys", () => {
  // parity: P25-010, P25-039, P25-043, P25-044, P25-045
  it("keeps the key a page brings, types the code of the moment, and drops the key with the code", async () => {
    const { ask, client, snapshot } = await page();
    await ask("createVaultItemWithValue", { item: login, value: SECRET });
    expect(await ask("registerVaultOtp", { itemId: "gh", key: ` ${KEY.toLowerCase()} ` })).toMatchObject({ type: "vaultHostValuesResult" });
    expect(snapshot()).toMatchObject({ items: [{ otp: { approval: "notify", notifySeconds: 5 } }], withoutOtp: [] });
    await ask("updateVaultItem", { itemId: "gh", patch: { otp: { approval: "direct" } } });
    await fillCode();
    expect(typed).toEqual([vaultTotpCode(parseVaultTotp(KEY) as VaultTotp, NOW).code]);

    folder.kept.delete("gh.otp");
    expect(await ask("getVaultValuePresence")).toMatchObject({ withoutOtp: ["gh"] });
    await ask("registerVaultOtp", { itemId: "gh", key: KEY });
    expect(snapshot()).toMatchObject({ items: [{ otp: { approval: "direct" } }], withoutOtp: [] });

    await ask("updateVaultItem", { itemId: "gh", patch: { otp: null } });
    await vi.waitFor(() => expect(folder.kept.has("gh.otp")).toBe(false));
    expect(outside(client)).not.toContain(KEY);
  });

  it.each([
    ["not a key!", "vaultOtpNotAKey"],
    [`otpauth://hotp/a?secret=${KEY}`, "vaultOtpNotTimeBased"],
    ["otpauth-migration://offline?data=x", "vaultOtpMigrationExport"],
    [`otpauth://totp/a?secret=${KEY}&digits=9`, "vaultOtpUnsupported"],
    ["otpauth://totp/a", "vaultOtpInvalidSecret"],
  ])("refuses %s with %s and keeps nothing", async (key, code) => {
    const { ask, client } = await page();
    await ask("createVaultItem", { item: login });
    expect(await ask("registerVaultOtp", { itemId: "gh", key })).toMatchObject({ type: "error", code });
    expect(folder.kept.size).toBe(0);
    expect(outside(client)).not.toContain(KEY);
  });

  // parity: P25-046, P25-047, P25-048, P23-302
  it("reads the key an agent registers from the picture of the tab, and tells the agent only who it is for", async () => {
    const { ask, client, snapshot } = await page();
    await ask("createVaultItemWithValue", { item: login, value: SECRET });
    qr = picture("web-address.png");
    await expect(enroll()).rejects.toMatchObject({ code: "vaultOtpUnsupported" });
    qr = fileURLToPath(import.meta.url);
    await expect(enroll()).rejects.toMatchObject({ code: "vaultOtpNoQr" });
    expect(folder.kept.has("gh.otp")).toBe(false);

    qr = picture("setup.png");
    expect(await enroll()).toEqual({ status: "done", enroll: { issuer: "Example Site", account: "me@example.com" } });
    expect(snapshot()).toMatchObject({ items: [{ otp: { approval: "notify" } }], withoutOtp: [] });
    // Past the time a key waits for its login.
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(parseVaultTotp(folder.kept.get("gh.otp")!)).toMatchObject({ issuer: "Example Site" });
    await expect(enroll()).rejects.toMatchObject({ code: "vaultOtpExists" });
    expect(outside(client)).not.toContain(KEY);
  });

  // parity: P25-049
  it("drops the key of a registration whose turn was stopped meanwhile", async () => {
    const { ask, snapshot } = await page();
    await ask("createVaultItemWithValue", { item: login, value: SECRET });
    const write = folder.write.bind(folder);
    folder.write = async (secrets) => { await write(secrets); vault.cancel("picky", "enroll"); };
    await expect(enroll()).rejects.toMatchObject({ code: "vaultChanged" });
    expect(folder.kept.has("gh.otp")).toBe(true);
    await vi.waitFor(() => expect(folder.kept.has("gh.otp")).toBe(false));
    expect(snapshot().items[0]).not.toHaveProperty("otp");
    expect(folder.kept.get("gh.password")).toBe(SECRET);
  });

  it("writes the text that hands the registration to an agent", async () => {
    const { ask } = await page();
    await ask("createVaultItems", { items: [token, login] });
    expect(await ask("getVaultOtpHandover", { itemId: "gh", language: "ko" })).toMatchObject({ text: expect.stringMatching(/"GitHub" \(site: github\.com\)[\s\S]*Reply language: Korean\.$/) });
    expect(await ask("getVaultOtpHandover", { itemId: "api", language: "en" })).toMatchObject({ type: "error", code: "vaultInvalid" });
  });
});

describe("showing a value to the user", () => {
  const reveal = { itemId: "api", purpose: "show", isUserVerified: true };

  // parity: P25-051
  it("gives it to the shell that verified the user, and to nobody else", async () => {
    const [one, shell] = [await page(), await connect(["vaultReveal"])];
    await one.ask("createVaultItemWithValue", { item: token, value: SECRET });
    expect(await shell.ask("revealVaultItemValue", reveal)).toMatchObject({ type: "vaultItemValue", itemId: "api", value: SECRET });
    expect(logged.at(-1)).toContain('"purpose":"show"');
    expect(outside(one.client)).not.toContain(SECRET);

    folder.kept.clear();
    expect(await shell.ask("revealVaultItemValue", reveal)).not.toHaveProperty("value");
    folder.kept.set("api.token", undefined);
    expect(await shell.ask("revealVaultItemValue", reveal)).toMatchObject({ type: "error", code: "vaultKeychainFailed" });
    expect(await shell.ask("revealVaultItemValue", { ...reveal, itemId: "none" })).toMatchObject({ type: "error", code: "vaultNotFound" });
  });

  it("refuses without the user verified, a page, a phone, and the command line, before the store is asked", async () => {
    const one = await page();
    await one.ask("createVaultItemWithValue", { item: token, value: SECRET });
    folder.runs = 0;
    const shell = await connect(["vaultReveal"]);
    expect(await shell.ask("revealVaultItemValue", { ...reveal, isUserVerified: false })).toMatchObject({ type: "error", code: "vaultUserCheckRequired" });
    expect(await shell.ask("revealVaultItemValue", { itemId: "api", purpose: "show" })).toMatchObject({ type: "error", code: "invalidCommand" });
    expect(await one.ask("revealVaultItemValue", reveal)).toMatchObject({ type: "error", code: "vaultRevealNotRegistered" });
    const phone = await connect(["vaultReveal", "vaultHostValues"], "core");
    for (const [type, fields] of [["revealVaultItemValue", reveal], ["replaceVaultItemValue", { itemId: "api", value: "x" }], ["registerVaultOtp", { itemId: "api", key: KEY }], ["getVaultValuePresence", {}]] as const) {
      expect(await phone.ask(type, fields), type).toMatchObject({ type: "error", code: "vaultHostValuesNotRegistered" });
    }
    expect(folder.runs).toBe(0);
    expect(folder.kept.get("api.token")).toBe(SECRET);
  });

  it("does not send it to a connection that stopped being the shell while the store was asked", async () => {
    const one = await page();
    await one.ask("createVaultItemWithValue", { item: token, value: SECRET });
    const shell = await connect(["vaultReveal"]);
    let answer!: () => void;
    const read = folder.read.bind(folder);
    const asked = vi.fn();
    folder.read = async (names) => { asked(); await new Promise<void>((resolve) => { answer = resolve; }); return read(names); };
    const revealed = shell.ask("revealVaultItemValue", reveal);
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    shell.register(["vault"]);
    answer();
    expect(await revealed).toMatchObject({ type: "error" });
    expect(outside(shell.client)).not.toContain(SECRET);
  });
});

describe("beside a client that keeps values", () => {
  it("asks that client and not the store, shows no value of its own, and takes over again when it leaves", async () => {
    const app = await connect(["vault", "vaultValues"]);
    const [other, shell] = [await page(), await connect(["vaultReveal"])];
    await app.ask("createVaultItem", { item: token });
    folder.runs = 0;
    const used = useToken();
    await vi.waitFor(() => expect(app.client.framesOfType("vaultValueRequested")).toHaveLength(1));
    const { requestId } = app.client.framesOfType("vaultValueRequested")[0]!;
    await app.ask("completeVaultValueRequest", { requestId, value: "from-the-app" });
    expect(await used).toMatchObject({ status: "done" });
    expect(requests).toEqual(["Bearer from-the-app"]);
    expect(folder.runs).toBe(0);
    expect(other.snapshot()).not.toHaveProperty("withoutValue");
    expect(await shell.ask("revealVaultItemValue", { itemId: "api", purpose: "copy", isUserVerified: true })).toMatchObject({ type: "error", code: "vaultAppUnavailable" });

    app.register(["vault"]);
    await network.quiesce();
    await other.ask("replaceVaultItemValue", { itemId: "api", value: SECRET });
    await useToken();
    expect(requests.at(-1)).toBe(`Bearer ${SECRET}`);
  });

  it("changes nothing where the Host keeps none, as beside the Mac app", async () => {
    vault.stop();
    open(false);
    const { ask, client, snapshot } = await connect(["vault", "vaultHostValues", "vaultReveal", "vaultList"]);
    expect(await ask("createVaultItemWithValue", { item: token, value: SECRET })).toMatchObject({ type: "error", code: "vaultAppUnavailable" });
    await ask("createVaultItem", { item: token });
    await expect(useToken()).rejects.toMatchObject({ code: "vaultAppUnavailable" });
    expect(Object.keys(client.framesOfType("vaultSnapshot").at(-1)!).sort()).toEqual(["grants", "id", "items", "notices", "protocolVersion", "revision", "timestamp", "type"]);
    expect(snapshot().items).toHaveLength(1);
    for (const [type, fields] of [["getVaultValuePresence", {}], ["replaceVaultItemValue", { itemId: "api", value: SECRET }], ["revealVaultItemValue", { itemId: "api", purpose: "show", isUserVerified: true }]] as const) {
      expect(await ask(type, fields), type).toMatchObject({ type: "error", code: expect.stringMatching(/NotRegistered$/) });
    }
    // Never handed on to a daemon either.
    expect(new Set(primary.current.frames.map(({ type }) => type))).toEqual(new Set(["registerAppCapabilities"]));
    expect(JSON.stringify(primary.current.frames)).not.toContain("vault");
  });
});

describe("a client that registers vaultList", () => {
  it("has the list and manages it, and is no screen for a use that waits", async () => {
    const list = await connect(["vaultList"]);
    expect(await list.ask("createVaultItem", { item: { ...token, approval: "notify" } })).toMatchObject({ type: "vaultCommandResult" });
    expect(list.snapshot().items).toHaveLength(1);
    await expect(useToken()).rejects.toMatchObject({ code: "vaultNeedsUser" });

    list.register(["vaultList", "vault"]);
    await network.quiesce();
    expect(vault.desktopClients).toBe(1);
    list.register(["vaultList"]);
    await network.quiesce();
    expect(vault.desktopClients).toBe(0);
    expect(await list.ask("updateVaultItem", { itemId: "api", patch: { enabled: false } })).toMatchObject({ type: "vaultCommandResult" });
    expect(list.snapshot().items).toMatchObject([{ enabled: false }]);
    list.register([]);
    await network.quiesce();
    expect(await list.ask("updateVaultItem", { itemId: "api", patch: { enabled: true } })).toMatchObject({ type: "error", code: "vaultNotRegistered" });
  });
});
