import { describe, expect, it } from "vitest";
import { folderSections } from "./folder-sections";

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
