/**
 * The messages of `picky pickle-group-*` (step 2f, F9), pinned by the fixtures in `contracts/cli-dock-groups/`. The Host answers them from its
 * dock layout and the app has no part in them, so there is no Swift side: they are on the external-only list of the architecture guard.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CommandEnvelopeSchema, EventEnvelopeSchema } from "../protocol.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "contracts", "cli-dock-groups");
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(root, name), "utf8"));

describe("the CLI's dock group messages", () => {
  it("parses every fixture as the command or event its name says", () => {
    const names = readdirSync(root).filter((name) => name.endsWith(".json")).sort();
    expect(names).toEqual(["dock-groups-snapshot.event.json", "list-dock-groups.request.json", "manage-dock-groups.request.json"]);
    for (const name of names) {
      const schema = name.endsWith(".event.json") ? EventEnvelopeSchema : CommandEnvelopeSchema;
      expect(() => schema.parse(fixture(name)), name).not.toThrow();
    }
  });

  it("carries the snapshot as the CLI reads it: id, name, color, members, collapsed, and no command id", () => {
    expect(EventEnvelopeSchema.parse(fixture("dock-groups-snapshot.event.json"))).toMatchObject({
      type: "dockGroupsSnapshot",
      groups: [{ id: "research", name: "Research", color: 6, memberSessionIds: ["pickle-1", "pickle-2"], collapsed: false }],
    });
    expect(fixture("dock-groups-snapshot.event.json")).not.toHaveProperty("commandId");
  });
});
