import { describe, expect, it } from "vitest";
import { folderSections, pinFocusTarget } from "./folder-sections";

describe("New Pickle folder sections", () => {
  it("shows each folder once: pinned, then at most three frequent, then the remaining recent ones", () => {
    const sections = folderSections({
      pinned: ["/p"],
      frequent: ["/p", "/f1", "/f2", "/f3", "/f4"],
      recent: ["/f1", "/r1", "/f4", "/p"],
    });
    expect(sections).toEqual({ pinned: ["/p"], frequent: ["/f1", "/f2", "/f3"], recent: ["/r1", "/f4"] });
  });

  it("has no frequent section when the Mac app sends none", () => {
    expect(folderSections({ pinned: [], recent: ["/r"] })).toEqual({ pinned: [], frequent: [], recent: ["/r"] });
  });
});

describe("focus after pinning a folder", () => {
  const before = { pinned: ["/p"], recent: ["/r"] };
  const afterPin = { pinned: ["/p", "/r"], recent: [] };

  it("waits while the lists still show the folder where it was, whether or not the command was answered", () => {
    expect(pinFocusTarget({ path: "/r", pinned: true }, before)).toBeUndefined();
    expect(pinFocusTarget({ path: "/p", pinned: false }, before)).toBeUndefined();
  });

  it("moves to the folder once the new lists show it in its new section, whichever arrived first", () => {
    expect(pinFocusTarget({ path: "/r", pinned: true }, afterPin)).toBe("/r");
    expect(pinFocusTarget({ path: "/p", pinned: false }, { pinned: [], recent: ["/p", "/r"] })).toBe("/p");
  });

  it("has nothing to focus without a pin in flight", () => {
    expect(pinFocusTarget(undefined, afterPin)).toBeUndefined();
  });
});
