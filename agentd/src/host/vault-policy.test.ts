/**
 * The Vault's judgments (docs/vault-implementation.md 5.1 to 5.4): who may use an item, which requests the item's target allows, how a
 * use is applied, and when a use that was not asked for may go on. Each is a pure function, so these tests only feed it cases.
 */
import { describe, expect, it } from "vitest";
import { normalizeVaultHost, vaultNameKey, VaultItemDraftSchema, VaultTargetSchema, type VaultItem } from "../domain/vault.js";
import {
  applicationNeedsUser,
  approvalScopes,
  checkNoticeFire,
  checkStillAllowed,
  checkVaultTarget,
  checkVaultUse,
  decideVaultApplication,
  describeVaultTarget,
  requesterKindOf,
  vaultRequestShapeProblem,
  type VaultApplication,
} from "./vault-policy.js";

const AT = "2026-11-13T02:00:00.000Z";

function item(overrides: Partial<VaultItem> = {}, target: Partial<VaultItem["target"]> = {}): VaultItem {
  return {
    id: "item-1",
    name: "Sentry API",
    kind: "token",
    target: { hosts: ["sentry.io"], header: "Authorization", prefix: "Bearer ", ...target },
    enabled: true,
    subject: "both",
    approval: "ask",
    notifySeconds: 5,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

describe("host names", () => {
  it("are lower-cased, lose one trailing dot, and turn non-ASCII labels into punycode", () => {
    expect(normalizeVaultHost("API.Example.COM")).toBe("api.example.com");
    expect(normalizeVaultHost("api.example.com.")).toBe("api.example.com");
    expect(normalizeVaultHost("bücher.example")).toBe("xn--bcher-kva.example");
  });

  it("refuse anything that is not a bare name, so a pasted URL never becomes a different host", () => {
    for (const input of ["https://api.example.com", "api.example.com/v1", "api.example.com:8443", "user@api.example.com", "*.example.com", "api example.com", "", "a..b", "-bad.example", "[::1]"]) {
      expect(normalizeVaultHost(input), input).toBeUndefined();
    }
  });

  it("go through the target schema normalized and without duplicates, and a bad one is refused", () => {
    expect(VaultTargetSchema.parse({ hosts: ["Sentry.IO", "sentry.io."] }).hosts).toEqual(["sentry.io"]);
    expect(VaultTargetSchema.safeParse({ hosts: ["https://sentry.io"] }).success).toBe(false);
    expect(VaultTargetSchema.safeParse({ hosts: [] }).success).toBe(false);
  });

  it("get the documented header and prefix when the app does not send them", () => {
    expect(VaultTargetSchema.parse({ hosts: ["sentry.io"] })).toMatchObject({ header: "Authorization", prefix: "Bearer " });
  });
});

describe("item names", () => {
  it("are compared without regard to case", () => {
    expect(vaultNameKey("  Sentry API ")).toBe(vaultNameKey("sentry api"));
  });

  it("must be 1 to 80 characters", () => {
    const draft = { id: "a", kind: "token", target: { hosts: ["sentry.io"] } };
    expect(VaultItemDraftSchema.safeParse({ ...draft, name: "   " }).success).toBe(false);
    expect(VaultItemDraftSchema.safeParse({ ...draft, name: "x".repeat(81) }).success).toBe(false);
    expect(VaultItemDraftSchema.parse({ ...draft, name: " Sentry " }).name).toBe("Sentry");
  });
});

describe("who may use an item (5.1 step 1)", () => {
  it("is nobody when the item is off, whatever else holds", () => {
    expect(checkVaultUse(item({ enabled: false }), "pickle", "GET", "https://sentry.io/")).toEqual({ ok: false, code: "vaultItemUnavailable" });
  });

  it("is nobody when the item does not exist, and says the same as for an item that is off", () => {
    expect(checkVaultUse(undefined, "main", "GET", "https://sentry.io/")).toEqual({ ok: false, code: "vaultItemUnavailable" });
  });

  it("follows the subject: main only, Pickles only, or both", () => {
    expect(checkVaultUse(item({ subject: "main" }), "pickle", "GET", "https://sentry.io/").ok).toBe(false);
    expect(checkVaultUse(item({ subject: "pickle" }), "main", "GET", "https://sentry.io/").ok).toBe(false);
    expect(checkVaultUse(item({ subject: "main" }), "main", "GET", "https://sentry.io/").ok).toBe(true);
    expect(checkVaultUse(item({ subject: "both" }), "pickle", "GET", "https://sentry.io/").ok).toBe(true);
  });

  it("calls the main agent's session picky and every other session a Pickle", () => {
    expect(requesterKindOf("picky")).toBe("main");
    expect(requesterKindOf("session-42")).toBe("pickle");
  });
});

describe("what a request may target (5.1 step 2)", () => {
  const allowed = (url: string, method = "GET", target: Partial<VaultItem["target"]> = {}) => checkVaultTarget(item({}, target), method, url).ok;

  it("accepts an https URL on the item's host, with the host compared without case and after punycode", () => {
    expect(allowed("https://sentry.io/api/0/projects/")).toBe(true);
    expect(allowed("https://SENTRY.io/x")).toBe(true);
    expect(allowed("https://sentry.io./x")).toBe(true);
    expect(checkVaultTarget(item({}, { hosts: ["xn--bcher-kva.example"] }), "GET", "https://bücher.example/").ok).toBe(true);
  });

  it("refuses other schemes, other hosts, look-alike hosts, user info, and every port but 443", () => {
    expect(allowed("http://sentry.io/")).toBe(false);
    expect(allowed("https://evil.example/")).toBe(false);
    expect(allowed("https://sentry.io.evil.example/")).toBe(false);
    expect(allowed("https://evilsentry.io/")).toBe(false);
    expect(allowed("https://sentry.io@evil.example/")).toBe(false);
    expect(allowed("https://user:pw@sentry.io/")).toBe(false);
    expect(allowed("https://sentry.io:8443/")).toBe(false);
    expect(allowed("not a url")).toBe(false);
  });

  it("treats an explicit :443 as the default port", () => {
    expect(allowed("https://sentry.io:443/x")).toBe(true);
  });

  it("returns the URL it parsed, which is what gets sent", () => {
    const verdict = checkVaultTarget(item(), "get", "https://sentry.io/a/../b?x=1#frag");
    expect(verdict.ok && verdict.url.href).toBe("https://sentry.io/b?x=1");
    expect(verdict.ok && verdict.method).toBe("GET");
  });

  it("allows every method but TRACE-like ones by default, and only the listed ones when the item lists them", () => {
    for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]) expect(allowed("https://sentry.io/", method), method).toBe(true);
    expect(allowed("https://sentry.io/", "TRACE")).toBe(false);
    expect(allowed("https://sentry.io/", "CONNECT")).toBe(false);
    expect(allowed("https://sentry.io/", "POST", { methods: ["GET"] })).toBe(false);
    expect(allowed("https://sentry.io/", "get", { methods: ["GET"] })).toBe(true);
  });

  it("limits paths to the item's prefixes at a segment boundary, after dot segments are resolved", () => {
    const only = { pathPrefixes: ["/api/0/"] };
    expect(allowed("https://sentry.io/api/0/projects/", "GET", only)).toBe(true);
    expect(allowed("https://sentry.io/api/1/projects/", "GET", only)).toBe(false);
    expect(allowed("https://sentry.io/api/0/../admin", "GET", only)).toBe(false);
    expect(allowed("https://sentry.io/api/0/%2e%2e/admin", "GET", only)).toBe(false);
    const bare = { pathPrefixes: ["/graphql"] };
    expect(allowed("https://sentry.io/graphql", "GET", bare)).toBe(true);
    expect(allowed("https://sentry.io/graphql/v2", "GET", bare)).toBe(true);
    expect(allowed("https://sentry.io/graphqlevil", "GET", bare)).toBe(false);
  });

  it("refuses an encoded slash under a path limit, which a server could decode into another path", () => {
    expect(allowed("https://sentry.io/api/0/..%2Fadmin", "GET", { pathPrefixes: ["/api/0/"] })).toBe(false);
    expect(allowed("https://sentry.io/api/0/a%5Cb", "GET", { pathPrefixes: ["/api/0/"] })).toBe(false);
  });
});

