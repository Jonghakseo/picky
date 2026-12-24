/**
 * The Vault's web logins (docs/vault-implementation.md 10), driven through the service's public methods with a manual clock, a fake
 * app that answers password and one-time code requests, and a fake tab. The cases that matter are the races: the tab moves, the
 * setting changes, or the turn is stopped while a use waits for the user, for the app, or for the next code, and the service has to
 * look again before it types anything.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectPrivateToUser } from "../__tests__/private-path.js";
import { VaultRequestError, type VaultAction, type VaultOutcome } from "../domain/vault.js";
import { PickyDatabase } from "./picky-db.js";
import { VaultBrowserError, type VaultBrowserPort } from "./vault-browser.js";
import { VaultError, VaultService, VAULT_OTP_WAIT_MARGIN_MS, type VaultSnapshot, type VaultValueField, type VaultValueProvider } from "./vault-service.js";
import { VaultStore } from "./vault-store.js";

const START = Date.parse("2026-11-14T02:00:00.000Z");
const PASSWORD = "hunter2-Pa55!";
const PICKLE = "session-42";
const MAIN = "picky";
const ITEM_ID = "login-1";

class ManualClock {
  now = START;
  private seq = 0;
  private readonly timers = new Map<number, { at: number; callback: () => void }>();
  schedule = (callback: () => void, ms: number): (() => void) => {
    const id = (this.seq += 1);
    this.timers.set(id, { at: this.now + ms, callback });
    return () => { this.timers.delete(id); };
  };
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

class FakeTab implements VaultBrowserPort {
  url = "https://github.com/login";
  urlError: VaultBrowserError | undefined;
  /** Held reads: the tab's address is taken when the gate opens, so a test can move the tab while a read is in flight. */
  gate: Promise<void> | undefined;
  reads = 0;
  fills: Array<{ uid: string; value: string }> = [];
  clicks: string[] = [];
  enters = 0;
  shots: Array<{ uid: string | undefined; filePath: string }> = [];
  failFill: string | undefined;
  failShot = false;
  async pageUrl(): Promise<string> {
    this.reads += 1;
    if (this.gate) await this.gate;
    if (this.urlError) throw this.urlError;
    return this.url;
  }
  async fill(_pageId: string, uid: string, value: string): Promise<void> {
    if (this.failFill === uid) throw new VaultBrowserError("failed", "Failed to interact with the element.");
    this.fills.push({ uid, value });
  }
  async click(_pageId: string, uid: string): Promise<void> { this.clicks.push(uid); }
  async pressEnter(): Promise<void> { this.enters += 1; }
  async screenshot(_pageId: string, uid: string | undefined, filePath: string): Promise<void> {
    if (this.failShot) throw new VaultBrowserError("failed", "The screenshot failed.");
    this.shots.push({ uid, filePath });
    writeFileSync(filePath, "png");
  }
  get filledUids(): string[] { return this.fills.map((fill) => fill.uid); }
}

class FakeApp implements VaultValueProvider {
  requests: Array<{ requestId: string; itemId: string; field: VaultValueField }> = [];
  enrollRequests: Array<{ requestId: string; itemId: string; imagePath: string; existedThen: boolean }> = [];
  mode: "answer" | "hold" = "answer";
  /** Codes handed out in order; the last one repeats. */
  codes: Array<{ value: string; expiresInSeconds: number }> = [{ value: "111111", expiresInSeconds: 20 }];
  enrollAnswer: { issuer?: string; account?: string; errorCode?: "vaultOtpNoQr" | "vaultOtpUnsupported" | "vaultKeychainFailed" } = { issuer: "GitHub", account: "me@example.com" };
  private codeIndex = 0;
  constructor(private readonly service: () => VaultService) {}
  requestVaultValue(requestId: string, itemId: string, field: VaultValueField): void {
    this.requests.push({ requestId, itemId, field });
    if (this.mode !== "answer") return;
    queueMicrotask(() => this.replyTo(requestId, field));
  }
  replyTo(requestId: string, field: VaultValueField): void {
    if (field === "otpCode") {
      const code = this.codes[Math.min(this.codeIndex, this.codes.length - 1)]!;
      this.codeIndex += 1;
      this.service().completeValueRequest(this, { requestId, value: code.value, expiresInSeconds: code.expiresInSeconds });
    } else {
      this.service().completeValueRequest(this, { requestId, value: PASSWORD });
    }
  }
  /** Answers the oldest open request of `field` (for `hold`). */
  release(field: VaultValueField): void {
    const request = this.requests.find((candidate) => candidate.field === field && !this.answered.has(candidate.requestId));
    if (!request) throw new Error(`no open ${field} request`);
    this.answered.add(request.requestId);
    this.replyTo(request.requestId, field);
  }
  private readonly answered = new Set<string>();
  requestVaultOtpEnroll(requestId: string, itemId: string, imagePath: string): void {
    this.enrollRequests.push({ requestId, itemId, imagePath, existedThen: existsSync(imagePath) });
    queueMicrotask(() => this.service().completeOtpEnroll(this, { requestId, ...this.enrollAnswer }));
  }
}

class Screen {
  snapshots: VaultSnapshot[] = [];
  sendVaultSnapshot(snapshot: VaultSnapshot): void { this.snapshots.push(snapshot); }
  get latest(): VaultSnapshot { return this.snapshots.at(-1)!; }
}

let database: PickyDatabase;
let store: VaultStore;
let clock: ManualClock;
let service: VaultService;
let tab: FakeTab;
let app: FakeApp;
let screen: Screen;
let tmpDir: string;
let ids: number;

