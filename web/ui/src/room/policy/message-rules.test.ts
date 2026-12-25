/** What a conversation makes of the messages the daemon keeps (Picky/Protocol/PickyAgentProtocolConversation.swift and what it uses). */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { PickySessionMessage } from "@src/protocol";
import { PickyMessagePresentationSchema, type PickyMessagePresentation } from "@src/protocol-message-presentation";
import { toolEntry } from "../../hud-panels/model/tool-history";
import { setLocale } from "../i18n";
import { bubbleKind, visibleActivityCounts } from "./message";
import { localizedPresentationText, messageBodyText } from "./presentation-copy";
import { replyPreview, replyReference } from "./reply";
import { openAsReportMarkdown } from "./report";
import { compactSummaryPreview, compactTokenChangeText, makeExtensionCustomMessagePresentation, notifyLevelLabelKey, notifyText, stripAnsi } from "./system-message";
import { todoProgress } from "./todo-progress";
import { userBubbleContent } from "./user-message";

const message = (more: Partial<PickySessionMessage>): PickySessionMessage => ({ id: "m", kind: "system", createdAt: "2026-12-20T01:00:00.000Z", ...more });

/** The whole Mac catalog, so that a sentence without words shows as its key. */
beforeAll(() => {
  const { strings } = JSON.parse(readFileSync(new URL("../../../../../Picky/Resources/Localizable.xcstrings", import.meta.url), "utf8")) as { strings: Record<string, { localizations?: Record<string, { stringUnit?: { value: string } }> }> };
  const table = (language: string): Record<string, string> => Object.fromEntries(Object.entries(strings).flatMap(([key, { localizations }]) => { const value = localizations?.[language]?.stringUnit?.value; return value === undefined ? [] : [[key, value]]; }));
  (globalThis as { __STRINGS__?: unknown }).__STRINGS__ = { ko: table("ko"), en: table("en") };
});

describe("Picky's own lines", () => {
  const notes: PickyMessagePresentation[] = [
    ...(["sessionCancelledByUser", "turnStoppedForMessage", "agentFailedWithoutDetail", "sessionCompacted", "sessionCompactedAfterOverflow", "sessionPinnedFromIdlePi", "providerAuthRequired", "sessionInterruptedByRestart"] as const).map((code) => ({ code })),
    ...(["sessionCompactionFailed", "userBashFailed", "googleAiUltraNotEligible", "googleAiUltraUnavailable", "googleAiUltraSignInRequired", "googleAiUltraAllowanceReached", "workingDirectoryRecreated", "workingDirectoryMoved"] as const).map((code) => ({ code, params: { detail: "/tmp/detail" } })),
    { code: "githubPullRequestMerged", params: { number: 7, method: "squash" } }, { code: "githubPullRequestAutoMergeEnabled", params: { number: 7, method: "merge" } }, { code: "githubPullRequestAutoMergeDisabled", params: { number: 7 } },
    { code: "githubPullRequestBranchUpdated", params: { number: 7, rebase: false } }, { code: "githubPullRequestReviewRequested", params: { number: 7, login: "ann" } },
  ];

  // parity: P23-043
  it("are said in the app's language, every one the daemon can write", () => {
    const codes = PickyMessagePresentationSchema.options.map(({ shape }) => [...shape.code.values][0]);
    expect(notes.map(({ code }) => code).sort()).toEqual([...codes].sort());
    for (const presentation of notes) {
      const said = (["ko", "en"] as const).map((language) => { setLocale(language); return localizedPresentationText(message({ presentation, text: "The daemon's English" })); });
      expect(said[0], presentation.code).toMatch(/[가-힣]/);
      expect(said[1], presentation.code).toMatch(/^[^가-힣]+$/);
      for (const sentence of said) expect(sentence).not.toMatch(/hud\.|%[@\d]|undefined|daemon/);
    }
  });

  // parity: P23-044
  it("fall back to the daemon's words for a code this build does not know", () => {
    expect(messageBodyText(message({ text: "Kept", presentation: { code: "later" } as unknown as PickyMessagePresentation }))).toBe("Kept");
    expect(messageBodyText(message({ text: "Kept" }))).toBe("Kept");
  });

  // parity: P23-045
  it("tell of a compaction what was there, about what is left, and its summary", () => {
    expect([compactTokenChangeText({ tokensBefore: 128_000, tokensAfter: 21_400 }), compactTokenChangeText({ tokensBefore: 9_400 })]).toEqual(["128k \u2192 ~21k", "9.4k"]);
    expect([compactSummaryPreview({ tokensBefore: 1, summary: " Kept. " }), compactSummaryPreview({ tokensBefore: 1 })]).toEqual(["Kept.", null]);
  });
});

describe("a quote", () => {
  // parity: P23-048
  it("is at most 2,000 units long, without runs of blank lines, and stands on one line in its chip", () => {
    expect(replyReference("assistant", " a\r\nb\r \t\n\n \n\n c  \n")).toEqual({ role: "assistant", excerpt: "a\nb\n\n c" });
    const long = replyReference("user", `${"x".repeat(1_998)}\u{1F600}${"y".repeat(50)}`)!.excerpt;
    // The picture would have been cut in half.
    expect([long.length, long.slice(-2)]).toEqual([1_999, "x\u2026"]);
    expect(replyReference("user", "x".repeat(2_000))!.excerpt).toHaveLength(2_000);
    expect(replyReference("user", " \n\t")).toBeNull();
    expect(replyPreview("a\n\nb  c")).toBe("a b c");
  });
});

