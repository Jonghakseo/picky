/** The file behind a report in the tray, and the badges of PickyArtifactPresentation. */
import { expect, it } from "vitest";
import { linkBadgeKind, linkBadgeReference } from "../../room/policy/artifact-links";
import { linkedFile } from "./artifacts";

it("a report's file is there, gone, or has no path", () => {
  const file = (path: string | undefined, home = "/Users/kim") => linkedFile(path === undefined ? {} : { path }, { home }, (at) => !at.includes("gone"));
  expect([file("/Users/kim/out/a.pdf"), file("/tmp/gone.pdf"), file(undefined), file("  ")]).toEqual([{ path: "/Users/kim/out/a.pdf", availability: "available" }, { path: "/tmp/gone.pdf", availability: "missing" }, { availability: "unavailable" }, { availability: "unavailable" }]);
  expect(file("C:\\Users\\kim\\산출물\\a.pdf", "C:\\Users\\kim")).toEqual({ path: "C:\\Users\\kim\\산출물\\a.pdf", availability: "available" });
});

// parity: P07-229
it("links earn their service's badge and number", () => {
  const link = (url: string, kind = "link") => { const it = { kind, title: "", url }; const badge = linkBadgeKind(it)!; return [badge, linkBadgeReference(it, badge)]; };
  expect(link("https://github.com/a/b/pull/12", "report")).toEqual(["github", "#12"]);
  expect(link("https://x.atlassian.net/browse/COM-1", "report")).toEqual(["jira", "COM-1"]);
  expect(link("https://linear.app/t/issue/PIC-3/x", "report")).toEqual(["linear", "PIC-3"]);
  expect(link("https://github.com/a/b")).toEqual(["generic", undefined]);
});
