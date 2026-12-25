/** The Vault from a page to the Host that keeps its values, and to an agent that uses them (`testing/vault-host.ts`). */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectInProcess, type InProcessPage } from "./bridge/in-process";
import { ClientCore } from "./client-core";
import type { CommandArgs, CommandName, NewVaultItem } from "./page/protocol";
import { run, state } from "./testing/core-page";
import { until } from "./testing/fake-host";
import { FakeShell } from "./testing/fake-shell";
import { startVaultHost, type VaultHost } from "./testing/vault-host";

const SECRET = "sekret-1f2e3d";
const KEY = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const TOKEN: NewVaultItem = { kind: "token", name: "Deploy", approval: "direct", target: { hosts: ["api.example.com"], header: "Authorization", prefix: "Bearer " } };
const LOGIN: NewVaultItem = { kind: "login", name: "GitHub", approval: "direct", target: { hosts: ["github.com"], username: "me" } };
const REQUESTER = { externalTurn: false, hasUI: true };

let host: VaultHost;
let shell: FakeShell;
let core: ClientCore;
let page: InProcessPage;

beforeEach(async () => {
  host = await startVaultHost();
  shell = new FakeShell();
  core = new ClientCore({ supportDir: host.supportDir, shell, verifyHost: async () => true, systemLanguages: () => ["en"], presenter: { onUnacknowledged: () => {} }, timing: { noticeAcknowledgeMs: 150 } });
  page = connectInProcess(core);
  for (const topic of ["connection", "vaultItems", "vaultImport"] as const) page.client.subscribe(topic, () => {});
  core.start();
  await until("the Vault is listed", () => page.client.state("vaultItems")?.loaded === true && page.client.state("connection")?.status === "connected");
});
afterEach(async () => {
  await core.stop();
  await host.stop();
});

const vault = () => state(page, "vaultItems");
const refusal = async <N extends CommandName>(name: N, args: CommandArgs<N>) => {
  const outcome = await page.client.command(name, args);
  return outcome.ok ? "done" : outcome.error.code;
};
const add = async (item: NewVaultItem, value = SECRET) => (await run(page, "vaultItems.create", { item, value })).id;
const request = (sessionId = "picky") => host.vault.begin(sessionId, REQUESTER, { route: "http", item: "Deploy", method: "GET", url: "https://api.example.com/v1", callId: "call" });
const fillCode = () => host.vault.begin("picky", REQUESTER, { route: "browser", item: "GitHub", pageId: "1", callId: "fill", fields: { otp: "uid" } });

