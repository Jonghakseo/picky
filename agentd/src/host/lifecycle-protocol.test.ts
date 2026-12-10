import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HostLifecycleCommandSchema, HostLifecycleEventSchema } from "./lifecycle-protocol.js";
import { HostCommandEnvelopeSchema } from "./protocol.js";

const lifecycleContracts = join(process.cwd(), "..", "contracts", "host-lifecycle");

function fixtures(suffix: string): Array<{ name: string; json: Record<string, unknown> }> {
  return readdirSync(lifecycleContracts)
    .filter((name) => name.endsWith(suffix))
    .map((name) => ({ name, json: JSON.parse(readFileSync(join(lifecycleContracts, name), "utf8")) as Record<string, unknown> }));
}

describe("Host lifecycle contract fixtures", () => {
  it("parses every command, and every command type has a fixture", () => {
    const commands = fixtures(".command.json");
    for (const { name, json } of commands) expect(HostLifecycleCommandSchema.safeParse(json).success, name).toBe(true);
    const types = HostLifecycleCommandSchema.options.map((option) => option.shape.type.value);
    expect(new Set(commands.map(({ json }) => json.type))).toEqual(new Set(types));
  });

  it("parses every event, and every event type has a fixture", () => {
    const events = fixtures(".event.json");
    for (const { name, json } of events) expect(HostLifecycleEventSchema.safeParse(json).success, name).toBe(true);
    const types = HostLifecycleEventSchema.options.map((option) => option.shape.type.value);
    expect(new Set(events.map(({ json }) => json.type))).toEqual(new Set(types));
  });

  it("reads a lifecycle command and its reply of any protocol version", () => {
    for (const { json } of fixtures(".command.json")) {
      expect(HostLifecycleCommandSchema.safeParse({ ...json, protocolVersion: "2099-01-01" }).success).toBe(true);
    }
    for (const { json } of fixtures(".event.json")) {
      expect(HostLifecycleEventSchema.safeParse({ ...json, protocolVersion: "2020-01-01" }).success).toBe(true);
    }
  });

  it("pins a hostStatus and a retireHost sent with another protocol version", () => {
    const names = fixtures(".command.json").filter(({ json }) => json.protocolVersion !== "2026-08-25").map(({ json }) => json.type);
    expect(names.sort()).toEqual(["hostStatus", "retireHost"]);
  });

  it("keeps the lifecycle commands apart from the other Host commands", () => {
    for (const { json } of fixtures(".command.json")) expect(HostCommandEnvelopeSchema.safeParse(json).success).toBe(false);
  });
});
