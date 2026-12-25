/** PickyTests/PickySessionArtifactsViewTests.swift and the badges of PickyArtifactPresentation. */
import type { PickyArtifact } from "@src/protocol";
import { describe, expect, it } from "vitest";
import { linkBadgeKind, linkBadgeReference } from "../../room/policy/artifact-links";
import { fileArtifacts, fileRow } from "./artifacts";

const artifact = (id: string, minute: number, more: Partial<PickyArtifact> = {}): PickyArtifact => ({ id, kind: "file", title: id, updatedAt: new Date(Date.UTC(2026, 11, 6, 10, minute)).toISOString(), ...more });

describe("a Pickle's files", () => {
  const all = [artifact("b", 1), artifact("a", 1), artifact("new", 5), artifact("link", 9, { kind: "link", url: "https://a.b" })];
  it("are listed newest first, links left out", () => {
    expect(fileArtifacts(all).map((file) => file.id)).toEqual(["new", "a", "b"]);
  });

  it("show their folder and whether they are there", () => {
    const row = (path: string | undefined, home = "/Users/kim") => fileRow(artifact("x", 1, path === undefined ? {} : { path }), { home }, (at) => !at.includes("gone"));
    expect(row("/Users/kim/out/a.pdf")).toMatchObject({ folder: "~/out", availability: "available" });
    expect([row("/tmp/gone.pdf").availability, row(undefined).availability, row("  ").availability]).toEqual(["missing", "unavailable", "unavailable"]);
    expect(row("C:\\Users\\kim\\산출물\\a.pdf", "C:\\Users\\kim")).toMatchObject({ folder: "~\\산출물", path: "C:\\Users\\kim\\산출물\\a.pdf" });
  });
});

// parity: P07-229
it("links earn their service's badge and number", () => {
  const link = (url: string, kind = "link") => { const it = { kind, title: "", url }; const badge = linkBadgeKind(it)!; return [badge, linkBadgeReference(it, badge)]; };
  expect(link("https://github.com/a/b/pull/12", "report")).toEqual(["github", "#12"]);
  expect(link("https://x.atlassian.net/browse/COM-1", "report")).toEqual(["jira", "COM-1"]);
  expect(link("https://linear.app/t/issue/PIC-3/x", "report")).toEqual(["linear", "PIC-3"]);
  expect(link("https://github.com/a/b")).toEqual(["generic", undefined]);
});