const flush = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

function makeService(options: { browser?: boolean } = {}): void {
  service = new VaultService({
    store,
    ...(options.browser === false ? {} : { browser: tab }),
    tmpDir,
    now: () => clock.now,
    schedule: clock.schedule,
    idFactory: (kind) => `${kind}-${(ids += 1)}`,
  });
  app = new FakeApp(() => service);
  service.attachValueProvider(app);
  screen = new Screen();
  service.attach(screen, { desktop: true });
}

beforeEach(() => {
  database = new PickyDatabase(":memory:");
  store = new VaultStore(database);
  clock = new ManualClock();
  tab = new FakeTab();
  ids = 0;
  tmpDir = mkdtempSync(path.join(tmpdir(), "vault-login-"));
  makeService();
});
afterEach(() => {
  service.stop();
  database.close();
  rmSync(tmpDir, { recursive: true, force: true });
});

/** A GitHub login with the user name stored; `direct` turns both its password and (when it has one) its code to direct. */
function login(options: { approval?: "ask" | "notify" | "direct"; otp?: "none" | "ask" | "notify" | "direct"; subject?: "main" | "pickle" | "both"; hosts?: string[] } = {}): void {
  service.createItem({
    id: ITEM_ID,
    name: "GitHub",
    kind: "login",
    target: { hosts: options.hosts ?? ["github.com"], username: "me@example.com" },
    subject: options.subject ?? "both",
  });
  const otp = options.otp ?? "none";
  service.updateItem(ITEM_ID, { approval: options.approval ?? "direct", ...(otp !== "none" ? { otp: { approval: otp } } : {}) });
}

