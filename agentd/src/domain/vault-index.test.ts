import { describe, expect, it } from "vitest";
import type { VaultListedItem } from "./vault.js";
import { buildVaultIndex, VAULT_INDEX_MAX_ITEMS } from "./vault-index.js";

const token = (name: string, note?: string, hosts: string[] = []): VaultListedItem => ({ name, kind: "token", hosts, approval: "notify", ...(note !== undefined ? { note } : {}) });

describe("the Vault's part of an agent's prompt", () => {
  it("names each item the user wrote a note for, with where it goes and the note, and tells the agent to use it instead of asking for a key", () => {
    const index = buildVaultIndex([
      token("ElevenLabs", "영상 나레이션 음성을 만들 때"),
      { name: "GitHub 회사", kind: "login", hosts: ["github.com"], approval: "ask", username: "me", hasOtp: true, note: "회사 저장소의 PR을 확인할 때" },
      token("Sentry API", "장애 조사", ["sentry.io", "us.sentry.io"]),
    ])!;
    const [title, guide, ...lines] = index.split("\n");
    expect(title).toBe("[Vault]");
    expect(guide).toContain("instead of asking the user for a key or a password");
    expect(lines).toEqual([
      '- "ElevenLabs" (token, any host or a command): 영상 나레이션 음성을 만들 때',
      '- "GitHub 회사" (login, github.com): 회사 저장소의 PR을 확인할 때',
      '- "Sentry API" (token, sentry.io, us.sentry.io): 장애 조사',
    ]);
  });

  it("adds nothing to the prompt when no item has a note", () => {
    expect(buildVaultIndex([])).toBeUndefined();
    expect(buildVaultIndex([token("A"), token("B", "   ")])).toBeUndefined();
  });

  it("leaves an item without a note to vault_list", () => {
    expect(buildVaultIndex([token("Noted", "배포할 때"), token("Plain")])).not.toContain("Plain");
  });

  it("reads the same whatever order the Host listed the items in, so an unchanged Vault leaves the prompt unchanged", () => {
    const items = [token("b", "둘"), token("a", "하나"), token("c", "셋")];
    expect(buildVaultIndex(items)).toBe(buildVaultIndex([...items].reverse()));
  });

  it("keeps a note of several lines on its item's line", () => {
    const lines = buildVaultIndex([token("A", "첫 줄\n  둘째 줄\n- 셋째")])!.split("\n");
    expect(lines.at(-1)).toBe('- "A" (token, any host or a command): 첫 줄 둘째 줄 - 셋째');
  });

  it("names a bounded number of items and says how many more have a note", () => {
    const many = Array.from({ length: VAULT_INDEX_MAX_ITEMS + 3 }, (_, index) => token(`item-${String(index).padStart(3, "0")}`, "쓸 때"));
    const lines = buildVaultIndex(many)!.split("\n");
    expect(lines.filter((line) => line.startsWith("- "))).toHaveLength(VAULT_INDEX_MAX_ITEMS);
    expect(lines.at(-1)).toBe("(3 more with a note: call vault_list.)");
  });
});
