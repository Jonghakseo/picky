/**
 * The Vault fixtures in contracts/vault/ are the wire contract: the Swift app decodes the files in the top folder
 * (PickyVaultProtocolContractTests) and the daemon and the Host read the ones in `link/`. Each file must parse with the schema its
 * reader uses and keep every field it has, so a fixture and a schema cannot drift apart without a test failing on one side.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CommandEnvelopeSchema, EventEnvelopeVariantSchema } from "../protocol.js";
import { VAULT_COMMAND_TYPES, VAULT_OPEN_COMMAND_TYPES, VaultCommandResultEventSchema, VaultCommandSchema, VaultOtpEnrollRequestedEventSchema, VaultSnapshotEventSchema, VaultValueRequestedEventSchema, VaultValueStoreRequestedEventSchema } from "./vault-protocol.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../contracts/vault");
const read = (directory: string): Array<{ name: string; data: { type: string } }> =>
  readdirSync(directory).filter((name) => name.endsWith(".json")).sort().map((name) => ({ name, data: JSON.parse(readFileSync(path.join(directory, name), "utf8")) as { type: string } }));

const HOST_EVENTS = {
  vaultSnapshot: VaultSnapshotEventSchema,
  vaultCommandResult: VaultCommandResultEventSchema,
  vaultValueRequested: VaultValueRequestedEventSchema,
  vaultOtpEnrollRequested: VaultOtpEnrollRequestedEventSchema,
  vaultValueStoreRequested: VaultValueStoreRequestedEventSchema,
} as const;

describe("contracts/vault (the app and the Host)", () => {
  const files = read(root);

  it.each(files)("$name parses with the Host's schema and keeps every field", ({ name, data }) => {
    if (name.endsWith(".command.json")) {
      const parsed = VaultCommandSchema.safeParse(data);
      expect(parsed.success, name).toBe(true);
      expect(parsed.data, name).toMatchObject(data);
      return;
    }
    const schema = HOST_EVENTS[data.type as keyof typeof HOST_EVENTS];
    expect(schema, `no schema for ${data.type}`).toBeDefined();
    const parsed = schema.safeParse(data);
    expect(parsed.success, name).toBe(true);
    expect(parsed.data, name).toMatchObject(data);
  });

  it("has a fixture for every command and every event of the app's protocol", () => {
    // `cli/` holds what only `picky vault-*` sends; the app decodes every file of the top folder.
    const commands = [...files, ...read(path.join(root, "cli"))].filter(({ name }) => name.endsWith(".command.json")).map(({ data }) => data.type);
    expect(new Set(commands)).toEqual(VAULT_COMMAND_TYPES);
    expect(new Set(files.filter(({ name }) => name.endsWith(".event.json")).map(({ data }) => data.type))).toEqual(new Set(Object.keys(HOST_EVENTS)));
  });

  it("is not what a daemon accepts: the daemons never see these commands", () => {
    for (const { data } of files.filter(({ name }) => name.endsWith(".command.json"))) expect(CommandEnvelopeSchema.safeParse(data).success, data.type).toBe(false);
  });
});

describe("contracts/vault/cli (the CLI and the Host)", () => {
  const files = read(path.join(root, "cli"));

  it.each(files)("$name parses with the Host's schema and keeps every field", ({ name, data }) => {
    const parsed = (name.endsWith(".command.json") ? VaultCommandSchema : VaultCommandResultEventSchema).safeParse(data);
    expect(parsed.success, name).toBe(true);
    expect(parsed.data, name).toMatchObject(data);
  });

  it("holds only commands a client may send without registering", () => {
    for (const { data } of files.filter(({ name }) => name.endsWith(".command.json"))) expect(VAULT_OPEN_COMMAND_TYPES.has(data.type), data.type).toBe(true);
  });
});

describe("contracts/vault/link (the daemon and the Host)", () => {
  const files = read(path.join(root, "link"));

  it.each(files)("$name parses with the daemon's schema and keeps every field", ({ name, data }) => {
    const schema = name.endsWith(".command.json") ? CommandEnvelopeSchema : EventEnvelopeVariantSchema;
    const parsed = schema.safeParse(data);
    expect(parsed.success, name).toBe(true);
    expect(parsed.data, name).toMatchObject(data);
  });

  it("covers the four operations, the four routes of a begin, and every kind of outcome", () => {
    const operations = new Set(files.filter(({ data }) => data.type === "vaultRequested").map(({ data }) => (data as unknown as { operation: { op: string } }).operation.op));
    expect(operations).toEqual(new Set(["list", "begin", "resolve", "cancel"]));
    const routes = new Set(files.filter(({ data }) => data.type === "vaultRequested").flatMap(({ data }) => {
      const operation = (data as unknown as { operation: { op: string; action?: { route: string } } }).operation;
      return operation.op === "begin" && operation.action ? [operation.action.route] : [];
    }));
    expect(routes).toEqual(new Set(["http", "browser", "otpEnroll", "command"]));
    const outcomes = new Set(files.filter(({ data }) => data.type === "completeVaultRequest").map(({ data }) => (data as unknown as { result?: { outcome?: { status: string } } }).result?.outcome?.status ?? "other"));
    expect(outcomes).toEqual(new Set(["other", "needsApproval", "done", "denied"]));
  });
});

describe("the value frame", () => {
  const base = { id: "c1", protocolVersion: "2026-08-25", type: "completeVaultValueRequest", requestId: "r1" };

  it("carries a value or an error code, never both and never neither", () => {
    expect(VaultCommandSchema.safeParse({ ...base, value: "v" }).success).toBe(true);
    expect(VaultCommandSchema.safeParse({ ...base, errorCode: "vaultKeychainFailed" }).success).toBe(true);
    expect(VaultCommandSchema.safeParse({ ...base, value: "v", errorCode: "vaultValueMissing" }).success).toBe(false);
    expect(VaultCommandSchema.safeParse(base).success).toBe(false);
  });
});
