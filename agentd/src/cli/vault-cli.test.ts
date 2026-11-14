import { describe, expect, it } from "vitest";
import type { VaultItem } from "../domain/vault.js";
import { buildVaultSetPatch, describeVaultItem, filterVaultItems, resolveVaultItems, VaultCliInputError, vaultRemoveConfirmation } from "./vault-cli.js";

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

describe("picky vault-set: the items it names", () => {
  it("finds an item by its id or by its name whatever the case, each once and in the order named", () => {
    expect(resolveVaultItems(items, ["sentry api", "id-github", " GITHUB ", "Sentry API"])).toEqual({ found: [sentry, github], unknown: [] });
  });

  it("returns what names nothing, so the command can stop before it changes anything", () => {
    expect(resolveVaultItems(items, ["GitHub", "Gitlab", "sentry"])).toEqual({ found: [github], unknown: ["Gitlab", "sentry"] });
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
  });

  it("prints each item's settings and its id on one line", () => {
    expect(describeVaultItem(github)).toBe("GitHub  on  login  github.com (Me@Example.com)  for: both  before: notify 5s  otp: ask  (id-github)");
    expect(describeVaultItem(sentry)).toBe("Sentry API  on  token  sentry.io,us.sentry.io  for: both  before: ask, deny after 30s  (id-sentry)");
    expect(describeVaultItem(shop)).toBe("shop.example.net  off  login  shop.example.net  for: main  before: direct  (id-shop)");
  });
});
