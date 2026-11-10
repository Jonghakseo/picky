import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

import type { PickyExtensionUiRequest, PickySessionMessage } from "../../../../src/protocol";
import { localizedForDisplay, localizedPresentationText, messageBodyText } from "./presentation-copy";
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


function message(partial: Partial<PickySessionMessage>): PickySessionMessage {
  return { id: "m1", kind: "system", createdAt: "2026-11-09T01:00:00.000Z", ...partial };
}

describe("Picky's own sentences", () => {
  beforeAll(() => {
    installCatalogStrings([
      "hud.message.cancelledByUser",
      "hud.message.bashFailed",
      "hud.message.interruptedByRestart",
      "hud.message.interruptedByRestart.unsent",
      "hud.message.workingFolderRecreated",
      "hud.message.githubPr.merged.squash",
      "hud.message.githubPr.merged.remoteBranchDeleted",
      "hud.message.githubPr.autoMerge.enabled",
      "hud.github.pr.merge.method.rebase",
      "hud.message.githubPr.reviewRequested",
      "hud.question.gmail.search.title",
      "hud.question.gmail.search.detail",
      "hud.question.allow",
      "hud.question.deny",
    ]);
  });

  it("replaces the daemon's English with the catalog sentence", () => {
    expect(localizedPresentationText(message({ presentation: { code: "sessionCancelledByUser" }, text: "Cancelled by user" }))).toBe(
      "사용자가 작업을 중단했어요",
    );
    expect(localizedPresentationText(message({ presentation: { code: "userBashFailed", params: { detail: "exit 2" } } }))).toBe(
      "Bash 실행에 실패했어요: exit 2",
    );
  });

  it("falls back to the daemon's text when there is no code", () => {
    expect(localizedPresentationText(message({ text: "plain" }))).toBeNull();
    expect(messageBodyText(message({ text: "plain" }))).toBe("plain");
    expect(messageBodyText(message({ text: "Cancelled by user", presentation: { code: "sessionCancelledByUser" } }))).toBe(
      "사용자가 작업을 중단했어요",
    );
  });

  it("quotes the messages a restart kept from being sent", () => {
    const text = localizedPresentationText(
      message({ presentation: { code: "sessionInterruptedByRestart", params: { detail: "첫 줄\n\n셋째 줄" } } }),
    );
    expect(text).toContain("대기 중이라 보내지 못한 메시지예요:\n\n> 첫 줄\n>\n> 셋째 줄");
    // No queued input: just the sentence.
    expect(localizedPresentationText(message({ presentation: { code: "sessionInterruptedByRestart" } }))).toBe(
      "작업 중에 Picky가 다시 시작되어 작업이 멈췄어요. 메시지를 보내면 이어서 진행해요.",
    );
  });

  it("shows a folder path as inline code with the home folder shortened", () => {
    const text = localizedPresentationText(
      message({ presentation: { code: "workingDirectoryRecreated", params: { detail: "/Users/jong/work/my_app" } } }),
    );
    expect(text).toBe("빈 작업 폴더를 새로 만들었어요. 이전 파일은 없어요. `~/work/my_app`");
  });

  it("words the pull request notes with the pull request number as plain digits", () => {
    expect(
      localizedPresentationText(
        message({ presentation: { code: "githubPullRequestMerged", params: { number: 6296, method: "squash", remoteBranchDeleted: true } } }),
      ),
    ).toBe("PR #6296 스쿼시 병합을 마쳤어요. 원격 브랜치는 삭제했고, 이 폴더의 로컬 브랜치는 그대로 뒀어요.");
    expect(
      localizedPresentationText(message({ presentation: { code: "githubPullRequestAutoMergeEnabled", params: { number: 7, method: "rebase" } } })),
    ).toBe("PR #7 자동 병합을 켰어요 (리베이스 병합).");
    expect(
      localizedPresentationText(message({ presentation: { code: "githubPullRequestReviewRequested", params: { number: 7, login: "alice" } } })),
    ).toBe("@alice에게 PR #7 리뷰를 다시 요청했어요.");
  });

  it("ignores a code this build does not know", () => {
    const unknown = message({ presentation: { code: "somethingNew" } as unknown as PickySessionMessage["presentation"], text: "kept" });
    expect(localizedPresentationText(unknown)).toBeNull();
    expect(messageBodyText(unknown)).toBe("kept");
  });
});

describe("Gmail confirmations", () => {
  const request: PickyExtensionUiRequest = {
    id: "q1",
    sessionId: "s1",
    method: "askUserQuestion",
    title: "Let Picky search your Gmail?",
    description: "Search query: invoices",
    createdAt: "2026-11-09T01:00:00.000Z",
    presentation: { code: "connectorGmailSearch", params: { query: "invoices" } },
    questions: [
      {
        id: "decision",
        type: "radio",
        prompt: "Let Picky search your Gmail?",
        options: [
          { value: "allow", label: "Allow" },
          { value: "deny", label: "Deny" },
          { value: "later", label: "Later" },
        ],
      },
    ],
  };

  beforeAll(() => {
    installCatalogStrings([
      "hud.question.gmail.search.title",
      "hud.question.gmail.search.detail",
      "hud.question.allow",
      "hud.question.deny",
    ]);
  });

  it("draws the title, detail and buttons from the catalog and keeps the answer values", () => {
    const shown = localizedForDisplay(request);
    expect(shown.title).toBe("Picky가 Gmail을 검색할까요?");
    expect(shown.description).toBe("검색어: invoices");
    const question = shown.questions?.[0];
    expect(question?.prompt).toBe("Picky가 Gmail을 검색할까요?");
    expect(question?.options?.map((option) => [option.value, option.label])).toEqual([
      ["allow", "허용"],
      ["deny", "허용 안 함"],
      ["later", "Later"],
    ]);
    expect(shown.id).toBe("q1");
  });

  it("returns a request without a presentation as it is", () => {
    const plain = { ...request, presentation: undefined };
    expect(localizedForDisplay(plain)).toBe(plain);
  });
});