describe("what an extension writes", () => {
  // parity: P23-052
  it("is a notice of three kinds, or a labelled message that folds", () => {
    setLocale("en");
    expect((["info", "warning", "error"] as const).map((notifyType) => [bubbleKind(message({ notifyType, text: "x" })), notifyLevelLabelKey(notifyType)])).toEqual([["notify", "hud.extension.info"], ["notify", "hud.extension.warning"], ["notify", "hud.extension.error"]]);
    expect(bubbleKind(message({ customType: "my-extension", text: "x" }))).toBe("extensionCustomMessage");
    expect(makeExtensionCustomMessagePresentation("my-extension", "head\n  more\n  and more")).toMatchObject({ customType: "my-extension", previewLines: ["head"], isCollapsible: true });
  });

  // parity: P23-056
  it("loses its terminal codes, also in a report", () => {
    const [ESC, BEL] = ["\u001b", "\u0007"];
    // Colors, a window title ended in both ways, an escape of two characters, and codes that never end.
    expect(stripAnsi(`${ESC}[1;31mred${ESC}[0m ${ESC}]0;title${BEL}a${ESC}]8;;https://x.y${ESC}\\b${ESC}Mc`)).toBe("red abc");
    expect([stripAnsi(`a${ESC}]0;title`), stripAnsi(`a${ESC}[31`), stripAnsi("plain [31m")]).toEqual(["a", "a", "plain [31m"]);
    const notice = message({ notifyType: "info", text: `${ESC}[32mDone${ESC}[0m` });
    expect([notifyText(notice), openAsReportMarkdown(notice)]).toEqual(["Done", "Done"]);
  });
});

describe("the user's commands", () => {
  // parity: P23-053
  it("leave a line that says whether they went, and why not", () => {
    const receipt = (commandReceipt: PickySessionMessage["commandReceipt"]) => userBubbleContent(message({ kind: "command_receipt", ...(commandReceipt ? { commandReceipt } : {}) }));
    expect(receipt({ command: "/review the bug", status: "submitted" })).toMatchObject({ headerKind: "command", headerTitle: "review", folded: "the bug" });
    expect(receipt({ command: "/deploy", status: "failed", detail: "boom" })).toMatchObject({ headerKind: "failedCommand", headerTitle: "deploy" });
  });
});

describe("a report", () => {
  // parity: P23-055
  it("is made of what the agent, the user or Picky wrote and of a compaction's summary, and of nothing else", () => {
    const compacted = message({ presentation: { code: "sessionCompacted" }, compaction: { tokensBefore: 1, summary: "What was kept" } });
    expect([message({ kind: "agent_text", text: " A " }), message({ kind: "user_text", text: "U" }), message({ text: "S" }), compacted].map(openAsReportMarkdown)).toEqual(["A", "U", "S", "What was kept"]);
    const others = [message({ text: "x", toolImage: { toolCallId: "t", toolName: "read", path: "/a.png" } }), message({ kind: "agent_text", text: " \n" }), ...(["subagent_invocation", "agent_question", "command_receipt", "agent_error", "agent_activity"] as const).map((kind) => message({ kind, text: "x" }))];
    expect(others.map(openAsReportMarkdown)).toEqual(others.map(() => null));
  });
});

describe("work", () => {
  // parity: P23-057
  it("shows a call's name, state, input, output and time, and says when the output is cut", () => {
    const call = toolEntry({ toolCallId: "t", name: "bash", status: "failed", argsPreview: JSON.stringify({ command: "pnpm test" }), resultPreview: "FAIL", resultPreviewTruncated: true, durationMs: 2_400 }, { home: "/Users/kim" });
    expect(call).toMatchObject({ name: "bash", status: "failed", title: "pnpm test", durationMs: 2_400, result: { text: "FAIL", isTruncated: true } });
    expect(toolEntry({ toolCallId: "t", name: "bash", status: "running" }, { home: "/Users/kim" }).result).toBeUndefined();
  });

  // parity: P23-058
  it("is counted by kind, without a row for thinking, and a kind without a count is none", () => {
    expect(visibleActivityCounts({ edit: 1, bash: 2, thinking: 3, other: 4, read: 5, write: 6, todo: 7, subagent: 8 }).map(({ category, count }) => [category, count]).sort()).toEqual([["bash", 2], ["edit", 1], ["other", 4], ["read", 5], ["subagent", 8], ["todo", 7], ["write", 6]]);
    expect(visibleActivityCounts({ edit: 0, bash: 1, thinking: 0, other: 0, read: 0, write: 0 })).toEqual([{ category: "bash", count: 1 }]);
    expect(visibleActivityCounts(undefined)).toEqual([]);
  });

  // parity: P23-059
  it("counts a plan's finished steps and reads the one under way in its active words", () => {
    const tasks = [{ id: "a", content: "Read", status: "completed" as const }, { id: "b", content: "Fix it", status: "in_progress" as const, activeForm: "Fixing it", notes: "Two files" }, { id: "c", content: "Test", status: "pending" as const }];
    expect(todoProgress({ updatedAt: "2026-12-20T01:00:00.000Z", tasks })).toMatchObject({ completedCount: 1, totalCount: 3, activeText: "Fixing it", focusTaskId: "b", isComplete: false });
  });
});