describe("what else about the request is checked", () => {
  it("rejects a body on GET or HEAD, a body over 1 MB, and malformed headers", () => {
    expect(vaultRequestShapeProblem("GET", undefined, "x")).toBeDefined();
    expect(vaultRequestShapeProblem("HEAD", undefined, "x")).toBeDefined();
    expect(vaultRequestShapeProblem("POST", undefined, "x".repeat(1_000_001))).toBeDefined();
    expect(vaultRequestShapeProblem("POST", undefined, "x".repeat(1_000_000))).toBeUndefined();
    expect(vaultRequestShapeProblem("GET", { "Bad Name": "v" }, undefined)).toBeDefined();
    expect(vaultRequestShapeProblem("GET", { Accept: "a\r\nX-Evil: 1" }, undefined)).toBeDefined();
    expect(vaultRequestShapeProblem("POST", { Accept: "application/json" }, "{}")).toBeUndefined();
  });

  it("describes a target with its query, so the user sees what the agent asked for, and cuts a long one", () => {
    expect(describeVaultTarget("get", "https://sentry.io/api/0/projects/?_method=DELETE")).toBe("GET sentry.io/api/0/projects/?_method=DELETE");
    expect(describeVaultTarget("get", "https://sentry.io/api/0/projects/")).toBe("GET sentry.io/api/0/projects/");
    const long = describeVaultTarget("get", `https://sentry.io/a?q=${"x".repeat(500)}`);
    expect(long).toHaveLength(300);
    expect(long.endsWith("…")).toBe(true);
    expect(describeVaultTarget("get", "nonsense")).toBe("GET (not a web address)");
  });
});

