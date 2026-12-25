/**
 * The Vault through the Host's session endpoint (docs/vault-implementation.md 7.1): a client that registers `vault` is kept up to
 * date and may send the management commands, the most recent desktop that registers `vaultValues` is the one asked for credential
 * values and the only one whose answer counts, and no daemon ever sees a Vault command, a Vault capability, or a value.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeClient, FakeNetwork, FakeTopology, type FakeDaemon } from "./__tests__/session-testkit.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import { PickyDatabase } from "./picky-db.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";
import { VaultService } from "./vault-service.js";
import { VaultStore } from "./vault-store.js";

const SECRET = "tok_live_9f8e7d6c5b4a";
const FAKE = "a-fake-value-from-another-client";

let database: PickyDatabase;
let vault: VaultService;
let topology: FakeTopology;
let network: FakeNetwork;
let primary: FakeDaemon;
let endpoint: SessionEndpoint;
let logged: string[];
let requestsSent: Array<{ url: string; authorization: string | null }>;

function open(withVault: boolean): void {
  endpoint = new SessionEndpoint({
    topology,
    connector: network.connector,
    directory: new SessionDirectory("host-test"),
    ...(withVault ? { vault } : {}),
    log: (event, fields) => { logged.push(JSON.stringify({ event, fields })); },
    timing: { backoff: { initialMs: 1, maxMs: 4 } },
  });
}

beforeEach(() => {
  database = new PickyDatabase(":memory:");
  logged = [];
  requestsSent = [];
  vault = new VaultService({
    store: new VaultStore(database),
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      requestsSent.push({ url: String(url), authorization: (init?.headers as Headers).get("authorization") });
      return new Response("{}");
    }) as typeof fetch,
  });
  topology = new FakeTopology();
  network = new FakeNetwork();
  primary = network.addDaemon(1000);
  topology.setPrimary(1000);
  open(true);
});
afterEach(() => {
  vault.stop();
  database.close();
});

const command = (id: string, type: string, fields: object = {}) => ({ id, protocolVersion: PROTOCOL_VERSION, type, ...fields });
const register = (id: string, capabilities: string[], profile: "desktop" | "core" = "desktop") => command(id, "registerAppCapabilities", { capabilities: ["sessionProjectionV2", ...capabilities], profile });
const item = (overrides: object = {}) => ({ id: "item-1", name: "Sentry API", kind: "token", target: { hosts: ["sentry.io"], header: "Authorization", prefix: "Bearer " }, approval: "direct", ...overrides });
const begin = (sessionId = "session-42", requester: object = {}) =>
  vault.begin(sessionId, { externalTurn: false, hasUI: true, ...requester }, { route: "http", item: "Sentry API", method: "GET", url: "https://sentry.io/api/0/", callId: "call-1" });

function connect(): { client: FakeClient; send: (frame: object) => void; value: () => Record<string, unknown> | undefined } {
  const client = new FakeClient();
  const connection = endpoint.connect(client);
  return { client, send: (frame) => connection.receive(JSON.stringify(frame)), value: () => client.framesOfType("vaultValueRequested").at(-1) };
}

describe("a client that registers vault", () => {
  it("is sent the snapshot and then every change, and the daemons never see either capability", async () => {
    const app = connect();
    app.send(register("r1", ["vault", "vaultValues"]));
    await network.quiesce();
    expect(app.client.framesOfType("vaultSnapshot")).toMatchObject([{ revision: 0, items: [], grants: [], notices: [] }]);
    const forwarded = primary.current.frames.find((frame) => frame.type === "registerAppCapabilities");
    expect(forwarded?.capabilities).not.toContain("vault");
    expect(forwarded?.capabilities).not.toContain("vaultValues");

    app.send(command("c1", "createVaultItem", { item: item() }));
    await network.quiesce();

    expect(app.client.frames.map((frame) => frame.type).filter((type) => type === "vaultCommandResult" || type === "ack")).toEqual(["vaultCommandResult", "ack"]);
    expect(app.client.framesOfType("vaultCommandResult")[0]).toMatchObject({ commandId: "c1", item: { id: "item-1", name: "Sentry API", enabled: true, approval: "direct" } });
    expect(app.client.framesOfType("vaultSnapshot").at(-1)).toMatchObject({ revision: 1, items: [{ id: "item-1" }] });
  });

  it("answers the commands itself: no daemon is sent one", async () => {
    const app = connect();
    app.send(register("r1", ["vault"]));
    await network.quiesce();
    app.send(command("c1", "createVaultItem", { item: item() }));
    app.send(command("c2", "updateVaultItem", { itemId: "item-1", patch: { enabled: false, askTimeoutSeconds: null } }));
    app.send(command("c3", "listVaultUses", { itemId: "item-1" }));
    app.send(command("c4", "revokeVaultGrant", { itemId: "item-1", sessionId: "none" }));
    app.send(command("c5", "resolveVaultNotice", { noticeId: "none", action: "cancel" }));
    app.send(command("c6", "removeVaultItem", { itemId: "item-1" }));
    await network.quiesce();

    const types = new Set(["createVaultItem", "updateVaultItem", "listVaultUses", "revokeVaultGrant", "resolveVaultNotice", "removeVaultItem"]);
    expect(primary.current.frames.filter((frame) => types.has(frame.type as string))).toEqual([]);
    expect(app.client.framesOfType("vaultCommandResult").map((frame) => frame.commandId)).toEqual(["c1", "c2", "c3", "c6"]);
    expect(new Map(app.client.framesOfType("error").map((frame) => [frame.commandId, frame.code]))).toEqual(new Map([["c4", "vaultNotFound"], ["c5", "vaultNotFound"]]));
  });

  it("turns a bad request into an error the app can read: a taken name, an unknown item, a malformed host", async () => {
    const app = connect();
    app.send(register("r1", ["vault"]));
    await network.quiesce();
    app.send(command("c1", "createVaultItem", { item: item() }));
    app.send(command("c2", "createVaultItem", { item: item({ id: "item-2", name: "SENTRY api" }) }));
    app.send(command("c3", "updateVaultItem", { itemId: "missing", patch: { enabled: false } }));
    app.send(command("c4", "createVaultItem", { item: item({ id: "item-3", name: "Bad", target: { hosts: ["https://sentry.io"] } }) }));
    await network.quiesce();

    expect(new Map(app.client.framesOfType("error").map((frame) => [frame.commandId, frame.code]))).toEqual(new Map([["c2", "vaultNameTaken"], ["c3", "vaultNotFound"], ["c4", "vaultInvalid"]]));
  });

  it("refuses the management commands from a client that did not register it", async () => {
    const stranger = connect();
    stranger.send(register("r1", ["inbox"]));
    await network.quiesce();
    stranger.send(command("c1", "createVaultItem", { item: item() }));
    stranger.send(command("c2", "listVaultUses", {}));
    await network.quiesce();

    expect(stranger.client.framesOfType("error").map((frame) => frame.code)).toEqual(["vaultNotRegistered", "vaultNotRegistered"]);
    expect(vault.snapshot().items).toEqual([]);
  });

  it("answers every Vault command with vaultUnavailable, and still takes the capability, when the Host has no Vault", async () => {
    open(false);
    const app = connect();
    app.send(register("r1", ["vault", "vaultValues"]));
    await network.quiesce();
    app.send(command("c1", "createVaultItem", { item: item() }));
    app.send(command("c2", "completeVaultValueRequest", { requestId: "x", value: SECRET }));
    await network.quiesce();

    expect(app.client.framesOfType("error").map((frame) => frame.code)).toEqual(["vaultUnavailable", "vaultUnavailable"]);
    expect(app.client.framesOfType("vaultSnapshot")).toEqual([]);
    expect(primary.current.frames.some((frame) => frame.type === "createVaultItem" || frame.type === "completeVaultValueRequest")).toBe(false);
    expect(primary.current.frames.find((frame) => frame.type === "registerAppCapabilities")?.capabilities).not.toContain("vaultValues");
  });
});

describe("the value provider", () => {
  async function useItem(): Promise<void> {
    vault.createItem({ id: "item-1", name: "Sentry API", kind: "token", target: { hosts: ["sentry.io"], header: "Authorization", prefix: "Bearer " }, approval: "direct" });
  }

  it("is asked for the item's value by id, and its answer is used for the request and nowhere else", async () => {
    await useItem();
    const app = connect();
    app.send(register("r1", ["vault", "vaultValues"]));
    await network.quiesce();

    const pending = begin();
    await expect.poll(() => app.value()).toMatchObject({ itemId: "item-1", field: "token" });
    app.send(command("v1", "completeVaultValueRequest", { requestId: app.value()!.requestId, value: SECRET }));

    await expect(pending).resolves.toMatchObject({ status: "done" });
    expect(requestsSent).toEqual([{ url: "https://sentry.io/api/0/", authorization: `Bearer ${SECRET}` }]);
    expect(app.client.framesOfType("ack").map((frame) => frame.commandId)).toContain("v1");
    // Nothing that went to a client or a log, and nothing a daemon saw, holds the value.
    expect([...app.client.sent, ...logged, ...primary.current.frames.map((frame) => JSON.stringify(frame))].filter((text) => text.includes(SECRET))).toEqual([]);
  });

  it("ignores a value from any other client: the pending request keeps waiting for the one that was asked", async () => {
    await useItem();
    const app = connect();
    app.send(register("r1", ["vault", "vaultValues"]));
    const other = connect();
    other.send(register("r2", ["vault"]));
    await network.quiesce();

    const pending = begin();
    await expect.poll(() => app.value()).toBeDefined();
    const { requestId } = app.value()!;
    other.send(command("x1", "completeVaultValueRequest", { requestId, value: FAKE }));
    await network.quiesce();

    expect(other.client.framesOfType("error")[0]).toMatchObject({ commandId: "x1", code: "vaultInvalid" });
    expect(requestsSent).toEqual([]);
    app.send(command("v1", "completeVaultValueRequest", { requestId, value: SECRET }));
    await expect(pending).resolves.toMatchObject({ status: "done" });
    expect(requestsSent[0]?.authorization).toBe(`Bearer ${SECRET}`);
    expect(logged.join("")).not.toContain(FAKE);
  });

  it("is the desktop that registered last, and a client that never registered vaultValues is not asked at all", async () => {
    await useItem();
    const first = connect();
    first.send(register("r1", ["vault", "vaultValues"]));
    const second = connect();
    second.send(register("r2", ["vault", "vaultValues"]));
    const bystander = connect();
    bystander.send(register("r3", ["vault"]));
    await network.quiesce();

    const pending = begin();
    await expect.poll(() => second.value()).toBeDefined();
    expect(first.value()).toBeUndefined();
    expect(bystander.value()).toBeUndefined();
    second.send(command("v1", "completeVaultValueRequest", { requestId: second.value()!.requestId, errorCode: "vaultValueMissing" }));
    await expect(pending).rejects.toMatchObject({ code: "vaultValueMissing" });
  });

  it("is never a phone: a core client's registration of vaultValues does not make it the one asked", async () => {
    await useItem();
    const phone = connect();
    phone.send(register("r1", ["vault", "vaultValues"], "core"));
    await network.quiesce();

    await expect(begin()).rejects.toMatchObject({ code: "vaultAppUnavailable" });
    expect(phone.value()).toBeUndefined();
  });

  it("stops being asked when its connection ends, and what it was asked fails", async () => {
    await useItem();
    const appClient = new FakeClient();
    const connection = endpoint.connect(appClient);
    connection.receive(JSON.stringify(register("r1", ["vault", "vaultValues"])));
    await network.quiesce();

    const pending = begin();
    await expect.poll(() => appClient.framesOfType("vaultValueRequested").length).toBe(1);
    connection.closed();
    await expect(pending).rejects.toMatchObject({ code: "vaultAppUnavailable" });
  });

  it("does not repeat any part of a malformed value frame in its error or in the log", async () => {
    const app = connect();
    app.send(register("r1", ["vault", "vaultValues"]));
    await network.quiesce();
    app.send(command("v1", "completeVaultValueRequest", { requestId: "r", value: { leak: SECRET } }));
    app.send(command("v2", "completeVaultValueRequest", { requestId: "r", value: SECRET, errorCode: "nope" }));
    await network.quiesce();

    const errors = app.client.framesOfType("error");
    expect(errors.map((frame) => frame.code)).toEqual(["vaultInvalid", "vaultInvalid"]);
    expect([...app.client.sent, ...logged].filter((text) => text.includes(SECRET))).toEqual([]);
  });
});

describe("a phone's connection", () => {
  it("is not a desktop for notices: a notify item cannot be used while only a phone has the Vault open", async () => {
    vault.createItem({ id: "item-1", name: "Sentry API", kind: "token", target: { hosts: ["sentry.io"], header: "Authorization", prefix: "Bearer " }, approval: "notify" });
    const phone = connect();
    phone.send(register("r1", ["vault"], "core"));
    await network.quiesce();
    await expect(begin()).rejects.toMatchObject({ code: "vaultNeedsUser" });

    const desktop = connect();
    desktop.send(register("r2", ["vault"]));
    await network.quiesce();
    const pending = begin();
    await expect.poll(() => vault.snapshot().notices.length).toBe(1);
    vault.resolveNotice(vault.snapshot().notices[0]!.id, "cancel");
    await expect(pending).resolves.toEqual({ status: "denied", reason: "cancelled" });
  });
});

describe("a session that is deleted", () => {
  it("loses its grants and its waiting approvals when the daemon acknowledges the deletion", async () => {
    vault.createItem({ id: "item-1", name: "Sentry API", kind: "token", target: { hosts: ["sentry.io"], header: "Authorization", prefix: "Bearer " }, approval: "ask" });
    const app = connect();
    app.send(register("r1", ["vault"]));
    await network.quiesce();
    const reader = { requestVaultValue: (requestId: string) => { queueMicrotask(() => vault.completeValueRequest(reader, { requestId, value: SECRET })); } };
    vault.attachValueProvider(reader);
    const granted = await begin();
    if (granted.status !== "needsApproval") throw new Error("expected a ticket");
    await vault.resolve("session-42", granted.ticketId, "session");
    const other = await begin("session-43");
    if (other.status !== "needsApproval") throw new Error("expected a ticket");
    const waiting = await begin("session-42", { externalTurn: true });
    if (waiting.status !== "needsApproval") throw new Error("expected a ticket");
    expect(vault.snapshot().grants).toHaveLength(1);

    app.send(command("d1", "deleteSession", { sessionId: "session-42" }));
    await network.quiesce();
    expect(vault.snapshot().grants).toHaveLength(1);
    primary.current.emit({ type: "ack", commandId: "d1" });
    await network.quiesce();

    expect(vault.snapshot().grants).toEqual([]);
    await expect(vault.resolve("session-42", waiting.ticketId, "once")).rejects.toMatchObject({ code: "vaultApprovalExpired" });
    await expect(vault.resolve("session-43", other.ticketId, "once")).resolves.toMatchObject({ status: "done" });
  });
});

describe("a web login through the endpoint (10.6)", () => {
  const OTP = "481516";
  const loginDraft = { id: "login-1", name: "GitHub", kind: "login", target: { hosts: ["github.com"], username: "me@example.com" }, approval: "direct" };

  // parity: P23-299
  it("creates a login, registers and removes its one-time code settings, and shows each grant's secret", async () => {
    const app = connect();
    app.send(register("r1", ["vault"]));
    await network.quiesce();
    app.send(command("c1", "createVaultItem", { item: loginDraft }));
    app.send(command("c2", "updateVaultItem", { itemId: "login-1", patch: { otp: { approval: "ask", notifySeconds: 5 } } }));
    await network.quiesce();
    expect(app.client.framesOfType("vaultSnapshot").at(-1)).toMatchObject({ items: [{ kind: "login", target: { username: "me@example.com" }, otp: { approval: "ask", notifySeconds: 5 } }] });

    app.send(command("c3", "updateVaultItem", { itemId: "login-1", patch: { otp: null } }));
    app.send(command("c4", "createVaultItem", { item: { ...loginDraft, id: "login-2", name: "Bare", target: { hosts: ["com"], username: "x" } } }));
    await network.quiesce();
    expect(app.client.framesOfType("vaultSnapshot").at(-1)?.items).toEqual([expect.not.objectContaining({ otp: expect.anything() })]);
    expect(app.client.framesOfType("error").map((frame) => [frame.commandId, frame.code])).toEqual([["c4", "vaultInvalid"]]);
  });

  it("asks the app for the password and then the code by field, and reads the code's life from the answer", async () => {
    vault.createItem({ id: "login-1", name: "GitHub", kind: "login", target: { hosts: ["github.com"], username: "me@example.com" }, approval: "direct" });
    vault.updateItem("login-1", { otp: { approval: "direct" } });
    const fills: string[] = [];
    vault.stop();
    vault = new VaultService({
      store: new VaultStore(database),
      browser: { pageUrl: async () => "https://github.com/login", fill: async (_page, _uid, value) => { fills.push(value); }, click: async () => undefined, pressEnter: async () => undefined, screenshot: async () => undefined },
    });
    open(true);
    const app = connect();
    app.send(register("r1", ["vault", "vaultValues"]));
    await network.quiesce();

    const pending = vault.begin("session-42", { externalTurn: false, hasUI: true }, { route: "browser", callId: "c", item: "GitHub", pageId: "3", fields: { password: "1_6", otp: "2_1" } });
    await expect.poll(() => app.value()).toMatchObject({ field: "password" });
    app.send(command("v1", "completeVaultValueRequest", { requestId: app.value()!.requestId, value: SECRET }));
    await expect.poll(() => app.client.framesOfType("vaultValueRequested").length).toBe(2);
    expect(app.value()).toMatchObject({ field: "otpCode", itemId: "login-1" });
    app.send(command("v2", "completeVaultValueRequest", { requestId: app.value()!.requestId, value: OTP, expiresInSeconds: 18 }));

    await expect(pending).resolves.toMatchObject({ status: "done", fill: { filled: ["password", "otp"] } });
    expect(fills).toEqual([SECRET, OTP]);
    expect([...app.client.sent, ...logged, ...primary.current.frames.map((frame) => JSON.stringify(frame))].filter((text) => text.includes(SECRET) || text.includes(OTP))).toEqual([]);
  });

  it("sends the enrollment to the value provider only, takes the answer from that connection only, and keeps nothing in the log", async () => {
    vault.createItem({ id: "login-1", name: "GitHub", kind: "login", target: { hosts: ["github.com"], username: "me@example.com" }, approval: "direct" });
    vault.stop();
    const tmp = mkdtempSync(path.join(tmpdir(), "relay-vault-"));
    vault = new VaultService({
      store: new VaultStore(database),
      tmpDir: tmp,
      browser: { pageUrl: async () => "https://github.com/settings/two_factor_authentication/setup", fill: async () => undefined, click: async () => undefined, pressEnter: async () => undefined, screenshot: async (_page, _uid, file) => { writeFileSync(file, "png"); } },
    });
    open(true);
    const app = connect();
    app.send(register("r1", ["vault", "vaultValues"]));
    const other = connect();
    other.send(register("r2", ["vault"]));
    await network.quiesce();

    const started = await vault.begin("picky", { externalTurn: false, hasUI: true }, { route: "otpEnroll", callId: "c", item: "GitHub", pageId: "3" });
    if (started.status !== "needsApproval") throw new Error("expected a ticket");
    const pending = vault.resolve("picky", started.ticketId, "once");
    await expect.poll(() => app.client.framesOfType("vaultOtpEnrollRequested").length).toBe(1);
    const asked = app.client.framesOfType("vaultOtpEnrollRequested")[0]!;
    expect(asked).toMatchObject({ itemId: "login-1", imagePath: expect.stringContaining(tmp) });
    expect(other.client.framesOfType("vaultOtpEnrollRequested")).toEqual([]);

    other.send(command("x1", "completeVaultOtpEnroll", { requestId: asked.requestId, issuer: "Fake" }));
    await network.quiesce();
    expect(other.client.framesOfType("error")[0]).toMatchObject({ commandId: "x1", code: "vaultInvalid" });
    app.send(command("e1", "completeVaultOtpEnroll", { requestId: asked.requestId, issuer: "GitHub", account: "me@example.com" }));

    await expect(pending).resolves.toEqual({ status: "done", enroll: { issuer: "GitHub", account: "me@example.com" } });
    expect(vault.snapshot().items[0]).toMatchObject({ otp: { approval: "notify", notifySeconds: 5 } });
    rmSync(tmp, { recursive: true, force: true });
  });

  it("refuses an enrollment answer that carries an error and a name, or no way to tell what it is", async () => {
    const app = connect();
    app.send(register("r1", ["vault", "vaultValues"]));
    await network.quiesce();
    app.send(command("e1", "completeVaultOtpEnroll", { requestId: "r", errorCode: "vaultOtpNoQr", issuer: "GitHub" }));
    app.send(command("e2", "completeVaultOtpEnroll", { requestId: "r", errorCode: "somethingElse" }));
    await network.quiesce();

    expect(app.client.framesOfType("error").map((frame) => frame.code)).toEqual(["vaultInvalid", "vaultInvalid"]);
  });

  // parity: P23-299
  it("takes back one secret's grant with revokeVaultGrant", async () => {
    vault.createItem({ id: "login-1", name: "GitHub", kind: "login", target: { hosts: ["github.com"], username: "me@example.com" }, approval: "ask" });
    const app = connect();
    app.send(register("r1", ["vault"]));
    await network.quiesce();
    app.send(command("g1", "revokeVaultGrant", { itemId: "login-1", sessionId: "session-42", secret: "otp" }));
    await network.quiesce();
    expect(app.client.framesOfType("error")[0]).toMatchObject({ commandId: "g1", code: "vaultNotFound" });
    app.send(command("g2", "revokeVaultGrant", { itemId: "login-1", sessionId: "session-42", secret: "bad" }));
    await network.quiesce();
    expect(app.client.framesOfType("error")[1]).toMatchObject({ commandId: "g2", code: "vaultInvalid" });
  });
});

describe("an import through the endpoint (11.4)", () => {
  const login = (n: number, overrides: object = {}) => ({
    id: `import-${n}`,
    name: `site${n}.example.com`,
    kind: "login",
    target: { hosts: [`site${n}.example.com`], username: "me@example.com" },
    enabled: false,
    ...overrides,
  });

  async function openApp(): Promise<ReturnType<typeof connect>> {
    const app = connect();
    app.send(register("r1", ["vault"]));
    await network.quiesce();
    return app;
  }

  // parity: P23-301
  it("creates the good ones in order, rejects the others by place, and sends one snapshot", async () => {
    vault.createItem({ id: "old", name: "Stored.example.com", kind: "login", target: { hosts: ["stored.example.com"], username: "me" } });
    const app = await openApp();
    const before = app.client.framesOfType("vaultSnapshot").length;
    app.send(command("i1", "createVaultItems", {
      items: [
        login(1),
        login(2, { name: " SITE1.example.com " }), // same name key as the item accepted before it
        login(3, { name: "stored.EXAMPLE.com" }), // the stored item's name
        login(4, { id: "old" }), // an id the store has
        login(5, { id: "import-1" }), // an id of an earlier element
        { id: "import-6", name: "bad", kind: "login", target: { hosts: ["https://bad.example.com"] } },
        "not an object",
        login(8),
      ],
    }));
    await network.quiesce();

    expect(app.client.framesOfType("vaultCommandResult").at(-1)).toMatchObject({
      commandId: "i1",
      created: ["import-1", "import-8"],
      rejected: [
        { index: 1, code: "vaultNameTaken" },
        { index: 2, code: "vaultNameTaken" },
        { index: 3, code: "vaultInvalid" },
        { index: 4, code: "vaultInvalid" },
        { index: 5, code: "vaultInvalid" },
        { index: 6, code: "vaultInvalid" },
      ],
    });
    expect(app.client.frames.filter((frame) => frame.type === "ack" && frame.commandId === "i1")).toHaveLength(1);
    const snapshots = app.client.framesOfType("vaultSnapshot");
    expect(snapshots.length - before).toBe(1);
    expect(new Map((snapshots.at(-1)?.items as Array<{ id: string; enabled: boolean }>).map((each) => [each.id, each.enabled]))).toEqual(new Map([["old", true], ["import-1", false], ["import-8", false]]));
    expect(app.client.framesOfType("error")).toEqual([]);
  });

  it("does not send a snapshot when nothing could be created, and still answers", async () => {
    vault.createItem({ id: "old", name: "Stored.example.com", kind: "login", target: { hosts: ["stored.example.com"], username: "me" } });
    const app = await openApp();
    const before = app.client.framesOfType("vaultSnapshot").length;
    app.send(command("i1", "createVaultItems", { items: [login(1, { name: "stored.example.com" }), { nope: true }] }));
    await network.quiesce();

    expect(app.client.framesOfType("vaultCommandResult").at(-1)).toMatchObject({ commandId: "i1", created: [], rejected: [{ index: 0, code: "vaultNameTaken" }, { index: 1, code: "vaultInvalid" }] });
    expect(app.client.framesOfType("vaultSnapshot")).toHaveLength(before);
  });

  it("creates none of them and says vaultWriteFailed when a write fails", async () => {
    // A trigger makes the third insert fail after two were written, so only the transaction can leave the table empty.
    database.db.exec("CREATE TRIGGER fail_import BEFORE INSERT ON vault_items WHEN NEW.id = 'import-3' BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    const app = await openApp();
    const before = app.client.framesOfType("vaultSnapshot").length;
    app.send(command("i1", "createVaultItems", { items: [login(1), login(2), login(3)] }));
    await network.quiesce();

    expect(app.client.framesOfType("error")).toMatchObject([{ commandId: "i1", code: "vaultWriteFailed" }]);
    expect(app.client.framesOfType("vaultCommandResult")).toEqual([]);
    expect(app.client.framesOfType("vaultSnapshot")).toHaveLength(before);
    expect(vault.snapshot().items).toEqual([]);
  });

  it("refuses the whole command for no items, more than 500, or a non-list", async () => {
    const app = await openApp();
    app.send(command("i0", "createVaultItems", { items: [] }));
    app.send(command("i1", "createVaultItems", { items: Array.from({ length: 501 }, (_, n) => login(n)) }));
    app.send(command("i2", "createVaultItems", { items: "nope" }));
    app.send(command("i3", "createVaultItems", {}));
    await network.quiesce();

    expect(app.client.framesOfType("error").map((frame) => [frame.commandId, frame.code])).toEqual([["i0", "vaultInvalid"], ["i1", "vaultInvalid"], ["i2", "vaultInvalid"], ["i3", "vaultInvalid"]]);
    expect(vault.snapshot().items).toEqual([]);
  });

  // parity: P23-301
  it("takes exactly 500 items", async () => {
    const app = await openApp();
    app.send(command("i1", "createVaultItems", { items: Array.from({ length: 500 }, (_, n) => login(n)) }));
    await network.quiesce();

    expect((app.client.framesOfType("vaultCommandResult").at(-1)?.created as string[]).length).toBe(500);
    expect(vault.snapshot().items).toHaveLength(500);
  });

  it("is refused from a client that did not register vault", async () => {
    const stranger = connect();
    stranger.send(command("i1", "createVaultItems", { items: [login(1)] }));
    await network.quiesce();

    expect(stranger.client.framesOfType("error")).toMatchObject([{ commandId: "i1", code: "vaultNotRegistered" }]);
    expect(vault.snapshot().items).toEqual([]);
  });
});

describe("removing several items through the endpoint (11.7)", () => {
  const login = (n: number) => ({ id: `import-${n}`, name: `site${n}.example.com`, kind: "login", target: { hosts: [`site${n}.example.com`], username: "me" }, enabled: false, source: { kind: "chrome", label: "개인" } });

  async function openApp(count: number): Promise<ReturnType<typeof connect>> {
    vault.createItems(Array.from({ length: count }, (_, n) => login(n + 1)));
    const app = connect();
    app.send(register("r1", ["vault"]));
    await network.quiesce();
    return app;
  }

  // parity: P23-301
  it("answers with the ids it removed in the order sent, skips the unknown, sends one snapshot, and no daemon sees it", async () => {
    const app = await openApp(3);
    const before = app.client.framesOfType("vaultSnapshot").length;
    app.send(command("d1", "removeVaultItems", { itemIds: ["import-2", "missing", "import-1", "import-2"] }));
    await network.quiesce();

    expect(app.client.framesOfType("vaultCommandResult").at(-1)).toMatchObject({ commandId: "d1", removed: ["import-2", "import-1"] });
    expect(app.client.frames.filter((frame) => frame.type === "ack" && frame.commandId === "d1")).toHaveLength(1);
    const snapshots = app.client.framesOfType("vaultSnapshot");
    expect(snapshots.length - before).toBe(1);
    expect((snapshots.at(-1)?.items as Array<{ id: string }>).map((each) => each.id)).toEqual(["import-3"]);
    expect(primary.current.frames.filter((frame) => frame.type === "removeVaultItems")).toEqual([]);
    expect(app.client.framesOfType("error")).toEqual([]);
  });

  it("answers with an empty list and sends no snapshot when nothing was there", async () => {
    const app = await openApp(1);
    const before = app.client.framesOfType("vaultSnapshot").length;
    app.send(command("d1", "removeVaultItems", { itemIds: ["missing"] }));
    await network.quiesce();

    expect(app.client.framesOfType("vaultCommandResult").at(-1)).toMatchObject({ commandId: "d1", removed: [] });
    expect(app.client.framesOfType("vaultSnapshot")).toHaveLength(before);
  });

  it("removes none and says vaultWriteFailed when a delete fails", async () => {
    const app = await openApp(3);
    database.db.exec("CREATE TRIGGER fail_remove BEFORE DELETE ON vault_items WHEN OLD.id = 'import-3' BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    app.send(command("d1", "removeVaultItems", { itemIds: ["import-1", "import-2", "import-3"] }));
    await network.quiesce();

    expect(app.client.framesOfType("error")).toMatchObject([{ commandId: "d1", code: "vaultWriteFailed" }]);
    expect(app.client.framesOfType("vaultCommandResult")).toEqual([]);
    expect(vault.snapshot().items).toHaveLength(3);
  });

  it("refuses no ids, more than 500, and a non-list; takes exactly 500", async () => {
    const app = await openApp(2);
    app.send(command("d0", "removeVaultItems", { itemIds: [] }));
    app.send(command("d1", "removeVaultItems", { itemIds: Array.from({ length: 501 }, (_, n) => `id-${n}`) }));
    app.send(command("d2", "removeVaultItems", { itemIds: "import-1" }));
    app.send(command("d3", "removeVaultItems", {}));
    app.send(command("d4", "removeVaultItems", { itemIds: Array.from({ length: 500 }, (_, n) => `id-${n}`) }));
    await network.quiesce();

    expect(app.client.framesOfType("error").map((frame) => [frame.commandId, frame.code])).toEqual([["d0", "vaultInvalid"], ["d1", "vaultInvalid"], ["d2", "vaultInvalid"], ["d3", "vaultInvalid"]]);
    expect(app.client.framesOfType("vaultCommandResult").at(-1)).toMatchObject({ commandId: "d4", removed: [] });
    expect(vault.snapshot().items).toHaveLength(2);
  });

});

describe("changing several items through the endpoint (12)", () => {
  const login = (n: number) => ({ id: `import-${n}`, name: `site${n}.example.com`, kind: "login", target: { hosts: [`site${n}.example.com`], username: "me" }, enabled: false, source: { kind: "chrome", label: "개인" } });

  async function openApp(count: number): Promise<ReturnType<typeof connect>> {
    vault.createItems(Array.from({ length: count }, (_, n) => login(n + 1)));
    const app = connect();
    app.send(register("r1", ["vault"]));
    await network.quiesce();
    return app;
  }

  // parity: P23-301
  it("answers with the ids it changed in the order sent, skips the unknown, sends one snapshot, and no daemon sees it", async () => {
    const app = await openApp(3);
    const before = app.client.framesOfType("vaultSnapshot").length;
    app.send(command("u1", "updateVaultItems", { itemIds: ["import-2", "missing", "import-1"], patch: { enabled: true, approval: "direct" } }));
    await network.quiesce();

    expect(app.client.framesOfType("vaultCommandResult").at(-1)).toMatchObject({ commandId: "u1", updated: ["import-2", "import-1"] });
    expect(app.client.frames.filter((frame) => frame.type === "ack" && frame.commandId === "u1")).toHaveLength(1);
    const snapshots = app.client.framesOfType("vaultSnapshot");
    expect(snapshots.length - before).toBe(1);
    expect((snapshots.at(-1)?.items as Array<{ id: string; enabled: boolean; approval: string }>).map((each) => [each.id, each.enabled, each.approval])).toEqual([["import-1", true, "direct"], ["import-2", true, "direct"], ["import-3", false, "notify"]]);
    expect(primary.current.frames.filter((frame) => frame.type === "updateVaultItems")).toEqual([]);
    expect(app.client.framesOfType("error")).toEqual([]);
  });

  it("refuses a patch with nothing in it, one that names a field of a single item, and a list of no ids", async () => {
    const app = await openApp(1);
    app.send(command("u0", "updateVaultItems", { itemIds: ["import-1"], patch: {} }));
    app.send(command("u1", "updateVaultItems", { itemIds: ["import-1"], patch: { enabled: true, name: "Renamed" } }));
    app.send(command("u2", "updateVaultItems", { itemIds: ["import-1"], patch: { otp: null } }));
    app.send(command("u3", "updateVaultItems", { itemIds: [], patch: { enabled: true } }));
    app.send(command("u4", "updateVaultItems", { itemIds: Array.from({ length: 501 }, (_, n) => `id-${n}`), patch: { enabled: true } }));
    await network.quiesce();

    expect(app.client.framesOfType("error").map((frame) => [frame.commandId, frame.code])).toEqual([["u0", "vaultInvalid"], ["u1", "vaultInvalid"], ["u2", "vaultInvalid"], ["u3", "vaultInvalid"], ["u4", "vaultInvalid"]]);
    expect(vault.snapshot().items).toMatchObject([{ name: "site1.example.com", enabled: false }]);
  });

});

describe("the CLI, which connects without registering (13)", () => {
  const login = (n: number) => ({ id: `import-${n}`, name: `site${n}.example.com`, kind: "login", target: { hosts: [`site${n}.example.com`], username: "me" }, enabled: false, source: { kind: "chrome", label: "개인" } });

  it("lists every item with its settings and gets no snapshot", async () => {
    vault.createItems([login(1), login(2)]);
    const cli = connect();
    cli.send(command("l1", "listVaultItems", {}));
    await network.quiesce();

    const result = cli.client.framesOfType("vaultCommandResult").at(-1);
    expect(result).toMatchObject({ commandId: "l1", items: [{ id: "import-1", name: "site1.example.com", enabled: false, subject: "both", approval: "notify", notifySeconds: 5 }, { id: "import-2" }] });
    expect(cli.client.frames.filter((frame) => frame.type === "ack" && frame.commandId === "l1")).toHaveLength(1);
    expect(cli.client.framesOfType("vaultSnapshot")).toEqual([]);
    expect(primary.current.frames.filter((frame) => frame.type === "listVaultItems")).toEqual([]);
  });

  it("changes the shared settings of several items, and the app's screen is told once", async () => {
    vault.createItems([login(1), login(2)]);
    const app = connect();
    app.send(register("r1", ["vault"]));
    await network.quiesce();
    const before = app.client.framesOfType("vaultSnapshot").length;
    const cli = connect();
    cli.send(command("u1", "updateVaultItems", { itemIds: ["import-1", "import-2"], patch: { enabled: true, subject: "pickle", approval: "notify", notifySeconds: 10 } }));
    await network.quiesce();

    expect(cli.client.framesOfType("vaultCommandResult").at(-1)).toMatchObject({ commandId: "u1", updated: ["import-1", "import-2"] });
    expect(cli.client.framesOfType("vaultSnapshot")).toEqual([]);
    expect(app.client.framesOfType("vaultSnapshot").length - before).toBe(1);
    expect(vault.snapshot().items).toMatchObject([{ enabled: true, subject: "pickle", approval: "notify", notifySeconds: 10 }, { enabled: true, subject: "pickle" }]);
  });

  it("does not make the CLI a screen: with no app attached, a use that would notify still has nobody to show it to", async () => {
    vault.createItems([login(1)]);
    const cli = connect();
    cli.send(command("l1", "listVaultItems", {}));
    await network.quiesce();

    expect(vault.desktopClients).toBe(0);
  });

  it("removes the items it names, and the app's screen is told once so it can drop their Keychain values", async () => {
    vault.createItems([login(1), login(2), login(3)]);
    const app = connect();
    app.send(register("r1", ["vault"]));
    await network.quiesce();
    const before = app.client.framesOfType("vaultSnapshot").length;
    const cli = connect();
    cli.send(command("d1", "removeVaultItems", { itemIds: ["import-1", "missing", "import-3"] }));
    await network.quiesce();

    expect(cli.client.framesOfType("vaultCommandResult").at(-1)).toMatchObject({ commandId: "d1", removed: ["import-1", "import-3"] });
    expect(cli.client.framesOfType("vaultSnapshot")).toEqual([]);
    const snapshots = app.client.framesOfType("vaultSnapshot");
    expect(snapshots.length - before).toBe(1);
    expect((snapshots.at(-1)?.items as Array<{ id: string }>).map((each) => each.id)).toEqual(["import-2"]);
  });

  describe("adding an item with its value (13.3)", () => {
    const VALUE = "cli-added-value-7d1f";
    const add = (id: string, fields: object = {}) => command(id, "createVaultItemWithValue", { item: item({ approval: "notify" }), value: VALUE, ...fields });
    async function openApp(): Promise<ReturnType<typeof connect>> {
      const app = connect();
      app.send(register("r1", ["vault", "vaultValues"]));
      await network.quiesce();
      return app;
    }
    const storeRequest = (app: ReturnType<typeof connect>) => app.client.framesOfType("vaultValueStoreRequested").at(-1);

    it("hands the value to the app only, and answers the CLI with the item once the app has kept it", async () => {
      const app = await openApp();
      const bystander = connect();
      bystander.send(register("r2", ["vault"]));
      const cli = connect();
      cli.send(add("a1"));
      await network.quiesce();

      expect(storeRequest(app)).toMatchObject({ itemId: "item-1", field: "token", value: VALUE });
      expect(cli.client.framesOfType("vaultCommandResult")).toEqual([]);
      app.send(command("s1", "completeVaultValueStore", { requestId: storeRequest(app)!.requestId }));
      await network.quiesce();

      expect(cli.client.framesOfType("vaultCommandResult").at(-1)).toMatchObject({ commandId: "a1", item: { id: "item-1", name: "Sentry API", enabled: true, approval: "notify" } });
      expect(cli.client.frames.filter((frame) => frame.type === "ack" && frame.commandId === "a1")).toHaveLength(1);
      expect(app.client.framesOfType("vaultSnapshot").at(-1)).toMatchObject({ items: [{ id: "item-1", enabled: true }] });
      // The value went to the value holder and nowhere else: not back to the CLI, not to another screen, not to a daemon, not to a log.
      const elsewhere = [cli.client.frames, bystander.client.frames, primary.current.frames, app.client.frames.filter((frame) => frame.type !== "vaultValueStoreRequested"), logged];
      expect(JSON.stringify(elsewhere)).not.toContain(VALUE);
    });

    it("says vaultAppUnavailable and creates nothing when no app holds the values", async () => {
      const cli = connect();
      cli.send(add("a1"));
      await network.quiesce();

      expect(cli.client.framesOfType("error")).toMatchObject([{ commandId: "a1", code: "vaultAppUnavailable" }]);
      expect(vault.snapshot().items).toEqual([]);
    });

    it("removes the item again when the app's Keychain refuses, and tells the CLI why", async () => {
      const app = await openApp();
      const cli = connect();
      cli.send(add("a1"));
      await network.quiesce();
      app.send(command("s1", "completeVaultValueStore", { requestId: storeRequest(app)!.requestId, errorCode: "vaultKeychainFailed" }));
      await network.quiesce();

      expect(cli.client.framesOfType("error")).toMatchObject([{ commandId: "a1", code: "vaultKeychainFailed" }]);
      expect(vault.snapshot().items).toEqual([]);
      expect(app.client.framesOfType("vaultSnapshot").at(-1)).toMatchObject({ items: [] });
    });

    it("does not take another connection's word that the value was kept", async () => {
      const app = await openApp();
      const cli = connect();
      cli.send(add("a1"));
      await network.quiesce();
      const stranger = connect();
      stranger.send(command("s1", "completeVaultValueStore", { requestId: storeRequest(app)!.requestId }));
      await network.quiesce();

      expect(stranger.client.framesOfType("error")).toMatchObject([{ commandId: "s1", code: "vaultInvalid" }]);
      expect(cli.client.framesOfType("vaultCommandResult")).toEqual([]);
      expect(vault.snapshot().items).toMatchObject([{ enabled: false }]);
    });

    it("refuses a frame that does not fit without repeating any of it", async () => {
      await openApp();
      const cli = connect();
      cli.send(add("a1", { value: "" }));
      cli.send(add("a2", { value: `${VALUE}${"x".repeat(16_384)}` }));
      cli.send(add("a3", { item: { ...item(), name: "" } }));
      await network.quiesce();

      const errors = cli.client.framesOfType("error");
      expect(errors.map((frame) => [frame.commandId, frame.code])).toEqual([["a1", "vaultInvalid"], ["a2", "vaultInvalid"], ["a3", "vaultInvalid"]]);
      expect(JSON.stringify([errors, logged])).not.toContain(VALUE);
      expect(vault.snapshot().items).toEqual([]);
    });
  });

  it("is still refused everything else: creating, the single-item commands, and reading the use log", async () => {
    vault.createItems([login(1)]);
    const cli = connect();
    cli.send(command("c1", "createVaultItem", { item: login(9) }));
    cli.send(command("c2", "removeVaultItem", { itemId: "import-1" }));
    cli.send(command("c3", "updateVaultItem", { itemId: "import-1", patch: { name: "Renamed" } }));
    cli.send(command("c4", "listVaultUses", {}));
    cli.send(command("c5", "createVaultItems", { items: [login(9)] }));
    await network.quiesce();

    expect(cli.client.framesOfType("error").map((frame) => [frame.commandId, frame.code])).toEqual([["c1", "vaultNotRegistered"], ["c2", "vaultNotRegistered"], ["c3", "vaultNotRegistered"], ["c4", "vaultNotRegistered"], ["c5", "vaultNotRegistered"]]);
    expect(vault.snapshot().items).toMatchObject([{ id: "import-1", name: "site1.example.com" }]);
  });
});
