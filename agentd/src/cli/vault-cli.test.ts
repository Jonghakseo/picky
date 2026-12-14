import { describe, expect, it } from "vitest";
import type { VaultItem } from "../domain/vault.js";
import { buildVaultAddDraft, buildVaultSetPatch, describeVaultItem, filterVaultItems, resolveVaultItems, VaultCliInputError, vaultRemoveConfirmation, vaultValueFromInput } from "./vault-cli.js";

const AT = "2026-11-14T01:00:00.000Z";
const common = { enabled: true, subject: "both", approval: "notify", notifySeconds: 5, createdAt: AT, updatedAt: AT } as const;
const github: VaultItem = { ...common, id: "id-github", name: "GitHub", kind: "login", target: { hosts: ["github.com"], username: "Me@Example.com" }, otp: { approval: "ask", notifySeconds: 5 } };
const sentry: VaultItem = { ...common, id: "id-sentry", name: "Sentry API", kind: "token", target: { hosts: ["sentry.io", "us.sentry.io"], header: "Authorization", prefix: "Bearer " }, approval: "ask", askTimeoutSeconds: 30 };
const shop: VaultItem = { ...common, id: "id-shop", name: "shop.example.net", kind: "login", target: { hosts: ["shop.example.net"], username: "" }, enabled: false, subject: "main", approval: "direct" };
const items = [github, sentry, shop];

describe("picky vault-set: the change it sends", () => {
  it("carries only what the options name", () => {
    expect(buildVaultSetPatch({ off: true })).toEqual({ enabled: false });
    expect(buildVaultSetPatch({ on: true, for: "pickle" })).toEqual({ enabled: true, subject: "pickle" });
    expect(buildVaultSetPatch({ before: "direct" })).toEqual({ approval: "direct" });
  });

  it("sets the note on when to use an item, removes it with an empty text, and refuses one the Host would refuse", () => {
    expect(buildVaultSetPatch({ note: "영상 나레이션을 만들 때" })).toEqual({ note: "영상 나레이션을 만들 때" });
    expect(buildVaultSetPatch({ note: "", off: true })).toEqual({ note: "", enabled: false });
    expect(() => buildVaultSetPatch({ note: "가".repeat(201) })).toThrow(VaultCliInputError);
    expect(buildVaultSetPatch({ note: "가".repeat(200) })).toEqual({ note: "가".repeat(200) });
  });

  it("reads who may use an item, with picky as another word for the main agent", () => {
    expect(["main", "Picky", " pickle ", "both"].map((who) => buildVaultSetPatch({ for: who }).subject)).toEqual(["main", "main", "pickle", "both"]);
    expect(() => buildVaultSetPatch({ for: "everyone" })).toThrow(VaultCliInputError);
  });

  it("keeps an item's own notice time unless --seconds names one", () => {
    expect(buildVaultSetPatch({ before: "notify" })).toEqual({ approval: "notify" });
    expect(buildVaultSetPatch({ before: "notify", seconds: "10" })).toEqual({ approval: "notify", notifySeconds: 10 });
  });

  it("waits without a limit on a plain ask, removing a limit the item had, and sets one with --deny-after", () => {
    expect(buildVaultSetPatch({ before: "ask" })).toEqual({ approval: "ask", askTimeoutSeconds: null });
    expect(buildVaultSetPatch({ before: "ask", denyAfter: "30s" })).toEqual({ approval: "ask", askTimeoutSeconds: 30 });
    expect(buildVaultSetPatch({ before: "ask", denyAfter: "5m" })).toEqual({ approval: "ask", askTimeoutSeconds: 300 });
    expect(buildVaultSetPatch({ before: "ask", denyAfter: "45" })).toEqual({ approval: "ask", askTimeoutSeconds: 45 });
  });

  it("refuses what the Host would refuse or what says two things at once", () => {
    const refused: Array<Parameters<typeof buildVaultSetPatch>[0]> = [
      {},
      { on: true, off: true },
      { before: "always" },
      { seconds: "10" },
      { before: "ask", seconds: "10" },
      { before: "notify", denyAfter: "30s" },
      { before: "notify", seconds: "0" },
      { before: "notify", seconds: "61" },
      { before: "notify", seconds: "5.5" },
      { before: "ask", denyAfter: "5s" },
      { before: "ask", denyAfter: "11m" },
      { before: "ask", denyAfter: "soon" },
    ];
    for (const options of refused) expect(() => buildVaultSetPatch(options), JSON.stringify(options)).toThrow(VaultCliInputError);
  });
});