describe("a Vault whose values the Host keeps", () => {
  // parity: P23-299
  it("takes an item with its value, lets an agent use it, and shows the use", async () => {
    const itemId = await add(TOKEN, ` ${SECRET}\n`);
    expect(vault()).toMatchObject({ items: [{ id: itemId, name: "Deploy", enabled: true }], withoutValue: [], withoutOtp: [] });
    expect(await request()).toMatchObject({ status: "done" });
    expect(host.sent).toEqual([`Bearer ${SECRET}`]);
    expect((await run(page, "vaultItems.uses", { itemId })).uses).toMatchObject([{ itemName: "Deploy", requester: { kind: "main" }, target: "GET api.example.com/v1", approval: "direct", outcome: "used" }]);
    await until("the list says when it was used", () => vault().items[0]?.lastUsedAt !== undefined);

    await run(page, "vaultItems.update", { itemId, patch: { approval: "ask" } });
    const asked = await request("pickle-1");
    if (asked.status !== "needsApproval") throw new Error("not asked");
    await host.vault.resolve("pickle-1", asked.ticketId, "session");
    await until("the permission is listed", () => vault().grants.length === 1);
    expect(vault().grants).toMatchObject([{ itemId, sessionId: "pickle-1", secret: "primary" }]);
    expect(await request("pickle-1")).toMatchObject({ status: "done" });
    await run(page, "vaultItems.revokeGrant", { itemId, sessionId: "pickle-1" });
    expect(vault().grants).toEqual([]);
    expect(await request("pickle-1")).toMatchObject({ status: "needsApproval" });
    expect([page.received, host.logged].flat().join("")).not.toContain(SECRET);
  });

  // parity: P25-017
  it("leaves neither an item nor a value when the store or the Host refuses", async () => {
    host.folder.isBroken = true;
    expect(await refusal("vaultItems.create", { item: TOKEN, value: SECRET })).toBe("vaultKeychainFailed");
    expect(vault().items).toEqual([]);
    host.folder.isBroken = false;
    await add(TOKEN);
    expect(await refusal("vaultItems.create", { item: TOKEN, value: "another" })).toBe("vaultNameTaken");
    expect([vault().items.length, [...host.folder.kept.values()]]).toEqual([1, [SECRET]]);
  });

  // parity: P25-018, P25-019
  it("lets the next list decide about an item whose answer never came", async () => {
    const write = host.folder.write.bind(host.folder);
    for (const isKept of [true, false]) {
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      const asked = vi.fn();
      host.folder.write = async (secrets) => {
        asked();
        await held;
        if (!isKept) throw new Error("the store is broken");
        await write(secrets);
      };
      const name = isKept ? "Kept" : "Lost";
      const adding = page.client.command("vaultItems.create", { item: { ...TOKEN, name }, value: `${SECRET}-${name}` });
      await vi.waitFor(() => expect(asked).toHaveBeenCalled());
      core.reconnectHost();
      expect(await adding).toMatchObject({ ok: false, error: { code: "noAnswer", uncertain: true } });
      release();
      await until("the Vault is listed again", () => page.client.state("vaultItems")?.loaded === true && state(page, "connection").status === "connected");
      await vi.waitFor(() => expect(vault().items.map((item) => [item.name, item.enabled])).toEqual([["Kept", true]]));
      expect([...host.folder.kept.values()]).toEqual([`${SECRET}-Kept`]);
    }
  });

  // parity: P24-109, P25-061
  it("answers everything else while the secret store takes its time", async () => {
    const itemId = await add(TOKEN);
    const write = host.folder.write.bind(host.folder);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    host.folder.write = async (secrets) => { await held; await write(secrets); };
    let isDone = false;
    const replacing = page.client.command("vaultItems.replaceValue", { itemId, value: "another" }).then((outcome) => { isDone = true; return outcome; });
    await run(page, "vaultItems.update", { itemId, patch: { note: "meanwhile" } });
    expect((await run(page, "vaultItems.uses", {})).uses).toEqual([]);
    expect([vault().items[0]!.note, isDone]).toEqual(["meanwhile", false]);
    release();
    expect(await replacing).toMatchObject({ ok: true });
  });

  // parity: P25-002
  it("has the list for a page that opens long after the connection", async () => {
    await add(TOKEN);
    const late = connectInProcess(core);
    late.client.subscribe("vaultItems", () => {});
    expect(late.client.state("vaultItems")).toMatchObject({ loaded: true, items: [{ name: "Deploy" }] });
  });

  it("replaces a value, and says which are missing after it was asked to look", async () => {
    const [token, login] = [await add(TOKEN), await add(LOGIN)];
    await run(page, "vaultItems.replaceValue", { itemId: token, value: " another\n" });
    await request();
    expect(host.sent).toEqual(["Bearer another"]);
    expect(await refusal("vaultItems.replaceValue", { itemId: token, value: " \n" })).toBe("emptyValue");
    host.folder.kept.delete(`${login}.password`);
    await run(page, "vaultItems.checkValues", {});
    expect(vault().withoutValue).toEqual([login]);
    await run(page, "vaultItems.replaceValue", { itemId: login, value: " spaces stay " });
    await until("the warning is gone", () => vault().withoutValue?.length === 0);
    expect(host.folder.kept.get(`${login}.password`)).toBe(" spaces stay ");
  });

  it("imports a file, and tells what it already has when the file is read again", async () => {
    const file = join(host.supportDir, "logins.csv");
    await writeFile(file, `url,username,password\nhttps://shop.example/,me,${SECRET}-1\nhttps://mail.example/,me,${SECRET}-2\n`);
    const read = async () => {
      await run(page, "vaultImport.read", { path: file });
      await until("the review", () => state(page, "vaultImport").kind === "review");
      return state(page, "vaultImport");
    };
    expect(await read()).toMatchObject({ review: { added: 2, unchanged: 0 } });
    await run(page, "vaultImport.start", { settings: { subject: "both", approval: "notify", notifySeconds: 5 }, trashesFile: false });
    await until("it is done", () => state(page, "vaultImport").kind === "done");
    expect(state(page, "vaultImport")).toMatchObject({ outcome: { created: 2, updated: 0, failed: 0 } });
    expect([vault().items.map(({ enabled }) => enabled), vault().withoutValue]).toEqual([[false, false], []]);
    expect(await read()).toMatchObject({ review: { added: 0, unchanged: 2 } });
    expect(page.received.join("")).not.toContain(SECRET);
  });
});

