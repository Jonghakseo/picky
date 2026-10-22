import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CommandEnvelopeSchema } from "../protocol.js";
import { DOCK_LAYOUT_COMMAND_TYPES, DockLayoutCommandSchema, DockLayoutSnapshotEventSchema } from "./dock-layout-protocol.js";

const contracts = join(process.cwd(), "..", "contracts", "dock-layout-protocol");

function fixtures(suffix: string): Array<{ name: string; json: unknown }> {
  return readdirSync(contracts)
    .filter((name) => name.endsWith(suffix))
    .map((name) => ({ name, json: JSON.parse(readFileSync(join(contracts, name), "utf8")) as unknown }));
}

describe("dock layout protocol contract fixtures", () => {
  it("parses every command fixture without dropping a field", () => {
    const commands = fixtures(".command.json");
    expect(commands.length).toBeGreaterThan(0);
    for (const { name, json } of commands) expect(DockLayoutCommandSchema.parse(json), name).toEqual(json);
  });

  it("parses every event fixture without dropping a field", () => {
    const events = fixtures(".event.json");
    expect(events.length).toBeGreaterThan(0);
    for (const { name, json } of events) expect(DockLayoutSnapshotEventSchema.parse(json), name).toEqual(json);
  });

  it("has a fixture for every command type", () => {
    const covered = new Set(fixtures(".command.json").map((item) => (item.json as { type: string }).type));
    expect([...covered].sort()).toEqual([...DOCK_LAYOUT_COMMAND_TYPES].sort());
  });

  it("keeps the dock layout commands out of the daemon command set, so no daemon can be asked for one", () => {
    for (const { name, json } of fixtures(".command.json")) expect(CommandEnvelopeSchema.safeParse(json).success, name).toBe(false);
  });

  it("refuses a move that names no neighbour, and an unknown placement", () => {
    const base = { id: "c", protocolVersion: "2026-08-25", type: "moveDockGroup", groupId: "G" };
    expect(DockLayoutCommandSchema.safeParse({ ...base, placement: { kind: "end" } }).success).toBe(true);
    expect(DockLayoutCommandSchema.safeParse({ ...base, placement: { kind: "before" } }).success).toBe(false);
    expect(DockLayoutCommandSchema.safeParse({ ...base, placement: { kind: "index", index: 2 } }).success).toBe(false);
  });
});
