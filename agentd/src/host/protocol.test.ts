import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HostCommandEnvelopeSchema, HostEventEnvelopeSchema } from "./protocol.js";

const hostContracts = join(process.cwd(), "..", "contracts", "host");

function fixtures(suffix: string): Array<{ name: string; json: unknown }> {
  return readdirSync(hostContracts)
    .filter((name) => name.endsWith(suffix))
    .map((name) => ({ name, json: JSON.parse(readFileSync(join(hostContracts, name), "utf8")) as unknown }));
}

describe("Host protocol contract fixtures", () => {
  it("parses every command fixture", () => {
    const commands = fixtures(".command.json");
    expect(commands.length).toBeGreaterThan(0);
    for (const { name, json } of commands) {
      expect(() => HostCommandEnvelopeSchema.parse(json), name).not.toThrow();
    }
  });

  it("parses every event fixture", () => {
    const events = fixtures(".event.json");
    expect(events.length).toBeGreaterThan(0);
    for (const { name, json } of events) {
      expect(() => HostEventEnvelopeSchema.parse(json), name).not.toThrow();
    }
  });

  it("has one fixture for every command and event type", () => {
    const covered = (list: Array<{ json: unknown }>) => new Set(list.map((item) => (item.json as { type: string }).type));
    const commandTypes = HostCommandEnvelopeSchema.options.map((option) => option.shape.type.value);
    const eventTypes = HostEventEnvelopeSchema.options.map((option) => option.shape.type.value);
    expect([...covered(fixtures(".command.json"))].sort()).toEqual([...commandTypes].sort());
    expect([...covered(fixtures(".event.json"))].sort()).toEqual([...eventTypes].sort());
  });

  it("keeps Host commands out of the daemon command set", async () => {
    const { CommandEnvelopeSchema } = await import("../protocol.js");
    for (const { json } of fixtures(".command.json")) {
      expect(CommandEnvelopeSchema.safeParse(json).success).toBe(false);
    }
  });

  it("rejects a release without a generation", () => {
    expect(HostCommandEnvelopeSchema.safeParse({
      id: "c", protocolVersion: "2026-08-25", type: "releasePickleDaemon", sessionId: "s",
    }).success).toBe(false);
  });
});
