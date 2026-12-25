import { describe, expect, it } from "vitest";
import type { InProcessPage } from "../bridge/in-process";
import type { CommandArgs, CommandName, Topic } from "../page/protocol";
import { FAST, fakeHost, listed, run, settled, startCore, state } from "../testing/core-page";
import { until, type SentCommand } from "../testing/fake-host";
import { FakeShell } from "../testing/fake-shell";

const AT = "2026-12-01T00:00:00.000Z";
const login = (id: string, more: Record<string, unknown> = {}) => ({ id, kind: "login", name: id, enabled: false, subject: "both", approval: "notify", notifySeconds: 5, createdAt: AT, updatedAt: AT, target: { hosts: ["example.com"], username: "me" }, ...more });
const vault = (revision: number, items: unknown[], more: Record<string, unknown> = {}) => ({ type: "vaultSnapshot", revision, items, grants: [], notices: [], ...more });
const sentWithout = ({ id: _id, protocolVersion: _version, ...command }: SentCommand) => command;

/** A desktop client whose Host answers the given commands, before the ack. */
async function desktop(answers: Record<string, (command: SentCommand) => Record<string, unknown> | undefined> = {}, topics: Topic[] = [], timing = {}) {
  const host = await fakeHost();
  host.add({ id: "a" });
  const shell = new FakeShell();
  const page = startCore(host, { shell, presenter: { onUnacknowledged: () => {} }, timing: { ...FAST, ...timing } });
  host.answer = (command, reply) => {
    const event = answers[command.type]?.(command);
    if (event?.type === "error") {
      reply({ message: "no", ...event, commandId: command.id });
      return "handled";
    }
    if (event) reply({ commandId: command.id, ...event });
    return undefined;
  };
  for (const topic of topics) page.client.subscribe(topic, () => {});
  await listed(page);
  return { host, shell, page };
}
const refusal = async <N extends CommandName>(page: InProcessPage, name: N, args: CommandArgs<N>) => {
  const outcome = await page.client.command(name, args);
  return outcome.ok ? "done" : outcome.error.code;
};

describe("statistics", () => {
  const snapshot = { generatedAt: AT, records: [], usageSamples: [], pendingClassificationCount: 0, classificationEnabled: true };

  it("asks the daemon and hands on its answer, or its words when it could not", async () => {
    let failure: string | undefined;
    const statistics = () => (failure === undefined ? { type: "hubStatisticsResult", ok: true, snapshot } : { type: "hubStatisticsResult", ok: false, errorMessage: failure });
    const limits = { checkedAt: AT, providers: [] };
    const { host, page } = await desktop({ getHubStatistics: statistics, resetHubStatistics: statistics, configureHubStatistics: statistics, getUsageLimits: () => ({ type: "usageLimitsResult", ok: true, errorMessage: null, snapshot: limits }), listMainAgentModels: () => ({ type: "mainAgentModelsSnapshot", commandId: undefined, models: [] }) });
    expect(await run(page, "main.models", {})).toEqual({ models: [] });
    expect(await run(page, "statistics.read", {})).toEqual(snapshot);
    expect(await run(page, "statistics.reset", {})).toEqual(snapshot);
    expect(await run(page, "statistics.configure", { classificationEnabled: false })).toEqual(snapshot);
    expect(host.commandsOf("configureHubStatistics").map(sentWithout)).toEqual([{ type: "configureHubStatistics", classificationEnabled: false }]);
    expect(await run(page, "usage.limits", { force: true })).toEqual(limits);
    expect(host.commandsOf("getUsageLimits")[0]).toMatchObject({ force: true });
    failure = "the history cannot be read";
    expect(await page.client.command("statistics.read", {})).toEqual({ ok: false, error: { code: "statisticsFailed", message: failure, uncertain: false } });
  });
});

