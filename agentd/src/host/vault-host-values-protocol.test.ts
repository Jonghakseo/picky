import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CommandEnvelopeSchema } from "../protocol.js";
import { VAULT_HOST_VALUES_COMMAND_TYPES, VAULT_REVEAL_COMMAND_TYPES, VaultHostValuesCommandSchema, VaultHostValuesResultEventSchema, VaultItemValueEventSchema } from "./vault-host-values-protocol.js";
import { VaultSnapshotEventSchema } from "./vault-protocol.js";

const folder = new URL("../../../contracts/vault/host-values/", import.meta.url);
const fixtures = (suffix: string) => readdirSync(folder).filter((name) => name.endsWith(suffix)).map((name) => ({ name, json: JSON.parse(readFileSync(new URL(name, folder), "utf8")) as { type: string } }));
const EVENTS: Record<string, { parse(value: unknown): unknown }> = { vaultHostValuesResult: VaultHostValuesResultEventSchema, vaultItemValue: VaultItemValueEventSchema, vaultSnapshot: VaultSnapshotEventSchema };

it("the fixtures parse without dropping a field, cover every command and event, and stay out of the daemon command set", () => {
  for (const { name, json } of fixtures(".command.json")) {
    expect(VaultHostValuesCommandSchema.parse(json), name).toEqual(json);
    expect(CommandEnvelopeSchema.safeParse(json).success, name).toBe(false);
  }
  expect(new Set(fixtures(".command.json").map(({ json }) => json.type))).toEqual(new Set([...VAULT_HOST_VALUES_COMMAND_TYPES, ...VAULT_REVEAL_COMMAND_TYPES]));
  for (const { name, json } of fixtures(".event.json")) expect(EVENTS[json.type]!.parse(json), name).toEqual(json);
  expect(new Set(fixtures(".event.json").map(({ json }) => json.type))).toEqual(new Set(Object.keys(EVENTS)));
});
