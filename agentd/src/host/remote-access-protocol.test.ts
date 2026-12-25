import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CommandEnvelopeSchema } from "../protocol.js";
import {
  REMOTE_ACCESS_COMMAND_TYPES, RemoteAccessActivityEventSchema, RemoteAccessAttentionEventSchema, RemoteAccessCommandSchema, RemoteAccessOpenEventSchema, RemoteAccessPageRequestedEventSchema,
  RemoteAccessSnapshotEventSchema, RemoteDictationRequestedEventSchema, RemoteMainInputEventSchema,
} from "./remote-access-protocol.js";

const contracts = join(process.cwd(), "..", "contracts", "remote-access-protocol");
const EVENTS = [RemoteAccessSnapshotEventSchema, RemoteAccessActivityEventSchema, RemoteAccessOpenEventSchema, RemoteAccessAttentionEventSchema, RemoteAccessPageRequestedEventSchema, RemoteMainInputEventSchema, RemoteDictationRequestedEventSchema];

function fixtures(suffix: string): { name: string; json: { type: string } }[] {
  return readdirSync(contracts).filter((name) => name.endsWith(suffix)).map((name) => ({ name, json: JSON.parse(readFileSync(join(contracts, name), "utf8")) as { type: string } }));
}

describe("remote access protocol contract fixtures", () => {
  it("parses every command fixture without dropping a field, and has one for every command", () => {
    for (const { name, json } of fixtures(".command.json")) {
      expect(RemoteAccessCommandSchema.parse(json), name).toEqual(json);
      expect(CommandEnvelopeSchema.safeParse(json).success, `${name} is the Host's own`).toBe(false);
    }
    expect(new Set(fixtures(".command.json").map(({ json }) => json.type))).toEqual(REMOTE_ACCESS_COMMAND_TYPES);
  });

  it("parses every event fixture without dropping a field, and has one for every event", () => {
    const byType = new Map(EVENTS.map((schema) => [schema.shape.type.value as string, schema]));
    for (const { name, json } of fixtures(".event.json")) expect(byType.get(json.type)?.parse(json), name).toEqual(json);
    expect(new Set(fixtures(".event.json").map(({ json }) => json.type))).toEqual(new Set(byType.keys()));
  });
});
