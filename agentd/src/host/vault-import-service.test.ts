/** Reading, reviewing, and carrying out an import against a Vault that holds real items and a value keeper that can fail. */
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PickyDatabase } from "./picky-db.js";
import type { VaultImportState } from "./vault-import-protocol.js";
import { HiddenText } from "./vault-import-hidden.js";
import { VaultImport } from "./vault-import-service.js";
import { VaultService } from "./vault-service.js";
import { VaultStore } from "./vault-store.js";

let folder: string;
let file: string;
let database: PickyDatabase;
let vault: VaultService;
/** The keeper: what it holds, which passwords it will not take, and whether it is there. */
let held: Map<string, string>;
let refused: Set<string>;
let isKeeperThere: boolean;
let batches: number[];
let states: VaultImportState[];
let trashed: string[];
let logged: string[];
let onKeep: () => void;
let current: VaultImport;

beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "picky-vault-import-"));
  file = path.join(folder, "Passwords.csv");
  database = new PickyDatabase(":memory:");
  vault = new VaultService({ store: new VaultStore(database) });
  held = new Map();
  refused = new Set();
  isKeeperThere = true;
  batches = [];
  states = [];
  trashed = [];
  logged = [];
  onKeep = () => undefined;
  current = new VaultImport({
    vault: {
      items: () => vault.snapshot().items,
      createItems: (drafts) => { batches.push(drafts.length); return vault.createItems(drafts); },
      removeItems: (itemIds) => vault.removeItems(itemIds),
      canKeepValues: () => isKeeperThere,
      readPassword: async (itemId) => {
        const password = held.get(itemId);
        if (password === undefined) throw new Error("missing");
        return new HiddenText(password);
      },
      keepPassword: async (itemId, password) => {
        onKeep();
        if (!isKeeperThere || refused.has(password.reveal())) throw new Error("refused");
        held.set(itemId, password.reveal());
      },
    },
    send: (state) => states.push(state),
    trash: async (each) => { trashed.push(each); return true; },
    log: (event, fields) => logged.push(JSON.stringify({ event, fields })),
  });
});
afterEach(async () => {
  vault.stop();
  database.close();
  await rm(folder, { recursive: true, force: true });
});

type Row = [url: string, username: string, password: string, name?: string];
const rows = (count: number, prefix = "s"): Row[] => Array.from({ length: count }, (_, index) => [`https://${prefix}${index}.example`, "me", `pw-${prefix}${index}`]);
const settled = () => vi.waitFor(() => {
  const last = states.at(-1)!;
  expect(["review", "unreadable", "done"]).toContain(last.kind);
  return last;
});
async function read(logins: Row[]) {
  await writeFile(file, `url,username,password,name\n${logins.map((row) => row.join(",")).join("\n")}\n`);
  states.length = 0;
  current.read(file);
  const state = await settled();
  if (state.kind !== "review") throw new Error(`not a review: ${state.kind}`);
  return state.review;
}
async function carryOut(options: Parameters<VaultImport["start"]>[0] = {}) {
  states.length = 0;
  current.start(options);
  const state = await settled();
  if (state.kind !== "done") throw new Error(`not done: ${state.kind}`);
  return state;
}
const login = (name: string, host: string, password?: string) => {
  const item = vault.createItem({ id: `id-${name}`, name, kind: "login", target: { hosts: [host], username: "me" } });
  if (password !== undefined) held.set(item.id, password);
  return item;
};
const itemNamed = (name: string) => vault.snapshot().items.find((item) => item.name === name)!;

describe("a review", () => {
  it("says what a file would do, and a password that cannot be read counts as changed", async () => {
    login("Same", "same.example", "one");
    login("Changed", "changed.example", "old");
    // parity: P25-030
    login("Unreadable", "unreadable.example");
    const review = await read([["https://same.example", "me", "one"], ["https://changed.example", "me", "new"], ["https://unreadable.example", "me", "x"], ["https://new.example", "me", "y"], ["http://plain.example", "me", "z"]]);
    expect(states.map(({ kind }) => kind)).toEqual(["reading", "review"]);
    expect(review).toEqual({
      fileName: "Passwords.csv", read: 5, added: 1, unchanged: 1,
      updates: { count: 2, logins: [{ name: "Changed", host: "changed.example", username: "me" }, { name: "Unreadable", host: "unreadable.example", username: "me" }] },
      skipped: { count: 1, logins: [{ site: "http://plain.example", username: "me", reason: "notHTTPS" }] },
    });
  });

  // parity: P24-117
  it("is not made of a file that is no table, is missing, is a folder, or is over 20 MB", async () => {
    await writeFile(file, "just,some,text\n1,2,3\n");
    const large = path.join(folder, "large.csv");
    const handle = await open(large, "w");
    await handle.write("url,password\nhttps://a.example,pw\n");
    await handle.truncate(20 * 1_024 * 1_024 + 1);
    await handle.close();
    for (const each of [file, path.join(folder, "gone.csv"), folder, large]) {
      states.length = 0;
      current.read(each);
      expect((await settled()).kind, each).toBe("unreadable");
    }
    expect(() => current.read("Passwords.csv")).toThrow("full path");
    expect(() => current.start({})).toThrow("nothing to import");
  });

  it("cannot be started without anyone to keep the passwords, and is still there when someone is", async () => {
    await read(rows(1));
    isKeeperThere = false;
    expect(() => current.start({})).toThrow("cannot be kept");
    isKeeperThere = true;
    expect((await carryOut()).outcome).toEqual({ created: 1, updated: 0, failed: 0 });
  });
});

