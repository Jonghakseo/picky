import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { PickyMainActivity } from "@src/protocol";
import { setLocale, t, type Locale, type StringTables } from "../../i18n";
import { activityCard, activityLines, elapsedLabel, stackActivity, type ActivityIcon, type ActivityLine } from "./activity";

interface Entry { readonly localizations?: Readonly<Record<string, { readonly stringUnit?: { readonly value: string } }>> }

/** The Mac catalog itself, as the pages' builds read it. */
beforeAll(() => {
  const { strings } = JSON.parse(readFileSync(new URL("../../../../../Picky/Resources/Localizable.xcstrings", import.meta.url), "utf8")) as { strings: Record<string, Entry> };
  const table = (locale: Locale): Record<string, string> => Object.fromEntries(Object.entries(strings).flatMap(([key, { localizations }]) => {
    const value = localizations?.[locale]?.stringUnit?.value;
    return value === undefined ? [] : [[key, value]];
  }));
  (globalThis as { __STRINGS__?: StringTables }).__STRINGS__ = { ko: table("ko"), en: table("en") };
  setLocale("ko");
});

const tool = (toolName: string, args: Record<string, unknown> = {}, changes: Partial<PickyMainActivity> = {}): PickyMainActivity => ({ kind: "tool", toolCallId: toolName, toolName, status: "running", argsPreview: JSON.stringify(args), ...changes });
const bash = (command: string, title?: string, changes: Partial<PickyMainActivity> = {}): PickyMainActivity => tool("bash", title === undefined ? { command } : { command, title }, changes);
const labels = (lines: readonly ActivityLine[]): string[] => lines.map(({ label }) => label);
const CHROME: ActivityIcon = { app: "Google Chrome" };

