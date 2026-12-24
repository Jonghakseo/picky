/** PickyTests/PickySessionArtifactsViewTests.swift and the rules of PickyArtifactPresentation, PickyArtifactReporter and PickyDiffPreview. */
import type { PickyArtifact } from "@src/protocol";
import { describe, expect, it } from "vitest";
import { linkBadgeKind, linkBadgeReference } from "../../room/policy/artifact-links";
import { diffPreview, didToolFail, fileArtifacts, fileRow, isInSupportFolder, isToolActive, latestFileAt, sessionReport, toolRisk, unseenFiles } from "./artifacts";

const artifact = (id: string, minute: number, more: Partial<PickyArtifact> = {}): PickyArtifact => ({ id, kind: "file", title: id, updatedAt: new Date(Date.UTC(2026, 11, 6, 10, minute)).toISOString(), ...more });

describe("a Pickle's files", () => {
  const all = [artifact("b", 1), artifact("a", 1), artifact("new", 5), artifact("link", 9, { kind: "link", url: "https://a.b" })];
  // parity: P07-230
  it("are listed newest first, links left out", () => {
    expect(fileArtifacts(all).map((file) => file.id)).toEqual(["new", "a", "b"]);
    expect(latestFileAt(all)).toBe(all[2]!.updatedAt);
  });

  // parity: P07-231
  it("are unseen when newer than the last look", () => {
    expect([unseenFiles(all, undefined), unseenFiles(all, all[0]!.updatedAt), unseenFiles(all, all[2]!.updatedAt)]).toEqual([3, 1, 0]);
  });

  // parity: P07-232
  it("show their folder and whether they are there", () => {
    const row = (path: string | undefined, home = "/Users/kim") => fileRow(artifact("x", 1, path === undefined ? {} : { path }), { home }, (at) => !at.includes("gone"));
    expect(row("/Users/kim/out/a.pdf")).toMatchObject({ folder: "~/out", availability: "available" });
    expect([row("/tmp/gone.pdf").availability, row(undefined).availability, row("  ").availability]).toEqual(["missing", "unavailable", "unavailable"]);
    expect(row("C:\\Users\\kim\\산출물\\a.pdf", "C:\\Users\\kim")).toMatchObject({ folder: "~\\산출물", path: "C:\\Users\\kim\\산출물\\a.pdf" });
  });

  // parity: P07-235
  it("open in Picky only from its own support folder", () => {
    expect([isInSupportFolder("/a/Picky/x.md", "/a/Picky"), isInSupportFolder("/a/Picky/../x.md", "/a/Picky"), isInSupportFolder("/a/Picky2/x.md", "/a/Picky")]).toEqual([true, false, false]);
    expect([isInSupportFolder("c:/users/kim/AppData/Picky/x.md", "C:\\Users\\kim\\AppData\\Picky"), isInSupportFolder("C:\\Users\\kim\\AppData\\Picky\\..\\x", "C:\\Users\\kim\\AppData\\Picky")]).toEqual([true, false]);
  });
});

// parity: P07-228, P07-229
it("links earn their service's badge and number", () => {
  const link = (url: string, kind = "link") => { const it = { kind, title: "", url }; const badge = linkBadgeKind(it)!; return [badge, linkBadgeReference(it, badge)]; };
  expect(link("https://github.com/a/b/pull/12", "report")).toEqual(["github", "#12"]);
  expect(link("https://x.atlassian.net/browse/COM-1", "report")).toEqual(["jira", "COM-1"]);
  expect(link("https://linear.app/t/issue/PIC-3/x", "report")).toEqual(["linear", "PIC-3"]);
  expect(link("https://github.com/a/b")).toEqual(["generic", undefined]);
});

// parity: P07-233, P07-234
it("tools are active, failed and risky by name and word", () => {
  expect(["started", "running", "succeeded"].map((status) => isToolActive({ status }))).toEqual([true, true, false]);
  expect(["failed", "error", "running"].map((status) => didToolFail({ status }))).toEqual([true, true, false]);
  expect(["Bash", "multiedit", "mcp__x__y", "read"].map((name) => toolRisk({ name }))).toEqual(["elevated", "elevated", "external", "normal"]);
});

// parity: P07-236
it("a session's report has its answer, tool counts, artifacts and pull requests", () => {
  const text = sessionReport({ title: "로그인 수정", status: "completed", cwd: "/w", finalAnswer: "Done https://github.com/a/b/pull/1", tools: [{ toolCallId: "1", name: "bash", status: "succeeded" }, { toolCallId: "2", name: "bash", status: "failed" }], artifacts: [artifact("f", 1, { path: "/w/f" })], logs: ["https://github.com/a/b/pull/1"] });
  expect(text).toBe("# 로그인 수정\n\nStatus: `completed`\n\nCWD: `/w`\n\n## Final answer\nDone https://github.com/a/b/pull/1\n\n## Tool summary\n- `bash`: 2\n\n## Artifacts\n- f: `/w/f`\n\n## Pull requests\n- https://github.com/a/b/pull/1\n");
});

// parity: P07-237
it("a diff is cut per file and says so", () => {
  const files = diffPreview("diff --git a/x b/x\n+1\ndiff --git a/y b/y\n+222222222222222222222", 24);
  expect(files.map(({ path, isTruncated }) => [path, isTruncated])).toEqual([["x", false], ["y", true]]);
  expect(files[1]!.text).toBe("diff --git a/y b/y\n+2222\n[diff truncated by Picky]");
  expect(diffPreview("+1")).toEqual([{ path: "unified.diff", text: "+1", isTruncated: false }]);
});
