/** The Vault page's rules (`PickyVaultPresentationTests`, `PickyVaultListSectionsTests`, `PickyVaultBulkChangeTests`). */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import { setLocale } from "../../i18n";
import { bulkNote, bulkPatch, bulkTarget, hasOtp, removalNote, targetText, turnOnWarning } from "./bulk";
import { createVaultChanges } from "./changes";
import { approvalOf, approvalOptions, approvalPatch, durationText, newItemApproval, notifyOptions, silenceOptions, subjectOptions, type ApprovalChoice } from "./choices";
import { editPatch, EMPTY_FORM, FormIssue, formOf, isFilled, methodLimit, METHODS, newItem, presetOptions, readHosts, readPaths, type FormValues } from "./form";
import { applied, attachText, destinationText, matching, missingNote, requestsText, sections, sourceTitle, subtitle, tabTitle } from "./list";
import { isCompactRow } from "./Rows";
import type { FailureCode, SkipReason, VaultItem, VaultSource, VaultUse } from "./types";
import { failureText, grantText, importedTitle, importTitle, logRow, logTime, otpIssueText, secondsLeft, skipText } from "./words";

const strings = hubStrings();
beforeAll(() => {
  (globalThis as any).__STRINGS__ = strings;
  setLocale("en");
});

type Token = Extract<VaultItem, { kind: "token" }>;
type Login = Extract<VaultItem, { kind: "login" }>;
const base = { enabled: true, subject: "both", approval: "ask", notifySeconds: 5, createdAt: "", updatedAt: "" } as const;
const token = (part: Partial<Token> = {}): Token => ({ ...base, id: "a", name: "Sentry API", kind: "token", target: { hosts: ["sentry.io"], header: "Authorization", prefix: "Bearer " }, ...part });
const login = (id: string, part: Partial<Login> = {}, host = `${id}.example`): Login => ({ ...base, id, name: host, kind: "login", enabled: false, approval: "notify", target: { hosts: [host], username: "me" }, ...part });
const [personal, work, file]: VaultSource[] = [{ kind: "chrome", label: "Personal" }, { kind: "chrome", label: "Work" }, { kind: "file" }];
const ids = (items: readonly VaultItem[]): string[] => items.map(({ id }) => id);

describe("before use", () => {
  // parity: P12-102, P24-160
  it("reads the Host's numbers as one choice and writes them back", () => {
    expect([token({ approval: "direct", askTimeoutSeconds: 30 }), token({ approval: "notify", notifySeconds: 10, askTimeoutSeconds: 30 }), token(), token({ askTimeoutSeconds: 60 }), token({ approval: "later" as never })].map(approvalOf)).toEqual(["direct", "notify:10", "ask", "deny:60", "ask"]);
    // "Ask" takes a limit away; "direct" leaves the numbers as they are.
    expect(approvalPatch("ask")).toEqual({ approval: "ask", askTimeoutSeconds: null });
    expect(approvalPatch("direct")).toEqual({ approval: "direct" });
    for (const choice of ["direct", "notify:3", "ask", "deny:300"] satisfies ApprovalChoice[]) expect(approvalOf(applied(token({ notifySeconds: 7, askTimeoutSeconds: 45 }), approvalPatch(choice)))).toBe(choice);
    expect(newItemApproval("ask")).toEqual({ approval: "ask" });
  });

  // parity: P24-162
  it("lets the main agent, Pickles, or both use an item", () => {
    expect(subjectOptions().map(({ value, title }) => [value, title])).toEqual([["main", "Main agent only"], ["pickle", "Pickles only"], ["both", "Both"]]);
  });

  // parity: P24-177
  it("says whole minutes as minutes and the rest as seconds", () => {
    expect([1, 5, 60, 90, 120, 300].map(durationText)).toEqual(["1 second", "5 seconds", "1 minute", "90 seconds", "2 minutes", "5 minutes"]);
  });

  // parity: P12-075, P24-159
  it("offers the standard choices and the item's own number in its place", () => {
    expect(approvalOptions().map(({ value }) => value)).toEqual(["direct", "notify:3", "notify:5", "notify:10", "ask", "deny:30", "deny:60", "deny:300"]);
    expect(approvalOptions("notify:7").map(({ value }) => value).slice(0, 5)).toEqual(["direct", "notify:3", "notify:5", "notify:7", "notify:10"]);
    expect([approvalOptions("deny:120").find(({ value }) => value === "deny:120")!.title, notifyOptions(7).map(({ title }) => title)[2], silenceOptions(undefined)[0]!.title, silenceOptions(60).length]).toEqual(["Ask, deny after 2 minutes", "Use after 7 seconds", "Keep waiting", 4]);
  });
});

