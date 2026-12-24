import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import type { PickySessionMessage } from "@src/protocol";
import { splitReferenceText, referenceForLink } from "./reference-link";
import { commandInvocation, skillInvocation, userBubbleContent } from "./user-message";
import { setLocale } from "../i18n";

/** Installs the Mac catalog's wording for the keys a test names, so it can read the sentence the phone shows. */
function installCatalogStrings(keys: readonly string[]): void {
  const catalog = JSON.parse(readFileSync(new URL("../../../../../Picky/Resources/Localizable.xcstrings", import.meta.url), "utf8")) as {
    strings: Record<string, { localizations?: Record<string, { stringUnit?: { value: string } }> }>;
  };
  const tables: Record<string, Record<string, string>> = { ko: {}, en: {} };
  for (const key of keys) {
    for (const language of ["ko", "en"]) {
      const value = catalog.strings[key]?.localizations?.[language]?.stringUnit?.value;
      if (value !== undefined) tables[language]![key] = value;
    }
  }
  (globalThis as { __STRINGS__?: unknown }).__STRINGS__ = tables;
  setLocale("ko");
}


function user(partial: Partial<PickySessionMessage>): PickySessionMessage {
  return { id: "u1", kind: "user_text", createdAt: "2026-11-09T01:00:00.000Z", ...partial };
}

describe("slash commands and skills", () => {
  // parity: P01-030, P01-031
  it("splits a command receipt into its name and arguments, and marks a failed one", () => {
    const ok = user({ kind: "command_receipt", commandReceipt: { command: "/review  the OAuth bug", status: "submitted" } });
    expect(commandInvocation(ok)).toEqual({ name: "review", arguments: "the OAuth bug", failed: false });
    expect(userBubbleContent(ok)).toMatchObject({ headerKind: "command", headerTitle: "review", folded: "the OAuth bug" });

    const failed = user({ kind: "command_receipt", commandReceipt: { command: "/deploy", status: "failed", detail: "boom" } });
    expect(userBubbleContent(failed)).toMatchObject({ headerKind: "failedCommand", headerTitle: "deploy", folded: "" });
  });

  // parity: P01-028
  it("reads the skill a user typed and the expanded skill echo of a Pi extension", () => {
    expect(skillInvocation(user({ text: "/skill:unslop 이 글 다듬어 줘" }))).toEqual({ name: "unslop", instruction: "이 글 다듬어 줘" });
    expect(skillInvocation(user({ text: "/skillful nope" }))).toBeNull();
    const echo = user({ originatedBy: "pi_extension", text: '<skill name="pickle" location="/x">\nbody\n</skill>\n\n계속해' });
    expect(skillInvocation(echo)).toEqual({ name: "pickle", instruction: "계속해" });
    const content = userBubbleContent(echo);
    expect(content).toMatchObject({ headerKind: "skill", headerTitle: "pickle", fromPiExtension: true, foldable: true });
  });

  it("lets an ordinary message fold only when it is long", () => {
    expect(userBubbleContent(user({ text: "짧아요" }))).toMatchObject({ foldable: false, folded: "짧아요", expanded: "짧아요" });
    const long = Array.from({ length: 12 }, (_, index) => `줄 ${index}`).join("\n");
    const content = userBubbleContent(user({ text: long }));
    expect(content.foldable).toBe(true);
    expect(content.folded.endsWith("...")).toBe(true);
    expect(content.expanded).toBe(long);
  });

  it("says who sent it", () => {
    expect(userBubbleContent(user({ originatedBy: "main_agent", text: "x" })).fromMainAgent).toBe(true);
    expect(userBubbleContent(user({ originatedBy: "user", text: "x" }))).toMatchObject({ fromMainAgent: false, fromPiExtension: false });
  });
});

describe("pasted picky:// links", () => {
  // parity: P01-038
  it("moves the trailing links out of the body and keeps the rest", () => {
    const text = "이 회의 정리해 줘\n/tmp/notes.md\npicky://meeting/abc123?t=1:23\npicky://inbox/01J0";
    const split = splitReferenceText(text);
    expect(split.body).toBe("이 회의 정리해 줘\n/tmp/notes.md");
    expect(split.links.map((link) => [link.kind, link.link])).toEqual([
      ["meeting", "picky://meeting/abc123?t=1:23"],
      ["inboxItem", "picky://inbox/01J0"],
    ]);
    expect(split.links[0]?.detail).toBe("1:23");
  });

  it("never takes out a link the user typed inside the text", () => {
    const text = "picky://meeting/abc123 이거 봐줘";
    expect(splitReferenceText(text)).toEqual({ body: text, links: [] });
    const middle = "앞\npicky://meeting/abc123\n뒤에 더 있어요";
    expect(splitReferenceText(middle)).toEqual({ body: middle, links: [] });
  });

  it("recognizes only the routes the app opens", () => {
    expect(referenceForLink("picky://hub/integrations")).toMatchObject({ kind: "hubPage", prefix: "Hub" });
    expect(referenceForLink("picky://settings/accounts")).toMatchObject({ kind: "settings" });
    expect(referenceForLink("picky://settings")).toMatchObject({ kind: "hubPage" });
    // A page named without an id is the page, not an item.
    expect(referenceForLink("picky://inbox")).toMatchObject({ kind: "hubPage" });
    expect(referenceForLink("picky://panel/status")).toBeNull();
    expect(referenceForLink("picky://hub/nowhere")).toBeNull();
    expect(referenceForLink("https://picky.day")).toBeNull();
  });

  // parity: P01-039
  it("marks a message of only links so the bubble can leave out its empty body", () => {
    const content = userBubbleContent(user({ text: "picky://meeting/abc123\npicky://inbox/01J0" }));
    expect(content.onlyReferences).toBe(true);
    expect(content.references).toHaveLength(2);
    // The full text still reaches Copy.
    expect(content.actionText).toBe("picky://meeting/abc123\npicky://inbox/01J0");
  });

  it("keeps a command's text whole even when it ends with a link", () => {
    const content = userBubbleContent(
      user({ kind: "command_receipt", commandReceipt: { command: "/note picky://inbox/01J0", status: "submitted" } }),
    );
    expect(content.references).toEqual([]);
    expect(content.folded).toBe("picky://inbox/01J0");
  });
});

describe("reference line wording", () => {
  it("names the page for an item the phone cannot look up", () => {
    installCatalogStrings(["hub.nav.meetings", "hub.nav.inbox", "hub.nav.integrations", "hub.nav.settings", "hub.settings.group.agents.title"]);
    expect(referenceForLink("picky://meeting/abc")).toMatchObject({ title: "회의" });
    expect(referenceForLink("picky://inbox/01J0")).toMatchObject({ title: "수신함" });
    expect(referenceForLink("picky://hub/integrations")).toMatchObject({ prefix: "Hub" });
    expect(referenceForLink("picky://settings/accounts")).toMatchObject({ prefix: "설정", title: "계정 및 에이전트" });
  });
});
