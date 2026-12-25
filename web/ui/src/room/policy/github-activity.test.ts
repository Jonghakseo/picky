import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

import type { PickyGithubActivityReference } from "@src/protocol-github-activity";
import { githubActivitySentence, githubActivityUrl } from "./github-activity";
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


const reference: PickyGithubActivityReference = {
  repo: "orbitlab/picky",
  number: 6296,
  url: "https://github.com/orbitlab/picky/pull/6296",
  trigger: "user",
};

describe("pull request hand-off line", () => {
  beforeAll(() => {
    installCatalogStrings([
      "hud.githubActivity.handedByUser",
      "hud.githubActivity.handedByAutoManage",
      "hud.githubActivity.ciFailed",
      "hud.githubActivity.ciPassed",
      "hud.githubActivity.approvedBy",
      "hud.githubActivity.conflict",
    ]);
  });

  // parity: P01-203, P23-050
  it("names the pull request and what came in", () => {
    expect(githubActivitySentence({ ...reference, reviews: 2, ciFailed: {} })).toBe("PR #6296 새 활동을 피클에게 맡겼어요 · remote.room.githubActivity.reviews.other · CI 실패");
    expect(githubActivitySentence({ ...reference, reviews: 1, comments: 3 })).toBe("PR #6296 새 활동을 피클에게 맡겼어요 · remote.room.githubActivity.reviews.one · remote.room.githubActivity.comments.other");
    expect(githubActivitySentence({ ...reference, reviews: 0, comments: 0 })).toBe("PR #6296 새 활동을 피클에게 맡겼어요");
  });

  // parity: P01-203
  it("says who handed it over and who approved", () => {
    expect(githubActivitySentence({ ...reference, trigger: "autoManage", approvedBy: ["alice", "bob"], ciPassed: true })).toBe(
      "자동관리로 PR #6296 새 활동을 맡겼어요 · 승인 @alice, @bob · CI 통과",
    );
  });

  // parity: P01-203, P23-050
  it("says the PR conflicts with its base branch", () => {
    expect(githubActivitySentence({ ...reference, trigger: "autoManage", conflict: true })).toBe("자동관리로 PR #6296 새 활동을 맡겼어요 · 병합 충돌");
  });

  // parity: P01-204
  it("opens only an https github.com page", () => {
    expect(githubActivityUrl(reference)).toBe("https://github.com/orbitlab/picky/pull/6296");
    expect(githubActivityUrl({ url: "https://ghe.github.com/a/b/pull/1" })).toBe("https://ghe.github.com/a/b/pull/1");
    expect(githubActivityUrl({ url: "http://github.com/a/b/pull/1" })).toBeNull();
    expect(githubActivityUrl({ url: "https://evilgithub.com/a/b/pull/1" })).toBeNull();
    expect(githubActivityUrl({ url: "https://user:pw@github.com/a/b/pull/1" })).toBeNull();
    expect(githubActivityUrl({ url: "javascript:alert(1)" })).toBeNull();
  });
});