const fill = (overrides: Partial<Extract<VaultAction, { route: "browser" }>> = {}): VaultAction => ({
  route: "browser",
  callId: "call-1",
  item: "GitHub",
  pageId: "3",
  fields: { username: "1_4", password: "1_6" },
  submit: { click: "1_8" },
  ...overrides,
});
const pickle = { externalTurn: false, hasUI: true, label: "릴리즈 준비" };
const begin = (action: VaultAction = fill(), sessionId = PICKLE, requester: Partial<typeof pickle> = {}, linkId?: string) => service.begin(sessionId, { ...pickle, ...requester }, action, linkId);
const uses = () => service.listUses({ itemId: ITEM_ID });
const refusal = async (promise: Promise<unknown>): Promise<VaultRequestError> => {
  const error = await promise.then(() => undefined, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(VaultRequestError);
  return error as VaultRequestError;
};
const needsApproval = (outcome: VaultOutcome) => {
  expect(outcome.status).toBe("needsApproval");
  return outcome as Extract<VaultOutcome, { status: "needsApproval" }>;
};
/** Nothing the Host keeps or sends back holds the password or a code. */
const expectNoSecretsIn = (...things: unknown[]): void => {
  const text = JSON.stringify([things, uses(), screen.latest]);
  expect(text).not.toContain(PASSWORD);
  expect(text).not.toMatch(/111111|222222|333333/u);
};

describe("filling a login (10.4)", () => {
  it("types the stored user name and the password, submits, and reports only what was filled and where the tab is", async () => {
    login();
    const outcome = await begin();

    expect(outcome).toEqual({ status: "done", fill: { filled: ["username", "password"], submitted: true, page: "github.com/login" } });
    expect(tab.fills).toEqual([{ uid: "1_4", value: "me@example.com" }, { uid: "1_6", value: PASSWORD }]);
    expect(tab.clicks).toEqual(["1_8"]);
    expect(app.requests.map((request) => request.field)).toEqual(["password"]);
    expect(uses()[0]).toMatchObject({ route: "browser", outcome: "used", approval: "direct", target: "github.com/login", secrets: ["password"] });
    expectNoSecretsIn(outcome);
  });

  it("does not require a submit: it only fills, and leaves what it filled in the page", async () => {
    login();
    const outcome = await begin(fill({ submit: undefined }));

    expect(outcome).toMatchObject({ status: "done", fill: { submitted: false } });
    expect(tab.fills.map((entry) => entry.uid)).toEqual(["1_4", "1_6"]);
    expect(tab.clicks).toEqual([]);
    expect(tab.enters).toBe(0);
  });

  it("presses Enter when that is the submit", async () => {
    login();
    await begin(fill({ submit: { key: "Enter" } }));
    expect(tab.enters).toBe(1);
    expect(tab.clicks).toEqual([]);
  });

  it("fills a user name alone without asking for the password, and without asking at all when nothing secret goes in", async () => {
    login({ approval: "ask" });
    const outcome = await begin(fill({ fields: { username: "1_4" }, submit: undefined }));

    expect(outcome).toMatchObject({ status: "done", fill: { filled: ["username"] } });
    expect(app.requests).toEqual([]);
    expect(uses()[0]).toMatchObject({ target: "github.com/login", secrets: [], approval: "direct" });
  });

  it("lists a login with its user name and one-time code settings, and never a value", () => {
    login({ otp: "notify" });
    const [listed] = service.list(PICKLE);
    expect(listed).toEqual({ name: "GitHub", kind: "login", hosts: ["github.com"], approval: "direct", username: "me@example.com", hasOtp: true, otpApproval: "notify" });
  });

  it("refuses what is not a login, a fill of nothing, a code field without a code, and a missing user name", async () => {
    service.createItem({ id: "tok", name: "Sentry", kind: "token", target: { hosts: ["sentry.io"], header: "Authorization", prefix: "Bearer " } });
    expect((await refusal(begin(fill({ item: "Sentry" })))).code).toBe("vaultItemUnavailable");
    login();
    expect((await refusal(begin(fill({ fields: {} })))).code).toBe("vaultInvalid");
    expect((await refusal(begin(fill({ fields: { otp: "2_1" } })))).code).toBe("vaultOtpMissing");
    expect(tab.reads).toBe(0);
    service.updateItem(ITEM_ID, { target: { hosts: ["github.com"], username: "" } });
    expect((await refusal(begin(fill()))).code).toBe("vaultInvalid");
  });

  it("is not for a requester the item's subject leaves out", async () => {
    login({ subject: "main" });
    expect((await refusal(begin(fill(), PICKLE))).code).toBe("vaultItemUnavailable");
    await expect(begin(fill(), MAIN)).resolves.toMatchObject({ status: "done" });
  });

  it("turns an engine failure into vaultFillFailed without the engine's body, and records it", async () => {
    login();
    tab.failFill = "1_6";
    const error = await refusal(begin());

    expect(error.code).toBe("vaultFillFailed");
    expect(error.message).not.toContain(PASSWORD);
    expect(uses()[0]).toMatchObject({ outcome: "failed", detail: "vaultFillFailed" });
    expect(tab.clicks).toEqual([]);
  });
});

describe("the tab's address (10.1)", () => {
  it.each([
    ["accounts.github.com", "https://accounts.github.com/session"],
    ["github.com with a path and a query", "https://github.com/login?return_to=%2F"],
  ])("accepts %s", async (_name, url) => {
    login();
    tab.url = url;
    await expect(begin()).resolves.toMatchObject({ status: "done" });
  });

  it.each([
    ["another site", "https://evil.com/login"],
    ["a look-alike that only ends the same", "https://evilgithub.com/login"],
    ["the site as a subdomain of another", "https://github.com.evil.com/login"],
    ["plain http", "http://github.com/login"],
    ["another port", "https://github.com:8443/login"],
    ["user info", "https://me@github.com/login"],
    ["a page that is not a site", "about:blank"],
  ])("refuses %s before asking the app for anything", async (_name, url) => {
    login();
    tab.url = url;
    const error = await refusal(begin());

    expect(error.code).toBe("vaultPageMismatch");
    expect(app.requests).toEqual([]);
    expect(tab.fills).toEqual([]);
    expect(uses()[0]).toMatchObject({ outcome: "refused", detail: "vaultPageMismatch", route: "browser" });
  });

  it("is refused when Picky's Chrome connection is not running, or there is none", async () => {
    login();
    tab.urlError = new VaultBrowserError("unavailable", "Picky's Chrome connection is not running.");
    expect((await refusal(begin())).code).toBe("vaultBrowserUnavailable");
    service.stop();
    makeService({ browser: false });
    expect((await refusal(begin())).code).toBe("vaultBrowserUnavailable");
  });

  it("is read again after the user answers: a tab that moved to another site while the question waited gets nothing", async () => {
    login({ approval: "ask" });
    const { ticketId } = needsApproval(await begin());
    tab.url = "https://evil.com/phish";

    expect((await refusal(service.resolve(PICKLE, ticketId, "once"))).code).toBe("vaultPageMismatch");
    expect(app.requests).toEqual([]);
    expect(tab.fills).toEqual([]);
    expect(service.snapshot().grants).toEqual([]);
  });

  it("is read again just before the values go in: a tab that moved while the app read the password gets nothing", async () => {
    login();
    app.mode = "hold";
    const pending = refusal(begin());
    await flush();
    tab.url = "https://evil.com/phish";
    app.release("password");

    expect((await pending).code).toBe("vaultPageMismatch");
    expect(tab.fills).toEqual([]);
    expectNoSecretsIn();
  });

  it("looks at the item again after reading the tab: hosts changed meanwhile are the ones the tab is held to", async () => {
    login();
    let open!: () => void;
    tab.gate = new Promise<void>((resolve) => { open = resolve; });
    const pending = refusal(begin());
    await flush();
    service.updateItem(ITEM_ID, { target: { hosts: ["gitlab.com"], username: "me@example.com" } });
    open();

    expect((await pending).code).toBe("vaultPageMismatch");
    expect(app.requests).toEqual([]);
  });

  it("looks at the item again after reading the tab: an item turned off meanwhile is not used", async () => {
    login();
    let open!: () => void;
    tab.gate = new Promise<void>((resolve) => { open = resolve; });
    const pending = refusal(begin());
    await flush();
    service.updateItem(ITEM_ID, { enabled: false });
    open();

    expect((await pending).code).toBe("vaultItemUnavailable");
    expect(app.requests).toEqual([]);
  });
});

describe("how a fill is approved (10.4 steps 4 and 5)", () => {
  it("asks when the one-time code asks, even though the password goes direct, and offers every scope a request offers", async () => {
    login({ approval: "direct", otp: "ask" });
    const outcome = needsApproval(await begin(fill({ fields: { username: "1_4", password: "1_6", otp: "2_1" } })));

    expect(outcome.prompt).toMatchObject({ itemName: "GitHub", route: "browser", secrets: ["password", "otp"], target: "github.com/login", scopes: ["once", "session", "always"] });
    expect(app.requests).toEqual([]);
  });

  it("asks when the password asks and the code goes direct, and goes direct only when both do", async () => {
    login({ approval: "ask", otp: "direct" });
    const fields = { password: "1_6", otp: "2_1" };
    needsApproval(await begin(fill({ fields })));
    service.updateItem(ITEM_ID, { approval: "direct" });
    await expect(begin(fill({ fields, callId: "call-2" }))).resolves.toMatchObject({ status: "done" });
  });

  it("offers `once` and `always` to the main agent, and `once` only in a turn that began outside, whatever goes in", async () => {
    login({ approval: "direct", otp: "direct" });
    expect(needsApproval(await begin(fill(), MAIN, { externalTurn: true })).prompt.scopes).toEqual(["once"]);
    expect(needsApproval(await begin(fill({ fields: { username: "1_4" }, callId: "call-2" }), MAIN, { externalTurn: true })).prompt.scopes).toEqual(["once"]);
    service.updateItem(ITEM_ID, { approval: "ask" });
    expect(needsApproval(await begin(fill({ callId: "call-3" }), MAIN)).prompt.scopes).toEqual(["once", "always"]);
  });

  it("remembers an `until this Pickle ends` answer for each secret it put in, so neither is asked again", async () => {
    login({ approval: "ask", otp: "ask" });
    app.codes = [{ value: "111111", expiresInSeconds: 20 }, { value: "222222", expiresInSeconds: 20 }];
    const fields = { password: "1_6", otp: "2_1" };
    const { ticketId } = needsApproval(await begin(fill({ fields })));
    await service.resolve(PICKLE, ticketId, "session");

    expect(service.snapshot().grants.map((grant) => grant.secret).sort()).toEqual(["otp", "primary"]);
    await expect(begin(fill({ fields, callId: "call-2" }))).resolves.toMatchObject({ status: "done" });
    expect(uses()[0]).toMatchObject({ approval: "grant" });
  });

  it("asks again when only one of the two secrets is remembered", async () => {
    login({ approval: "ask", otp: "ask" });
    const { ticketId } = needsApproval(await begin(fill({ fields: { password: "1_6" } })));
    await service.resolve(PICKLE, ticketId, "session");

    expect(service.snapshot().grants.map((grant) => grant.secret)).toEqual(["primary"]);
    needsApproval(await begin(fill({ fields: { password: "1_6", otp: "2_1" }, callId: "call-2" })));
  });

  it("turns each secret the answer used to `direct` on `always`: the password through the item's own setting, the code through its own", async () => {
    login({ approval: "ask", otp: "ask" });
    const { ticketId } = needsApproval(await begin(fill({ fields: { password: "1_6", otp: "2_1" } }), MAIN));
    await service.resolve(MAIN, ticketId, "always");

    const item = screen.latest.items[0]!;
    expect(item).toMatchObject({ approval: "direct", otp: { approval: "direct" } });
    // The user name alone never touches a secret's setting, and a password alone leaves the code's.
    service.updateItem(ITEM_ID, { approval: "ask", otp: { approval: "ask" } });
    const second = needsApproval(await begin(fill({ fields: { password: "1_6" }, callId: "call-2" }), MAIN));
    await service.resolve(MAIN, second.ticketId, "always");
    expect(screen.latest.items[0]).toMatchObject({ approval: "direct", otp: { approval: "ask" } });
  });

  it("drops the grants for the code when its setting changes, and keeps the password's", async () => {
    login({ approval: "ask", otp: "ask" });
    const { ticketId } = needsApproval(await begin(fill({ fields: { password: "1_6", otp: "2_1" } })));
    await service.resolve(PICKLE, ticketId, "session");
    service.updateItem(ITEM_ID, { otp: { notifySeconds: 9 } });

    expect(service.snapshot().grants.map((grant) => grant.secret)).toEqual(["primary"]);
    service.updateItem(ITEM_ID, { target: { hosts: ["github.com", "github.io"], username: "me@example.com" } });
    expect(service.snapshot().grants).toEqual([]);
  });

  it("lets the user take back one secret's grant, or both", async () => {
    login({ approval: "ask", otp: "ask" });
    const { ticketId } = needsApproval(await begin(fill({ fields: { password: "1_6", otp: "2_1" } })));
    await service.resolve(PICKLE, ticketId, "session");

    service.revokeGrant(ITEM_ID, PICKLE, "otp");
    expect(service.snapshot().grants.map((grant) => grant.secret)).toEqual(["primary"]);
    service.revokeGrant(ITEM_ID, PICKLE);
    expect(service.snapshot().grants).toEqual([]);
    expect(() => service.revokeGrant(ITEM_ID, PICKLE)).toThrow(VaultError);
  });

  it("counts down for the longest of the secrets that count down, and goes ahead when it fires", async () => {
    login({ approval: "notify", otp: "notify" });
    service.updateItem(ITEM_ID, { notifySeconds: 4, otp: { notifySeconds: 9 } });
    const pending = begin(fill({ fields: { password: "1_6", otp: "2_1" } }));
    await flush();

    expect(screen.latest.notices).toHaveLength(1);
    expect(Date.parse(screen.latest.notices[0]!.firesAt) - Date.parse(screen.latest.notices[0]!.startedAt)).toBe(9_000);
    expect(screen.latest.notices[0]).toMatchObject({ route: "browser", target: "github.com/login", secrets: ["password", "otp"] });
    clock.advance(9_000);
    await expect(pending).resolves.toMatchObject({ status: "done", fill: { filled: ["password", "otp"] } });
  });

  it("reads the tab again when a countdown fires: a tab that moved during it gets nothing", async () => {
    login({ approval: "notify" });
    const pending = refusal(begin());
    await flush();
    tab.url = "https://evil.com/";
    clock.advance(5_000);

    expect((await pending).code).toBe("vaultPageMismatch");
    expect(tab.fills).toEqual([]);
  });

  it("does not type a value when the password's setting became ask while the app read it", async () => {
    login({ approval: "direct" });
    app.mode = "hold";
    const pending = refusal(begin());
    await flush();
    service.updateItem(ITEM_ID, { approval: "ask" });
    app.release("password");

    expect((await pending).code).toBe("vaultChanged");
    expect(tab.fills).toEqual([]);
  });
});

describe("the one-time code (10.1, 10.4 step 6)", () => {
  const withOtp = { username: "1_4", password: "1_6", otp: "2_1" };

  it("is asked for last, once the other fields are in, and typed into its field", async () => {
    login({ otp: "direct" });
    const outcome = await begin(fill({ fields: withOtp }));

    expect(outcome).toMatchObject({ status: "done", fill: { filled: ["username", "password", "otp"] } });
    expect(app.requests.map((request) => request.field)).toEqual(["password", "otpCode"]);
    expect(tab.fills.map((entry) => entry.uid)).toEqual(["1_4", "1_6", "2_1"]);
    expect(tab.fills.at(-1)?.value).toBe("111111");
    expect(uses()[0]).toMatchObject({ route: "browser", target: "github.com/login", secrets: ["password", "otp"] });
    expectNoSecretsIn(outcome);
  });

  it("types a code one digit at a time into several fields, and refuses when the counts differ", async () => {
    login({ otp: "direct" });
    await begin(fill({ fields: { otp: ["2_1", "2_2", "2_3", "2_4", "2_5", "2_6"] }, submit: undefined }));
    expect(tab.fills.map((entry) => entry.value)).toEqual(["1", "1", "1", "1", "1", "1"]);

    tab.fills = [];
    app.codes = [{ value: "222222", expiresInSeconds: 20 }];
    const error = await refusal(begin(fill({ fields: { otp: ["2_1", "2_2", "2_3"] }, callId: "call-2" })));
    expect(error.code).toBe("vaultFillFailed");
    expect(tab.fills).toEqual([]);
  });

  it("never types the same code twice: it waits for the code to end, asks again, and types the new one", async () => {
    login({ otp: "direct" });
    app.codes = [{ value: "111111", expiresInSeconds: 10 }, { value: "111111", expiresInSeconds: 10 }, { value: "222222", expiresInSeconds: 30 }];
    await begin(fill({ fields: withOtp, submit: undefined }));
    tab.fills = [];

    const second = begin(fill({ fields: withOtp, callId: "call-2" }));
    await flush();
    expect(app.requests.filter((request) => request.field === "otpCode")).toHaveLength(2);
    expect(tab.fills.map((entry) => entry.value)).toEqual(["me@example.com", PASSWORD]);

    clock.advance(10_000 + VAULT_OTP_WAIT_MARGIN_MS);
    await expect(second).resolves.toMatchObject({ status: "done" });
    expect(tab.fills.at(-1)).toEqual({ uid: "2_1", value: "222222" });
    expect(tab.clicks).toEqual(["1_8"]);
  });

  it("fails, without typing the code or submitting, when the same code comes back after the wait", async () => {
    login({ otp: "direct" });
    app.codes = [{ value: "111111", expiresInSeconds: 10 }];
    await begin(fill({ fields: withOtp, submit: undefined }));
    tab.fills = [];

    const second = refusal(begin(fill({ fields: withOtp, callId: "call-2" })));
    await flush();
    clock.advance(10_000 + VAULT_OTP_WAIT_MARGIN_MS);
    const error = await second;

    expect(error.code).toBe("vaultFillFailed");
    expect(error.message).not.toMatch(/111111/u);
    expect(tab.fills.map((entry) => entry.uid)).toEqual(["1_4", "1_6"]);
    expect(tab.clicks).toEqual([]);
  });

  it("waits at most 35 seconds for the next code, whatever life the app says the last one has", async () => {
    login({ otp: "direct" });
    app.codes = [{ value: "111111", expiresInSeconds: 300 }];
    await begin(fill({ fields: withOtp, submit: undefined }));

    let settled = false;
    const second = refusal(begin(fill({ fields: withOtp, callId: "call-2" }))).finally(() => { settled = true; });
    await flush();
    clock.advance(34_000);
    await flush();
    expect(settled).toBe(false);
    clock.advance(1_000);
    expect((await second).code).toBe("vaultFillFailed");
  });

  it("waits for the next code when the one it got has under three seconds left", async () => {
    login({ otp: "direct" });
    app.codes = [{ value: "111111", expiresInSeconds: 2 }, { value: "222222", expiresInSeconds: 30 }];
    const pending = begin(fill({ fields: withOtp }));
    await flush();
    expect(tab.fills.map((entry) => entry.uid)).toEqual(["1_4", "1_6"]);

    clock.advance(2_000 + VAULT_OTP_WAIT_MARGIN_MS);
    await expect(pending).resolves.toMatchObject({ status: "done" });
    expect(tab.fills.at(-1)).toEqual({ uid: "2_1", value: "222222" });
  });

  it("ends the wait at once when the turn is stopped, and then neither types the code nor submits (what was already filled stays)", async () => {
    login({ otp: "direct" });
    app.codes = [{ value: "111111", expiresInSeconds: 10 }];
    await begin(fill({ fields: withOtp, submit: undefined }));
    tab.fills = [];

    const second = refusal(begin(fill({ fields: withOtp, callId: "call-2" })));
    await flush();
    service.cancel(PICKLE, "call-2");
    const error = await second;

    expect(error.code).toBe("vaultChanged");
    expect(tab.fills.map((entry) => entry.uid)).toEqual(["1_4", "1_6"]);
    expect(tab.clicks).toEqual([]);
    expect(uses()[0]).toMatchObject({ outcome: "cancelled", detail: "turnStopped" });
  });

  it.each([
    ["the code's setting became ask", () => service.updateItem(ITEM_ID, { otp: { approval: "ask" } })],
    ["the one-time code was removed", () => service.updateItem(ITEM_ID, { otp: null })],
  ])("is not typed when %s while the app made it", async (_name, change) => {
    login({ otp: "direct" });
    app.mode = "hold";
    const pending = refusal(begin(fill({ fields: withOtp })));
    await flush();
    app.release("password");
    await flush();
    expect(app.requests.at(-1)?.field).toBe("otpCode");
    change();
    app.release("otpCode");

    expect((await pending).code).toBe("vaultChanged");
    expect(tab.fills.map((entry) => entry.uid)).toEqual(["1_4", "1_6"]);
    expect(tab.clicks).toEqual([]);
  });

  it("is not typed when the tab moved after the password went in", async () => {
    login({ otp: "direct" });
    app.mode = "hold";
    const pending = refusal(begin(fill({ fields: withOtp })));
    await flush();
    app.release("password");
    await flush();
    tab.url = "https://evil.com/";
    app.release("otpCode");

    expect((await pending).code).toBe("vaultPageMismatch");
    expect(tab.fills.map((entry) => entry.uid)).toEqual(["1_4", "1_6"]);
  });

  it("forgets the last code of a login whose one-time code was removed and set up again", async () => {
    login({ otp: "direct" });
    app.codes = [{ value: "111111", expiresInSeconds: 20 }];
    await begin(fill({ fields: withOtp, submit: undefined }));
    service.updateItem(ITEM_ID, { otp: null });
    service.updateItem(ITEM_ID, { otp: { approval: "direct" } });

    await expect(begin(fill({ fields: withOtp, callId: "call-2", submit: undefined }))).resolves.toMatchObject({ status: "done" });
  });
});

describe("a stop while a fill waits (5.7)", () => {
  it("does not type anything when the turn is stopped while the app reads the password", async () => {
    login();
    app.mode = "hold";
    const pending = refusal(begin());
    await flush();
    service.cancel(PICKLE, "call-1");
    app.release("password");

    expect((await pending).code).toBe("vaultChanged");
    expect(tab.fills).toEqual([]);
    expect(uses()[0]).toMatchObject({ outcome: "cancelled", detail: "turnStopped" });
  });

  it("does not type anything when the daemon link closes meanwhile", async () => {
    login();
    app.mode = "hold";
    const pending = refusal(begin(fill(), PICKLE, {}, "link-1"));
    await flush();
    service.linkClosed("link-1");
    app.release("password");

    expect((await pending).code).toBe("vaultChanged");
    expect(tab.fills).toEqual([]);
  });

  it("does not open a ticket for a turn that was stopped while the tab was being read", async () => {
    login({ approval: "ask" });
    let open!: () => void;
    tab.gate = new Promise<void>((resolve) => { open = resolve; });
    const pending = refusal(begin());
    await flush();
    service.cancel(PICKLE, "call-1");
    open();

    expect((await pending).code).toBe("vaultChanged");
    expect(service.snapshot().notices).toEqual([]);
  });

  it("ends a ticket the stopped turn left, and records it", async () => {
    login({ approval: "ask" });
    const { ticketId } = needsApproval(await begin());
    service.cancel(PICKLE, "call-1");

    expect((await refusal(service.resolve(PICKLE, ticketId, "once"))).code).toBe("vaultApprovalExpired");
    expect(uses()[0]).toMatchObject({ outcome: "cancelled", route: "browser" });
  });

  it("does not type anything for a session removed while the app read the password", async () => {
    login();
    app.mode = "hold";
    const pending = refusal(begin());
    await flush();
    service.sessionRemoved(PICKLE);
    app.release("password");

    expect((await pending).code).toBe("vaultChanged");
    expect(tab.fills).toEqual([]);
  });
});

describe("setting up a one-time code through Picky (10.5)", () => {
  const enroll = (overrides: Partial<Extract<VaultAction, { route: "otpEnroll" }>> = {}): VaultAction => ({ route: "otpEnroll", callId: "call-9", item: "GitHub", pageId: "3", qr: "4_2", ...overrides });
  const setupUrl = "https://github.com/settings/two_factor_authentication/setup";

  it("always asks, offers once only, takes the picture, has the app read it, and gives the login its code settings", async () => {
    login({ approval: "direct" });
    tab.url = setupUrl;
    const { ticketId, prompt } = needsApproval(await begin(enroll(), MAIN));

    expect(prompt).toMatchObject({ route: "otpEnroll", target: "github.com/settings/two_factor_authentication/setup", scopes: ["once"] });
    expect(prompt.secrets).toBeUndefined();
    expect(tab.shots).toEqual([]);

    const outcome = await service.resolve(MAIN, ticketId, "once");
    expect(outcome).toEqual({ status: "done", enroll: { issuer: "GitHub", account: "me@example.com" } });
    expect(tab.shots).toHaveLength(1);
    expect(tab.shots[0]?.uid).toBe("4_2");
    expect(path.dirname(tab.shots[0]!.filePath)).toBe(tmpDir);
    expect(app.enrollRequests[0]).toMatchObject({ itemId: ITEM_ID, imagePath: tab.shots[0]!.filePath, existedThen: true });
    expect(existsSync(tab.shots[0]!.filePath)).toBe(false);
    expect(store.get(ITEM_ID)).toMatchObject({ otp: { approval: "notify", notifySeconds: 5 } });
    expect(uses()[0]).toMatchObject({ route: "otpEnroll", target: "github.com/settings/two_factor_authentication/setup", outcome: "used", approval: "asked" });
    expect(uses()[0]).not.toHaveProperty("secrets");
  });

  it("keeps the picture where only the user can read it while it exists", async () => {
    login();
    tab.url = setupUrl;
    const { ticketId } = needsApproval(await begin(enroll(), MAIN));
    let checked = false;
    app.requestVaultOtpEnroll = (requestId, itemId, imagePath) => {
      expectPrivateToUser(imagePath);
      checked = true;
      app.enrollRequests.push({ requestId, itemId, imagePath, existedThen: true });
      queueMicrotask(() => service.completeOtpEnroll(app, { requestId, issuer: "GitHub" }));
    };
    await service.resolve(MAIN, ticketId, "once");
    expect(checked).toBe(true);
  });

  it("cannot ask a session with no screen", async () => {
    login();
    tab.url = setupUrl;
    expect((await refusal(begin(enroll(), MAIN, { hasUI: false }))).code).toBe("vaultNeedsUser");
  });

  it("is refused at the start when the login already has a code", async () => {
    login({ otp: "ask" });
    tab.url = setupUrl;
    expect((await refusal(begin(enroll(), MAIN))).code).toBe("vaultOtpExists");
    expect(tab.shots).toEqual([]);
  });

  it("is refused after the answer when a code was set up another way while the question waited", async () => {
    login();
    tab.url = setupUrl;
    const { ticketId } = needsApproval(await begin(enroll(), MAIN));
    service.updateItem(ITEM_ID, { otp: { approval: "ask" } });

    expect((await refusal(service.resolve(MAIN, ticketId, "once"))).code).toBe("vaultOtpExists");
    expect(tab.shots).toEqual([]);
    expect(app.enrollRequests).toEqual([]);
  });

  it("reads the tab again after the answer: a tab that moved to another site is not photographed", async () => {
    login();
    tab.url = setupUrl;
    const { ticketId } = needsApproval(await begin(enroll(), MAIN));
    tab.url = "https://evil.com/";

    expect((await refusal(service.resolve(MAIN, ticketId, "once"))).code).toBe("vaultPageMismatch");
    expect(tab.shots).toEqual([]);
  });

  it("says the app is unavailable when none is connected, and removes the picture", async () => {
    login();
    tab.url = setupUrl;
    const { ticketId } = needsApproval(await begin(enroll(), MAIN));
    service.detachValueProvider(app);

    expect((await refusal(service.resolve(MAIN, ticketId, "once"))).code).toBe("vaultAppUnavailable");
    expect(existsSync(tab.shots[0]!.filePath)).toBe(false);
    expect(store.get(ITEM_ID)).not.toHaveProperty("otp");
  });

  it.each(["vaultOtpNoQr", "vaultOtpUnsupported"] as const)("passes the app's %s on, leaves the login as it was, and removes the picture", async (errorCode) => {
    login();
    tab.url = setupUrl;
    app.enrollAnswer = { errorCode };
    const { ticketId } = needsApproval(await begin(enroll(), MAIN));

    expect((await refusal(service.resolve(MAIN, ticketId, "once"))).code).toBe(errorCode);
    expect(existsSync(tab.shots[0]!.filePath)).toBe(false);
    expect(store.get(ITEM_ID)).not.toHaveProperty("otp");
    expect(uses()[0]).toMatchObject({ outcome: "failed" });
  });

  it("fails as a fill when the picture cannot be taken, and leaves no file behind", async () => {
    login();
    tab.url = setupUrl;
    tab.failShot = true;
    const { ticketId } = needsApproval(await begin(enroll(), MAIN));

    expect((await refusal(service.resolve(MAIN, ticketId, "once"))).code).toBe("vaultFillFailed");
    expect(app.enrollRequests).toEqual([]);
  });

  it("is answered by the connection that was asked and by no other", async () => {
    login();
    tab.url = setupUrl;
    let askedId = "";
    app.requestVaultOtpEnroll = (requestId) => { askedId = requestId; };
    const { ticketId } = needsApproval(await begin(enroll(), MAIN));
    const pending = service.resolve(MAIN, ticketId, "once");
    await flush();

    expect(service.completeOtpEnroll(new FakeApp(() => service), { requestId: askedId, issuer: "X" })).toBe(false);
    expect(service.completeOtpEnroll(app, { requestId: askedId, issuer: "GitHub" })).toBe(true);
    await expect(pending).resolves.toMatchObject({ status: "done" });
  });
});

describe("setting up a one-time code: what happens while the app reads the picture (10.5)", () => {
  const enroll = (): VaultAction => ({ route: "otpEnroll", callId: "call-9", item: "GitHub", pageId: "3", qr: "4_2" });

  /** The app reads the picture and keeps the key, but answers only when the test says so. Returns the function that answers. */
  async function holdTheApp(linkId?: string) {
    login();
    tab.url = "https://github.com/settings/two_factor_authentication/setup";
    let askedId = "";
    app.requestVaultOtpEnroll = (requestId) => { askedId = requestId; };
    const { ticketId } = needsApproval(await begin(enroll(), PICKLE, {}, linkId));
    const pending = service.resolve(PICKLE, ticketId, "once", linkId);
    const outcome = pending.then((value) => ({ value }), (error: unknown) => ({ error }));
    await flush();
    expect(askedId).not.toBe("");
    return {
      answer: async () => {
        service.completeOtpEnroll(app, { requestId: askedId, issuer: "GitHub", account: "me@example.com" });
        return outcome;
      },
    };
  }
  const finishedWith = (result: { value?: VaultOutcome; error?: unknown }, code: string): void => {
    expect(result.error).toBeInstanceOf(VaultRequestError);
    expect((result.error as VaultRequestError).code).toBe(code);
  };

  it("attaches the code once the app has answered when nothing changed meanwhile", async () => {
    const held = await holdTheApp();
    expect(await held.answer()).toMatchObject({ value: { status: "done" } });
    expect(store.get(ITEM_ID)).toMatchObject({ otp: { approval: "notify" } });
  });

  it("does not attach it when the turn was stopped while the app read the picture", async () => {
    const held = await holdTheApp();
    service.cancel(PICKLE, "call-9");
    finishedWith(await held.answer(), "vaultChanged");
    expect(store.get(ITEM_ID)).not.toHaveProperty("otp");
    expect(uses()[0]).toMatchObject({ route: "otpEnroll", outcome: "cancelled" });
  });

  it("does not attach it when the Pickle was deleted meanwhile", async () => {
    const held = await holdTheApp();
    service.sessionRemoved(PICKLE);
    finishedWith(await held.answer(), "vaultChanged");
    expect(store.get(ITEM_ID)).not.toHaveProperty("otp");
  });

  it("does not attach it when the daemon's link closed meanwhile", async () => {
    const held = await holdTheApp("link-1");
    service.linkClosed("link-1");
    finishedWith(await held.answer(), "vaultChanged");
    expect(store.get(ITEM_ID)).not.toHaveProperty("otp");
  });

  it("does not attach it when the login was turned off meanwhile", async () => {
    const held = await holdTheApp();
    service.updateItem(ITEM_ID, { enabled: false });
    finishedWith(await held.answer(), "vaultChanged");
    expect(store.get(ITEM_ID)).not.toHaveProperty("otp");
  });

  it("does not attach it when the login stopped being usable by the one who asked", async () => {
    const held = await holdTheApp();
    service.updateItem(ITEM_ID, { subject: "main" });
    finishedWith(await held.answer(), "vaultChanged");
    expect(store.get(ITEM_ID)).not.toHaveProperty("otp");
  });

  it("tells the agent, and records it, when the item cannot be saved", async () => {
    const held = await holdTheApp();
    vi.spyOn(store, "update").mockImplementation(() => { throw new Error("disk is full"); });
    finishedWith(await held.answer(), "vaultRequestFailed");
    expect(uses()[0]).toMatchObject({ route: "otpEnroll", outcome: "failed", detail: "vaultRequestFailed" });
  });

  it("leaves a code the user registered meanwhile as it is", async () => {
    const held = await holdTheApp();
    service.updateItem(ITEM_ID, { otp: { approval: "notify", notifySeconds: 9 } });
    finishedWith(await held.answer(), "vaultOtpExists");
    expect(store.get(ITEM_ID)).toMatchObject({ otp: { approval: "notify", notifySeconds: 9 } });
  });
});

describe("a login's items (10.3)", () => {
  it("keeps the one-time code settings: registered with defaults, changed, and removed", () => {
    login();
    expect(service.updateItem(ITEM_ID, { otp: { notifySeconds: 8 } })).toMatchObject({ otp: { approval: "notify", notifySeconds: 8 } });
    expect(store.get(ITEM_ID)).toMatchObject({ otp: { approval: "notify", notifySeconds: 8 } });
    expect(service.updateItem(ITEM_ID, { otp: { approval: "ask", askTimeoutSeconds: 30 } })).toMatchObject({ otp: { approval: "ask", notifySeconds: 8, askTimeoutSeconds: 30 } });
    expect(service.updateItem(ITEM_ID, { otp: { askTimeoutSeconds: null } }).kind === "login" && store.get(ITEM_ID)).not.toHaveProperty("otp.askTimeoutSeconds");
    const removed = service.updateItem(ITEM_ID, { otp: null });
    expect(removed).not.toHaveProperty("otp");
    expect(store.get(ITEM_ID)).not.toHaveProperty("otp");
  });

  it("keeps a token and a login apart: a one-time code is only for a login and each target only for its own kind", () => {
    login();
    service.createItem({ id: "tok", name: "Sentry", kind: "token", target: { hosts: ["sentry.io"], header: "Authorization", prefix: "Bearer " } });
    expect(() => service.updateItem("tok", { otp: { approval: "ask" } })).toThrow(VaultError);
    expect(() => service.updateItem("tok", { target: { hosts: ["sentry.io"], username: "x" } })).toThrow(VaultError);
    expect(() => service.updateItem(ITEM_ID, { target: { hosts: ["github.com"], header: "Authorization", prefix: "Bearer " } })).toThrow(VaultError);
  });

  it("puts the secret of each grant in the snapshot", async () => {
    login({ approval: "ask" });
    const { ticketId } = needsApproval(await begin());
    await service.resolve(PICKLE, ticketId, "session");
    expect(screen.latest.grants).toEqual([expect.objectContaining({ itemId: ITEM_ID, sessionId: PICKLE, secret: "primary" })]);
  });
});
