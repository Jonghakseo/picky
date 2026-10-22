import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CommandEnvelopeSchema } from "../protocol.js";
import { PICKLE_FOLDERS_COMMAND_TYPES, PickleFoldersCommandSchema, PickleFoldersSnapshotEventSchema } from "./pickle-folders-protocol.js";

const contracts = join(process.cwd(), "..", "contracts", "pickle-folders-protocol");

function fixtures(suffix: string): Array<{ name: string; json: unknown }> {
  return readdirSync(contracts)
    .filter((name) => name.endsWith(suffix))
    .map((name) => ({ name, json: JSON.parse(readFileSync(join(contracts, name), "utf8")) as unknown }));
}

describe("pickle folders protocol contract fixtures", () => {
  it("parses every command fixture without dropping a field", () => {
    expect(fixtures(".command.json").length).toBeGreaterThan(0);
    for (const { name, json } of fixtures(".command.json")) expect(PickleFoldersCommandSchema.parse(json), name).toEqual(json);
  });

  it("parses every event fixture without dropping a field", () => {
    expect(fixtures(".event.json").length).toBeGreaterThan(0);
    for (const { name, json } of fixtures(".event.json")) expect(PickleFoldersSnapshotEventSchema.parse(json), name).toEqual(json);
  });

  it("has a fixture for every command type", () => {
    const covered = new Set(fixtures(".command.json").map((item) => (item.json as { type: string }).type));
    expect([...covered].sort()).toEqual([...PICKLE_FOLDERS_COMMAND_TYPES].sort());
  });

  it("keeps the folder commands out of the daemon command set", () => {
    for (const { name, json } of fixtures(".command.json")) expect(CommandEnvelopeSchema.safeParse(json).success, name).toBe(false);
  });

  it("refuses a blank folder and a reorder without a list", () => {
    const base = { id: "c", protocolVersion: "2026-08-25" };
    expect(PickleFoldersCommandSchema.safeParse({ ...base, type: "pinPickleFolder", cwd: "" }).success).toBe(false);
    expect(PickleFoldersCommandSchema.safeParse({ ...base, type: "reorderPinnedPickleFolders" }).success).toBe(false);
  });
});