describe("the list", () => {
  // parity: P11-278, P24-150
  it("filters by tab and by name, site or username", () => {
    const items = [token(), token({ id: "b", name: "Linear", enabled: false, target: { hosts: ["api.linear.app", "us.linear.app"], header: "H", prefix: "" } }), login("c", { target: { hosts: ["x.example"], username: "Minji" } })];
    expect(["SENTRY", "us.linear", "minji", "  "].map((query) => ids(matching(items, "all", query)))).toEqual([["a"], ["b"], ["c"], ["a", "b", "c"]]);
    expect(ids(matching(items, "disabled", ""))).toEqual(["b", "c"]);
    expect([tabTitle("all", items), tabTitle("enabled", items), tabTitle("disabled", items)]).toEqual(["All 3", "On 1", "Off 2"]);
  });

  // parity: P11-279, P24-153, P24-154
  it("folds what an import left off into one group per source", () => {
    const items = [login("hand"), login("p10", { source: personal }, "site10.example"), login("used", { enabled: true, source: personal }), login("f", { source: file }), login("w", { source: work }), login("p2", { source: personal }, "site2.example"), login("pa", { source: personal }, "Alpha.example"), login("u", { source: { kind: "chrome" } })];
    const all = sections(items, "all", "");
    expect(ids(all.rows)).toEqual(["hand", "used"]);
    // Profiles by name, one without a name first, then the file; inside, by name with numbers as numbers.
    expect(all.groups.map(({ source, items: grouped }) => [sourceTitle(source), ids(grouped)])).toEqual([["Imported from Chrome", ["u"]], ["Imported from Chrome \u00b7 Personal", ["pa", "p2", "p10"]], ["Imported from Chrome \u00b7 Work", ["w"]], ["Imported from a file", ["f"]]]);
    expect(sections(items, "enabled", "").groups).toEqual([]);
    // Turned on, an item leaves its group; turned off, it is back.
    const turned = (enabled: boolean) => sections(items.map((item) => (item.id === "f" ? { ...item, enabled } : item)), "all", "");
    expect([ids(turned(true).rows), turned(true).groups.length, turned(false)]).toEqual([["hand", "used", "f"], 3, all]);
    const searched = sections(items, "all", " site ");
    expect([ids(searched.rows), searched.groups]).toEqual([["p10", "p2"], []]);
  });

  // parity: P12-074, P24-151, P24-152
  it("says where an item goes, when it was used, and what this computer lacks", () => {
    const now = Date.parse("2026-12-23T12:00:00Z");
    expect(subtitle(token({ lastUsedAt: "2026-12-23T11:48:00Z" }), now)).toBe("sentry.io \u00b7 Last used 12 minutes ago");
    expect(subtitle(login("a", { target: { hosts: ["a.example", "b.example", "c.example"], username: "me" }, lastUsedAt: "2026-12-22T11:48:00Z" }), now)).toBe("a.example and 2 more \u00b7 me \u00b7 Last used yesterday");
    const lacks = { withoutValue: ["a"], withoutOtp: ["a", "b"] };
    expect(["a", "b", "c"].map((id) => missingNote(id, lacks))).toEqual(["No value on this Mac", "No OTP key on this Mac", undefined]);
  });

  // parity: P12-094, P24-170
  it("describes a token's destination, header and limits", () => {
    const bound = token({ target: { hosts: ["a.example", "b.example"], header: "X-Key", prefix: "Token ", methods: ["GET", "POST"], pathPrefixes: ["/api/0/"] } });
    expect([destinationText(bound), attachText(bound), requestsText(bound)]).toEqual(["a.example, b.example", "X-Key: Token <token>", "GET, POST \u00b7 /api/0/*"]);
    const free = token({ target: { hosts: [], header: "Authorization", prefix: "" } });
    expect([destinationText(free), subtitle(free, 0), requestsText(free)]).toEqual(["Not set. It can go to any host and be used in commands.", "No set destination", "Any method \u00b7 any path"]);
  });

  // parity: P12-076
  it("moves the menus under the name when the name would have no room", () => {
    expect([isCompactRow(770, 1), isCompactRow(689, 1), isCompactRow(690, 1), isCompactRow(770, 1.3)]).toEqual([false, true, false, true]);
  });

  it("shows a change at once and takes it back when the Host refuses", async () => {
    let answer!: (code: FailureCode | undefined) => void;
    const changes = createVaultChanges(() => new Promise((resolve) => { answer = resolve; }));
    const items = [token()];
    const done = changes.change("a", { enabled: false, note: "why" });
    expect(changes.shown(items)[0]).toMatchObject({ enabled: false, note: "why" });
    answer("vaultWriteFailed");
    expect(await done).toBe("vaultWriteFailed");
    expect(changes.shown(items)[0]).toBe(items[0]);
    expect(applied(login("a", { otp: { approval: "ask", notifySeconds: 5, askTimeoutSeconds: 30 } }), { otp: { approval: "ask", askTimeoutSeconds: null } })).toMatchObject({ otp: { approval: "ask", notifySeconds: 5 } });
    expect(applied(login("a", { otp: { approval: "ask", notifySeconds: 5 } }), { otp: null })).not.toHaveProperty("otp");
  });
});