describe("carrying out a plan", () => {
  // parity: P25-032, P25-033, P23-301
  it("adds new logins turned off with the review's settings and their source, and changes only the password of a kept one", async () => {
    const kept = login("Kept", "kept.example", "old");
    await read([["https://new.example", "me", "new-pw"], ["https://kept.example", "me", "changed-pw"]]);
    const { outcome, source } = await carryOut({ settings: { subject: "pickle", approval: "ask", askTimeoutSeconds: 60 } });
    expect({ outcome, source }).toEqual({ outcome: { created: 1, updated: 1, failed: 0 }, source: { kind: "file" } });
    const added = itemNamed("new.example");
    expect(added).toMatchObject({ enabled: false, subject: "pickle", approval: "ask", askTimeoutSeconds: 60, source: { kind: "file" }, target: { hosts: ["new.example"], username: "me" } });
    expect([held.get(added.id), held.get(kept.id)]).toEqual(["new-pw", "changed-pw"]);
    expect(itemNamed("Kept")).toEqual(kept);

    await read([["https://plain.example", "me", "pw"]]);
    await carryOut();
    expect(itemNamed("plain.example")).toMatchObject({ enabled: false, subject: "both", approval: "notify", notifySeconds: 5 });
  });

  // parity: P25-031
  it("goes in batches of 500 with progress from 0 to the end", async () => {
    await read(rows(1_201));
    expect((await carryOut()).outcome).toEqual({ created: 1_201, updated: 0, failed: 0 });
    expect(batches).toEqual([500, 500, 201]);
    const done = states.flatMap((state) => (state.kind === "writing" ? [state.done] : []));
    expect([done[0], done.at(-1)]).toEqual([0, 1_201]);
    expect(done).toEqual([...done].sort((one, other) => one - other));
    expect(held.size).toBe(1_201);
  });

  // parity: P25-034, P25-037
  it("counts a login the Vault refuses, one whose password is not taken, and an update of a removed item as failed, and goes on", async () => {
    login("Gone", "gone.example", "old");
    await read([...rows(3), ["https://taken.example", "me", "pw"], ["https://gone.example", "me", "new"]]);
    // Both changed after the review.
    vault.removeItem("id-Gone");
    held.delete("id-Gone");
    login("taken.example", "elsewhere.example");
    refused.add("pw-s1");
    expect((await carryOut()).outcome).toEqual({ created: 2, updated: 0, failed: 3 });
    // No item without its password, and no password without its item.
    expect(vault.snapshot().items.map(({ name }) => name).sort()).toEqual(["s0.example", "s2.example", "taken.example"]);
    expect([...held.values()].sort()).toEqual(["pw-s0", "pw-s2"]);
  });

  // parity: P25-035
  it("stops at a batch nobody keeps the passwords of, and leaves no item of it", async () => {
    await read(rows(1_100));
    let calls = 0;
    onKeep = () => { if ((calls += 1) > 530) isKeeperThere = false; };
    const { outcome } = await carryOut();
    expect(batches).toEqual([500, 500]);
    expect(outcome.created + outcome.failed).toBe(1_100);
    expect(outcome.created).toBe(530);
    expect(vault.snapshot().items.map(({ id }) => id).sort()).toEqual([...held.keys()].sort());
  });

  // parity: P24-127, P25-036
  it("stops before the next batch when the dialog closes, keeps what was made, and says nothing more", async () => {
    await read(rows(700));
    states.length = 0;
    current.start({});
    current.close();
    await vi.waitFor(() => expect(logged.some((line) => line.includes("vault import finished"))).toBe(true));
    expect(batches).toEqual([500]);
    expect([vault.snapshot().items.length, held.size]).toEqual([500, 500]);
    expect(states).toEqual([{ kind: "writing", done: 0, total: 700 }]);
    expect(trashed).toEqual([]);
    expect(() => current.start({})).toThrow("nothing to import");
  });

  // parity: P24-126
  it("moves the file to the trash unless told not to, only when nothing failed", async () => {
    await read(rows(1, "a"));
    expect(await carryOut()).toMatchObject({ isFileTrashed: true });
    await read(rows(1, "b"));
    expect(await carryOut({ trashesFile: false })).not.toHaveProperty("isFileTrashed");
    refused.add("pw-c1");
    await read(rows(2, "c"));
    expect(await carryOut()).not.toHaveProperty("isFileTrashed");
    expect(trashed).toEqual([file]);
  });

  // parity: P24-129
  it("logs and shows no password, whatever goes wrong", async () => {
    refused.add("pw-s1");
    await read([...rows(3), ["http://plain.example", "me", "pw-plain"], ["https://twice.example", "me", "pw-first"], ["https://twice.example", "me", "pw-second"]]);
    const review = JSON.stringify(states);
    await carryOut();
    isKeeperThere = true;
    expect(logged.length).toBeGreaterThan(0);
    expect(`${review}${JSON.stringify(states)}${logged.join()}`).not.toContain("pw-");
  });
});
