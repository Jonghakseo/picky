/**
 * The phone's room order must be the Mac Dock's. The cases in `contracts/dock-order/` are shared with
 * `PickyTests/PickyDockOrderContractTests.swift`, which runs `PickyDockProjector.cycleSessionIDs` on the same files.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DockLayoutSchema } from "../host/dock-layout-policy.js";
import { cycleSessionIds } from "./dock-order.js";

const directory = join(process.cwd(), "..", "contracts", "dock-order");
const fixtures = readdirSync(directory).filter((name) => name.endsWith(".json")).sort();

describe("dock order contract", () => {
  it("has cases to run", () => {
    expect(fixtures.length).toBeGreaterThan(0);
  });

  it.each(fixtures)("%s flattens like the Mac Dock", (name) => {
    const fixture = JSON.parse(readFileSync(join(directory, name), "utf8")) as { layout: unknown; activeSessionIds: string[]; cycleSessionIds: string[] };
    const layout = DockLayoutSchema.parse(fixture.layout);
    expect(cycleSessionIds(layout, fixture.activeSessionIds)).toEqual(fixture.cycleSessionIds);
  });
});