describe("the form", () => {
  const form = (part: Partial<FormValues> = {}): FormValues => ({ ...EMPTY_FORM, kind: "token", name: "N", token: "secret-value", ...part });
  const issue = (values: FormValues): [string, string] | undefined => { const made = newItem(values); return made instanceof FormIssue ? [made.field, made.message] : undefined; };
  const thrown = (read: () => unknown): string => { try { read(); } catch (error) { return (error as FormIssue).message; } return "accepted"; };

  // parity: P12-088, P24-143, P24-144
  it("takes hosts from lines and pasted addresses, and wants a dot in a login's site", () => {
    expect(readHosts("API.Linear.app\nhttps://sentry.io/api/0/\napi.linear.app, us.sentry.io", "token")).toEqual(["api.linear.app", "sentry.io", "us.sentry.io"]);
    for (const bad of ["*.example.com", "example.com:8443", "https://example.com:443/", "http://example.com", "example.com/path", "-bad.example", "bad_host.example", `${"a.".repeat(126)}ab`]) expect(thrown(() => readHosts(bad, "token"))).toContain(bad);
    expect(readHosts(" \n ", "token")).toEqual([]);
    expect([thrown(() => readHosts("", "login")), thrown(() => readHosts("com", "login"))]).toEqual(["Enter at least one host to send the token to.", "Enter a site with a dot, like google.com: com"]);
    expect(thrown(() => readHosts(Array.from({ length: 11 }, (_, index) => `h${index}.example`).join("\n"), "token"))).toContain("10");
  });

  // parity: P12-089, P12-090, P24-145, P24-146
  it("knows the header presets, and reads no method or all of them as no limit", () => {
    expect([methodLimit([]), methodLimit(METHODS), methodLimit(["POST", "GET"])]).toEqual([undefined, undefined, ["GET", "POST"]]);
    expect([readPaths("/api/0/\n/v1/ /v1/"), thrown(() => readPaths("api/0/"))]).toEqual([["/api/0/", "/v1/"], "Paths must start with /: api/0/"]);
    expect(newItem(form({ preset: "apiKey" }))).toMatchObject({ item: { target: { header: "X-API-Key", prefix: "" } } });
    expect(newItem(form({ preset: "custom", header: " X-Mine ", prefix: "Token " }))).toMatchObject({ item: { target: { header: "X-Mine", prefix: "Token " } } });
    expect([issue(form({ preset: "custom", header: "Bad Header" }))![0], issue(form({ preset: "custom", header: "X", prefix: "a\nb" }))![0]]).toEqual(["header", "prefix"]);
    expect(presetOptions().map(({ title }) => title)).toEqual(["Authorization: Bearer <token>", "Authorization: <token>", "X-API-Key: <token>", "Custom"]);
    expect(formOf(token({ target: { hosts: [], header: "X-Mine", prefix: "" } })).preset).toBe("custom");
    expect(formOf(token({ target: { hosts: [], header: "authorization", prefix: "Bearer " } })).preset).toBe("bearer");
  });

  // parity: P12-084, P24-141, P24-142
  it("names the first problem: the name, the value, the target, then the note", () => {
    const long = "x".repeat(201);
    expect([issue(form({ hosts: "*", note: long })), issue(form({ note: long }))].map((found) => found![0])).toEqual(["hosts", "note"]);
    expect([issue(form({ preset: "custom", header: "X".repeat(100) })), issue(form({ preset: "custom", header: "X".repeat(101) }))![0]]).toEqual([undefined, "header"]);
    expect([issue(form({ name: " ", token: "" })), issue(form({ token: " ", hosts: "*" })), issue(form({ hosts: "*" })), issue(form({ kind: "login", hosts: "" }))].map((found) => found![0])).toEqual(["name", "value", "hosts", "value"]);
    expect([issue(form({ name: "n".repeat(81) })), issue(form({ kind: "login", password: "p", hosts: "a.example", username: "u".repeat(201) })), issue(form({ note: "\uac00".repeat(201) }))].map((found) => found![1])).toEqual(["Names can be up to 80 characters.", "Usernames can be up to 200 characters.", "The purpose can be up to 200 characters."]);
    // Code points, as the Host counts them.
    expect([issue(form({ note: "\ud83d\ude00".repeat(200) })), issue(form({ note: "\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67".repeat(41) }))![0]]).toEqual([undefined, "note"]);
  });

  // parity: P12-083
  it("can be sent with a name, a value and, for a login, a site", () => {
    expect([form(), form({ token: " " }), form({ name: "" }), form({ kind: "login", password: "p" }), form({ kind: "login", password: "p", hosts: "a" })].map(isFilled)).toEqual([true, false, false, false, true]);
  });

  // parity: P12-086, P12-087, P24-147, P24-148
  it("starts at notify after 5 seconds for both, and keeps the value out of the note", () => {
    expect(newItem(form({ note: "  For narration \n" }))).toEqual({ value: "secret-value", item: { kind: "token", name: "N", target: { hosts: [], header: "Authorization", prefix: "Bearer " }, subject: "both", enabled: true, approval: "notify", notifySeconds: 5, note: "For narration" } });
    expect(issue(form({ token: " secret-value\n", note: "The key is secret-value." }))![1]).toBe("The purpose contains the token or password. Agents read it, so take the value out.");
    expect([issue(form({ token: "12345", note: "is 12345" })), issue(form({ token: "123456", note: "is 123456" }))![0]]).toEqual([undefined, "note"]);
    expect(newItem(form({ kind: "login", password: " p w ", hosts: "a.example" }))).toMatchObject({ value: " p w " });
    expect(issue(form({ kind: "login", password: "pr", hosts: "a.example", note: "For a pr review" }))).toBeUndefined();
  });

  // parity: P12-091, P24-149
  it("sends only what changed", () => {
    const original = token({ note: "Incidents", target: { hosts: ["sentry.io"], header: "X-Key", prefix: "Token ", methods: ["GET"], pathPrefixes: ["/v1/"] } });
    const values = formOf(original);
    expect(editPatch(values, original)).toEqual({});
    expect(editPatch({ ...values, name: " Sentry ", note: "  " }, original)).toEqual({ name: "Sentry", note: "" });
    expect(editPatch({ ...values, hosts: "sentry.io\nus.sentry.io" }, original)).toEqual({ target: { ...original.target, hosts: ["sentry.io", "us.sentry.io"] } });
    expect(editPatch(formOf(login("a")), login("a"))).toEqual({});
  });
});

