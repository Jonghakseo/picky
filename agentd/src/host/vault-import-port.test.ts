/** The import's rules against what the Mac app's Swift code answered (`scripts/host-rules-fixture/run.sh` records the answers). */
import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import type { VaultItem } from "../domain/vault.js";
import { readVaultCsv, type VaultImportCandidate } from "./vault-import-csv.js";
import { HiddenText } from "./vault-import-hidden.js";
import { hostOfAddress, settleVaultImport, sortVaultImport } from "./vault-import-plan.js";

type Login = [url: string, username: string, password: string, name: string | null, recency?: number];
type Case =
  | { rule: "csv"; input: { text?: string; base64?: string }; answer: Login[] | null }
  | { rule: "host"; input: { address: string }; answer: unknown }
  | { rule: "plan"; input: { logins: Login[]; items: Array<{ id: string; name: string; hosts: string[]; username?: string }>; held: Record<string, string> }; answer: unknown };

const cases = JSON.parse(readFileSync(new URL("../../../contracts/host-rules/vault-import.json", import.meta.url), "utf8")) as Case[];
const casesOf = <Rule extends Case["rule"]>(rule: Rule): Array<Extract<Case, { rule: Rule }>> => cases.filter((each): each is Extract<Case, { rule: Rule }> => each.rule === rule);
const candidate = ([url, username, password, name, recency]: Login, index: number): VaultImportCandidate => ({ url, username, password: new HiddenText(password), ...(name === null ? {} : { name }), recency: recency ?? index });

const settings = { enabled: true, subject: "both", approval: "notify", notifySeconds: 5, createdAt: "2026-11-05T00:00:00.000Z", updatedAt: "2026-11-05T00:00:00.000Z" } as const;
const item = ({ id, name, hosts, username }: { id: string; name: string; hosts: string[]; username?: string }): VaultItem =>
  username === undefined ? { ...settings, id, name, kind: "token", target: { hosts, header: "Authorization", prefix: "" } } : { ...settings, id, name, kind: "login", target: { hosts, username } };

describe("the import's rules, as the Mac app answers", () => {
  // parity: P24-117, P24-118
  it("reads the same logins out of every file", () => {
    expect(casesOf("csv").length).toBeGreaterThan(300);
    for (const { input, answer } of casesOf("csv")) {
      const read = readVaultCsv(input.base64 === undefined ? Buffer.from(input.text!, "utf8") : Buffer.from(input.base64, "base64"));
      expect(read?.map(({ url, username, password, name, recency }) => [url, username, password.reveal(), name ?? null, recency]) ?? null, JSON.stringify(input)).toEqual(answer);
    }
  });

  // parity: P24-120
  it("takes the same site out of every address, or refuses it for the same reason", () => {
    expect(casesOf("host").length).toBeGreaterThan(50);
    for (const { input, answer } of casesOf("host")) expect(hostOfAddress(input.address), JSON.stringify(input)).toEqual(answer);
  });

  // parity: P24-119, P24-120, P24-121, P24-122
  it("plans every import the same way", () => {
    expect(casesOf("plan").length).toBeGreaterThan(200);
    for (const { input, answer } of casesOf("plan")) {
      const held = new Map(Object.entries(input.held).map(([id, password]) => [id, new HiddenText(password)]));
      const plan = settleVaultImport(sortVaultImport(input.logins.map(candidate), input.items.map(item)), held);
      expect({
        read: plan.read,
        merged: plan.merged,
        added: plan.added.map(({ name, host, username, password }) => [name, host, username, password.reveal()]),
        updates: plan.updates.map(({ itemId, name, host, username, password }) => [itemId, name, host, username, password.reveal()]),
        unchanged: plan.unchanged.map(({ name, host, username }) => [name, host, username]),
        skipped: plan.skipped.map(({ site, username, reason }) => [site, username, reason]),
      }, JSON.stringify(input).slice(0, 2_000)).toEqual(answer);
    }
  });

  // parity: P24-129
  it("never prints a password of a file or a plan", () => {
    const logins = readVaultCsv(Buffer.from("url,username,password\nhttps://a.example,me,hunter2-new\nhttps://b.example,me,hunter2-changed\n"))!;
    const plan = settleVaultImport(sortVaultImport(logins, [item({ id: "b", name: "B", hosts: ["b.example"], username: "me" })]), new Map([["b", new HiddenText("hunter2-old")]]));
    expect([plan.added.length, plan.updates.length]).toEqual([1, 1]);
    for (const value of [logins, plan]) expect(`${inspect(value, { depth: 9, showHidden: true })}${JSON.stringify(value)}${String(logins[0]!.password)}`).not.toContain("hunter2");
  });
});
