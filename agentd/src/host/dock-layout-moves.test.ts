import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DockLayoutSchema, moveGroupAnchored, moveSessionAnchored, type DockLayout, type DockPlacement, type DockSessionDestination } from "./dock-layout-policy.js";

/**
 * `contracts/dock-layout/moves/*.json` are generated from the Mac app's former index-based move primitives, over layouts
 * with hidden (archived) entries at the top, in the middle, inside a group, and at the bottom. Each case holds the HUD's
 * index, the anchor the app now sends for it, and the layout the old primitive produced. The Swift half
 * (`PickyDockMoveFixturesTests`) checks the index-to-anchor translation and the drag preview against the same files; this
 * checks the Host's anchored moves, so what the user sees while dragging is what the Host does on release.
 */
interface MoveFixture {
  layout: unknown;
  sessionMoves: Array<{ sessionId: string; destination: unknown; anchor: DockSessionDestination; expected: string[]; label?: string }>;
  groupMoves: Array<{ groupId: string; toTopLevelIndex: number; anchor: DockPlacement; expected: string[] }>;
}

const directory = join(process.cwd(), "..", "contracts", "dock-layout", "moves");
const fixtures = readdirSync(directory).filter((name) => name.endsWith(".json")).sort().map((name) => ({ name, json: JSON.parse(readFileSync(join(directory, name), "utf8")) as MoveFixture }));

function shape(layout: DockLayout): string[] {
  return layout.entries.map((entry) => (entry.kind === "session" ? entry.id : `${entry.group.id}[${entry.group.memberSessionIDs.join(",")}]`));
}

describe("dock layout move fixtures", () => {
  it("has the three layouts, with cases for sessions and groups", () => {
    expect(fixtures.map((fixture) => fixture.name)).toEqual(["adjacent-groups.json", "flat.json", "hidden-edges.json"]);
    expect(fixtures.flatMap((fixture) => fixture.json.sessionMoves).some((move) => move.label === "ungroup")).toBe(true);
    expect(fixtures.flatMap((fixture) => fixture.json.groupMoves).length).toBeGreaterThan(0);
  });

  for (const { name, json } of fixtures) {
    it(`${name}: every anchored session move lands where the index move landed`, () => {
      const layout = DockLayoutSchema.parse(json.layout);
      expect(json.sessionMoves.length).toBeGreaterThan(0);
      for (const move of json.sessionMoves) {
        expect(shape(moveSessionAnchored(layout, move.sessionId, move.anchor)), `${move.sessionId} ${JSON.stringify(move.destination)}`).toEqual(move.expected);
      }
    });

    it(`${name}: every anchored group move lands where the index move landed`, () => {
      const layout = DockLayoutSchema.parse(json.layout);
      for (const move of json.groupMoves) {
        expect(shape(moveGroupAnchored(layout, move.groupId, move.anchor)), `${move.groupId} ${move.toTopLevelIndex}`).toEqual(move.expected);
      }
    });
  }
});
