/**
 * The Vault's state machine (docs/vault-implementation.md 5), driven through its public methods with a manual clock, a fake app that
 * answers value requests, and a fake `fetch`. The cases that matter most are the races: something changes while a request waits for
 * the user, for a notice, or for the value, and the service has to look again before it goes on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VaultItemDraftSchema, VaultRequestError, type VaultHttpAction, type VaultItemDraft, type VaultOutcome } from "../domain/vault.js";
import { PickyDatabase } from "./picky-db.js";
import { VAULT_MAX_TICKETS, VAULT_TICKET_SWEEP_GRACE_MS, VaultError, VaultService, type VaultClient, type VaultSnapshot, type VaultValueProvider } from "./vault-service.js";
import { VAULT_USE_LIMITS, VaultStore } from "./vault-store.js";

const START = Date.parse("2026-11-13T02:00:00.000Z");
const SECRET = "tok_live_9f8e7d6c5b4a";
const PICKLE = "session-42";

class ManualClock {
  now = START;
  private seq = 0;
  private readonly timers = new Map<number, { at: number; callback: () => void }>();
  schedule = (callback: () => void, ms: number): (() => void) => {
    const id = (this.seq += 1);
    this.timers.set(id, { at: this.now + ms, callback });
    return () => { this.timers.delete(id); };
  };
  get pending(): number { return this.timers.size; }
  advance(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      const next = [...this.timers.entries()].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      this.timers.delete(next[0]);
      this.now = Math.max(this.now, next[1].at);
      next[1].callback();
    }
    this.now = target;
  }
}

class FakeApp implements VaultValueProvider {
  requests: Array<{ requestId: string; itemId: string }> = [];
  /** `answer`: replies at once with the value; `hold`: waits for the test. */
  mode: "answer" | "hold" = "answer";
  constructor(private readonly service: () => VaultService, readonly name = "app") {}
  requestVaultValue(requestId: string, itemId: string): void {
    this.requests.push({ requestId, itemId });
    if (this.mode === "answer") queueMicrotask(() => this.reply({ requestId, value: SECRET }));
  }
  reply(answer: { requestId: string; value?: string; errorCode?: "vaultValueMissing" | "vaultKeychainFailed" }): boolean {
    return this.service().completeValueRequest(this, answer);
  }
}

class Screen implements VaultClient {
  snapshots: VaultSnapshot[] = [];
  sendVaultSnapshot(snapshot: VaultSnapshot): void { this.snapshots.push(snapshot); }
  get latest(): VaultSnapshot { return this.snapshots.at(-1)!; }
}

let database: PickyDatabase;
let store: VaultStore;
let clock: ManualClock;
let service: VaultService;
let app: FakeApp;
let screen: Screen;
let fetchCalls: Array<{ url: string; headers: Headers; method: string | undefined }>;
let fetchResponse: () => Response | Promise<Response>;
let ids: number;

const flush = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

beforeEach(() => {
  database = new PickyDatabase(":memory:");
  store = new VaultStore(database);
  clock = new ManualClock();
  ids = 0;
  fetchCalls = [];
  fetchResponse = () => new Response('{"ok":true}', { status: 200, statusText: "OK" });
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    fetchCalls.push({ url: String(url), headers: init?.headers as Headers, method: init?.method });
    return fetchResponse();
  }) as typeof fetch;
  service = new VaultService({
    store,
    fetch: fakeFetch,
    now: () => clock.now,
    schedule: clock.schedule,
    idFactory: (kind) => `${kind}-${(ids += 1)}`,
  });
  app = new FakeApp(() => service);
  service.attachValueProvider(app);
  screen = new Screen();
  service.attach(screen, { desktop: true });
});
afterEach(() => {
  service.stop();
  database.close();
});

const draft = (overrides: Partial<Extract<VaultItemDraft, { kind: "token" }>> = {}): VaultItemDraft => ({
  id: "item-1",
  name: "Sentry API",
  kind: "token",
  target: { hosts: ["sentry.io"], header: "Authorization", prefix: "Bearer " },
  approval: "ask",
  ...overrides,
});
const action = (overrides: Partial<VaultHttpAction> = {}): VaultHttpAction => ({ route: "http", item: "Sentry API", method: "GET", url: "https://sentry.io/api/0/projects/", callId: "call-1", ...overrides });
const pickle = { externalTurn: false, hasUI: true, label: "릴리즈 준비" };
const begin = (sessionId = PICKLE, overrides: Partial<VaultHttpAction> = {}, requester: { externalTurn?: boolean; hasUI?: boolean; label?: string; task?: string } = {}, linkId?: string) =>
  service.begin(sessionId, { ...pickle, ...requester }, action(overrides), linkId);
