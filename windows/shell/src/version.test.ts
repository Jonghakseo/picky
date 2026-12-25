import { expect, it } from "vitest";
import { versionText } from "./version";

// parity: P20-131
it("names the version with its build number where there is one, and says nothing without a version", () => {
  expect([versionText("1.2.3", "456"), versionText("1.2.3"), versionText("1.2.3", " "), versionText(undefined, "456"), versionText("")]).toEqual(["Picky 1.2.3 (456)", "Picky 1.2.3", "Picky 1.2.3", undefined, undefined]);
});
