import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

import type { PickyMainActivity } from "@src/protocol";
import { setLocale, t } from "../i18n";
import { mainActivityLine } from "./main-activity";

/** The catalog strings the line uses, read from the Mac catalog itself so the phone and the Mac say the same thing. */
function installCatalogStrings(): void {
  const catalog = JSON.parse(readFileSync(new URL("../../../../../Picky/Resources/Localizable.xcstrings", import.meta.url), "utf8")) as {
    strings: Record<string, { localizations: Record<string, { stringUnit: { value: string } }> }>;
  };
  const tables: Record<string, Record<string, string>> = { ko: {}, en: {} };
  for (const [key, entry] of Object.entries(catalog.strings)) {
    if (!/^(overlay\.activity|deviceControl\.activity|hud\.liveStep\.working|hud\.presence\.thinking)/.test(key)) continue;
    for (const locale of ["ko", "en"]) {
      const value = entry.localizations[locale]?.stringUnit.value;
      if (value) (tables[locale] as Record<string, string>)[key] = value;
    }
  }
  (globalThis as { __STRINGS__?: unknown }).__STRINGS__ = tables;
}

function tool(toolName: string, args: Record<string, unknown>, status: PickyMainActivity["status"] = "running"): PickyMainActivity {
  return { kind: "tool", toolCallId: "call-1", toolName, status, argsPreview: JSON.stringify(args) };
}

describe("main room activity line (Mac cursor card parity)", () => {
  beforeAll(() => {
    installCatalogStrings();
    setLocale("ko");
  });

  it("names the app or service an untitled command works on, never the command", () => {
    const chrome = mainActivityLine(tool("bash", { command: "picky chrome navigate_page 3 https://github.com/login" }), true);
    expect(chrome).toMatchObject({ label: "Google Chrome 조작 중", mark: "chrome", toolCallId: "call-1" });
    expect(JSON.stringify(chrome)).not.toContain("github.com");

    expect(mainActivityLine(tool("bash", { command: "cd /repo && GH_TOKEN=x gh pr view 812" }), true)).toMatchObject({
      label: t("overlay.activity.github"),
      mark: "github",
    });
    expect(mainActivityLine(tool("bash", { command: "DEVELOPER_DIR=/x xcodebuild -scheme Picky build" }), true)).toMatchObject({ mark: "xcode" });
    expect(mainActivityLine(tool("bash", { command: "cat > notes.md <<'EOF'" }), true)).toMatchObject({ label: "파일 고치는 중", mark: "pencil" });
    expect(mainActivityLine(tool("bash", { command: "rg -n x Picky 2>/dev/null" }), true)).toMatchObject({ label: "파일 보는 중", mark: "docText" });
  });

  // parity: P16-017
  it("tells reading from writing by where the output goes", () => {
    const labelOf = (command: string) => mainActivityLine(tool("bash", { command }), true)?.label;
    for (const command of ["cat > a.md", "cat a >>b", "grep x a > out.txt"]) expect(labelOf(command), command).toBe(t("overlay.activity.editingFiles"));
    for (const command of ["cat a 2> err.log", "cat a &> all.log", "ls >&2", "ls > /dev/null", "ls >/dev/null"]) expect(labelOf(command), command).toBe(t("overlay.activity.readingFiles"));
  });

  it("keeps a bash title and gives it the target's mark", () => {
    const line = mainActivityLine(tool("bash", { title: "로그인 페이지 열기", command: "picky chrome navigate_page 3 https://x" }), true);
    expect(line).toMatchObject({ label: "로그인 페이지 열기", mark: "chrome" });
    expect(mainActivityLine(tool("bash", { title: "브랜치 올리기", command: "git push" }), true)?.mark).toBeUndefined();
  });

  it("reads working, without the tool name, when the target says nothing", () => {
    for (const activity of [tool("bash", { command: "git status --short" }), tool("bash", { command: "picky device click 3" }), tool("todo_write", { todos: [] })]) {
      const line = mainActivityLine(activity, true);
      expect(line?.label).toBe("작업 중");
      expect(line?.mark).toBeUndefined();
    }
  });

  it("shows file, web, and Google steps by their target, without paths or URLs", () => {
    const args = { path: "/Users/me/secret/plan.md", url: "https://example.com/a" };
    expect(mainActivityLine(tool("read", args), true)).toMatchObject({ label: "파일 보는 중", mark: "docText" });
    expect(mainActivityLine(tool("edit", args), true)).toMatchObject({ label: "파일 고치는 중", mark: "pencil" });
    expect(mainActivityLine(tool("fetch_content", args), true)).toMatchObject({ label: "웹 페이지 읽는 중", mark: "globe" });
    expect(mainActivityLine(tool("google_gmail_search", args), true)).toMatchObject({ label: "메일 확인 중", mark: "gmail" });
    expect(mainActivityLine(tool("google_sheets_read_range", args), true)).toMatchObject({ label: "문서 확인 중", mark: "googleSheets" });
    for (const name of ["read", "edit", "fetch_content", "google_gmail_search"]) {
      expect(JSON.stringify(mainActivityLine(tool(name, args), true))).not.toMatch(/secret|example\.com/);
    }
  });

  it("never shows the reasoning text", () => {
    expect(mainActivityLine({ kind: "thinking", thinkingPreview: "The user wants the pricing header translated" }, true)).toEqual({ label: "생각 중" });
    expect(mainActivityLine(undefined, true)).toEqual({ label: "생각 중" });
    expect(mainActivityLine(undefined, false)).toBeNull();
  });

  it("keeps the query of a search and the MCP server name, with a mark for known servers", () => {
    expect(mainActivityLine(tool("web_search", { queries: ["SwiftUI TimelineView"] }), true)).toMatchObject({ detail: "SwiftUI TimelineView", mark: "magnifyingGlass" });
    expect(mainActivityLine(tool("mcp__notion__search", { query: "roadmap" }), true)).toMatchObject({ label: "notion MCP 사용 중", mark: "notion" });
    const codemode = mainActivityLine(tool("codemode", { code: "await tools.mcp__orbitlab__jira_search({})" }), true);
    expect(codemode?.label).toBe("orbitlab MCP 사용 중");
  });

  it("carries the call id only while the step runs, for its elapsed time", () => {
    expect(mainActivityLine(tool("read", { path: "a" }, "succeeded"), true)?.toolCallId).toBeUndefined();
  });
});