describe("a login's one-time code", () => {
  // parity: P23-294, P25-043, P25-044, P25-045, P12-118
  it("comes from a key the user gave, keeps its settings when it is given again, and goes with its key", async () => {
    const itemId = await add(LOGIN);
    const link = `otpauth://totp/GitHub:me%40x.com?secret=${KEY}&issuer=GitHub&digits=8`;
    expect(await run(page, "vaultItems.readOtpKey", { key: link })).toEqual({ issuer: "GitHub", account: "me@x.com", digits: 8, period: 30 });
    expect([...host.folder.kept.keys()], "reading keeps nothing").toEqual([`${itemId}.password`]);
    await run(page, "vaultItems.registerOtp", { itemId, key: link });
    expect(vault().items[0]).toMatchObject({ otp: { approval: "notify", notifySeconds: 5 } });
    await run(page, "vaultItems.update", { itemId, patch: { otp: { approval: "direct" } } });
    expect(await fillCode()).toMatchObject({ status: "done" });
    expect(host.typed[0]).toMatch(/^\d{8}$/);

    host.folder.kept.delete(`${itemId}.otp`);
    await run(page, "vaultItems.checkValues", {});
    expect(vault().withoutOtp).toEqual([itemId]);
    await run(page, "vaultItems.registerOtp", { itemId, key: KEY.toLowerCase().replace(/(.{4})/g, "$1 ") });
    expect(vault()).toMatchObject({ items: [{ otp: { approval: "direct" } }] });
    expect(await fillCode()).toMatchObject({ status: "done" });

    await run(page, "vaultItems.update", { itemId, patch: { otp: null } });
    await until("the key is gone", () => !host.folder.kept.has(`${itemId}.otp`));
    expect([page.received, host.logged].flat().join("")).not.toContain(KEY);
  });

  it("is refused with a reason of its own for each thing that is no key, before and by the Host alike", async () => {
    const itemId = await add(LOGIN);
    const keys = ["not a key!", `otpauth://hotp/x?secret=${KEY}`, "otpauth-migration://offline?data=x", `otpauth://totp/x?secret=${KEY}&digits=9`, "otpauth://totp/x?secret=1"];
    const codes = ["vaultOtpNotAKey", "vaultOtpNotTimeBased", "vaultOtpMigrationExport", "vaultOtpUnsupported", "vaultOtpInvalidSecret"];
    for (const [index, key] of keys.entries()) expect([await refusal("vaultItems.readOtpKey", { key }), await refusal("vaultItems.registerOtp", { itemId, key })], key).toEqual([codes[index], codes[index]]);
  });

  // parity: P23-302
  it("can be registered by an agent from the page's QR code", async () => {
    await add(LOGIN);
    const asked = await host.vault.begin("picky", REQUESTER, { route: "otpEnroll", item: "GitHub", pageId: "1", callId: "enroll" });
    if (asked.status !== "needsApproval") throw new Error("not asked");
    expect(await host.vault.resolve("picky", asked.ticketId, "once")).toMatchObject({ status: "done", enroll: { issuer: expect.any(String) as string } });
    await until("the login has a code", () => (vault().items[0] as { otp?: object }).otp !== undefined);
    expect(vault().withoutOtp).toEqual([]);
  });

  // parity: P24-140
  it("is handed to the main agent as one line, or to a Pickle where only Pickles may use the login", async () => {
    const itemId = await add({ ...LOGIN, name: "G".repeat(80) });
    expect(await run(page, "vaultItems.handOverOtp", { itemId })).toEqual({ kind: "main" });
    const context = host.received.find(({ type }) => type === "routeTask")!.context as { source: string; transcript: string; displayTranscript: string };
    expect(context).toMatchObject({ source: "text", displayTranscript: `Hand over OTP setup for \u201c${"G".repeat(80)}\u201d` });
    expect(context.transcript).toContain("vault_otp_enroll");
    expect(context.transcript.trimEnd().endsWith("Reply language: English.")).toBe(true);
    await run(page, "vaultItems.update", { itemId, patch: { subject: "pickle" } });
    void page.client.command("vaultItems.handOverOtp", { itemId });
    await until("a Pickle is made", () => host.received.some(({ type }) => type === "createEmptyPickleSession"));
    expect(host.received.filter(({ type }) => type === "routeTask")).toHaveLength(1);
  });
});

