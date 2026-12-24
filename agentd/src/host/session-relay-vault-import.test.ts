/** An import through the Host's session endpoint: one client runs it, another keeps the passwords, and nobody else hears of it. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FakeClient, FakeNetwork, FakeTopology, type FakeDaemon } from "./__tests__/session-testkit.js";
import { PickyDatabase } from "./picky-db.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";
import { VaultService } from "./vault-service.js";
import { VaultStore } from "./vault-store.js";

let folder: string;
let file: string;
let database: PickyDatabase;
let vault: VaultService;
let network: FakeNetwork;
let primary: FakeDaemon;
let endpoint: SessionEndpoint;
let logged: string[];

beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "picky-relay-vault-import-"));
  file = path.join(folder, "Passwords.csv");
  logged = [];
  const log = (event: string, fields?: object): void => { logged.push(JSON.stringify({ event, fields })); };
  database = new PickyDatabase(":memory:");
  vault = new VaultService({ store: new VaultStore(database), log });
  const topology = new FakeTopology();
  network = new FakeNetwork();
  primary = network.addDaemon(1000);
  topology.setPrimary(1000);
  endpoint = new SessionEndpoint({ topology, connector: network.connector, directory: new SessionDirectory("host-test"), vault, log, timing: { backoff: { initialMs: 1, maxMs: 4 } } });
});
afterEach(() => {
  vault.stop();
  database.close();
  rmSync(folder, { recursive: true, force: true });
});

let ids = 0;
function connect(capabilities: string[], profile = "desktop") {
  const client = new FakeClient();
  const connection = endpoint.connect(client);
  const send = (type: string, fields: object = {}): string => {
    const id = `command-${(ids += 1)}`;
    connection.receive(JSON.stringify({ id, protocolVersion: "2026-08-25", type, ...fields }));
    return id;
  };
  send("registerAppCapabilities", { capabilities: ["sessionProjectionV2", ...capabilities], profile });
  return { client, send };
}
/** The app that keeps the passwords, answering as the Mac's does. */
function keeper(held: Map<string, string>) {
  const app = connect(["vaultValues"]);
  const answered = new Set<unknown>();
  const receive = app.client.send.bind(app.client);
  app.client.send = (text) => {
    receive(text);
    const { type, requestId, itemId, value } = JSON.parse(text) as Record<string, string>;
    if (answered.has(requestId)) return;
    answered.add(requestId);
    if (type === "vaultValueStoreRequested") {
      held.set(itemId!, value!);
      queueMicrotask(() => app.send("completeVaultValueStore", { requestId }));
    } else if (type === "vaultValueRequested") {
      const password = held.get(itemId!);
      queueMicrotask(() => app.send("completeVaultValueRequest", { requestId, ...(password === undefined ? { errorCode: "vaultValueMissing" } : { value: password }) }));
    }
  };
  return app;
}

it("reads, reviews, and imports a file for the client that asked, with the passwords going only to the app that keeps them", async () => {
  const kept = vault.createItem({ id: "kept", name: "Kept", kind: "login", target: { hosts: ["kept.example"], username: "me" } });
  const held = new Map([[kept.id, "secret-old"]]);
  keeper(held);
  const page = connect(["vault", "vaultImport"]);
  const bystander = connect(["vault"]);
  await network.quiesce();
  writeFileSync(file, "url,username,password\nhttps://kept.example,me,secret-new\nhttps://a.example,me,secret-a\n");

  const states = () => page.client.framesOfType("vaultImportUpdated").map(({ state }) => state as { kind: string });
  const readId = page.send("readVaultImportFile", { path: file });
  await vi.waitFor(() => expect(states().at(-1)).toMatchObject({ kind: "review", review: { fileName: "Passwords.csv", added: 1, updates: { count: 1 } } }));
  const startId = page.send("startVaultImport", { trashesFile: false });
  await vi.waitFor(() => expect(states().at(-1)).toEqual({ kind: "done", outcome: { created: 1, updated: 1, failed: 0 }, source: { kind: "file" } }));

  expect(page.client.framesOfType("ack").map(({ commandId }) => commandId)).toEqual(expect.arrayContaining([readId, startId]));
  const added = vault.snapshot().items.find(({ name }) => name === "a.example")!;
  expect(added.enabled).toBe(false);
  expect(Object.fromEntries(held)).toEqual({ kept: "secret-new", [added.id]: "secret-a" });
  expect(bystander.client.framesOfType("vaultImportUpdated")).toEqual([]);
  // An import is the user's own act, not a use by an agent.
  expect(vault.listUses({})).toEqual([]);
  expect(primary.current.frames.map(({ type }) => type)).not.toContain("readVaultImportFile");
  expect(`${page.client.sent.join()}${bystander.client.sent.join()}${primary.current.frames.map((frame) => JSON.stringify(frame)).join()}${logged.join()}`).not.toContain("secret-");
});

it("is refused to a phone and to a client that did not register it, before the file is looked at", async () => {
  const phone = connect(["vault", "vaultImport"], "core");
  const other = connect(["vault"]);
  await network.quiesce();
  writeFileSync(file, "url,password\nhttps://a.example,pw\n");
  for (const { client, send } of [phone, other]) {
    const id = send("readVaultImportFile", { path: file });
    await network.quiesce();
    expect(client.framesOfType("error")).toMatchObject([{ commandId: id, code: "vaultImportNotRegistered" }]);
    expect(client.framesOfType("vaultImportUpdated")).toEqual([]);
  }
});
