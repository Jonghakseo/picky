import { describe, expect, it } from "vitest";
import { ambiguousPickleMessage, resolvePickleReference } from "./pickle-reference.js";

const sessions = [
  { id: "p-old", title: "Release audit", createdAt: "2026-11-20T09:00:00.000Z", updatedAt: "2026-11-20T13:00:00.000Z" },
  { id: "p-new", title: "Sentry triage", createdAt: "2026-11-20T11:00:00.000Z", updatedAt: "2026-11-20T11:00:00.000Z" },
  { id: "p-archived", title: "Release notes", createdAt: "2026-11-20T12:00:00.000Z", updatedAt: "2026-11-20T12:00:00.000Z", archived: true },
  { id: "p-mid", title: "Release audit follow-up", createdAt: "2026-11-20T10:00:00.000Z", updatedAt: "2026-11-20T10:00:00.000Z" },
];

describe("resolvePickleReference", () => {
  it("finds an exact id first, archived Pickles included", () => {
    expect(resolvePickleReference("p-archived", sessions)).toEqual({ kind: "found", session: sessions[2] });
  });

  it("reads latest as the Pickle created last that is not archived, however recently another one changed", () => {
    expect(resolvePickleReference("latest", sessions)).toMatchObject({ kind: "found", session: { id: "p-new" } });
    expect(resolvePickleReference("latest", [sessions[2]!])).toEqual({ kind: "none" });
  });

  it("refuses latest when it is the caller's own Pickle instead of naming the next one", () => {
    expect(resolvePickleReference("latest", sessions, "p-new")).toMatchObject({ kind: "self", session: { id: "p-new" } });
    expect(resolvePickleReference("latest", sessions, "p-old")).toMatchObject({ kind: "found", session: { id: "p-new" } });
  });

  it("prefers a title equal to the argument, ignoring case and surrounding spaces, over titles that contain it", () => {
    expect(resolvePickleReference("  release AUDIT ", sessions)).toMatchObject({ kind: "found", session: { id: "p-old" } });
    expect(resolvePickleReference("triage", sessions)).toMatchObject({ kind: "found", session: { id: "p-new" } });
  });

  it("never picks one of several matches, and never matches an archived Pickle by title", () => {
    const result = resolvePickleReference("release", sessions);
    expect(result).toMatchObject({ kind: "ambiguous", candidates: [{ id: "p-old" }, { id: "p-mid" }] });
    expect(resolvePickleReference("notes", sessions)).toEqual({ kind: "none" });
  });

  it("lists the candidates as id and title lines", () => {
    expect(ambiguousPickleMessage("release", [sessions[0]!, sessions[3]!])).toBe(
      'Several Pickles match "release"; pass one of these ids:\np-old\tRelease audit\np-mid\tRelease audit follow-up',
    );
  });
});