describe("what people do with Picky", () => {
  const ledger = (activity: unknown, earned: unknown = {}) => ({ type: "hubActivitySnapshot", revision: 1, seeded: false, activity, earned });

  it("shows the Host's counts and medals, also while the Host is away", async () => {
    const { host, page } = await desktop({}, ["hubActivity"]);
    expect(state(page, "hubActivity")).toEqual({ loaded: false, days: {}, earned: {} });
    host.broadcast(ledger({ mainMessage: { "2026-11-05": 1 } }, { "hello.1": 5 }));
    await until("they arrived", () => state(page, "hubActivity").loaded);
    host.broadcast(ledger({ mainMessage: { "2026-11-05": 2 } }, { "hello.1": 5 }));
    await until("the next message was counted", () => state(page, "hubActivity").days.mainMessage?.["2026-11-05"] === 2);
    await host.unpublish();
    host.dropClients();
    await until("the connection is lost", () => state(page, "connection").status !== "connected");
    expect(state(page, "hubActivity").earned).toEqual({ "hello.1": 5 });
  });

  // parity: P07-156, P20-217
  it("reports what only this client sees, once it was delivered and only to a Host that counts", async () => {
    const answers: Parameters<typeof desktop>[0] = {};
    const { host, page } = await desktop(answers);
    await run(page, "quickInput.submit", { text: "before the Host counts" });
    host.broadcast(ledger({}));
    await settled(page);
    await run(page, "quickInput.submit", { text: "hello" });
    await run(page, "session.send", { sessionId: "a", kind: "followUp", text: "three comments", reviewComments: 3 });
    await run(page, "session.send", { sessionId: "a", kind: "followUp", text: "no review" });
    answers.routeTask = () => ({ type: "error", code: "refused" });
    answers.followUp = answers.routeTask;
    expect(await refusal(page, "quickInput.submit", { text: "not delivered" })).toBe("refused");
    expect(await refusal(page, "session.send", { sessionId: "a", kind: "followUp", text: "not delivered", reviewComments: 2 })).toBe("refused");
    await settled(page);
    expect(host.commandsOf("recordHubActivity").map(sentWithout)).toEqual([
      { type: "recordHubActivity", activity: "quickInput", count: 1 },
      { type: "recordHubActivity", activity: "reviewComment", count: 3 },
    ]);
  });
});