describe("picky vault-set: the hosts it changes", () => {
  it("replaces the hosts with --host, ties a token to no destination with --any-host, and adds or removes some", () => {
    expect(buildVaultSetPatch({ host: [" api.anthropic.com ", "api.example.com"] })).toEqual({ hosts: ["api.anthropic.com", "api.example.com"] });
    expect(buildVaultSetPatch({ anyHost: true })).toEqual({ hosts: [] });
    expect(buildVaultSetPatch({ addHost: ["b.example.com"], removeHost: ["a.example.com"], off: true })).toEqual({ addHosts: ["b.example.com"], removeHosts: ["a.example.com"], enabled: false });
  });

  it("refuses what is not a plain host, naming the option and the host, and what says two things at once", () => {
    expect(() => buildVaultSetPatch({ host: ["https://api.example.com/v1"] })).toThrow("--host: https://api.example.com/v1 is not a plain host name");
    expect(() => buildVaultSetPatch({ addHost: ["ok.example.com", "bad host"] })).toThrow("--add-host: bad host is not a plain host name");
    const refused: Array<Parameters<typeof buildVaultSetPatch>[0]> = [
      { host: ["a.example.com"], anyHost: true },
      { host: ["a.example.com"], addHost: ["b.example.com"] },
      { anyHost: true, removeHost: ["a.example.com"] },
      { host: [" "] },
      { addHost: ["a.example.com"], removeHost: ["A.example.com"] },
      { host: Array.from({ length: 11 }, (_, n) => `h${n}.example.com`) },
    ];
    for (const options of refused) expect(() => buildVaultSetPatch(options), JSON.stringify(options)).toThrow(VaultCliInputError);
  });
});

describe("picky vault-set: the items it names", () => {
  it("finds an item by its id or by its name whatever the case, each once and in the order named", () => {
    expect(resolveVaultItems(items, ["sentry api", "id-github", " GITHUB ", "Sentry API"])).toEqual({ found: [sentry, github], unknown: [] });
  });

  it("returns what names nothing, so the command can stop before it changes anything", () => {
    expect(resolveVaultItems(items, ["GitHub", "Gitlab", "sentry"])).toEqual({ found: [github], unknown: ["Gitlab", "sentry"] });
  });
});

describe("picky vault-add: the item it creates", () => {
  it("makes a login from its sites and user name, and leaves the rest to the Host's defaults", () => {
    expect(buildVaultAddDraft("GitHub", { kind: "login", host: ["github.com", " gist.github.com "], username: "me@example.com" }, "id-1")).toEqual({
      id: "id-1", name: "GitHub", kind: "login", target: { hosts: ["github.com", "gist.github.com"], username: "me@example.com" },
    });
    expect(buildVaultAddDraft("Intranet", { kind: "LOGIN", host: ["intra.example.com"] }, "id-2").target).toEqual({ hosts: ["intra.example.com"], username: "" });
  });

  it("makes a token from where it goes and how it is attached", () => {
    expect(buildVaultAddDraft("Sentry", { kind: "token", host: ["sentry.io"], prefix: "", method: ["get", "POST"], path: ["/api/0/"], header: "X-Auth" }, "id-3")).toEqual({
      id: "id-3", name: "Sentry", kind: "token", target: { hosts: ["sentry.io"], header: "X-Auth", prefix: "", methods: ["GET", "POST"], pathPrefixes: ["/api/0/"] },
    });
    expect(buildVaultAddDraft("Linear API", { kind: "token", host: ["api.linear.app"] }, "id-4").target).toEqual({ hosts: ["api.linear.app"] });
    // A key that is only kept, to be used where it is needed, names no destination.
    expect(buildVaultAddDraft("ElevenLabs", { kind: "token" }, "id-5")).toEqual({ id: "id-5", name: "ElevenLabs", kind: "token", target: { hosts: [] } });
  });

  it("carries the settings the options name, as vault-set reads them", () => {
    expect(buildVaultAddDraft("A", { kind: "token", host: ["a.example.com"], off: true, for: "picky", before: "notify", seconds: "10" }, "id")).toMatchObject({ enabled: false, subject: "main", approval: "notify", notifySeconds: 10 });
    expect(buildVaultAddDraft("A", { kind: "token", host: ["a.example.com"], before: "ask", denyAfter: "1m" }, "id")).toMatchObject({ approval: "ask", askTimeoutSeconds: 60 });
    // A plain "ask" has no limit to remove on a new item, so none is sent.
    const ask = buildVaultAddDraft("A", { kind: "token", host: ["a.example.com"], before: "ask" }, "id");
    expect(ask).toMatchObject({ approval: "ask" });
    expect(ask).not.toHaveProperty("askTimeoutSeconds");
  });

  it("carries the note on when to use it, and none for an empty one", () => {
    expect(buildVaultAddDraft("ElevenLabs", { kind: "token", note: " 영상 나레이션을 만들 때 " }, "id")).toMatchObject({ note: "영상 나레이션을 만들 때" });
    expect(buildVaultAddDraft("ElevenLabs", { kind: "token", note: "  " }, "id")).not.toHaveProperty("note");
    expect(() => buildVaultAddDraft("ElevenLabs", { kind: "token", note: "가".repeat(201) }, "id")).toThrow(VaultCliInputError);
  });

  it("refuses what the Host would refuse, and options of the other kind, before any value is read", () => {
    const refused: Array<Parameters<typeof buildVaultAddDraft>[1]> = [
      { host: ["github.com"] },
      { kind: "note", host: ["github.com"] },
      { kind: "login" },
      { kind: "login", host: [" "] },
      { kind: "login", host: ["localhost"] },
      { kind: "login", host: ["https://github.com/login"] },
      { kind: "login", host: ["github.com"], header: "X-Auth" },
      { kind: "login", host: ["github.com"], method: ["GET"] },
      { kind: "token", host: ["sentry.io"], username: "me" },
      { kind: "token", host: ["sentry.io"], method: ["FETCH"] },
      { kind: "token", host: ["sentry.io"], path: ["api"] },
      { kind: "token", host: ["sentry.io"], on: true },
      { kind: "token", host: ["sentry.io"], for: "everyone" },
      { kind: "token", host: ["sentry.io"], seconds: "10" },
    ];
    for (const options of refused) expect(() => buildVaultAddDraft("Name", options, "id"), JSON.stringify(options)).toThrow(VaultCliInputError);
    expect(() => buildVaultAddDraft(" ", { kind: "login", host: ["github.com"] }, "id")).toThrow(VaultCliInputError);
  });
});

