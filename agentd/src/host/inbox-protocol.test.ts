/**
 * The mailbox messages between the app and the Host, pinned by the fixtures in `contracts/inbox-protocol/`. The Swift side decodes
 * and encodes the same files (`PickyInboxProtocolContractTests`), so a field renamed on one side fails here or there.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { InboxCommandResultEventSchema, InboxCommandSchema, InboxItemArrivedEventSchema, InboxSnapshotEventSchema } from "./inbox-protocol.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "contracts", "inbox-protocol");
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(root, name), "utf8"));

const EVENTS = {
  remindersSnapshot: InboxSnapshotEventSchema,
  reminderDelivered: InboxItemArrivedEventSchema,
  reminderCommandResult: InboxCommandResultEventSchema,
} as const;

describe("the inbox fixtures", () => {
  it("parse as the Host's commands and events, with no field the schema does not know", () => {
    const names = readdirSync(root).filter((name) => name.endsWith(".json"));
    expect(names.length).toBeGreaterThanOrEqual(9);
    for (const name of names) {
      const data = fixture(name) as { type: string };
      const schema = name.endsWith(".event.json") ? EVENTS[data.type as keyof typeof EVENTS] : InboxCommandSchema;
      expect(schema, name).toBeDefined();
      const parsed = schema.parse(data);
      expect(JSON.parse(JSON.stringify(parsed)), name).toEqual(data);
    }
  });
});