describe("how a use is applied (5.1 step 3)", () => {
  const decide = (overrides: Partial<VaultItem>, extra: { kind?: "main" | "pickle"; externalTurn?: boolean; hasGrant?: boolean } = {}) =>
    decideVaultApplication({ item: item(overrides), kind: extra.kind ?? "pickle", externalTurn: extra.externalTurn ?? false, hasGrant: extra.hasGrant ?? false });

  it("follows the item's approval", () => {
    expect(decide({ approval: "direct" })).toEqual({ mode: "direct", basis: "direct" });
    expect(decide({ approval: "notify" })).toEqual({ mode: "notify" });
    expect(decide({ approval: "ask" })).toEqual({ mode: "ask", scopes: ["once", "session", "always"] });
  });

  it("carries the item's time limit into the question", () => {
    expect(decide({ approval: "ask", askTimeoutSeconds: 30 })).toMatchObject({ mode: "ask", timeoutSeconds: 30 });
  });

  it("uses a grant only on an ask item, and records it as a grant", () => {
    expect(decide({ approval: "ask" }, { hasGrant: true })).toEqual({ mode: "direct", basis: "grant" });
    expect(decide({ approval: "notify" }, { hasGrant: true })).toEqual({ mode: "notify" });
  });

  it("always asks in a turn that began from outside text, offers only once, and ignores a grant, whatever the item says", () => {
    for (const approval of ["direct", "notify", "ask"] as const) {
      expect(decide({ approval }, { kind: "main", externalTurn: true, hasGrant: true }), approval).toEqual({ mode: "ask", scopes: ["once"] });
    }
  });

  it("offers the main agent no 'until this Pickle ends'", () => {
    expect(approvalScopes("main", false)).toEqual(["once", "always"]);
    expect(approvalScopes("pickle", false)).toEqual(["once", "session", "always"]);
    expect(approvalScopes("pickle", true)).toEqual(["once"]);
  });

  it("cannot ask or notify a session with no screen, and cannot notify when no desktop is registered", () => {
    const ask: VaultApplication = { mode: "ask", scopes: ["once"] };
    expect(applicationNeedsUser(ask, { hasUI: false, desktopClients: 1 })).toBe(true);
    expect(applicationNeedsUser({ mode: "notify" }, { hasUI: false, desktopClients: 1 })).toBe(true);
    expect(applicationNeedsUser({ mode: "notify" }, { hasUI: true, desktopClients: 0 })).toBe(true);
    expect(applicationNeedsUser(ask, { hasUI: true, desktopClients: 0 })).toBe(false);
    expect(applicationNeedsUser({ mode: "direct", basis: "direct" }, { hasUI: false, desktopClients: 0 })).toBe(false);
  });
});