const uses = (itemId = "item-1") => service.listUses({ itemId });
const refusal = async (promise: Promise<unknown>): Promise<string> => {
  const error = await promise.then(() => undefined, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(VaultRequestError);
  return (error as VaultRequestError).code;
};
const needsApproval = (outcome: VaultOutcome) => {
  expect(outcome.status).toBe("needsApproval");
  return outcome as Extract<VaultOutcome, { status: "needsApproval" }>;
};

// parity: P25-020
it("gives a new item what its maker left out: the usual header, every method and path, both users, and a notice of 5 seconds", () => {
  const made = service.createItem(VaultItemDraftSchema.parse({ id: "item-1", name: "Sentry API", kind: "token", target: { hosts: ["sentry.io"] } }));
  expect(made).toMatchObject({ enabled: true, subject: "both", approval: "notify", notifySeconds: 5, target: { header: "Authorization", prefix: "Bearer " } });
  expect(made.target).not.toHaveProperty("methods");
  expect(made.target).not.toHaveProperty("pathPrefixes");
});

// parity: P23-300
it("lists the newest 50 uses unless asked for another number", async () => {
  service.createItem(draft({ enabled: false }));
  for (let index = 0; index < 60; index += 1) await refusal(begin(PICKLE, { callId: `call-${index}` }));
  expect(uses()).toHaveLength(50);
  expect(uses()[0]).toMatchObject({ outcome: "refused", requester: { label: "릴리즈 준비" } });
  expect(service.listUses({ itemId: "item-1", limit: 60 })).toHaveLength(60);
});

describe("rules at the start (5.1 steps 1 and 2)", () => {
  it("leaves no record for a name that no item has", async () => {
    service.createItem(draft());
    expect(await refusal(begin(PICKLE, { item: "Nothing" }))).toBe("vaultItemUnavailable");
    expect(service.listUses({})).toEqual([]);
  });

  it("says the same for an item that is off or not for this requester, and records the refusal", async () => {
    service.createItem(draft({ enabled: false }));
    expect(await refusal(begin())).toBe("vaultItemUnavailable");
    service.updateItem("item-1", { enabled: true, subject: "main" });
    expect(await refusal(begin())).toBe("vaultItemUnavailable");
    expect(uses().map((use) => [use.outcome, use.detail])).toEqual([["refused", "vaultItemUnavailable"], ["refused", "vaultItemUnavailable"]]);
    expect(fetchCalls).toHaveLength(0);
  });

  it("matches the item's name without regard to case", async () => {
    service.createItem(draft({ approval: "direct" }));
    await expect(begin(PICKLE, { item: "sentry api" })).resolves.toMatchObject({ status: "done" });
  });

  it("refuses a request outside the item's target and records it with the address and the query the agent wrote", async () => {
    service.createItem(draft({ approval: "direct", target: { hosts: ["sentry.io"], header: "Authorization", prefix: "Bearer ", methods: ["GET"] } }));
    expect(await refusal(begin(PICKLE, { url: "https://evil.example/x?token=1" }))).toBe("vaultTargetNotAllowed");
    expect(await refusal(begin(PICKLE, { url: "http://sentry.io/x" }))).toBe("vaultTargetNotAllowed");
    expect(await refusal(begin(PICKLE, { url: "https://sentry.io:8443/x" }))).toBe("vaultTargetNotAllowed");
    expect(await refusal(begin(PICKLE, { method: "POST" }))).toBe("vaultTargetNotAllowed");
    expect(uses()[0]).toMatchObject({ outcome: "refused", detail: "vaultTargetNotAllowed", target: "POST sentry.io/api/0/projects/" });
    expect(uses().map((use) => use.target)).toContain("GET evil.example/x?token=1");
    expect(app.requests).toHaveLength(0);
  });

  it("refuses a request whose headers or body cannot be sent", async () => {
    service.createItem(draft({ approval: "direct" }));
    expect(await refusal(begin(PICKLE, { body: "x" }))).toBe("vaultInvalid");
    expect(await refusal(begin(PICKLE, { headers: { "Bad Name": "v" } }))).toBe("vaultInvalid");
  });
});

describe("using an item without asking (5.1 step 4, 5.4)", () => {
  it("asks the app for the value, sends the request, and records a use with no value anywhere in what the Host keeps", async () => {
    service.createItem(draft({ approval: "direct" }));
    const outcome = await begin(PICKLE, { headers: { Accept: "application/json" } });

    expect(outcome).toMatchObject({ status: "done", response: { status: 200, body: '{"ok":true}' } });
    expect(fetchCalls[0]?.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
    expect(uses()[0]).toMatchObject({ outcome: "used", approval: "direct", requester: { kind: "pickle", sessionId: PICKLE, label: "릴리즈 준비" }, route: "http", target: "GET sentry.io/api/0/projects/" });
    expect(store.get("item-1")?.lastUsedAt).toBe(new Date(START).toISOString());
    expect(JSON.stringify([service.snapshot(), service.listUses({})])).not.toContain(SECRET);
  });

  it("lists to a session only the items it may use, with no value", () => {
    service.createItem(draft({ id: "a", name: "A", subject: "main" }));
    service.createItem(draft({ id: "b", name: "B", subject: "pickle" }));
    service.createItem(draft({ id: "c", name: "C", enabled: false }));
    service.createItem(draft({ id: "d", name: "D" }));
    expect(service.list("picky").map((item) => item.name)).toEqual(["A", "D"]);
    expect(service.list(PICKLE).map((item) => item.name)).toEqual(["B", "D"]);
    expect(service.list(PICKLE)[0]).toEqual({ name: "B", kind: "token", hosts: ["sentry.io"], approval: "ask" });
  });

  it("keeps the user's note on when to use an item, shows it to the sessions that may use the item, and removes it on an empty text", () => {
    service.createItem(draft({ id: "a", name: "ElevenLabs", target: { hosts: [], header: "xi-api-key", prefix: "" }, note: "영상 나레이션 음성을 만들 때" }));
    service.createItem(draft({ id: "b", name: "Main only", subject: "main", note: "배포할 때" }));
    service.createItem(draft({ id: "c", name: "Plain", note: "" }));
    expect(screen.latest.items.map((item) => item.note)).toEqual(["영상 나레이션 음성을 만들 때", "배포할 때", undefined]);
    expect(service.list(PICKLE)).toEqual([
      { name: "ElevenLabs", kind: "token", hosts: [], approval: "ask", note: "영상 나레이션 음성을 만들 때" },
      { name: "Plain", kind: "token", hosts: ["sentry.io"], approval: "ask" },
    ]);

    expect(service.updateItem("c", { note: "장애를 조사할 때" }).note).toBe("장애를 조사할 때");
    // Another change leaves the note alone.
    expect(service.updateItem("c", { enabled: false }).note).toBe("장애를 조사할 때");
    expect(service.updateItem("c", { note: "" })).not.toHaveProperty("note");
    expect(service.updateItem("a", { note: null })).not.toHaveProperty("note");
    expect(new VaultStore(database).list().map((item) => item.note)).toEqual([undefined, "배포할 때", undefined]);
  });

  it("takes a note as the one change `picky vault-set` sends, and writes an item whose note alone changed", () => {
    service.createItem(draft({ id: "a", name: "A" }));
    const before = screen.snapshots.length;
    expect(service.updateItems(["a"], { note: "배포할 때" })).toEqual(["a"]);
    expect(store.get("a")?.note).toBe("배포할 때");
    expect(screen.snapshots.length).toBe(before + 1);
    // The same note again changes nothing, so nobody is told.
    service.updateItems(["a"], { note: "배포할 때" });
    expect(screen.snapshots.length).toBe(before + 1);
    service.updateItems(["a"], { note: "" });
    expect(store.get("a")).not.toHaveProperty("note");
  });

  it("works for a session with no screen when the item goes direct", async () => {
    service.createItem(draft({ approval: "direct" }));
    await expect(begin(PICKLE, {}, { hasUI: false })).resolves.toMatchObject({ status: "done" });
  });
});

describe("asking the user (5.1 step 6, 5.2)", () => {
  beforeEach(() => { service.createItem(draft({ askTimeoutSeconds: 30 })); });

  it("gives a ticket and what the dialog shows, and sends nothing yet", async () => {
    const outcome = needsApproval(await begin());
    expect(outcome.prompt).toEqual({
      itemName: "Sentry API",
      requester: { kind: "pickle", sessionId: PICKLE, label: "릴리즈 준비" },
      target: "GET sentry.io/api/0/projects/",
      scopes: ["once", "session", "always"],
      timeoutSeconds: 30,
    });
    expect(fetchCalls).toHaveLength(0);
    expect(app.requests).toHaveLength(0);
  });

  it("offers the main agent once and always, and a turn that began outside once only", async () => {
    expect(needsApproval(await begin("picky")).prompt.scopes).toEqual(["once", "always"]);
    expect(needsApproval(await begin(PICKLE, {}, { externalTurn: true })).prompt.scopes).toEqual(["once"]);
  });

  // docs/vault-implementation.md 15: a Task is the main agent's own work, so the main agent's rules apply and only its name is added.
  it("names the main agent's Task on the card, the notice, and the use record, and treats it as the main agent", async () => {
    const task = { label: "Picky", task: "경쟁사 가격 조사" };
    const outcome = needsApproval(await begin("picky", {}, task));
    expect(outcome.prompt.requester).toEqual({ kind: "main", sessionId: "picky", label: "Picky", task: "경쟁사 가격 조사" });
    expect(outcome.prompt.scopes).toEqual(["once", "always"]);
    await expect(service.resolve("picky", outcome.ticketId, "once")).resolves.toMatchObject({ status: "done" });
    expect(uses()[0]).toMatchObject({ outcome: "used", approval: "asked", requester: { kind: "main", task: "경쟁사 가격 조사" } });
    // The record keeps the name across a reopen of the store's rows.
    expect(store.listUses({ itemId: "item-1", limit: 10 })[0]!.requester.task).toBe("경쟁사 가격 조사");

    service.updateItem("item-1", { approval: "notify", notifySeconds: 5 });
    // The notice is still counting down when the test ends; the service then ends the call.
    begin("picky", { callId: "call-2" }, task).catch(() => undefined);
    await flush();
    expect(screen.latest.notices[0]!.requester.task).toBe("경쟁사 가격 조사");
  });

  it("keeps a Task's name off a Pickle's request, and a Task that took outside text is asked once at a time like the main agent", async () => {
    expect(needsApproval(await begin(PICKLE, {}, { task: "not mine" })).prompt.requester).not.toHaveProperty("task");
    service.updateItem("item-1", { approval: "direct" });
    const outcome = needsApproval(await begin("picky", { callId: "call-3" }, { task: "결과 정리", externalTurn: true }));
    expect(outcome.prompt.scopes).toEqual(["once"]);
  });

  it("cannot ask a session that has no screen", async () => {
    expect(await refusal(begin(PICKLE, {}, { hasUI: false }))).toBe("vaultNeedsUser");
    expect(uses()[0]).toMatchObject({ outcome: "refused", detail: "vaultNeedsUser" });
  });

  it("sends the request when the user allows it once, and asks again next time", async () => {
    const { ticketId } = needsApproval(await begin());
    await expect(service.resolve(PICKLE, ticketId, "once")).resolves.toMatchObject({ status: "done" });
    expect(uses()[0]).toMatchObject({ outcome: "used", approval: "asked" });
    needsApproval(await begin());
  });

  it("uses a ticket one time: a second answer finds nothing", async () => {
    const { ticketId } = needsApproval(await begin());
    await service.resolve(PICKLE, ticketId, "once");
    expect(await refusal(service.resolve(PICKLE, ticketId, "once"))).toBe("vaultApprovalExpired");
    expect(fetchCalls).toHaveLength(1);
  });

  it("answers another session's ticket as expired and leaves the ticket for its own session", async () => {
    const { ticketId } = needsApproval(await begin());
    expect(await refusal(service.resolve("session-other", ticketId, "once"))).toBe("vaultApprovalExpired");
    await expect(service.resolve(PICKLE, ticketId, "once")).resolves.toMatchObject({ status: "done" });
  });

  it("denies, and records a denial, when the user says no or closes the dialog in time", async () => {
    const first = needsApproval(await begin());
    await expect(service.resolve(PICKLE, first.ticketId, "deny")).resolves.toEqual({ status: "denied", reason: "user" });
    const second = needsApproval(await begin());
    await expect(service.resolve(PICKLE, second.ticketId, "dismissed")).resolves.toEqual({ status: "denied", reason: "user" });
    expect(uses().map((use) => use.outcome)).toEqual(["denied", "denied"]);
    expect(fetchCalls).toHaveLength(0);
  });

  it("denies as a timeout when the time limit has passed, whatever the answer, a closed dialog included", async () => {
    const first = needsApproval(await begin());
    clock.advance(30_001);
    await expect(service.resolve(PICKLE, first.ticketId, "once")).resolves.toEqual({ status: "denied", reason: "timeout" });
    const second = needsApproval(await begin());
    clock.advance(31_000);
    await expect(service.resolve(PICKLE, second.ticketId, "dismissed")).resolves.toEqual({ status: "denied", reason: "timeout" });
    expect(uses().map((use) => use.outcome)).toEqual(["timeout", "timeout"]);
    expect(fetchCalls).toHaveLength(0);
  });

  it("still allows an answer that comes just before the limit", async () => {
    const { ticketId } = needsApproval(await begin());
    clock.advance(29_999);
    await expect(service.resolve(PICKLE, ticketId, "once")).resolves.toMatchObject({ status: "done" });
  });

  it("refuses a scope the ticket did not offer, and the ticket is spent", async () => {
    const { ticketId } = needsApproval(await begin("picky"));
    expect(await refusal(service.resolve("picky", ticketId, "session"))).toBe("vaultInvalid");
    expect(await refusal(service.resolve("picky", ticketId, "once"))).toBe("vaultApprovalExpired");
    const outside = needsApproval(await begin(PICKLE, {}, { externalTurn: true }));
    expect(await refusal(service.resolve(PICKLE, outside.ticketId, "always"))).toBe("vaultInvalid");
    expect(service.snapshot().items[0]?.approval).toBe("ask");
  });

  it("looks at the item again when the answer comes (5.2 step 5): off, removed from the requester, or no longer allowing the address", async () => {
    const off = needsApproval(await begin());
    service.updateItem("item-1", { enabled: false });
    expect(await refusal(service.resolve(PICKLE, off.ticketId, "once"))).toBe("vaultChanged");

    service.updateItem("item-1", { enabled: true });
    const subject = needsApproval(await begin());
    service.updateItem("item-1", { subject: "main" });
    expect(await refusal(service.resolve(PICKLE, subject.ticketId, "once"))).toBe("vaultChanged");

    service.updateItem("item-1", { subject: "both" });
    const target = needsApproval(await begin());
    service.updateItem("item-1", { target: { hosts: ["other.example"], header: "Authorization", prefix: "Bearer " } });
    expect(await refusal(service.resolve(PICKLE, target.ticketId, "once"))).toBe("vaultChanged");

    expect(fetchCalls).toHaveLength(0);
    expect(app.requests).toHaveLength(0);
    expect(uses().filter((use) => use.detail === "vaultChanged")).toHaveLength(3);
  });

  it("drops the tickets of an item that was removed, so a late answer finds nothing", async () => {
    const { ticketId } = needsApproval(await begin());
    service.removeItem("item-1");
    expect(await refusal(service.resolve(PICKLE, ticketId, "once"))).toBe("vaultApprovalExpired");
  });

  it("drops a removed session's tickets", async () => {
    const { ticketId } = needsApproval(await begin());
    service.sessionRemoved(PICKLE);
    expect(await refusal(service.resolve(PICKLE, ticketId, "once"))).toBe("vaultApprovalExpired");
  });
});

describe("remembering an answer (5.2 step 6)", () => {
  beforeEach(() => { service.createItem(draft()); });

  it("lets 'until this Pickle ends' skip the question for that Pickle only, and shows the grant", async () => {
    const { ticketId } = needsApproval(await begin());
    await service.resolve(PICKLE, ticketId, "session");

    expect(service.snapshot().grants).toEqual([{ itemId: "item-1", sessionId: PICKLE, sessionLabel: "릴리즈 준비", secret: "primary", createdAt: new Date(START).toISOString() }]);
    await expect(begin()).resolves.toMatchObject({ status: "done" });
    expect(uses()[0]).toMatchObject({ outcome: "used", approval: "grant" });
    needsApproval(await begin("session-other"));
  });

  it("turns the item to direct on 'always', for everybody", async () => {
    const { ticketId } = needsApproval(await begin());
    await service.resolve(PICKLE, ticketId, "always");
    expect(service.snapshot().items[0]?.approval).toBe("direct");
    await expect(begin("session-other")).resolves.toMatchObject({ status: "done" });
  });

  it("keeps two waiting tickets of one Pickle apart: answering one with 'session' does not answer or spoil the other", async () => {
    const first = needsApproval(await begin());
    const second = needsApproval(await begin());
    await service.resolve(PICKLE, first.ticketId, "session");
    await expect(service.resolve(PICKLE, second.ticketId, "once")).resolves.toMatchObject({ status: "done" });
    expect(uses().map((use) => [use.outcome, use.approval])).toEqual([["used", "asked"], ["used", "asked"]]);
    expect(service.snapshot().grants).toHaveLength(1);
  });

  it("keeps two waiting tickets apart when one is answered 'always': the other can still be refused", async () => {
    const first = needsApproval(await begin());
    const second = needsApproval(await begin());
    await service.resolve(PICKLE, first.ticketId, "always");
    await expect(service.resolve(PICKLE, second.ticketId, "deny")).resolves.toEqual({ status: "denied", reason: "user" });
  });

  it("ignores a grant in a turn that began outside, and asks for once only", async () => {
    const { ticketId } = needsApproval(await begin());
    await service.resolve(PICKLE, ticketId, "session");
    await expect(begin()).resolves.toMatchObject({ status: "done" });
    const outside = needsApproval(await begin(PICKLE, {}, { externalTurn: true }));
    expect(outside.prompt.scopes).toEqual(["once"]);
  });

  it("forgets a grant when the user takes it back, and asks again", async () => {
    const { ticketId } = needsApproval(await begin());
    await service.resolve(PICKLE, ticketId, "session");
    service.revokeGrant("item-1", PICKLE);
    expect(service.snapshot().grants).toEqual([]);
    needsApproval(await begin());
    expect(() => service.revokeGrant("item-1", PICKLE)).toThrow(VaultError);
  });

  it.each([
    ["target", { target: { hosts: ["sentry.io", "us.sentry.io"], header: "Authorization", prefix: "Bearer " } }],
    ["subject", { subject: "pickle" as const }],
    ["approval", { approval: "notify" as const }],
    ["notify seconds", { notifySeconds: 10 }],
    ["ask timeout", { askTimeoutSeconds: 60 }],
    ["off", { enabled: false }],
  ])("drops the item's grants when its %s changes", async (_what, patch) => {
    const { ticketId } = needsApproval(await begin());
    await service.resolve(PICKLE, ticketId, "session");
    service.updateItem("item-1", patch);
    expect(service.snapshot().grants).toEqual([]);
  });

  it("keeps the grants when only the name changes", async () => {
    const { ticketId } = needsApproval(await begin());
    await service.resolve(PICKLE, ticketId, "session");
    service.updateItem("item-1", { name: "Sentry" });
    expect(service.snapshot().grants).toHaveLength(1);
  });

  it("drops a removed item's and a removed session's grants", async () => {
    const { ticketId } = needsApproval(await begin());
    await service.resolve(PICKLE, ticketId, "session");
    service.sessionRemoved(PICKLE);
    expect(service.snapshot().grants).toEqual([]);

    const again = needsApproval(await begin());
    await service.resolve(PICKLE, again.ticketId, "session");
    service.removeItem("item-1");
    expect(service.snapshot().grants).toEqual([]);
  });
});

describe("notifying, then using (5.1 step 5, 5.3)", () => {
  beforeEach(() => { service.createItem(draft({ approval: "notify", notifySeconds: 5 })); });

  it("cannot notify without a desktop that registered the Vault, or for a session with no screen", async () => {
    service.detach(screen);
    expect(await refusal(begin())).toBe("vaultNeedsUser");
    service.attach(screen, { desktop: false });
    expect(await refusal(begin())).toBe("vaultNeedsUser");
    service.attach(screen, { desktop: true });
    expect(await refusal(begin(PICKLE, {}, { hasUI: false }))).toBe("vaultNeedsUser");
  });

  it("shows a notice, and uses the credential when its time comes, not before", async () => {
    const pending = begin();
    await flush();
    expect(screen.latest.notices).toEqual([expect.objectContaining({
      itemId: "item-1", itemName: "Sentry API", target: "GET sentry.io/api/0/projects/",
      requester: { kind: "pickle", sessionId: PICKLE, label: "릴리즈 준비" },
      startedAt: new Date(START).toISOString(), firesAt: new Date(START + 5_000).toISOString(),
    })]);

    clock.advance(4_999);
    await flush();
    expect(fetchCalls).toHaveLength(0);
    clock.advance(1);
    await expect(pending).resolves.toMatchObject({ status: "done" });
    expect(uses()[0]).toMatchObject({ outcome: "used", approval: "notified" });
    expect(screen.latest.notices).toEqual([]);
  });

  it("is stopped by the user's cancel, and records it", async () => {
    const pending = begin();
    await flush();
    service.resolveNotice(screen.latest.notices[0]!.id, "cancel");
    await expect(pending).resolves.toEqual({ status: "denied", reason: "cancelled" });
    expect(uses()[0]).toMatchObject({ outcome: "cancelled", approval: "notified" });
    clock.advance(10_000);
    expect(fetchCalls).toHaveLength(0);
  });

  it("goes at once on 'use now'", async () => {
    const pending = begin();
    await flush();
    service.resolveNotice(screen.latest.notices[0]!.id, "useNow");
    await expect(pending).resolves.toMatchObject({ status: "done" });
  });

  it("answers a notice that is gone with an error", () => {
    expect(() => service.resolveNotice("notice-99", "cancel")).toThrow(VaultError);
  });

  it("refuses to use the credential when the item turned to ask while the notice waited", async () => {
    const pending = begin();
    await flush();
    service.updateItem("item-1", { approval: "ask" });
    clock.advance(5_000);
    expect(await refusal(pending)).toBe("vaultChanged");
    expect(app.requests).toHaveLength(0);
    expect(fetchCalls).toHaveLength(0);
    expect(uses()[0]).toMatchObject({ outcome: "refused", detail: "vaultChanged" });
  });

  it("goes on when the item turned to direct while it waited", async () => {
    const pending = begin();
    await flush();
    service.updateItem("item-1", { approval: "direct" });
    clock.advance(5_000);
    await expect(pending).resolves.toMatchObject({ status: "done" });
  });

  it("ends the notice at once when the item is turned off, and when it is removed", async () => {
    const off = begin();
    await flush();
    service.updateItem("item-1", { enabled: false });
    expect(await refusal(off)).toBe("vaultChanged");
    expect(screen.latest.notices).toEqual([]);

    service.updateItem("item-1", { enabled: true });
    const removed = begin();
    await flush();
    service.removeItem("item-1");
    expect(await refusal(removed)).toBe("vaultChanged");
    expect(clock.pending).toBe(0);
  });

  it("looks again at fire time when the target or the subject changed instead", async () => {
    const target = begin();
    await flush();
    service.updateItem("item-1", { target: { hosts: ["other.example"], header: "Authorization", prefix: "Bearer " } });
    clock.advance(5_000);
    expect(await refusal(target)).toBe("vaultChanged");

    service.updateItem("item-1", { target: { hosts: ["sentry.io"], header: "Authorization", prefix: "Bearer " } });
    const subject = begin();
    await flush();
    service.updateItem("item-1", { subject: "main" });
    clock.advance(5_000);
    expect(await refusal(subject)).toBe("vaultChanged");
    expect(fetchCalls).toHaveLength(0);
  });

  it("does not use the credential when the last desktop left while the notice waited", async () => {
    const pending = begin();
    await flush();
    service.detach(screen);
    clock.advance(5_000);
    expect(await refusal(pending)).toBe("vaultNeedsUser");
    expect(fetchCalls).toHaveLength(0);
  });

  it("ends the notices of a session that was removed", async () => {
    const pending = begin();
    await flush();
    service.sessionRemoved(PICKLE);
    expect(await refusal(pending)).toBe("vaultChanged");
    expect(screen.latest.notices).toEqual([]);
  });
});

describe("a turn that began from outside text", () => {
  it("is asked even for an item that goes direct, with once only", async () => {
    service.createItem(draft({ approval: "direct" }));
    const outcome = needsApproval(await begin("picky", {}, { externalTurn: true }));
    expect(outcome.prompt.scopes).toEqual(["once"]);
    expect(fetchCalls).toHaveLength(0);
  });

  it("cannot be asked with no screen, so a direct item is not used either", async () => {
    service.createItem(draft({ approval: "direct" }));
    expect(await refusal(begin("picky", {}, { externalTurn: true, hasUI: false }))).toBe("vaultNeedsUser");
  });
});

describe("getting the value (5.4 step 1 and 2)", () => {
  beforeEach(() => { service.createItem(draft({ approval: "direct" })); });

  it("fails when no app is there", async () => {
    service.detachValueProvider(app);
    expect(await refusal(begin())).toBe("vaultAppUnavailable");
    expect(uses()[0]).toMatchObject({ outcome: "failed", detail: "vaultAppUnavailable" });
  });

  it("fails when the Keychain has no value or cannot be read, and when the value is empty", async () => {
    app.mode = "hold";
    const missing = begin();
    await flush();
    app.reply({ requestId: app.requests.at(-1)!.requestId, errorCode: "vaultValueMissing" });
    expect(await refusal(missing)).toBe("vaultValueMissing");

    const keychain = begin();
    await flush();
    app.reply({ requestId: app.requests.at(-1)!.requestId, errorCode: "vaultKeychainFailed" });
    expect(await refusal(keychain)).toBe("vaultValueMissing");

    const empty = begin();
    await flush();
    app.reply({ requestId: app.requests.at(-1)!.requestId, value: "" });
    expect(await refusal(empty)).toBe("vaultValueMissing");
    expect(fetchCalls).toHaveLength(0);
  });

  it("gives up after 20 seconds", async () => {
    app.mode = "hold";
    let settled = false;
    const pending = refusal(begin()).finally(() => { settled = true; });
    await flush();
    clock.advance(19_999);
    await flush();
    expect(settled).toBe(false);
    clock.advance(1);
    expect(await pending).toBe("vaultAppUnavailable");
    expect(app.reply({ requestId: app.requests[0]!.requestId, value: SECRET })).toBe(false);
  });

  it("asks the desktop that attached last, and only its answer counts", async () => {
    const other = new FakeApp(() => service, "other");
    other.mode = "hold";
    service.attachValueProvider(other);
    app.mode = "hold";
    const pending = begin();
    await flush();

    expect(other.requests).toHaveLength(1);
    expect(app.requests).toHaveLength(0);
    const { requestId } = other.requests[0]!;
    expect(app.reply({ requestId, value: "a-fake-value" })).toBe(false);
    expect(fetchCalls).toHaveLength(0);
    expect(other.reply({ requestId, value: SECRET })).toBe(true);
    await expect(pending).resolves.toMatchObject({ status: "done" });
    expect(fetchCalls[0]?.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
  });

  it("falls back to the earlier desktop when the later one leaves, and fails what the later one was asked", async () => {
    const other = new FakeApp(() => service, "other");
    other.mode = "hold";
    service.attachValueProvider(other);
    const pending = begin();
    await flush();
    service.detachValueProvider(other);
    expect(await refusal(pending)).toBe("vaultAppUnavailable");
    await expect(begin()).resolves.toMatchObject({ status: "done" });
  });

  it("does not take the same value request answered twice", async () => {
    app.mode = "hold";
    const pending = begin();
    await flush();
    const { requestId } = app.requests[0]!;
    expect(app.reply({ requestId, value: SECRET })).toBe(true);
    expect(app.reply({ requestId, value: SECRET })).toBe(false);
    await pending;
  });

  it("does not send when the item was turned off while the value was fetched", async () => {
    app.mode = "hold";
    const pending = begin();
    await flush();
    service.updateItem("item-1", { enabled: false });
    app.reply({ requestId: app.requests[0]!.requestId, value: SECRET });
    expect(await refusal(pending)).toBe("vaultChanged");
    expect(fetchCalls).toHaveLength(0);
  });

  it("does not send when the item's target changed, or it no longer goes direct, or it was removed, while the value was fetched", async () => {
    app.mode = "hold";
    const retarget = begin();
    await flush();
    service.updateItem("item-1", { target: { hosts: ["other.example"], header: "Authorization", prefix: "Bearer " } });
    app.reply({ requestId: app.requests.at(-1)!.requestId, value: SECRET });
    expect(await refusal(retarget)).toBe("vaultChanged");

    service.updateItem("item-1", { target: { hosts: ["sentry.io"], header: "Authorization", prefix: "Bearer " } });
    const asked = begin();
    await flush();
    service.updateItem("item-1", { approval: "ask" });
    app.reply({ requestId: app.requests.at(-1)!.requestId, value: SECRET });
    expect(await refusal(asked)).toBe("vaultChanged");

    service.updateItem("item-1", { approval: "direct" });
    const removed = begin();
    await flush();
    service.removeItem("item-1");
    app.reply({ requestId: app.requests.at(-1)!.requestId, value: SECRET });
    expect(await refusal(removed)).toBe("vaultChanged");
    expect(fetchCalls).toHaveLength(0);
  });

  it("does not send for a session that was removed while the value was fetched", async () => {
    app.mode = "hold";
    const pending = begin();
    await flush();
    service.sessionRemoved(PICKLE);
    app.reply({ requestId: app.requests[0]!.requestId, value: SECRET });
    expect(await refusal(pending)).toBe("vaultChanged");
    expect(fetchCalls).toHaveLength(0);
  });

  it("does not send a grant-backed use whose grant was taken back while the value was fetched", async () => {
    service.updateItem("item-1", { approval: "ask" });
    const { ticketId } = needsApproval(await begin());
    await service.resolve(PICKLE, ticketId, "session");
    fetchCalls.length = 0;

    app.mode = "hold";
    const pending = begin();
    await flush();
    service.revokeGrant("item-1", PICKLE);
    app.reply({ requestId: app.requests.at(-1)!.requestId, value: SECRET });
    expect(await refusal(pending)).toBe("vaultChanged");
    expect(fetchCalls).toHaveLength(0);
  });

  it("records a request that did not complete as a failure, with no credential in what is recorded or thrown", async () => {
    fetchResponse = () => { throw new TypeError(`connect failed with Bearer ${SECRET}`); };
    const error = await begin().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(VaultRequestError);
    expect((error as VaultRequestError).code).toBe("vaultRequestFailed");
    expect(JSON.stringify([(error as Error).message, uses()])).not.toContain(SECRET);
    expect(uses()[0]).toMatchObject({ outcome: "failed" });
  });

  it("returns the response with the credential taken out", async () => {
    fetchResponse = () => new Response(`you sent Bearer ${SECRET}`);
    const outcome = await begin();
    expect(outcome).toMatchObject({ status: "done", response: { body: "you sent [redacted]" } });
  });
});

describe("managing items", () => {
  it("creates an item with the documented defaults and publishes it", () => {
    const { approval: _explicit, ...bare } = draft();
    const item = service.createItem(bare);
    expect(item).toMatchObject({ enabled: true, subject: "both", approval: "notify", notifySeconds: 5 });
    expect(item.askTimeoutSeconds).toBeUndefined();
    expect(screen.latest.items.map((entry) => entry.id)).toEqual(["item-1"]);
  });

  it("refuses a name that is taken without regard to case, and an id that is taken", () => {
    service.createItem(draft());
    expect(() => service.createItem(draft({ id: "item-2", name: "sentry api" }))).toThrowError(expect.objectContaining({ code: "vaultNameTaken" }));
    expect(() => service.createItem(draft({ name: "Other" }))).toThrowError(expect.objectContaining({ code: "vaultInvalid" }));
  });

  it("updates only what the patch names, and removes the time limit with null", () => {
    service.createItem(draft({ askTimeoutSeconds: 30 }));
    const changed = service.updateItem("item-1", { approval: "notify", notifySeconds: 10 });
    expect(changed).toMatchObject({ approval: "notify", notifySeconds: 10, askTimeoutSeconds: 30, name: "Sentry API" });
    expect(service.updateItem("item-1", { askTimeoutSeconds: null }).askTimeoutSeconds).toBeUndefined();
    expect(store.get("item-1")?.askTimeoutSeconds).toBeUndefined();
  });

  it("refuses to rename onto another item's name, and to change what is not there", () => {
    service.createItem(draft());
    service.createItem(draft({ id: "item-2", name: "Linear" }));
    expect(() => service.updateItem("item-2", { name: "SENTRY API" })).toThrowError(expect.objectContaining({ code: "vaultNameTaken" }));
    expect(service.updateItem("item-2", { name: "LINEAR" }).name).toBe("LINEAR");
    expect(() => service.updateItem("missing", { enabled: false })).toThrowError(expect.objectContaining({ code: "vaultNotFound" }));
    expect(() => service.removeItem("missing")).toThrowError(expect.objectContaining({ code: "vaultNotFound" }));
  });

  it("keeps an item's use records after it is removed, newest first", async () => {
    service.createItem(draft({ approval: "direct" }));
    await begin();
    clock.advance(1_000);
    await begin();
    service.removeItem("item-1");
    expect(service.listUses({}).map((use) => use.id)).toEqual([2, 1]);
    expect(service.listUses({ itemId: "item-1", limit: 1 })).toHaveLength(1);
  });

  it("keeps the newest 200 records of an item and 1,000 in all", () => {
    service.createItem(draft());
    service.createItem(draft({ id: "item-2", name: "Linear" }));
    const write = (itemId: string, count: number) => {
      for (let index = 0; index < count; index += 1) store.recordUse({ itemId, itemName: itemId, requester: { kind: "main", sessionId: "picky" }, target: "GET a.example/", approval: "direct", outcome: "used" }, START + index);
    };
    write("item-1", VAULT_USE_LIMITS.perItem + 20);
    expect(service.listUses({ itemId: "item-1", limit: 200 })).toHaveLength(VAULT_USE_LIMITS.perItem);
    for (let index = 0; index < 6; index += 1) write(`bulk-${index}`, VAULT_USE_LIMITS.perItem);
    expect(database.db.prepare("SELECT COUNT(*) AS n FROM vault_uses").get()).toEqual({ n: VAULT_USE_LIMITS.total });
  });

  it("sends every client a new snapshot with a higher revision after each change", () => {
    const before = screen.latest.revision;
    service.createItem(draft());
    service.updateItem("item-1", { enabled: false });
    expect(screen.latest.revision).toBe(before + 2);
    service.detach(screen);
    service.removeItem("item-1");
    expect(screen.latest.revision).toBe(before + 2);
  });
});

describe("where an imported item came from (11.7)", () => {
  const imported = (overrides: Partial<Extract<VaultItemDraft, { kind: "login" }>> = {}): VaultItemDraft => ({
    id: "login-1", name: "github.com", kind: "login", target: { hosts: ["github.com"], username: "me" }, enabled: false, source: { kind: "chrome", label: "개인" }, ...overrides,
  });

  it("is kept from create and createItems, shown in the snapshot, and read again from the store", () => {
    service.createItem(imported());
    service.createItems([
      imported({ id: "login-2", name: "shop.example.net", target: { hosts: ["shop.example.net"], username: "" }, source: { kind: "file" } }),
      imported({ id: "login-3", name: "work.example.com", target: { hosts: ["work.example.com"], username: "" } }),
    ]);
    const bySource = new Map(screen.latest.items.map((item) => [item.id, item.source]));
    expect(bySource).toEqual(new Map([["login-1", { kind: "chrome", label: "개인" }], ["login-2", { kind: "file" }], ["login-3", { kind: "chrome", label: "개인" }]]));
    expect(new Map(new VaultStore(database).list().map((item) => [item.id, item.source]))).toEqual(bySource);
    service.createItem(draft());
    expect(store.get("item-1")).not.toHaveProperty("source");
  });

  it("is refused when the label is empty, too long, or holds a control character", () => {
    const bad = ["", "x".repeat(81), "line\nbreak"].map((label, index) => imported({ id: `bad-${index}`, name: `bad-${index}.example.com`, source: { kind: "chrome", label } }));
    expect(service.createItems([...bad, { ...imported({ id: "bad-kind" }), source: { kind: "csv" } }]).rejected.map((each) => each.code)).toEqual(["vaultInvalid", "vaultInvalid", "vaultInvalid", "vaultInvalid"]);
    expect(service.snapshot().items).toEqual([]);
  });

  it("does not change when the item is updated, even if the patch carries one", () => {
    service.createItem(imported());
    const updated = service.updateItem("login-1", { enabled: true, name: "GitHub", source: { kind: "file" } } as never);
    expect(updated).toMatchObject({ enabled: true, name: "GitHub", source: { kind: "chrome", label: "개인" } });
    expect(store.get("login-1")?.source).toEqual({ kind: "chrome", label: "개인" });
  });

  it("is left out of the agent's list", () => {
    service.createItem(imported({ enabled: true }));
    expect(JSON.stringify(service.list(PICKLE))).not.toContain("chrome");
    expect(service.list(PICKLE)).toHaveLength(1);
  });

  it("reads a stored source that no longer parses as none, and keeps the item", () => {
    service.createItem(imported());
    database.db.prepare("UPDATE vault_items SET source = '{not json' WHERE id = 'login-1'").run();
    expect(store.get("login-1")).toMatchObject({ name: "github.com" });
    expect(store.get("login-1")).not.toHaveProperty("source");
    database.db.prepare(`UPDATE vault_items SET source = '{"kind":"zip"}' WHERE id = 'login-1'`).run();
    expect(store.list()).toHaveLength(1);
    expect(store.get("login-1")).not.toHaveProperty("source");
  });
});

describe("removing several items (11.7)", () => {
  const login = (n: number): VaultItemDraft => ({ id: `login-${n}`, name: `site${n}.example.com`, kind: "login", target: { hosts: [`site${n}.example.com`], username: "me" }, enabled: false });

  it("removes the ones that exist in the order sent, skips an unknown or repeated id, and publishes once", () => {
    service.createItems([login(1), login(2), login(3)]);
    const before = screen.snapshots.length;
    expect(service.removeItems(["login-3", "nope", "login-1", "login-3"])).toEqual(["login-3", "login-1"]);
    expect(screen.snapshots.length - before).toBe(1);
    expect(screen.latest.items.map((item) => item.id)).toEqual(["login-2"]);
  });

  it("answers with nothing and sends no snapshot when no id is an item", () => {
    service.createItem(login(1));
    const before = screen.snapshots.length;
    expect(service.removeItems(["nope", "none"])).toEqual([]);
    expect(screen.snapshots).toHaveLength(before);
    expect(store.get("login-1")).toBeDefined();
  });

  it("takes 1 to 500 ids", () => {
    expect(() => service.removeItems([])).toThrowError(expect.objectContaining({ code: "vaultInvalid" }));
    expect(() => service.removeItems(Array.from({ length: 501 }, (_, n) => `id-${n}`))).toThrowError(expect.objectContaining({ code: "vaultInvalid" }));
    expect(service.removeItems(Array.from({ length: 500 }, (_, n) => `id-${n}`))).toEqual([]);
  });

  it("removes none of them and says vaultWriteFailed when a delete fails", () => {
    service.createItems([login(1), login(2), login(3)]);
    database.db.exec("CREATE TRIGGER fail_remove BEFORE DELETE ON vault_items WHEN OLD.id = 'login-3' BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    const before = screen.snapshots.length;
    expect(() => service.removeItems(["login-1", "login-2", "login-3"])).toThrowError(expect.objectContaining({ code: "vaultWriteFailed" }));
    expect(store.list().map((item) => item.id)).toEqual(["login-1", "login-2", "login-3"]);
    expect(screen.snapshots).toHaveLength(before);
  });

  it("forgets what each removed item had: its remembered grant, its approval ticket, and its waiting notice", async () => {
    service.createItem(draft());
    service.createItem(draft({ id: "item-2", name: "Linear", target: { hosts: ["linear.app"], header: "Authorization", prefix: "Bearer " } }));
    service.createItem(draft({ id: "item-3", name: "Kept", target: { hosts: ["kept.example"], header: "Authorization", prefix: "Bearer " } }));
    const first = needsApproval(await begin());
    await service.resolve(PICKLE, first.ticketId, "session");
    const ticket = needsApproval(await begin(PICKLE, { item: "Linear", url: "https://linear.app/x" }));
    service.updateItem("item-3", { approval: "notify" });
    const waiting = begin(PICKLE, { item: "Kept", url: "https://kept.example/x" });
    await flush();
    expect(screen.latest.grants).toHaveLength(1);
    expect(screen.latest.notices).toHaveLength(1);

    expect(service.removeItems(["item-1", "item-2", "item-3"])).toEqual(["item-1", "item-2", "item-3"]);
    expect(await refusal(waiting)).toBe("vaultChanged");
    expect(await refusal(service.resolve(PICKLE, ticket.ticketId, "once"))).toBe("vaultApprovalExpired");
    expect(screen.latest.grants).toEqual([]);
    expect(screen.latest.notices).toEqual([]);
    expect(clock.pending).toBe(0);
    expect(fetchCalls).toHaveLength(1); // the first approval's own request, made before the removal
  });
});

describe("changing several items at once (12)", () => {
  const login = (n: number, overrides: Partial<Extract<VaultItemDraft, { kind: "login" }>> = {}): VaultItemDraft => ({ id: `login-${n}`, name: `site${n}.example.com`, kind: "login", target: { hosts: [`site${n}.example.com`], username: "me" }, enabled: false, ...overrides });

  it("applies the patch to the ones that exist, skips an unknown or repeated id, and publishes once", () => {
    service.createItems([login(1), login(2), login(3, { askTimeoutSeconds: 30 })]);
    const before = screen.snapshots.length;
    expect(service.updateItems(["login-3", "nope", "login-1", "login-3"], { enabled: true, subject: "main", approval: "ask", askTimeoutSeconds: null })).toEqual(["login-3", "login-1"]);
    expect(screen.snapshots.length - before).toBe(1);
    const byId = new Map(store.list().map((item) => [item.id, item]));
    expect(byId.get("login-1")).toMatchObject({ enabled: true, subject: "main", approval: "ask", name: "site1.example.com", target: { hosts: ["site1.example.com"], username: "me" } });
    expect(byId.get("login-3")).toMatchObject({ enabled: true, subject: "main", approval: "ask" });
    expect(byId.get("login-3")?.askTimeoutSeconds).toBeUndefined();
    expect(byId.get("login-2")).toMatchObject({ enabled: false, subject: "both", approval: "notify" });
  });

  it("names the items that already read as the patch says, without writing them again or publishing", () => {
    service.createItems([login(1), login(2)]);
    const stored = store.get("login-1")?.updatedAt;
    clock.advance(60_000);
    const before = screen.snapshots.length;
    expect(service.updateItems(["login-1", "login-2"], { enabled: false, approval: "notify", notifySeconds: 5 })).toEqual(["login-1", "login-2"]);
    expect(screen.snapshots).toHaveLength(before);
    expect(store.get("login-1")?.updatedAt).toBe(stored);
  });

  it("writes a patch that changes only the subject", () => {
    service.createItems([login(1)]);
    const before = screen.snapshots.length;
    expect(service.updateItems(["login-1"], { subject: "main" })).toEqual(["login-1"]);
    expect(store.get("login-1")?.subject).toBe("main");
    expect(screen.snapshots.length - before).toBe(1);
  });

  it("writes a patch that changes only the time an approval waits, and clears it", () => {
    service.createItems([login(1, { approval: "ask" })]);
    expect(service.updateItems(["login-1"], { approval: "ask", askTimeoutSeconds: 60 })).toEqual(["login-1"]);
    expect(store.get("login-1")?.askTimeoutSeconds).toBe(60);
    expect(service.updateItems(["login-1"], { approval: "ask", askTimeoutSeconds: null })).toEqual(["login-1"]);
    expect(store.get("login-1")?.askTimeoutSeconds).toBeUndefined();
  });

  it("takes 1 to 500 ids", () => {
    expect(() => service.updateItems([], { enabled: true })).toThrowError(expect.objectContaining({ code: "vaultInvalid" }));
    expect(() => service.updateItems(Array.from({ length: 501 }, (_, n) => `id-${n}`), { enabled: true })).toThrowError(expect.objectContaining({ code: "vaultInvalid" }));
    expect(service.updateItems(Array.from({ length: 500 }, (_, n) => `id-${n}`), { enabled: true })).toEqual([]);
  });

  it("changes none of them and says vaultWriteFailed when a write fails", () => {
    service.createItems([login(1), login(2), login(3)]);
    database.db.exec("CREATE TRIGGER fail_update BEFORE UPDATE ON vault_items WHEN OLD.id = 'login-3' BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    const before = screen.snapshots.length;
    expect(() => service.updateItems(["login-1", "login-2", "login-3"], { enabled: true })).toThrowError(expect.objectContaining({ code: "vaultWriteFailed" }));
    expect(store.list().map((item) => item.enabled)).toEqual([false, false, false]);
    expect(screen.snapshots).toHaveLength(before);
  });

  it("does to each changed item what a single change does: a remembered grant goes and a waiting use ends", async () => {
    service.createItem(draft());
    service.createItem(draft({ id: "item-2", name: "Kept", approval: "notify", target: { hosts: ["kept.example"], header: "Authorization", prefix: "Bearer " } }));
    const first = needsApproval(await begin());
    await service.resolve(PICKLE, first.ticketId, "session");
    const waiting = begin(PICKLE, { item: "Kept", url: "https://kept.example/x" });
    await flush();
    expect(screen.latest.grants).toHaveLength(1);
    expect(screen.latest.notices).toHaveLength(1);

    expect(service.updateItems(["item-1", "item-2"], { enabled: false })).toEqual(["item-1", "item-2"]);
    expect(await refusal(waiting)).toBe("vaultChanged");
    expect(screen.latest.grants).toEqual([]);
    expect(screen.latest.notices).toEqual([]);
    expect(fetchCalls).toHaveLength(1); // the approved request, made before the change
  });
});

describe("a token tied to no destination (14)", () => {
  const free = (overrides: Partial<Extract<VaultItemDraft, { kind: "token" }>> = {}): VaultItemDraft =>
    draft({ name: "ElevenLabs", target: { hosts: [], header: "xi-api-key", prefix: "" }, approval: "direct", ...overrides });
  const command = (overrides: object = {}) => ({ route: "command" as const, item: "ElevenLabs", env: "ELEVENLABS_API_KEY", command: "python3 narrate.py --out a.mp3", callId: "call-1", ...overrides });
  const run = (sessionId = PICKLE, overrides: object = {}, requester: object = {}) => service.begin(sessionId, { ...pickle, ...requester }, command(overrides));

  it("is created without hosts, and a request may take it to any host with the item's header", async () => {
    expect(service.createItem(free()).target.hosts).toEqual([]);

    const outcome = await begin(PICKLE, { item: "ElevenLabs", url: "https://api.elevenlabs.io/v1/voices" });
    expect(outcome.status).toBe("done");
    expect(fetchCalls).toMatchObject([{ url: "https://api.elevenlabs.io/v1/voices" }]);
    expect(fetchCalls[0]!.headers.get("xi-api-key")).toBe(SECRET);
  });

  it("still keeps its method and path limits, and https on port 443", async () => {
    service.createItem(free({ target: { hosts: [], header: "Authorization", prefix: "Bearer ", methods: ["GET"], pathPrefixes: ["/v1/"] } }));
    expect(await refusal(begin(PICKLE, { item: "ElevenLabs", url: "https://api.elevenlabs.io/v2/x" }))).toBe("vaultTargetNotAllowed");
    expect(await refusal(begin(PICKLE, { item: "ElevenLabs", url: "https://api.elevenlabs.io/v1/x", method: "POST" }))).toBe("vaultTargetNotAllowed");
    expect(await refusal(begin(PICKLE, { item: "ElevenLabs", url: "http://api.elevenlabs.io/v1/x" }))).toBe("vaultTargetNotAllowed");
    expect(fetchCalls).toEqual([]);
  });

  it("hands the token to the daemon for a command's environment and records the command without the value", async () => {
    service.createItem(free());
    expect(await run()).toEqual({ status: "done", command: { env: "ELEVENLABS_API_KEY", value: SECRET } });
    expect(uses()[0]).toMatchObject({ route: "command", target: "ELEVENLABS_API_KEY=… python3 narrate.py --out a.mp3", approval: "direct", outcome: "used" });
    expect(JSON.stringify(uses())).not.toContain(SECRET);
    expect(fetchCalls).toEqual([]);
    expect(store.get("item-1")?.lastUsedAt).toBeDefined();
  });

  it("refuses a command for a token that has hosts, a login, and an item the requester may not use", async () => {
    service.createItem(draft({ approval: "direct" }));
    expect(await refusal(run(PICKLE, { item: "Sentry API" }))).toBe("vaultTargetNotAllowed");
    service.createItem({ id: "login-1", name: "GitHub", kind: "login", target: { hosts: ["github.com"], username: "me" }, approval: "direct" });
    expect(await refusal(run(PICKLE, { item: "GitHub" }))).toBe("vaultItemUnavailable");
    service.createItem(free({ id: "item-3", subject: "main" }));
    expect(await refusal(run())).toBe("vaultItemUnavailable");
    expect(app.requests).toEqual([]);
  });

  it("asks first when the item says so, shows the command, and hands the token over only after the answer", async () => {
    service.createItem(free({ approval: "ask" }));
    const asked = needsApproval(await run());
    expect(asked.prompt).toMatchObject({ itemName: "ElevenLabs", route: "command", target: "ELEVENLABS_API_KEY=… python3 narrate.py --out a.mp3", scopes: ["once", "session", "always"] });
    expect(app.requests).toEqual([]);
    expect(await service.resolve(PICKLE, asked.ticketId, "deny")).toEqual({ status: "denied", reason: "user" });

    const again = needsApproval(await run());
    expect(await service.resolve(PICKLE, again.ticketId, "session")).toMatchObject({ status: "done", command: { value: SECRET } });
    // "Keep allowing this Pickle" covers the next command too.
    expect(await run()).toMatchObject({ status: "done", command: { value: SECRET } });
  });

  it("waits out a notice the user can cancel, and a cancel hands nothing over", async () => {
    service.createItem(free({ approval: "notify" }));
    const waiting = run();
    await flush();
    expect(screen.latest.notices).toMatchObject([{ route: "command", target: "ELEVENLABS_API_KEY=… python3 narrate.py --out a.mp3" }]);
    service.resolveNotice(screen.latest.notices[0]!.id, "cancel");
    expect(await waiting).toEqual({ status: "denied", reason: "cancelled" });
    expect(app.requests).toEqual([]);

    const second = run();
    await flush();
    clock.advance(5_000);
    expect(await second).toMatchObject({ status: "done", command: { env: "ELEVENLABS_API_KEY" } });
  });

  it("hands nothing over when the token got hosts, was turned off, or the turn was stopped while the app read the value", async () => {
    service.createItem(free());
    app.mode = "hold";
    const bound = run();
    await flush();
    service.updateItem("item-1", { target: { hosts: ["api.elevenlabs.io"], header: "xi-api-key", prefix: "" } });
    app.reply({ requestId: app.requests.at(-1)!.requestId, value: SECRET });
    expect(await refusal(bound)).toBe("vaultChanged");

    service.updateItem("item-1", { target: { hosts: [], header: "xi-api-key", prefix: "" } });
    const stopped = run(PICKLE, { callId: "call-2" });
    await flush();
    service.cancel(PICKLE, "call-2");
    app.reply({ requestId: app.requests.at(-1)!.requestId, value: SECRET });
    expect(await refusal(stopped)).toBe("vaultChanged");
    expect(uses().map((use) => use.outcome)).toEqual(["cancelled", "refused"]);
  });

  it("refuses a variable name or a command that is not one", async () => {
    // The link's schema refuses these before the service; the action's own schema is the contract.
    const { VaultActionSchema } = await import("../domain/vault.js");
    for (const bad of [{ env: "1BAD" }, { env: "A B" }, { env: "A=B" }, { env: "" }, { command: "  " }, { command: "x".repeat(8_001) }]) {
      expect(VaultActionSchema.safeParse(command(bad)).success, JSON.stringify(bad).slice(0, 40)).toBe(false);
    }
    expect(VaultActionSchema.safeParse(command()).success).toBe(true);
  });
});

describe("adding an item with its value (13.3)", () => {
  /** An app that keeps values: answers at once, holds its answer, or says its Keychain refused. */
  class Keeper implements VaultValueProvider {
    stored: Array<{ requestId: string; itemId: string; field: string; value: string }> = [];
    mode: "keep" | "hold" | "refuse" = "keep";
    requestVaultValue(): void {}
    storeVaultValue(requestId: string, itemId: string, field: "token" | "password", value: string): void {
      this.stored.push({ requestId, itemId, field, value });
      if (this.mode !== "hold") queueMicrotask(() => { service.completeValueStore(this, { requestId, ...(this.mode === "refuse" ? { errorCode: "vaultKeychainFailed" as const } : {}) }); });
    }
  }
  const login: VaultItemDraft = { id: "login-1", name: "GitHub", kind: "login", target: { hosts: ["github.com"], username: "me" }, subject: "main" };
  let keeper: Keeper;
  beforeEach(() => {
    keeper = new Keeper();
    service.attachValueProvider(keeper);
  });

  it("hands the value to the app as the item's token or password and answers with the item turned on", async () => {
    const added = await service.createItemWithValue(draft({ approval: "notify" }), SECRET);
    expect(added).toMatchObject({ id: "item-1", enabled: true, approval: "notify" });
    expect(await service.createItemWithValue(login, "hunter2 ")).toMatchObject({ id: "login-1", enabled: true, subject: "main" });
    expect(keeper.stored.map(({ itemId, field, value }) => [itemId, field, value])).toEqual([["item-1", "token", SECRET], ["login-1", "password", "hunter2 "]]);
    expect(new Map(store.list().map((item) => [item.id, item.enabled]))).toEqual(new Map([["item-1", true], ["login-1", true]]));
  });

  it("keeps the item off, and so out of every agent's list, until the app has the value", async () => {
    keeper.mode = "hold";
    const adding = service.createItemWithValue(draft({ approval: "direct" }), SECRET);
    await flush();
    expect(screen.latest.items).toMatchObject([{ id: "item-1", enabled: false }]);
    expect(service.list(PICKLE)).toEqual([]);

    service.completeValueStore(keeper, { requestId: keeper.stored[0]!.requestId });
    expect(await adding).toMatchObject({ enabled: true });
    expect(service.list(PICKLE)).toHaveLength(1);
  });

  it("leaves an item the draft turns off as it is", async () => {
    const before = screen.snapshots.length;
    expect(await service.createItemWithValue(draft({ enabled: false }), SECRET)).toMatchObject({ enabled: false });
    expect(screen.snapshots.length - before).toBe(1);
  });

  it("creates nothing without an app to keep the value, or with one that cannot keep values", async () => {
    service.detachValueProvider(keeper);
    service.detachValueProvider(app);
    await expect(service.createItemWithValue(draft(), SECRET)).rejects.toMatchObject({ code: "vaultAppUnavailable" });
    service.attachValueProvider(app); // answers reads, has no way to keep a value
    await expect(service.createItemWithValue(draft(), SECRET)).rejects.toMatchObject({ code: "vaultAppUnavailable" });
    expect(store.list()).toEqual([]);
  });

  it("removes the item again when the Keychain refuses, the app does not answer in time, or the app goes away", async () => {
    keeper.mode = "refuse";
    await expect(service.createItemWithValue(draft(), SECRET)).rejects.toMatchObject({ code: "vaultKeychainFailed" });
    expect(store.list()).toEqual([]);

    keeper.mode = "hold";
    const late = service.createItemWithValue(draft(), SECRET);
    await flush();
    clock.advance(20_000);
    await expect(late).rejects.toMatchObject({ code: "vaultAppUnavailable" });
    expect(store.list()).toEqual([]);
    // The answer that comes after the limit finds nothing waiting.
    expect(service.completeValueStore(keeper, { requestId: keeper.stored.at(-1)!.requestId })).toBe(false);

    const gone = service.createItemWithValue(draft(), SECRET);
    await flush();
    service.detachValueProvider(keeper);
    await expect(gone).rejects.toMatchObject({ code: "vaultAppUnavailable" });
    expect(store.list()).toEqual([]);
    expect(screen.latest.items).toEqual([]);
  });

  it("takes the answer only from the app it asked", async () => {
    keeper.mode = "hold";
    const adding = service.createItemWithValue(draft(), SECRET);
    await flush();
    const requestId = keeper.stored[0]!.requestId;
    expect(service.completeValueStore(app, { requestId })).toBe(false);
    expect(store.get("item-1")?.enabled).toBe(false);
    expect(service.completeValueStore(keeper, { requestId })).toBe(true);
    await adding;
  });

  it("refuses a name or an id that is taken before the app is handed anything", async () => {
    service.createItem(draft());
    await expect(service.createItemWithValue(draft({ id: "item-2", name: "sentry api" }), SECRET)).rejects.toMatchObject({ code: "vaultNameTaken" });
    await expect(service.createItemWithValue(draft({ name: "Other" }), SECRET)).rejects.toMatchObject({ code: "vaultInvalid" });
    expect(keeper.stored).toEqual([]);
    expect(store.list()).toHaveLength(1);
  });
});

describe("clearing what ran out (5.5)", () => {
  beforeEach(() => {
    service.createItem(draft({ askTimeoutSeconds: 10 }));
    service.start();
  });

  it("sweeps a ticket past its limit and a grace, records a timeout, and then finds nothing for it", async () => {
    const { ticketId } = needsApproval(await begin());
    clock.advance(10_000 + VAULT_TICKET_SWEEP_GRACE_MS - 1_000);
    await expect(service.resolve(PICKLE, ticketId, "dismissed")).resolves.toEqual({ status: "denied", reason: "timeout" });

    const swept = needsApproval(await begin());
    clock.advance(10_000 + VAULT_TICKET_SWEEP_GRACE_MS + 5_000);
    expect(uses()[0]).toMatchObject({ outcome: "timeout", detail: "expired" });
    expect(await refusal(service.resolve(PICKLE, swept.ticketId, "dismissed"))).toBe("vaultApprovalExpired");
  });

  it("leaves a ticket with no time limit alone", async () => {
    service.updateItem("item-1", { askTimeoutSeconds: null });
    const { ticketId } = needsApproval(await begin());
    clock.advance(24 * 3_600_000);
    await expect(service.resolve(PICKLE, ticketId, "once")).resolves.toMatchObject({ status: "done" });
  });

  it("keeps at most 200 tickets waiting, dropping the oldest as expired", async () => {
    const first = needsApproval(await begin());
    for (let index = 0; index < VAULT_MAX_TICKETS; index += 1) await begin();
    expect(await refusal(service.resolve(PICKLE, first.ticketId, "once"))).toBe("vaultApprovalExpired");
  });
});

describe("a turn that was stopped (5.7)", () => {
  /** Lets the request in flight finish when the test says so. */
  const holdFetch = () => {
    let release: () => void = () => undefined;
    fetchResponse = () => new Promise<Response>((resolve) => { release = () => resolve(new Response('{"ok":true}', { status: 200, statusText: "OK" })); });
    return () => release();
  };

  it("ends a waiting notice when its turn is stopped, so the countdown never sends the request", async () => {
    service.createItem(draft({ approval: "notify", notifySeconds: 5 }));
    const pending = begin(PICKLE, { callId: "call-7" });
    await flush();
    expect(screen.latest.notices).toHaveLength(1);

    service.cancel(PICKLE, "call-7");

    await expect(pending).resolves.toEqual({ status: "denied", reason: "cancelled" });
    expect(screen.latest.notices).toEqual([]);
    expect(uses()[0]).toMatchObject({ outcome: "cancelled", approval: "notified", detail: "turnStopped" });
    clock.advance(10_000);
    await flush();
    expect(app.requests).toHaveLength(0);
    expect(fetchCalls).toHaveLength(0);
  });

  it("takes back an open ticket, and a later answer finds nothing to use", async () => {
    service.createItem(draft());
    const { ticketId } = needsApproval(await begin(PICKLE, { callId: "call-7" }));

    service.cancel(PICKLE, "call-7");

    expect(await refusal(service.resolve(PICKLE, ticketId, "once"))).toBe("vaultApprovalExpired");
    expect(uses()[0]).toMatchObject({ outcome: "cancelled", approval: "asked", detail: "turnStopped" });
    expect(app.requests).toHaveLength(0);
    expect(fetchCalls).toHaveLength(0);
  });

  it("does not send an allowed request when the turn is stopped while the value is fetched", async () => {
    service.createItem(draft());
    const { ticketId } = needsApproval(await begin(PICKLE, { callId: "call-7" }));
    app.mode = "hold";
    const answered = service.resolve(PICKLE, ticketId, "once");
    await flush();
    expect(app.requests).toHaveLength(1);

    service.cancel(PICKLE, "call-7");
    app.reply({ requestId: app.requests[0]!.requestId, value: SECRET });

    expect(await refusal(answered)).toBe("vaultChanged");
    expect(fetchCalls).toHaveLength(0);
    expect(uses()[0]).toMatchObject({ outcome: "cancelled", detail: "turnStopped" });
    expect(JSON.stringify(uses())).not.toContain(SECRET);
  });

  it("stops only the call it names, in the session it names, and an unknown call is no error", async () => {
    service.createItem(draft({ approval: "direct" }));
    app.mode = "hold";
    const other = begin(PICKLE, { callId: "call-8" });
    const sameIdOtherSession = begin("session-other", { callId: "call-7" });
    await flush();

    service.cancel(PICKLE, "call-7");
    service.cancel(PICKLE, "never-heard-of");
    for (const request of app.requests) app.reply({ requestId: request.requestId, value: SECRET });

    await expect(other).resolves.toMatchObject({ status: "done" });
    await expect(sameIdOtherSession).resolves.toMatchObject({ status: "done" });
  });

  it("does not take back a request that is already on its way", async () => {
    service.createItem(draft({ approval: "direct" }));
    const release = holdFetch();
    const pending = begin(PICKLE, { callId: "call-7" });
    await vi.waitFor(() => expect(fetchCalls).toHaveLength(1));

    service.cancel(PICKLE, "call-7");
    release();

    await expect(pending).resolves.toMatchObject({ status: "done" });
    expect(uses()[0]).toMatchObject({ outcome: "used" });
  });
});

describe("a daemon link that closed (5.5)", () => {
  it("ends the notices that came in on it and leaves the others", async () => {
    service.createItem(draft({ approval: "notify", notifySeconds: 5 }));
    const lost = begin(PICKLE, { callId: "c1" }, {}, "link-1");
    const kept = begin("session-other", { callId: "c2" }, {}, "link-2");
    await flush();

    service.linkClosed("link-1");

    await expect(lost).resolves.toEqual({ status: "denied", reason: "cancelled" });
    expect(uses()[0]).toMatchObject({ outcome: "cancelled", approval: "notified", detail: "linkClosed" });
    expect(screen.latest.notices).toHaveLength(1);
    clock.advance(5_000);
    await expect(kept).resolves.toMatchObject({ status: "done" });
    expect(fetchCalls).toHaveLength(1);
  });

  it("does not send a use that was waiting for the value when its link closed", async () => {
    service.createItem(draft({ approval: "direct" }));
    app.mode = "hold";
    const pending = begin(PICKLE, { callId: "c1" }, {}, "link-1");
    await flush();

    service.linkClosed("link-1");
    app.reply({ requestId: app.requests[0]!.requestId, value: SECRET });

    expect(await refusal(pending)).toBe("vaultChanged");
    expect(fetchCalls).toHaveLength(0);
    expect(uses()[0]).toMatchObject({ outcome: "cancelled", detail: "linkClosed" });
  });

  it("does not send an allowed request whose answer came in on a link that closed while the value was fetched", async () => {
    service.createItem(draft());
    const { ticketId } = needsApproval(await begin(PICKLE, { callId: "c1" }, {}, "link-1"));
    app.mode = "hold";
    const answered = service.resolve(PICKLE, ticketId, "once", "link-2");
    await flush();

    service.linkClosed("link-2");
    app.reply({ requestId: app.requests[0]!.requestId, value: SECRET });

    expect(await refusal(answered)).toBe("vaultChanged");
    expect(fetchCalls).toHaveLength(0);
  });

  it("keeps an open ticket, so the same dialog can still answer it when the link is back", async () => {
    service.createItem(draft());
    const { ticketId } = needsApproval(await begin(PICKLE, { callId: "c1" }, {}, "link-1"));

    service.linkClosed("link-1");

    await expect(service.resolve(PICKLE, ticketId, "once", "link-3")).resolves.toMatchObject({ status: "done" });
  });
});

describe("a setting that changed while a use waited for its value (5.4 step 2)", () => {
  it("still sends a use that went through a grant when the item was switched to 'use without asking', which clears the grant", async () => {
    service.createItem(draft());
    const first = needsApproval(await begin());
    await service.resolve(PICKLE, first.ticketId, "session");
    fetchCalls.length = 0;
    app.mode = "hold";
    const pending = begin();
    await flush();

    service.updateItem("item-1", { approval: "direct" });
    app.reply({ requestId: app.requests.at(-1)!.requestId, value: SECRET });

    await expect(pending).resolves.toMatchObject({ status: "done" });
    expect(fetchCalls).toHaveLength(1);
  });

  it("still sends a use that went through a grant when another request's 'always' switched the item", async () => {
    service.createItem(draft());
    const first = needsApproval(await begin());
    await service.resolve(PICKLE, first.ticketId, "session");
    fetchCalls.length = 0;
    app.mode = "hold";
    const pending = begin();
    await flush();
    const held = app.requests.at(-1)!.requestId;
    app.mode = "answer";
    const other = needsApproval(await begin("session-other", { callId: "call-other" }));
    await service.resolve("session-other", other.ticketId, "always");
    app.reply({ requestId: held, value: SECRET });

    await expect(pending).resolves.toMatchObject({ status: "done" });
  });

  it("sends a notified use once the item went direct, and refuses it once the item turned to ask", async () => {
    service.createItem(draft({ approval: "notify", notifySeconds: 5 }));
    app.mode = "hold";
    const toDirect = begin(PICKLE, { callId: "c1" });
    await flush();
    clock.advance(5_000);
    await flush();
    expect(app.requests).toHaveLength(1);
    service.updateItem("item-1", { approval: "direct" });
    app.reply({ requestId: app.requests[0]!.requestId, value: SECRET });
    await expect(toDirect).resolves.toMatchObject({ status: "done" });

    service.updateItem("item-1", { approval: "notify" });
    const toAsk = begin(PICKLE, { callId: "c2" });
    await flush();
    clock.advance(5_000);
    await flush();
    service.updateItem("item-1", { approval: "ask" });
    app.reply({ requestId: app.requests[1]!.requestId, value: SECRET });
    expect(await refusal(toAsk)).toBe("vaultChanged");
    expect(fetchCalls).toHaveLength(1);
  });
});

describe("stopping", () => {
  it("ends the waiting notices and value requests, and leaves no timer running", async () => {
    service.createItem(draft({ approval: "notify" }));
    service.start();
    const notice = begin();
    await flush();
    service.stop();
    expect(await refusal(notice)).toBe("vaultUnavailable");
    expect(clock.pending).toBe(0);

    service = new VaultService({ store, fetch: (async () => new Response("x")) as typeof fetch, now: () => clock.now, schedule: clock.schedule });
    service.createItem(draft({ id: "item-2", name: "Direct", approval: "direct" }));
    const held = new FakeApp(() => service);
    held.mode = "hold";
    service.attachValueProvider(held);
    const value = service.begin(PICKLE, pickle, action({ item: "Direct" }));
    await flush();
    service.stop();
    expect(await refusal(value)).toBe("vaultUnavailable");
    expect(clock.pending).toBe(0);
  });
});

describe("changing the hosts of items (13, picky vault-set)", () => {
  const login = (n: number, hosts: string[]): VaultItemDraft => ({ id: `login-${n}`, name: `Login ${n}`, kind: "login", target: { hosts, username: "me" } });

  it("ties a token to no destination: it then goes to any host and into a command, keeping its header, and the remembered answer is taken back", async () => {
    service.createItem(draft({ target: { hosts: ["sentry.io"], header: "X-Key", prefix: "", methods: ["GET"] } }));
    await service.resolve(PICKLE, needsApproval(await begin()).ticketId, "session");
    expect(screen.latest.grants).toHaveLength(1);
    expect(await refusal(service.begin(PICKLE, pickle, { route: "command", item: "Sentry API", env: "SENTRY_TOKEN", command: "sentry-cli info", callId: "c-1" }))).toBe("vaultTargetNotAllowed");

    expect(service.updateItems(["item-1"], { hosts: [] })).toEqual(["item-1"]);
    expect(store.get("item-1")?.target).toEqual({ hosts: [], header: "X-Key", prefix: "", methods: ["GET"] });
    expect(screen.latest.grants).toEqual([]);

    service.updateItem("item-1", { approval: "direct" });
    await expect(begin(PICKLE, { url: "https://api.other.example/v1" })).resolves.toMatchObject({ status: "done" });
    expect(fetchCalls.at(-1)?.headers.get("x-key")).toBe(SECRET);
    await expect(service.begin(PICKLE, pickle, { route: "command", item: "Sentry API", env: "SENTRY_TOKEN", command: "sentry-cli info", callId: "c-2" })).resolves.toMatchObject({ status: "done" });
  });

  it("replaces the hosts, or removes and then adds some, on each item; a token tied to a host is again refused elsewhere", async () => {
    service.createItem(draft({ approval: "direct", target: { hosts: [], header: "Authorization", prefix: "Bearer " } }));
    service.createItem(login(2, ["a.example.com", "b.example.com"]));

    expect(service.updateItems(["item-1"], { hosts: ["api.anthropic.com"] })).toEqual(["item-1"]);
    expect(await refusal(begin(PICKLE, { url: "https://api.other.example/v1" }))).toBe("vaultTargetNotAllowed");

    expect(service.updateItems(["item-1", "login-2"], { removeHosts: ["a.example.com", "api.anthropic.com"], addHosts: ["c.example.com"] })).toEqual(["item-1", "login-2"]);
    expect(store.get("item-1")?.target.hosts).toEqual(["c.example.com"]);
    expect(store.get("login-2")?.target).toEqual({ hosts: ["b.example.com", "c.example.com"], username: "me" });
  });

  it("keeps a login's sites: refuses one left without a site, a site without a domain, or more than ten hosts, and then changes none of the items", () => {
    service.createItem(draft({ target: { hosts: ["sentry.io"], header: "Authorization", prefix: "Bearer " } }));
    service.createItem(login(2, ["a.example.com"]));
    const before = screen.snapshots.length;

    for (const patch of [{ hosts: [] }, { removeHosts: ["a.example.com"] }, { addHosts: ["localhost"] }, { addHosts: Array.from({ length: 10 }, (_, n) => `h${n}.example.com`) }]) {
      expect(() => service.updateItems(["item-1", "login-2"], patch), JSON.stringify(patch)).toThrowError(expect.objectContaining({ code: "vaultInvalid" }));
    }
    expect(store.get("item-1")?.target.hosts).toEqual(["sentry.io"]);
    expect(store.get("login-2")?.target.hosts).toEqual(["a.example.com"]);
    expect(screen.snapshots).toHaveLength(before);
  });

  it("keeps session grants when only the host order changes, even alongside a note", async () => {
    const hosts = ["sentry.io", "us.sentry.io"];
    service.createItem(draft({ target: { hosts, header: "Authorization", prefix: "Bearer " } }));
    await service.resolve(PICKLE, needsApproval(await begin()).ticketId, "session");
    const before = screen.snapshots.length;
    const reversed = [...hosts].reverse();
    service.updateItems(["item-1"], { hosts: reversed });
    expect(screen.snapshots).toHaveLength(before);
    service.updateItems(["item-1"], { hosts: reversed, note: "Release" });
    expect(store.get("item-1")).toMatchObject({ note: "Release", target: { hosts } });
    expect(screen.latest.grants).toHaveLength(1);
    expect(await begin()).toMatchObject({ status: "done" });
  });

  it("accepts adding a host an item already has to one with ten hosts, and keeps ten", () => {
    const ten = Array.from({ length: 10 }, (_, n) => `h${n}.example.com`);
    service.createItem(draft({ target: { hosts: ten, header: "Authorization", prefix: "Bearer " } }));

    expect(service.updateItems(["item-1"], { addHosts: ["h3.example.com"] })).toEqual(["item-1"]);
    expect(store.get("item-1")?.target.hosts).toEqual(ten);
  });

  it("refuses removing a token's last host, which would let it go anywhere, unless asked for with no hosts; a token with none still gets hosts added", () => {
    service.createItem(draft({ target: { hosts: ["sentry.io"], header: "Authorization", prefix: "Bearer " } }));
    service.createItem({ ...draft({ target: { hosts: [], header: "Authorization", prefix: "Bearer " } }), id: "item-2", name: "Open API" });

    expect(() => service.updateItems(["item-1"], { removeHosts: ["sentry.io"] })).toThrowError(expect.objectContaining({ code: "vaultInvalid" }));
    expect(store.get("item-1")?.target.hosts).toEqual(["sentry.io"]);

    expect(service.updateItems(["item-2"], { addHosts: ["api.example.com"] })).toEqual(["item-2"]);
    expect(store.get("item-2")?.target.hosts).toEqual(["api.example.com"]);
  });
});