describe("bulk edit", () => {
  const items = [login("hand", { enabled: true, approval: "direct" }), login("c1", { source: personal }), login("c2", { source: personal, approval: "direct" }), login("f", { source: file })];

  // parity: P12-133, P24-155
  it("applies to what the tab and the search show, closed groups included", () => {
    const closed = bulkTarget(items, "all", "", new Set());
    expect([ids(closed.items), closed.folded, targetText(closed)]).toEqual([["hand", "c1", "c2", "f"], 3, "Applies to every item (4). Includes the ones inside closed groups (3)."]);
    expect(bulkTarget(items, "all", "", new Set(["chrome|Personal"])).folded).toBe(1);
    const searched = bulkTarget(items, "disabled", " c1 ", new Set());
    expect([ids(searched.items), searched.folded, targetText(searched)]).toEqual([["c1"], 0, "Applies to the items that are off and match \u201cc1\u201d (1)."]);
  });

  // parity: P12-134, P12-135, P24-156, P24-157, P24-158
  it("sends what was chosen, and warns before items open to agents", () => {
    expect([bulkPatch({}), bulkPatch({ enabled: false, subject: "pickle", approval: "notify:10" }), bulkPatch({ approval: "ask" })]).toEqual([{}, { enabled: false, subject: "pickle", approval: "notify", notifySeconds: 10 }, { approval: "ask", askTimeoutSeconds: null }]);
    const target = bulkTarget(items, "all", "", new Set());
    expect(turnOnWarning({ enabled: true, approval: "ask" }, target)).toBe("This turns on the ones that are off now (3). Agents will see them and can use them.");
    expect(turnOnWarning({ enabled: true }, target)).toContain("some of them without asking (1)");
    expect(turnOnWarning({ enabled: true, approval: "direct" }, target)).toContain("use them without asking");
    expect([turnOnWarning({ enabled: false }, target), turnOnWarning({ approval: "direct" }, target)]).toEqual([undefined, undefined]);
    expect([hasOtp(target), hasOtp(bulkTarget([login("o", { otp: { approval: "ask", notifySeconds: 5 } })], "all", "", new Set()))]).toEqual([false, true]);
    expect([bulkNote({ done: 2, failed: 0 }), bulkNote({ done: 500, failed: 703 }), bulkNote({ done: 0, failed: 1 }), removalNote({ done: 2, failed: 1 })]).toEqual([undefined, "Changed 500. 703 could not be changed. Try again.", "Could not change them. Try again.", "Removed 2. 1 could not be removed. Try again."]);
  });
});