describe("a notice that fires (5.3)", () => {
  const fire = (overrides: Partial<VaultItem>, desktopClients = 1) =>
    checkNoticeFire({ item: item(overrides), kind: "pickle", method: "GET", url: "https://sentry.io/", externalTurn: false, hasGrant: false, desktopClients });

  it("goes on while the item still notifies or goes direct", () => {
    expect(fire({ approval: "notify" }).ok).toBe(true);
    expect(fire({ approval: "direct" }).ok).toBe(true);
  });

  it("is refused when the item became ask, so nothing is used without asking that the setting does not allow", () => {
    expect(fire({ approval: "ask" })).toEqual({ ok: false, code: "vaultChanged" });
  });

  it("goes on when the item is ask but the session holds a grant, which is what a grant stands for", () => {
    expect(checkNoticeFire({ item: item({ approval: "ask" }), kind: "pickle", method: "GET", url: "https://sentry.io/", externalTurn: false, hasGrant: true, desktopClients: 1 }).ok).toBe(true);
  });

  it("is refused when the item went off, lost the requester, or no longer allows the target", () => {
    expect(fire({ approval: "notify", enabled: false })).toEqual({ ok: false, code: "vaultChanged" });
    expect(fire({ approval: "notify", subject: "main" })).toEqual({ ok: false, code: "vaultChanged" });
    expect(checkNoticeFire({ item: item({ approval: "notify" }, { hosts: ["other.example"] }), kind: "pickle", method: "GET", url: "https://sentry.io/", externalTurn: false, hasGrant: false, desktopClients: 1 })).toEqual({ ok: false, code: "vaultChanged" });
    expect(checkNoticeFire({ item: undefined, kind: "pickle", method: "GET", url: "https://sentry.io/", externalTurn: false, hasGrant: false, desktopClients: 1 })).toEqual({ ok: false, code: "vaultChanged" });
  });

  it("is refused when no desktop is left to show the notice", () => {
    expect(fire({ approval: "notify" }, 0)).toEqual({ ok: false, code: "vaultNeedsUser" });
  });
});

describe("the look after an answer or a value (5.2 step 5, 5.4 step 2)", () => {
  const still = (basis: "direct" | "grant" | "asked" | "notified", overrides: Partial<VaultItem>, extra: { hasGrant?: boolean; externalTurn?: boolean } = {}) =>
    checkStillAllowed({ item: item(overrides), kind: "pickle", method: "GET", url: "https://sentry.io/", basis, externalTurn: extra.externalTurn ?? false, hasGrant: extra.hasGrant ?? false });

  it("lets an answered use go on whatever the approval became, as long as the item and target still fit", () => {
    expect(still("asked", { approval: "direct" }).ok).toBe(true);
    expect(still("asked", { approval: "ask" }).ok).toBe(true);
    expect(still("asked", { enabled: false })).toEqual({ ok: false, code: "vaultChanged" });
  });

  it("stops a use whose setting now asks for more than the use went through", () => {
    expect(still("direct", { approval: "ask" })).toEqual({ ok: false, code: "vaultChanged" });
    expect(still("direct", { approval: "notify" })).toEqual({ ok: false, code: "vaultChanged" });
    expect(still("notified", { approval: "ask" })).toEqual({ ok: false, code: "vaultChanged" });
    expect(still("grant", { approval: "ask" })).toEqual({ ok: false, code: "vaultChanged" });
  });

  it("lets a use go on when the setting asks for no more than it went through", () => {
    expect(still("notified", { approval: "direct" }).ok).toBe(true);
    expect(still("notified", { approval: "notify" }).ok).toBe(true);
    // A grant use whose item was switched to "use without asking" has no grant left, and it needs none.
    expect(still("grant", { approval: "direct" }).ok).toBe(true);
    expect(still("grant", { approval: "ask" }, { hasGrant: true }).ok).toBe(true);
  });

  it("holds a text that came in from outside to an answer: nothing but `asked` passes", () => {
    expect(still("direct", { approval: "direct" }, { externalTurn: true })).toEqual({ ok: false, code: "vaultChanged" });
    expect(still("asked", { approval: "direct" }, { externalTurn: true }).ok).toBe(true);
  });
});
