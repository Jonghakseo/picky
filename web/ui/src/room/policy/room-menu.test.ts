import { describe, expect, it } from "vitest";

import { checkRenameTitle, renameChangesTitle, roomMenuAvailability } from "./room-menu";

describe("which menu items are enabled", () => {
  it("duplicates only a Pickle that has a Pi session file", () => {
    expect(roomMenuAvailability({ status: "completed", piSessionFilePath: "/pi/a.jsonl" }).duplicate).toBe(true);
    expect(roomMenuAvailability({ status: "completed" }).duplicate).toBe(false);
  });

  it("compacts when the Pickle is at rest and not while it works or compacts", () => {
    expect(roomMenuAvailability({ status: "completed" }).compact).toBe(true);
    expect(roomMenuAvailability({ status: "failed" }).compact).toBe(true);
    expect(roomMenuAvailability({ status: "running" }).compact).toBe(false);
    expect(roomMenuAvailability({ status: "waiting_for_input" }).compact).toBe(false);
    expect(roomMenuAvailability({ status: "running", lastSummary: "Compacting context" }).compact).toBe(false);
  });

  it("stops anything that is not finished, blocked included", () => {
    for (const status of ["queued", "running", "waiting_for_input", "blocked"] as const) {
      expect(roomMenuAvailability({ status }).stop).toBe(true);
    }
    for (const status of ["completed", "failed", "cancelled"] as const) {
      expect(roomMenuAvailability({ status }).stop).toBe(false);
    }
  });

  it("offers nothing before the Pickle's first snapshot", () => {
    expect(roomMenuAvailability(undefined)).toEqual({ duplicate: false, rewind: false, compact: false, stop: false });
  });
});

describe("renaming", () => {
  it("takes a trimmed title of one to 200 characters", () => {
    expect(checkRenameTitle("  새 이름  ")).toEqual({ ok: true, title: "새 이름" });
    expect(checkRenameTitle("a".repeat(200)).ok).toBe(true);
    expect(checkRenameTitle("a".repeat(201)).ok).toBe(false);
    // Counted in characters, not UTF-16 units.
    expect(checkRenameTitle("🥒".repeat(200)).ok).toBe(true);
  });

  it("refuses an empty title and line breaks", () => {
    expect(checkRenameTitle("   ").ok).toBe(false);
    expect(checkRenameTitle("two\nlines").ok).toBe(false);
    expect(checkRenameTitle("tab\there").ok).toBe(false);
  });

  it("saves only a title that differs from the current one", () => {
    expect(renameChangesTitle("Old", checkRenameTitle("New"))).toBe(true);
    expect(renameChangesTitle("Old", checkRenameTitle(" Old "))).toBe(false);
    expect(renameChangesTitle("Old", checkRenameTitle(""))).toBe(false);
  });
});
