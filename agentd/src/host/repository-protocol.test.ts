import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CommandEnvelopeSchema } from "../protocol.js";
import {
  REPOSITORY_COMMAND_TYPES,
  RepositoryCommandSchema,
  RepositoryQuerySchema,
  RepositoryRemoteResultEventSchema,
  RepositoryResultEventSchema,
} from "./repository-protocol.js";

const contracts = join(process.cwd(), "..", "contracts", "repository-protocol");

function fixtures(suffix: string): Array<{ name: string; json: unknown }> {
  return readdirSync(contracts)
    .filter((name) => name.endsWith(suffix))
    .map((name) => ({ name, json: JSON.parse(readFileSync(join(contracts, name), "utf8")) as unknown }));
}

const base = { id: "c", protocolVersion: "2026-08-25", type: "queryRepository", cwd: "/work" };

describe("repository protocol contract fixtures", { timeout: 30_000 }, () => {
  it("parses every command fixture without dropping a field", () => {
    expect(fixtures(".command.json").length).toBeGreaterThan(0);
    for (const { name, json } of fixtures(".command.json")) expect(RepositoryCommandSchema.parse(json), name).toEqual(json);
  });

  it("parses every event fixture without dropping a field", () => {
    expect(fixtures(".event.json").length).toBeGreaterThan(0);
    const eventSchemas = { repositoryResult: RepositoryResultEventSchema, repositoryRemoteResult: RepositoryRemoteResultEventSchema };
    for (const { name, json } of fixtures(".event.json")) {
      const schema = eventSchemas[(json as { type: keyof typeof eventSchemas }).type];
      expect(schema, `${name} names an event of the repository protocol`).toBeDefined();
      expect(schema.parse(json), name).toEqual(json);
    }
  });

  it("has a fixture for every command type and every query kind", () => {
    const commands = fixtures(".command.json").map((item) => item.json as { type: string; query?: { kind: string } });
    expect([...new Set(commands.map((command) => command.type))].sort()).toEqual([...REPOSITORY_COMMAND_TYPES].sort());
    const kinds = RepositoryQuerySchema.options.map((option) => option.shape.kind.value as string);
    expect(new Set(commands.flatMap((command) => (command.query ? [command.query.kind] : []))), "a fixture per query kind").toEqual(new Set(kinds));
  });

  it("keeps the repository commands out of the daemon command set", () => {
    for (const { name, json } of fixtures(".command.json")) expect(CommandEnvelopeSchema.safeParse(json).success, name).toBe(false);
  });
});

describe("a push or pull command that is not valid", () => {
  const refused = (fields: object): boolean => !RepositoryCommandSchema.safeParse({ id: "c", protocolVersion: "2026-08-25", type: "runRepositoryRemote", cwd: "/work", action: "push", ...fields }).success;

  it("is refused for another action, a missing or relative folder", () => {
    expect(refused({})).toBe(false);
    expect(refused({ action: "pull" })).toBe(false);
    expect(refused({ action: "fetch" })).toBe(true);
    expect(refused({ action: "push --force" })).toBe(true);
    expect(refused({ action: undefined })).toBe(true);
    expect(refused({ cwd: undefined })).toBe(true);
    expect(refused({ cwd: "work" })).toBe(true);
    expect(refused({ cwd: "" })).toBe(true);
  });
});

describe("a repository query that is not valid", () => {
  const refused = (fields: object): boolean => !RepositoryCommandSchema.safeParse({ ...base, ...fields }).success;

  it("is refused for an unknown kind, a missing field, or a blank value", () => {
    expect(refused({ query: { kind: "blame" } })).toBe(true);
    expect(refused({})).toBe(true);
    expect(refused({ query: { kind: "diff" } })).toBe(true);
    expect(refused({ query: { kind: "diff", scope: { kind: "commit" } } })).toBe(true);
    expect(refused({ query: { kind: "diff", scope: { kind: "range", from: "" } } })).toBe(true);
    expect(refused({ query: { kind: "file" } })).toBe(true);
    expect(refused({ query: { kind: "file", path: "" } })).toBe(true);
    expect(refused({ query: { kind: "files", revision: { kind: "commit" } } })).toBe(true);
    expect(refused({ query: { kind: "summary" }, cwd: "" })).toBe(true);
    expect(refused({ query: { kind: "summary" }, cwd: "work" })).toBe(true);
    expect(refused({ query: { kind: "summary" }, fingerprintOnly: "yes" })).toBe(true);
  });

  it("is refused without the facts of the client's probe, except for summary and probe", () => {
    for (const query of [{ kind: "diff", scope: { kind: "uncommitted" } }, { kind: "commits" }, { kind: "branches" }, { kind: "files" }, { kind: "file", path: "a.txt" }]) {
      expect(refused({ query }), query.kind).toBe(true);
      expect(refused({ query: { ...query, repository: { isGitRepository: true } } }), query.kind).toBe(false);
    }
    expect(refused({ query: { kind: "summary" } })).toBe(false);
    expect(refused({ query: { kind: "probe" } })).toBe(false);
    expect(refused({ query: { kind: "branches", repository: {} } })).toBe(true);
    expect(refused({ query: { kind: "branches", repository: { isGitRepository: true, baseRef: "" } } })).toBe(true);
  });

  it("is refused for a pull request question that lacks a field or has the wrong type, and takes no facts of a probe", () => {
    const ask = { kind: "pullRequest", repositoryURL: "https://github.com/acme/product", branch: "main", artifactURLs: [] };
    expect(refused({ query: ask })).toBe(false);
    expect(refused({ query: { ...ask, artifactURLs: ["https://github.com/acme/product/pull/1"] } })).toBe(false);
    for (const broken of [{ repositoryURL: undefined }, { repositoryURL: "" }, { branch: undefined }, { branch: "" }, { artifactURLs: undefined }, { artifactURLs: "https://x" }, { artifactURLs: [1] }]) {
      expect(refused({ query: { ...ask, ...broken } }), JSON.stringify(broken)).toBe(true);
    }
  });

  it("takes diff limits only as three positive whole numbers", () => {
    const ask = (limits: unknown) => ({ query: { kind: "diff", scope: { kind: "uncommitted" }, repository: { isGitRepository: true }, limits } });
    const limits = { maxFileBytes: 204_800, maxTotalBytes: 2_097_152, maxFiles: 200 };
    expect(refused(ask(limits))).toBe(false);
    expect(refused(ask(undefined))).toBe(false);
    for (const broken of [{}, { maxFileBytes: 1, maxTotalBytes: 1 }, { ...limits, maxFiles: 0 }, { ...limits, maxFileBytes: -1 }, { ...limits, maxTotalBytes: 1.5 }, { ...limits, maxFiles: "200" }, null]) {
      expect(refused(ask(broken)), JSON.stringify(broken)).toBe(true);
    }
  });

  it("is refused for a cancel without the id of the query", () => {
    expect(RepositoryCommandSchema.safeParse({ id: "c", protocolVersion: "2026-08-25", type: "cancelRepositoryQuery" }).success).toBe(false);
  });
});
