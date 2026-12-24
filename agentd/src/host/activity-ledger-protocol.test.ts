import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CommandEnvelopeSchema } from "../protocol.js";
import { HUB_ACTIVITY_COMMAND_TYPES, HubActivityCommandSchema, HubActivitySnapshotEventSchema } from "./activity-ledger-protocol.js";

const folder = new URL("../../../contracts/hub-activity-protocol/", import.meta.url);
const fixtures = (suffix: string) => readdirSync(folder).filter((name) => name.endsWith(suffix)).map((name) => ({ name, json: JSON.parse(readFileSync(new URL(name, folder), "utf8")) as { type: string } }));

describe("hub activity protocol fixtures", () => {
  it("parse without dropping a field, cover every command, and stay out of the daemon command set", () => {
    for (const { name, json } of fixtures(".command.json")) {
      expect(HubActivityCommandSchema.parse(json), name).toEqual(json);
      expect(CommandEnvelopeSchema.safeParse(json).success, name).toBe(false);
    }
    expect(new Set(fixtures(".command.json").map(({ json }) => json.type))).toEqual(HUB_ACTIVITY_COMMAND_TYPES);
    expect(fixtures(".event.json").length).toBeGreaterThan(0);
    for (const { name, json } of fixtures(".event.json")) expect(HubActivitySnapshotEventSchema.parse(json), name).toEqual(json);
  });

  it("refuse a client's count of what the Host counts itself", () => {
    expect(HubActivityCommandSchema.safeParse({ id: "c", protocolVersion: "2026-08-25", type: "recordHubActivity", activity: "mainMessage" }).success).toBe(false);
  });
});