describe("picky vault-add: the value it keeps", () => {
  it("drops the space and line breaks around a pasted token", () => {
    expect(vaultValueFromInput("token", "  tok_abc123\n\n")).toBe("tok_abc123");
  });

  it("keeps a password as typed, less the one line break a pipe adds", () => {
    expect(vaultValueFromInput("login", "hunter2 \n")).toBe("hunter2 ");
    expect(vaultValueFromInput("login", " p@ss\r\n")).toBe(" p@ss");
    expect(vaultValueFromInput("login", "two\nlines\n")).toBe("two\nlines");
  });

  it("refuses nothing and too much, without repeating what it was given", () => {
    for (const [kind, input] of [["token", " \n"], ["login", "\n"], ["login", ""]] as const) expect(() => vaultValueFromInput(kind, input)).toThrow(VaultCliInputError);
    const long = `secret-${"x".repeat(16_384)}`;
    expect(() => vaultValueFromInput("login", long)).toThrow(/longer than 16384 characters$/);
  });
});

describe("picky vault-remove", () => {
  it("names every item it would remove before --yes, so the user can be shown exactly what goes", () => {
    const text = vaultRemoveConfirmation([github, sentry]);
    expect(text).toContain("2 Vault items");
    expect(text).toContain("GitHub, Sentry API");
    expect(text).toContain("--yes");
    expect(vaultRemoveConfirmation([shop])).toContain("1 Vault item with its stored value");
  });
});

describe("picky vault-list", () => {
  it("narrows by on or off and by a search of the name, the sites, and a login's user name", () => {
    expect(filterVaultItems(items, {}).map((item) => item.id)).toEqual(["id-github", "id-sentry", "id-shop"]);
    expect(filterVaultItems(items, { on: true }).map((item) => item.id)).toEqual(["id-github", "id-sentry"]);
    expect(filterVaultItems(items, { off: true }).map((item) => item.id)).toEqual(["id-shop"]);
    expect(filterVaultItems(items, { search: "US.Sentry" }).map((item) => item.id)).toEqual(["id-sentry"]);
    expect(filterVaultItems(items, { search: "me@example" }).map((item) => item.id)).toEqual(["id-github"]);
    expect(filterVaultItems(items, { on: true, search: "example" }).map((item) => item.id)).toEqual(["id-github"]);
    expect(() => filterVaultItems(items, { on: true, off: true })).toThrow(VaultCliInputError);
    expect(filterVaultItems([{ ...sentry, note: "장애를 조사할 때" }, github], { search: "장애" }).map((item) => item.id)).toEqual(["id-sentry"]);
  });

  it("prints each item's settings and its id on one line", () => {
    expect(describeVaultItem(github)).toBe("GitHub  on  login  github.com (Me@Example.com)  for: both  before: notify 5s  otp: ask  (id-github)");
    expect(describeVaultItem(sentry)).toBe("Sentry API  on  token  sentry.io,us.sentry.io  for: both  before: ask, deny after 30s  (id-sentry)");
    expect(describeVaultItem(shop)).toBe("shop.example.net  off  login  shop.example.net  for: main  before: direct  (id-shop)");
    expect(describeVaultItem({ ...sentry, target: { ...sentry.target, hosts: [] } })).toBe("Sentry API  on  token  any host or command  for: both  before: ask, deny after 30s  (id-sentry)");
    expect(describeVaultItem({ ...shop, note: "주문을\n확인할 때" })).toBe("shop.example.net  off  login  shop.example.net  for: main  before: direct  (id-shop)  note: 주문을 확인할 때");
  });
});