describe("a stored value", () => {
  // parity: P25-051
  it("leaves the Host only after the system verified the user, each time anew", async () => {
    const itemId = await add(TOKEN);
    expect([await refusal("vaultItems.showValue", { itemId }), await refusal("vaultItems.copyValue", { itemId })]).toEqual(["userNotVerified", "userNotVerified"]);
    shell.fails = "This shell cannot do verifyUser.";
    expect(await refusal("vaultItems.showValue", { itemId })).toBe("userNotVerified");
    shell.fails = undefined;
    expect(page.received.join("")).not.toContain(SECRET);

    shell.isVerified = true;
    expect(await run(page, "vaultItems.showValue", { itemId })).toEqual({ value: SECRET });
    expect(shell.calls.filter(([name]) => name === "verifyUser").map(([, request]) => request)).toEqual([{ purpose: "show", itemName: "Deploy" }, { purpose: "copy", itemName: "Deploy" }, { purpose: "show", itemName: "Deploy" }]);
    const before = page.received.length;
    expect(await run(page, "vaultItems.copyValue", { itemId })).toEqual({ isCopied: true });
    expect([shell.secret, page.received.slice(before).join("").includes(SECRET)]).toEqual([SECRET, false]);

    host.folder.kept.clear();
    expect([await run(page, "vaultItems.showValue", { itemId }), await run(page, "vaultItems.copyValue", { itemId })]).toEqual([{}, { isCopied: false }]);
    expect(host.logged.join("")).not.toContain(SECRET);
  });
});

describe("a use that waits", () => {
  const wait = (seconds: number) => run(page, "vaultItems.update", { itemId: vault().items[0]!.id, patch: { approval: "notify", notifySeconds: seconds } });

  // parity: P23-296, P23-297
  it("fires when the user lets it, and not when they cancel, and one that asks can have a limit", async () => {
    await add(TOKEN);
    await wait(60);
    page.client.subscribe("vault", ({ notices }) => { for (const { id } of notices) void page.client.command("vault.acknowledgeNotice", { noticeId: id }); });
    for (const [action, outcome] of [["useNow", { status: "done" }], ["cancel", { status: "denied", reason: "cancelled" }]] as const) {
      const using = request();
      await until("it waits", () => state(page, "vault").notices.length === 1);
      await run(page, "vault.resolveNotice", { noticeId: state(page, "vault").notices[0]!.id, action });
      expect(await using).toMatchObject(outcome);
      expect(state(page, "vault").notices).toEqual([]);
    }
    expect(host.sent).toHaveLength(1);
    await run(page, "vaultItems.update", { itemId: vault().items[0]!.id, patch: { approval: "ask", askTimeoutSeconds: 10 } });
    expect(await request()).toMatchObject({ status: "needsApproval", prompt: { timeoutSeconds: 10 } });
  });

  it("is refused when no page showed it, while the list and an import under review stay", async () => {
    await add(TOKEN);
    const file = join(host.supportDir, "logins.csv");
    await writeFile(file, "url,username,password\nhttps://shop.example/,me,one\n");
    await run(page, "vaultImport.read", { path: file });
    await until("the review", () => state(page, "vaultImport").kind === "review");
    await wait(1);
    const lists: boolean[] = [];
    page.client.subscribe("vaultItems", ({ loaded }) => void lists.push(loaded));
    const [connections, itemId] = [host.received.filter(({ type }) => type === "registerAppCapabilities").length, vault().items[0]!.id];
    await expect(request()).rejects.toMatchObject({ code: "vaultNeedsUser" });
    expect(host.sent).toEqual([]);
    await run(page, "vaultItems.update", { itemId, patch: { note: "still here" } });
    expect(vault().items).toMatchObject([{ note: "still here" }]);
    // The Host ends an import with its connection.
    expect([lists.every(Boolean), state(page, "vaultImport").kind]).toEqual([true, "review"]);
    // It said so on the connection it had.
    await vi.waitFor(() => expect(host.received.filter(({ type }) => type === "registerAppCapabilities").length).toBe(connections + 1));
    await expect(request()).rejects.toMatchObject({ code: "vaultNeedsUser" });

    page.client.subscribe("vault", ({ notices }) => { for (const { id } of notices) void page.client.command("vault.acknowledgeNotice", { noticeId: id }); });
    await vi.waitFor(() => expect(host.received.filter(({ type }) => type === "registerAppCapabilities").length).toBe(connections + 2));
    expect(await request()).toMatchObject({ status: "done" });
  });
});