describe("the Vault's list", () => {
  // parity: P25-001, P25-003, P25-004, P25-005, P25-006, P25-008
  it("is the Host's newest one, without kinds this build does not know, and is gone with the connection", async () => {
    const { host, page } = await desktop({}, ["vaultItems"]);
    expect(state(page, "vaultItems").loaded).toBe(false);
    const grant = { itemId: "b", sessionId: "a", secret: "primary", createdAt: AT };
    host.broadcast(vault(4, [login("b"), { id: "x", kind: "passkey" }, login("a")], { grants: [grant] }));
    await until("it arrived", () => state(page, "vaultItems").loaded);
    host.broadcast(vault(3, []));
    await settled(page);
    expect(state(page, "vaultItems")).toMatchObject({ items: [{ id: "b" }, { id: "a" }], grants: [grant] });
    await host.unpublish();
    host.dropClients();
    await until("it is gone", () => !state(page, "vaultItems").loaded);
    expect(state(page, "vaultItems")).toEqual({ loaded: false, items: [], grants: [] });
  });

  it("sends a page only what changed of a long list", async () => {
    const { host, page } = await desktop({}, ["vaultItems"]);
    const items = Array.from({ length: 500 }, (_, index) => login(`item-${index}`));
    host.broadcast(vault(1, items));
    await until("it arrived", () => state(page, "vaultItems").items.length === 500);
    const before = page.received.length;
    host.broadcast(vault(2, [login("new"), ...items.slice(0, 250), ...items.slice(251)].map((item) => (item.id === "item-7" ? { ...item, enabled: true } : item))));
    await until("the change arrived", () => state(page, "vaultItems").items[0]?.id === "new");
    expect(state(page, "vaultItems").items.filter(({ enabled }) => enabled).map(({ id }) => id)).toEqual(["item-7"]);
    const patch = page.received.slice(before).join("");
    expect(patch).not.toContain("item-400");
  });

  // parity: P25-014, P25-015, P25-053, P25-054
  it("passes a change on, makes the id of a new item, and trims a token but no password", async () => {
    const use = { id: 1, itemId: "i" };
    const { host, page } = await desktop({ listVaultUses: () => ({ type: "vaultCommandResult", uses: [use] }) });
    const token = { kind: "token" as const, name: "T", target: { hosts: [], header: "Authorization", prefix: "Bearer " } };
    const { id } = await run(page, "vaultItems.create", { item: token, value: " abc\n" });
    await run(page, "vaultItems.create", { item: { kind: "login", name: "L", target: { hosts: ["example.com"], username: "me" } }, value: " pass " });
    expect(host.commandsOf("createVaultItemWithValue").map(sentWithout)).toMatchObject([{ item: { ...token, id }, value: "abc" }, { item: { name: "L" }, value: " pass " }]);
    expect(await refusal(page, "vaultItems.create", { item: token, value: " \n" })).toBe("emptyValue");
    expect(host.commandsOf("createVaultItemWithValue")).toHaveLength(2);
    await run(page, "vaultItems.update", { itemId: "i", patch: { enabled: true, note: null } });
    await run(page, "vaultItems.remove", { itemId: "i" });
    await run(page, "vaultItems.revokeGrant", { itemId: "i", sessionId: "a", secret: "otp" });
    expect(await run(page, "vaultItems.uses", { itemId: "i", limit: 50 })).toEqual({ uses: [use] });
    expect(host.commands.slice(-4).map(sentWithout)).toEqual([
      { type: "updateVaultItem", itemId: "i", patch: { enabled: true, note: null } },
      { type: "removeVaultItem", itemId: "i" },
      { type: "revokeVaultGrant", itemId: "i", sessionId: "a", secret: "otp" },
      { type: "listVaultUses", itemId: "i", limit: 50 },
    ]);
  });

  it("says that nobody kept a value, and never repeats the value", async () => {
    const { page } = await desktop({ createVaultItemWithValue: () => ({ type: "error", code: "vaultAppUnavailable" }) });
    const before = page.received.length;
    expect(await refusal(page, "vaultItems.create", { item: { kind: "login", name: "L", target: { hosts: ["example.com"], username: "me" } }, value: "hunter2-secret" })).toBe("vaultAppUnavailable");
    expect(page.received.slice(before).join("")).not.toContain("hunter2-secret");
  });

  // parity: P25-027, P25-028
  it("sends changes in the order they were made, past one that is held, and tells of a refusal only its asker", async () => {
    const { host, page } = await desktop({ updateVaultItem: ({ itemId }) => (itemId === "1" ? { type: "error", code: "vaultNotFound" } : undefined) });
    const answered = host.answer!;
    host.answer = (command, reply) => (command.type === "updateVaultItem" && command.itemId === "0" ? "handled" : answered(command, reply));
    const before = page.received.length;
    const outcomes = ["0", "1", "2"].map((itemId) => page.client.command("vaultItems.update", { itemId, patch: { enabled: true } }));
    expect([await outcomes[1], await outcomes[2]]).toMatchObject([{ ok: false, error: { code: "vaultNotFound" } }, { ok: true }]);
    expect(host.commandsOf("updateVaultItem").map(({ itemId }) => itemId)).toEqual(["0", "1", "2"]);
    expect(page.received.slice(before).filter((text) => text.includes("vaultNotFound"))).toHaveLength(1);
  });

  // parity: P25-022, P25-023
  it("changes many items 500 at a time, stops at the first refused batch, and counts a missing item as neither", async () => {
    let batches = 0;
    const { host, page } = await desktop({
      updateVaultItems: ({ itemIds }) => ((batches += 1) === 3 ? { type: "error", code: "vaultWriteFailed" } : { type: "vaultCommandResult", updated: (itemIds as string[]).slice(1) }),
    });
    const itemIds = Array.from({ length: 1_600 }, (_, index) => `i${index}`);
    expect(await run(page, "vaultItems.updateMany", { itemIds, patch: { enabled: true } })).toEqual({ done: 998, failed: 600 });
    expect(host.commandsOf("updateVaultItems").map((command) => (command.itemIds as string[]).length)).toEqual([500, 500, 500]);
  });

  // parity: P25-025
  it("removes what an import left turned off, and spares an item that was turned on meanwhile", async () => {
    const source = { kind: "chrome", label: "Work" };
    const items = Array.from({ length: 502 }, (_, index) => login(`i${index}`, { source }));
    const others = [login("on", { source, enabled: true }), login("other", { source: { kind: "file" } })];
    const { host, page } = await desktop({
      removeVaultItems: ({ itemIds }) => {
        const gone = new Set(itemIds as string[]);
        host.broadcast(vault(2, [...items.filter(({ id }) => !gone.has(id)).map((item) => (item.id === "i501" ? { ...item, enabled: true } : item)), ...others]));
        return { type: "vaultCommandResult", removed: [...gone] };
      },
    }, ["vaultItems"]);
    host.broadcast(vault(1, [...items, ...others]));
    await until("they are listed", () => state(page, "vaultItems").items.length === 504);
    expect(await run(page, "vaultItems.removeDisabled", { source: { kind: "chrome", label: "Work" } })).toEqual({ done: 501, failed: 0 });
    expect(host.commandsOf("removeVaultItems").map((command) => (command.itemIds as string[]).length)).toEqual([500, 1]);
  });

  // parity: P25-007
  it("has the waiting uses soonest first", async () => {
    const { host, page } = await desktop({}, ["vault"]);
    const notice = (id: string, inMs: number) => ({ id, itemId: "a", itemName: "a", target: "x", startedAt: AT, firesAt: new Date(Date.now() + inMs).toISOString() });
    host.broadcast(vault(1, [], { notices: [notice("late", 60_000), notice("soon", 30_000)] }));
    await until("they wait", () => state(page, "vault").notices.length === 2);
    expect(state(page, "vault").notices.map(({ id }) => id)).toEqual(["soon", "late"]);
  });

  // parity: P25-012
  it("warns of missing values as the newest list does, and of none before somebody looked", async () => {
    const { host, page } = await desktop({}, ["vaultItems"]);
    host.broadcast(vault(1, [login("a")]));
    await until("it arrived", () => state(page, "vaultItems").loaded);
    expect(state(page, "vaultItems")).not.toHaveProperty("withoutValue");
    host.broadcast(vault(3, [login("a")], { withoutValue: [], withoutOtp: [] }));
    host.broadcast(vault(2, [login("a")], { withoutValue: ["a"], withoutOtp: [] }));
    await settled(page);
    expect(state(page, "vaultItems").withoutValue).toEqual([]);
  });
});