describe("words", () => {
  const use = (part: Partial<VaultUse> = {}): VaultUse => ({ id: 1, itemId: "a", itemName: "Sentry API", requester: { kind: "pickle", sessionId: "s", label: "Release" }, route: "http", target: "GET sentry.io/", approval: "asked", outcome: "used", at: "", ...part });

  // parity: P24-173
  it("has a sentence of its own for each rule that stops a use", () => {
    const codes = ["vaultItemUnavailable", "vaultTargetNotAllowed", "vaultNeedsUser", "vaultApprovalExpired", "vaultChanged", "vaultAppUnavailable", "vaultValueMissing", "vaultRequestFailed", "vaultPageMismatch", "vaultBrowserUnavailable", "vaultFillFailed", "vaultOtpMissing", "vaultOtpExists", "vaultOtpNoQr", "vaultOtpUnsupported"];
    const said = codes.map((detail) => logRow(use({ outcome: "refused", detail })).what);
    expect([new Set(said).size, said.some((what) => what.endsWith("Blocked by a rule"))]).toEqual([15, false]);
  });

  // parity: P24-176
  it("says what to do for each thing that can go wrong with a command", () => {
    const codes: FailureCode[] = ["vaultNameTaken", "vaultNotFound", "vaultInvalid", "vaultWriteFailed", "disconnected", "timedOut", "emptyValue", "keyStore"];
    const said = codes.map(failureText);
    expect([new Set(said).size, said.includes(failureText("other"))]).toEqual([codes.length, false]);
    expect(failureText("timedOut")).toMatch(/^No response\. If the item shows up in the list, it was saved/);
  });

  // parity: P12-105, P24-172, P24-174, P24-175
  it("says who used an item, for what, and what came of it", () => {
    expect(logRow(use())).toEqual({ who: "\u201cRelease\u201d Pickle", what: "GET sentry.io/ \u00b7 Asked and allowed", result: "Used", tone: "success" });
    expect((["denied", "timeout", "cancelled", "refused", "failed"] as const).map((outcome) => logRow(use({ outcome, detail: "vaultTargetNotAllowed" }))).map(({ result, tone }) => [result, tone])).toEqual([["Denied", "neutral"], ["Denied", "neutral"], ["Cancelled", "neutral"], ["Blocked", "warning"], ["Failed", "warning"]]);
    expect(logRow(use({ outcome: "timeout" })).what).not.toBe(logRow(use({ outcome: "denied" })).what);
    // A code of a newer Host is not shown raw.
    expect(logRow(use({ outcome: "refused", detail: "vaultFutureRule" })).what).toBe("GET sentry.io/ \u00b7 Blocked by a rule");
    expect(logRow(use({ outcome: "failed" })).what).toBe("GET sentry.io/ \u00b7 The request failed");
    expect(logRow(use({ route: "browser", target: "github.com/login", secrets: ["password", "otp"], approval: "direct", requester: { kind: "main", sessionId: "picky", label: "Picky", task: "Prices" } }))).toMatchObject({ who: "Picky\u2019s \u201cPrices\u201d Task", what: "Typed a login into a page \u00b7 github.com/login \u00b7 password and OTP code \u00b7 Used without asking" });
    expect([logRow(use({ requester: { kind: "pickle", sessionId: "s" } })).who, logRow(use({ requester: { kind: "main", sessionId: "picky" } })).who]).toEqual(["A Pickle", "Picky"]);
    const now = new Date(2026, 10, 4, 18).getTime();
    expect([new Date(2026, 10, 4, 15, 48), new Date(2026, 10, 3, 9, 5), new Date(2026, 9, 3, 9, 5)].map((at) => logTime(at.getTime(), now).replace(/\s/g, " "))).toEqual(["Today 3:48 PM", "Yesterday 9:05 AM", "10/3/26 9:05 AM"]);
    setLocale("ko");
    expect(logTime(new Date(2026, 10, 4, 15, 48).getTime(), now)).toMatch(/^\uc624\ub298 .*3:48$/);
    setLocale("en");
  });

  // parity: P12-104, P24-171
  it("names the secret a Pickle may still use, for a login", () => {
    const grant = { itemId: "a", sessionId: "s", sessionLabel: "Release", secret: "otp", createdAt: "" } as const;
    expect([grantText(grant, login("a")), grantText({ ...grant, secret: "primary" }, login("a")), grantText(grant, token())]).toEqual(["\u201cRelease\u201d Pickle \u00b7 OTP", "\u201cRelease\u201d Pickle \u00b7 Password", "\u201cRelease\u201d Pickle"]);
  });

  // parity: P12-129, P24-123
  it("names on the import's button all it will do", () => {
    const review = (added: number, count: number) => ({ fileName: "", read: 0, added, unchanged: 0, updates: { count, logins: [] }, skipped: { count: 0, logins: [] } });
    expect([review(12, 0), review(12, 3), review(0, 3), review(0, 0)].map(importTitle)).toEqual(["Import (12)", "Import 12, update 3", "Update passwords (3)", "Import"]);
    expect([importedTitle({ created: 3, updated: 1, failed: 0 }), importedTitle({ created: 0, updated: 1, failed: 0 }), importedTitle({ created: 0, updated: 0, failed: 2 })]).toEqual(["Imported: 3", "Passwords updated: 1", "Nothing was imported"]);
  });

  // parity: P12-116
  it("has a sentence of its own for each key that cannot be read", () => {
    const issues = ["noQR", "imageUnreadable", "dropUnreadable", "clipboardEmpty", "screen", "notAKey", "notTimeBased", "migrationExport", "unsupported", "invalidSecret"] as const;
    expect(new Set(issues.map(otpIssueText)).size).toBe(issues.length);
    expect([secondsLeft(30, 29_999), secondsLeft(30, 30_000), secondsLeft(30, 58_400)]).toEqual([1, 30, 2]);
  });

  it("finds every sentence it names in the Mac's catalog", () => {
    const files = readdirSync(import.meta.dirname).filter((name) => /\.tsx?$/.test(name) && !name.includes(".test."));
    const keys = files.flatMap((name) => [...readFileSync(path.join(import.meta.dirname, name), "utf8").matchAll(/"((?:vault|common|hub)\.[A-Za-z0-9_.]+)"/g)].map(([, key]) => key!));
    expect(keys.length).toBeGreaterThan(150);
    expect(keys.filter((key) => strings.en[key] === undefined || strings.ko[key] === undefined)).toEqual([]);
    const reasons: SkipReason[] = ["emptyPassword", "passwordTooLong", "notHTTPS", "invalidHost", "usernameTooLong", "usernameInvalid"];
    expect(new Set(reasons.map(skipText)).size).toBe(reasons.length);
    expect(failureText("vaultNameTaken")).toBe("An item with that name already exists. Choose another name.");
  });
});
