import { describe, expect, it } from "vitest";
import { artifactAction, artifactSubtitle, linkBadgeKind, linkBadgeLabel, splitArtifacts, type LinkBadgeKind } from "./artifact-links";

const link = (url: string, kind = "link") => ({ kind, title: "t", url });

// parity: P07-228
describe("linkBadgeKind", () => {
  it("reads the address as the HUD does when the artifact's own kind says nothing", () => {
    const cases: Array<[string, LinkBadgeKind | null]> = [
      ["https://github.com/jonghakseo/picky/pull/42", "github"],
      ["https://github.com/jonghakseo/picky/issues/7", "github"],
      ["https://github.com/jonghakseo/picky", "generic"],
      ["https://orbitlab.slack.com/archives/C1/p1", "slack"],
      ["https://orbitlab.slack.com/team/U1", "generic"],
      ["https://www.notion.so/Page-123", "notion"],
      ["https://orbitlab.atlassian.net/browse/PICKY-12", "jira"],
      ["https://orbitlab.atlassian.net/wiki/spaces/X", "generic"],
      ["https://orbitlab.sentry.io/issues/123/", "sentry"],
      ["https://linear.app/orbitlab/issue/PIC-9/title", "linear"],
      ["https://www.figma.com/design/abc/Name", "figma"],
      ["https://docs.google.com/document/d/1/edit", "googleDocs"],
      ["https://docs.google.com/spreadsheets/d/1/edit", "googleSheets"],
      ["https://docs.google.com/presentation/d/1/edit", "googleSlides"],
      ["https://drive.google.com/file/d/1/view", "googleDrive"],
      ["https://example.com/a", "generic"],
      ["file:///Users/me/report.md", null],
    ];
    for (const [url, expected] of cases) expect(linkBadgeKind({ kind: "report", title: "t", url }), url).toBe(expected);
  });

  it("lets the artifact's own kind win, and treats `pr` as GitHub", () => {
    expect(linkBadgeKind({ kind: "pr", title: "t" })).toBe("github");
    expect(linkBadgeKind(link("https://example.com/x", "notion"))).toBe("notion");
    expect(linkBadgeKind({ kind: "link", title: "t", url: "ftp://example.com" })).toBeNull();
  });

  it("is null for an artifact with no address", () => {
    expect(linkBadgeKind({ kind: "report", title: "t", path: "/tmp/a.md" })).toBeNull();
  });
});

describe("linkBadgeLabel", () => {
  it("names the brand and adds the reference the address carries", () => {
    expect(linkBadgeLabel(link("https://github.com/o/r/pull/42"), "github")).toBe("GitHub #42");
    expect(linkBadgeLabel(link("https://orbitlab.atlassian.net/browse/PICKY-12"), "jira")).toBe("Jira PICKY-12");
    expect(linkBadgeLabel(link("https://www.notion.so/Page"), "notion")).toBe("Notion");
  });

  it("uses the host for a plain link, without www", () => {
    expect(linkBadgeLabel(link("https://www.example.com/a/b"), "generic")).toBe("example.com");
  });
});

describe("the work panel's artifact lists", () => {
  it("keeps files out of the link list, as the HUD tray does", () => {
    const artifacts = [{ kind: "file" }, { kind: "link" }, { kind: "report" }, { kind: "file" }];
    const { files, links } = splitArtifacts(artifacts);
    expect(files).toHaveLength(2);
    expect(links.map((artifact) => artifact.kind)).toEqual(["link", "report"]);
  });

  it("opens a link's address, a file's preview, and nothing for an address the phone cannot open", () => {
    expect(artifactAction({ kind: "link", url: "https://example.com/a" })).toEqual({ kind: "url", url: "https://example.com/a" });
    expect(artifactAction({ kind: "link", url: "https://example.com/a", path: "/tmp/a" })).toEqual({ kind: "url", url: "https://example.com/a" });
    expect(artifactAction({ kind: "file", path: "/tmp/a.png" })).toEqual({ kind: "path", path: "/tmp/a.png" });
    expect(artifactAction({ kind: "report", path: "/tmp/r.md" })).toEqual({ kind: "path", path: "/tmp/r.md" });
    expect(artifactAction({ kind: "link", url: "picky://session/1" })).toEqual({ kind: "none" });
    expect(artifactAction({ kind: "file" })).toEqual({ kind: "none" });
  });

  it("shows an address without its scheme and a path as written", () => {
    expect(artifactSubtitle({ kind: "link", title: "t", url: "https://example.com/a?b=1" })).toBe("example.com/a?b=1");
    expect(artifactSubtitle({ kind: "report", title: "t", path: "/tmp/r.md" })).toBe("/tmp/r.md");
    expect(artifactSubtitle({ kind: "report", title: "t" })).toBe("report");
  });
});
