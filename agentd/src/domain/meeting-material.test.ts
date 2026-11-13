import { describe, expect, it } from "vitest";
import { extractLinks, linkTitle, planLinkMaterials, promptMaterials, soleLink, textTitle } from "./meeting-material.js";

describe("extractLinks", () => {
  it("finds each link once, in order, without the punctuation or Markdown around it", () => {
    const memo = [
      "- 가격 인상안 https://www.notion.so/team/pricing-v3.",
      "- [지난주 스레드](https://example.slack.com/archives/C1/p1794300000123456), 그리고 (https://github.com/acme/app/issues/12)",
      "- 다시 https://www.notion.so/team/pricing-v3 참고",
      "- https://en.wikipedia.org/wiki/Price_(economics)",
      "- <https://acme.atlassian.net/browse/PAY-481>!",
    ].join("\n");
    expect(extractLinks(memo)).toEqual([
      "https://www.notion.so/team/pricing-v3",
      "https://example.slack.com/archives/C1/p1794300000123456",
      "https://github.com/acme/app/issues/12",
      "https://en.wikipedia.org/wiki/Price_(economics)",
      "https://acme.atlassian.net/browse/PAY-481",
    ]);
  });

  it("passes over what is not an http link to a host", () => {
    expect(extractLinks("mailto:a@example.com ftp://example.com/file http://localhost picky://meeting/m_1 notion.so/page")).toEqual([]);
    expect(extractLinks(undefined)).toEqual([]);
  });
});

describe("soleLink", () => {
  it("is the link only when the text is one link and nothing else", () => {
    expect(soleLink("  https://www.notion.so/team/faq  ")).toBe("https://www.notion.so/team/faq");
    expect(soleLink("읽어 줘 https://www.notion.so/team/faq")).toBeUndefined();
    expect(soleLink("https://a.example.com https://b.example.com")).toBeUndefined();
    expect(soleLink("갱신일 2027-01-15")).toBeUndefined();
  });
});

describe("titles", () => {
  it("names a link by its host and path until it is read, and a text by its first line", () => {
    expect(linkTitle("https://www.notion.so/team/pricing-v3?pvs=4")).toBe("notion.so/team/pricing-v3");
    expect(linkTitle("https://docs.google.com/document/d/1Qx/edit/")).toBe("docs.google.com/document/d/1Qx/edit");
    expect(textTitle("\n## Altos 계약 조건\n- 갱신일 2027-01-15")).toBe("Altos 계약 조건");
    expect([...textTitle("가".repeat(100))]).toHaveLength(60);
  });
});

describe("planLinkMaterials", () => {
  const material = (id: string, url: string | undefined, origin: "memo" | "context" | "briefing" | "added") => ({ id, origin, ...(url ? { url } : {}) });
  const A = "https://a.example.com/doc";
  const B = "https://b.example.com/thread";
  const C = "https://c.example.com/issue";

  it("adds the links written in the memo and the context, the memo's own when a link is in both", () => {
    expect(planLinkMaterials([], { memo: `${A} ${B}`, context: `${B} ${C}` }, 20)).toEqual({
      add: [{ url: B, origin: "memo" }, { url: C, origin: "context" }, { url: A, origin: "memo" }],
      remove: [],
      retag: [],
    });
  });

  it("removes a material whose link left both documents, and moves one whose link changed documents", () => {
    const existing = [material("m1", A, "memo"), material("m2", B, "memo"), material("m3", C, "context")];
    expect(planLinkMaterials(existing, { memo: C, context: B }, 17)).toEqual({ add: [], remove: ["m1"], retag: [{ id: "m2", origin: "context" }, { id: "m3", origin: "memo" }] });
  });

  it("leaves what the user added or the briefing found alone, whether its link is written in a document or not", () => {
    const existing = [material("m1", A, "added"), material("m2", B, "briefing"), material("m3", undefined, "added")];
    expect(planLinkMaterials(existing, { memo: A }, 17)).toEqual({ add: [], remove: [], retag: [] });
  });

  it("leaves new links out when the meeting has no room, counting the room its removals free", () => {
    const existing = [material("m1", A, "memo")];
    expect(planLinkMaterials(existing, { memo: `${B} ${C}` }, 0).add).toEqual([{ url: B, origin: "memo" }]);
    expect(planLinkMaterials([], { memo: `${A} ${B}` }, 0).add).toEqual([]);
  });
});

describe("promptMaterials", () => {
  it("gives a prompt the text of a read material and only the link of one that is not read", () => {
    expect(promptMaterials([
      { title: "Pricing v3", url: "https://a.example.com/doc", text: "- 12% up", state: "read" },
      { title: "b.example.com/thread", url: "https://b.example.com/thread", state: "reading" },
      { title: "Terms", text: "Renewal 2027-01-15", state: "read" },
    ])).toEqual([
      { title: "Pricing v3", url: "https://a.example.com/doc", text: "- 12% up" },
      { title: "b.example.com/thread", url: "https://b.example.com/thread" },
      { title: "Terms", text: "Renewal 2027-01-15" },
    ]);
  });
});
