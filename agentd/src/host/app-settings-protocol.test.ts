import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CommandEnvelopeSchema } from "../protocol.js";
import { APP_SETTINGS_COMMAND_TYPES, AppSettingsCommandSchema, AppSettingsSnapshotEventSchema } from "./app-settings-protocol.js";

const contracts = join(process.cwd(), "..", "contracts", "app-settings-protocol");

function fixtures(suffix: string): Array<{ name: string; json: unknown }> {
  return readdirSync(contracts)
    .filter((name) => name.endsWith(suffix))
    .map((name) => ({ name, json: JSON.parse(readFileSync(join(contracts, name), "utf8")) as unknown }));
}

describe("app settings protocol contract fixtures", () => {
  it("parses every command fixture without dropping a field, has one for each type, and none is a daemon command", () => {
    const commands = fixtures(".command.json");
    for (const { name, json } of commands) {
      expect(AppSettingsCommandSchema.parse(json), name).toEqual(json);
      expect(CommandEnvelopeSchema.safeParse(json).success, name).toBe(false);
    }
    expect(commands.map(({ json }) => (json as { type: string }).type).sort()).toEqual([...APP_SETTINGS_COMMAND_TYPES].sort());
  });

  it("parses every event fixture without dropping a field", () => {
    expect(fixtures(".event.json").length).toBe(2);
    for (const { name, json } of fixtures(".event.json")) expect(AppSettingsSnapshotEventSchema.parse(json), name).toEqual(json);
  });

  it("refuses an edit with neither a value nor a removal, with both, or without a path", () => {
    const command = (change: object) => AppSettingsCommandSchema.safeParse({ id: "c", protocolVersion: "2026-08-25", type: "changeAppSettings", changes: [change] }).success;
    expect(command({ path: ["ttsEnabled"], value: false })).toBe(true);
    for (const change of [{ path: ["ttsEnabled"] }, { path: ["cursor", "x"], value: 1, remove: true }, { path: [], value: 1 }]) expect(command(change), JSON.stringify(change)).toBe(false);
  });
});