describe("the activity card's lines", () => {
  // parity: P16-014, P16-015, P16-016, P16-024
  it("shows the title the agent wrote, else what the command works on, else that Picky works", () => {
    expect(activityLines([bash("rg -n label", "오버레이 라벨 찾기")])).toMatchObject([{ label: "오버레이 라벨 찾기", detail: undefined }]);
    const cases: [string, string, ActivityIcon | undefined][] = [
      ["picky chrome navigate_page 3 https://github.com", t("deviceControl.activity.operating", "Google Chrome"), CHROME],
      ["cd /repo && GH_TOKEN=x gh pr view 812", t("overlay.activity.github"), { mark: "github-logo", isTinted: true }],
      ["DEVELOPER_DIR=/x xcodebuild build", t("overlay.activity.xcodeBuild"), { app: "Xcode" }],
      ["curl -s https://example.com | head", t("overlay.activity.webPage"), { symbol: "globe" }],
      ["cat > notes.md <<'EOF'", t("overlay.activity.editingFiles"), { symbol: "pencil" }],
      ["git status --short", t("hud.liveStep.working"), undefined],
      ["picky device click 3", t("hud.liveStep.working"), undefined],
    ];
    for (const [command, label, icon] of cases) {
      const [line] = activityLines([bash(command)]);
      expect([line.label, line.icon], command).toEqual([label, icon]);
    }
    expect(activityLines([bash("picky chrome click", "로그인 페이지 열기")])).toMatchObject([{ label: "로그인 페이지 열기", icon: CHROME }]);
  });

  // parity: P16-018, P16-019, P16-020, P16-021, P16-022
  it("names files, memory, the web, Google and MCP servers", () => {
    const cases: [PickyMainActivity, Partial<ActivityLine>][] = [
      [tool("read", { path: "/secret/plan.md" }), { label: t("overlay.activity.readingFiles"), detail: undefined, icon: { symbol: "doc.text" } }],
      [tool("memory_recall", { query: "메신저" }), { label: t("overlay.activity.memory.recall"), detail: "메신저", icon: { symbol: "brain" } }],
      [tool("web_search", { queries: ["TimelineView"] }), { label: t("overlay.activity.webSearch"), detail: "TimelineView" }],
      [tool("google_gmail_search"), { label: t("overlay.activity.mail"), icon: { mark: "gmail-logo", isTinted: false } }],
      [tool("mcp__orbitlab__jira_search"), { label: t("overlay.activity.mcp", "orbitlab"), icon: undefined }],
      [tool("mcp__linear__list"), { label: t("overlay.activity.mcp", "linear"), icon: { mark: "linear-logo", isTinted: false } }],
      [tool("codemode", { code: "await tools.mcp__sentry__issues({})" }), { label: t("overlay.activity.mcp", "sentry"), icon: { mark: "sentry-logo", isTinted: true } }],
      [tool("vault_browser_fill"), { icon: CHROME }],
    ];
    for (const [activity, line] of cases) expect(activityLines([activity])[0], activity.toolName).toMatchObject(line);
  });

  // parity: P16-012, P16-013, P16-030
  it("tells work handed to a Pickle apart, and never shows reasoning", () => {
    expect(activityLines([tool("picky_start_pickle", { title: "Investigate the overlay regression that shows up on second displays" })])).toEqual([{ kind: "pickle", label: "picky_start_pickle", detail: "Investigate the overlay regression that show…", isRunning: true, since: undefined }]);
    expect(activityLines([{ kind: "thinking", thinkingPreview: "the user wants" }])).toEqual([{ kind: "step", label: t("overlay.activity.thinking"), isRunning: true }]);
  });

  // parity: P16-023, P16-025, P16-024
  it("joins two steps on one target, and says that hidden work goes on", () => {
    const [read, grep, edit] = [tool("read", {}, { status: "succeeded" }), tool("grep"), tool("edit")];
    expect(activityLines([read, grep])).toMatchObject([{ label: t("overlay.activity.readingFiles"), isRunning: true }]);
    expect(activityLines([read, edit]).map(({ isRunning }) => isRunning)).toEqual([false, true]);
    expect(activityLines([grep, read])).toMatchObject([{ isRunning: true }]);
    expect(labels(activityLines([read, bash("pnpm test")]))).toEqual([t("overlay.activity.readingFiles"), t("hud.liveStep.working")]);
    expect(labels(activityLines([tool("todo_write", {}, { status: "succeeded" })]))).toEqual([t("hud.liveStep.working")]);
    expect(activityLines([])).toEqual([]);
  });

  // parity: P16-026
  it("keeps the last tool and the one before it", () => {
    const [first, second, third] = ["1", "2", "3"].map((id) => tool("read", { path: id }, { toolCallId: id }));
    const done = stackActivity({ kind: "tool", toolCallId: "1", status: "succeeded" }, stackActivity(first, []));
    expect(done).toEqual([{ ...first, status: "succeeded" }]);
    expect(stackActivity(third, stackActivity(second, done)).map(({ toolCallId }) => toolCallId)).toEqual(["2", "3"]);
    expect(stackActivity({ kind: "tool", toolCallId: "9", status: "succeeded" }, done)).toEqual(done);
    expect(stackActivity(first, [{ kind: "thinking" }])).toEqual([first]);
    expect(stackActivity({ kind: "thinking" }, done)).toEqual([{ kind: "thinking" }]);
  });

  // parity: P16-027
  it("does not say the same about one app twice", () => {
    const operating = { app: "Google Chrome", label: t("deviceControl.activity.operating", "Google Chrome") };
    const waiting = { app: "Google Chrome", label: t("deviceControl.activity.waiting", "Google Chrome") };
    const chrome = bash("picky chrome click 3 12");
    expect(labels(activityCard(undefined, [chrome], operating, 0).lines)).toEqual([operating.label]);
    expect(activityCard(undefined, [{ ...chrome, status: "succeeded" }], operating, 0).lines).toMatchObject([{ label: operating.label, isRunning: true }]);
    expect(labels(activityCard(undefined, [{ ...chrome, status: "succeeded" }], waiting, 0).lines)).toEqual([operating.label, waiting.label]);
  });

  // parity: P16-010, P16-011
  it("shows how long a step runs from ten seconds on, counted from when it was first seen", () => {
    const build = bash("xcodebuild build");
    const later = activityCard(activityCard(undefined, [build], undefined, 100), [build], undefined, 130);
    expect(later.lines[0].since).toBe(100);
    expect([elapsedLabel(100, 109.9, 10), elapsedLabel(100, 110, 10), elapsedLabel(100, 175, 10), elapsedLabel(0, 3725, 10)]).toEqual([undefined, "0:10", "1:15", "1:02:05"]);
    const done = activityCard(later, [{ ...build, status: "succeeded" }], undefined, 140);
    expect([done.lines[0].since, done.since.size]).toEqual([undefined, 0]);
  });
});
