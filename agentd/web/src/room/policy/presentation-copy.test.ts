import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

import type { PickyExtensionUiRequest, PickySessionMessage } from "../../../../src/protocol";
import { failureText, localizedForDisplay, localizedPresentationText, messageBodyText, withoutMacOnlyChoices } from "./presentation-copy";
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
      "hud.message.googleAiUltra.notEligible",
      "hud.message.googleAiUltra.allowanceReached",
      "hud.message.googleAiUltra.resetsIn",
      "failure.account",
      "failure.signIn.onMac",
      "failure.signIn.onMac.signedOut",
      "failure.request.usageLimit",
      "failure.request.unknown",
      "failure.explanation",
    ]);
  });

  it("explains a failure from its code and sends a sign-in to the Mac", () => {
    expect(failureText({ code: "providerSignInRequired", params: { provider: "anthropic", cause: "expired", accountLabel: "me@example.com" } })).toBe(
      "Claude(me@example.com) 로그인이 만료돼 요청을 처리하지 못했어요. Mac의 Picky에서 다시 로그인한 뒤 이어가 주세요.",
    );
    expect(failureText({ code: "providerSignInRequired", params: { provider: "anthropic", cause: "signedOut" } })).toBe(
      "Claude 계정이 로그아웃돼 요청을 처리하지 못했어요. Mac의 Picky에서 로그인한 뒤 이어가 주세요.",
    );
    expect(failureText({ code: "googleAiUltraSignInRequired", params: { detail: "ended" } })).toBe(
      "Google AI Ultra 로그인이 만료돼 요청을 처리하지 못했어요. Mac의 Picky에서 다시 로그인한 뒤 이어가 주세요.",
    );
    expect(failureText({ code: "requestFailed", params: { reason: "usageLimit", explanation: "Resets at 3pm." } })).toBe(
      "AI 계정의 사용 한도에 도달했어요. 한도가 초기화된 뒤 이어가거나 다른 모델을 골라 주세요.\n\n오류 메시지: Resets at 3pm.",
    );
    expect(failureText({ code: "someFutureCode" } as never)).toBe("문제가 생겨 요청을 마치지 못했어요. 잠시 뒤 다시 시도해 주세요.");
  });

  it("replaces the daemon's English with the catalog sentence", () => {
    expect(localizedPresentationText(message({ presentation: { code: "sessionCancelledByUser" }, text: "Cancelled by user" }))).toBe(
      "사용자가 작업을 중단했어요",
    );
    expect(localizedPresentationText(message({ presentation: { code: "userBashFailed", params: { detail: "exit 2" } } }))).toBe(
      "Bash 실행에 실패했어요: exit 2",
    );
  });

  it("explains a Google AI Ultra plan failure without Pi's terminal hints, keeping the reset time Google sent", () => {
    const notEligible = localizedPresentationText(message({
      presentation: { code: "googleAiUltraNotEligible", params: { detail: "403 Forbidden. Your Google account does not have an eligible Google AI Ultra plan. Upgrade at https://ai.dev/ultra, or use a Gemini API key." } },
    }));
    expect(notEligible).toContain("Google AI Pro 요금제는 지원하지 않아요");
    const allowance = localizedPresentationText(message({
      presentation: { code: "googleAiUltraAllowanceReached", params: { detail: "429 Exhausted. Monthly Google AI Ultra allowance reached (resets in 12d 4h). Use a Gemini API key until then." } },
    }));
    expect(allowance).toMatch(/^Google AI Ultra 요금제의 이번 달 사용 한도를 다 써서/);
    expect(allowance).toContain("12일 4시간 뒤에 초기화돼요.");
    expect(allowance).not.toContain("/login");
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

describe("Vault approval", () => {
  const request = (params: Partial<Extract<NonNullable<PickyExtensionUiRequest["presentation"]>, { code: "vaultUseApproval" }>["params"]> = {}): PickyExtensionUiRequest => ({
    id: "q2",
    sessionId: "s1",
    method: "askUserQuestion",
    title: 'Let the Pickle "릴리즈 준비" use "Sentry API"?',
    description: "GET sentry.io/api/0/projects/\nThe credential is sent with the request; the Pickle never sees it.",
    createdAt: "2026-11-13T01:00:00.000Z",
    presentation: {
      code: "vaultUseApproval",
      params: { item: "Sentry API", requesterKind: "pickle", requesterLabel: "릴리즈 준비", target: "GET sentry.io/api/0/projects/", scopes: ["once", "session", "always"], ...params },
    },
    questions: [
      {
        id: "scope",
        type: "radio",
        prompt: "Let the Pickle?",
        required: true,
        options: [
          { value: "once", label: "Allow once" },
          { value: "session", label: "Allow until this Pickle ends" },
          { value: "always", label: "Always allow" },
        ],
      },
    ],
  });

  beforeAll(() => {
    installCatalogStrings([
      "vault.approval.card.title",
      "vault.approval.card.detail.pickle",
      "vault.approval.card.detail.pickleUnnamed",
      "vault.approval.card.detail.main",
      "vault.approval.scope.once",
      "vault.approval.scope.session",
      "vault.approval.scope.session.detail",
      "vault.approval.scope.always",
      "vault.approval.scope.always.detail",
      "vault.approval.scope.always.detail.passwordAndOtp",
      "vault.approval.browser.title",
      "vault.approval.browser.detail.pickle",
      "vault.approval.browser.detail.main",
      "vault.approval.browser.what.passwordAndOtp",
      "vault.approval.browser.what.username",
      "vault.approval.enroll.title",
      "vault.approval.enroll.detail.main",
      "vault.approval.enroll.warning",
    ]);
  });

  it("draws the title, who asks, and the scope rows from the catalog, and keeps the answer values", () => {
    const shown = localizedForDisplay(request());
    expect(shown.title).toBe("‘Sentry API’ 토큰을 써도 될까요?");
    expect(shown.description).toBe("‘릴리즈 준비’ 피클이 GET sentry.io/api/0/projects/ 요청에 쓰려고 해요. 값은 피클에게 넘기지 않고 Picky가 요청에 붙여요.");
    const options = shown.questions?.[0]?.options;
    expect(options?.map((option) => [option.value, option.label])).toEqual([
      ["once", "이번만"],
      ["session", "이 피클에서는 계속 허용"],
      ["always", "항상 허용(묻지 않고 쓰기로 변경)"],
    ]);
    expect(options?.[1]?.description).toBe("이 항목은 피클을 지우거나 Picky를 다시 시작할 때까지 다시 묻지 않아요");
    expect(options?.[2]?.description).toBe("이 항목을 쓸 수 있는 메인 에이전트와 모든 피클에 적용돼요");
  });

  it("words a login typed into a page: what is typed, where, and what always changes for it", () => {
    const shown = localizedForDisplay(request({ route: "browser", secrets: ["password", "otp"], target: "github.com/login" }));
    expect(shown.title).toBe("‘Sentry API’ 로그인을 써도 될까요?");
    expect(shown.description).toBe("‘릴리즈 준비’ 피클이 github.com/login 페이지에 비밀번호와 OTP를 입력하려고 해요. 값은 대화에 넣지 않고 Picky가 채워요.");
    expect(shown.questions?.[0]?.options?.[2]?.description).toBe(
      "이 항목의 비밀번호와 OTP를 앞으로 묻지 않고 써요. 이 항목을 쓸 수 있는 메인 에이전트와 모든 피클에 적용돼요",
    );
    const usernameOnly = localizedForDisplay(request({ route: "browser", secrets: [], requesterKind: "main", requesterLabel: undefined, target: "github.com/login" }));
    expect(usernameOnly.description).toBe("메인 에이전트가 github.com/login 페이지에 아이디를 입력하려고 해요. 값은 대화에 넣지 않고 Picky가 채워요.");
  });

  it("words an OTP registration with the warning about an authenticator app already in use", () => {
    const shown = localizedForDisplay(request({ route: "otpEnroll", requesterKind: "main", requesterLabel: undefined, scopes: ["once"], target: "github.com/settings/security" }));
    expect(shown.title).toBe("‘Sentry API’에 OTP를 등록할까요?");
    expect(shown.description).toBe(
      "메인 에이전트가 github.com/settings/security 페이지의 QR을 읽어 OTP를 등록하려고 해요. 설정 키는 Picky가 이 Mac의 키체인에 보관해요.\n\n이미 인증 앱을 쓰고 있다면 사이트가 새 QR을 만들면서 그 앱의 코드가 멈출 수 있어요.",
    );
  });

  it("words a Pickle without a name and the main agent, and escapes the user's own text", () => {
    expect(localizedForDisplay(request({ requesterLabel: undefined })).description).toBe(
      "피클이 GET sentry.io/api/0/projects/ 요청에 쓰려고 해요. 값은 피클에게 넘기지 않고 Picky가 요청에 붙여요.",
    );
    const main = localizedForDisplay(request({ requesterKind: "main", requesterLabel: undefined, scopes: ["once", "always"], item: "my_token*" }));
    expect(main.title).toBe("‘my\\_token\\*’ 토큰을 써도 될까요?");
    expect(main.description).toBe("메인 에이전트가 GET sentry.io/api/0/projects/ 요청에 쓰려고 해요. 값은 대화에 넣지 않고 Picky가 요청에 붙여요.");
  });
});

describe("a Vault approval answered from the phone", () => {
  const approval = (scopes: Array<"once" | "session" | "always">): PickyExtensionUiRequest => ({
    id: "q3",
    sessionId: "s1",
    method: "askUserQuestion",
    title: "Use the token?",
    description: "The Pickle wants to use it.",
    createdAt: "2026-12-12T01:00:00.000Z",
    presentation: {
      code: "vaultUseApproval",
      params: { item: "Sentry API", requesterKind: "pickle", target: "GET sentry.io/", scopes },
    },
    questions: [{ id: "scope", type: "radio", prompt: "Use the token?", required: true, options: scopes.map((scope) => ({ value: scope, label: scope })) }],
  });

  beforeAll(() => {
    const remote = JSON.parse(readFileSync(new URL("../../../i18n/remote-strings.json", import.meta.url), "utf8")) as Record<string, { ko: string; en: string }>;
    const key = "remote.room.vault.alwaysOnMac";
    (globalThis as { __STRINGS__?: unknown }).__STRINGS__ = { ko: { [key]: remote[key]!.ko }, en: { [key]: remote[key]!.en } };
  });

  it.each([
    ["ko", "항상 허용은 Mac에서 고를 수 있어요. Mac의 Picky Hub > 원격 접속에서 여기서도 고르게 할 수 있어요."],
    ["en", "You can choose Always allow on the Mac. To choose it here too, turn it on in Picky Hub > Remote access on the Mac."],
  ] as const)("offers no Always allow and says it is chosen on the Mac (%s)", (language, note) => {
    setLocale(language);
    const shown = withoutMacOnlyChoices(approval(["once", "session", "always"]));
    expect(shown.questions?.[0]?.options?.map((option) => option.value)).toEqual(["once", "session"]);
    expect(shown.description).toBe(`The Pickle wants to use it.\n\n${note}`);
  });

  it("offers Always allow with no note when the Mac lets the phone choose it", () => {
    setLocale("ko");
    const request = approval(["once", "session", "always"]);
    expect(withoutMacOnlyChoices(request, true)).toBe(request);
  });

  it("leaves an approval that offered no Always allow, and any other question, as they were", () => {
    setLocale("ko");
    const onceOnly = approval(["once"]);
    expect(withoutMacOnlyChoices(onceOnly)).toBe(onceOnly);
    const plain: PickyExtensionUiRequest = { ...approval(["once", "always"]), presentation: undefined };
    expect(withoutMacOnlyChoices(plain)).toBe(plain);
  });
});