describe("importing logins from a file", () => {
  // parity: P24-127
  it("has the chosen file read, shows where the Host's import stands, and drops it when no page looks any more", async () => {
    const { host, page, shell } = await desktop();
    const leave = page.client.subscribe("vaultImport", () => {});
    await settled(page);
    expect(state(page, "vaultImport")).toEqual({ kind: "choose" });
    expect(await run(page, "vaultImport.chooseFile", {})).toEqual({ chosen: true });
    expect(host.commandsOf("readVaultImportFile")[0]).toMatchObject({ path: "/chosen/logins.csv" });
    shell.file = null;
    expect(await run(page, "vaultImport.chooseFile", {})).toEqual({ chosen: false });
    expect(host.commandsOf("readVaultImportFile")).toHaveLength(1);
    host.broadcast({ type: "vaultImportUpdated", state: { kind: "writing", done: 12, total: 300 } });
    await until("it shows", () => state(page, "vaultImport").kind === "writing");
    const settings = { subject: "both", approval: "notify", notifySeconds: 5 } as const;
    await run(page, "vaultImport.start", { settings, trashesFile: false });
    expect(sentWithout(host.commandsOf("startVaultImport")[0]!)).toEqual({ type: "startVaultImport", settings, trashesFile: false });
    leave();
    await until("the Host dropped it", () => host.commandsOf("closeVaultImport").length === 1);
    page.client.subscribe("vaultImport", () => {});
    await settled(page);
    expect(state(page, "vaultImport")).toEqual({ kind: "choose" });
  });
});
