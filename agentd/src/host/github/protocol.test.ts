/**
 * The GitHub connector's messages between the clients and the Host, pinned by the fixtures in `contracts/github-protocol/`. A client
 * decodes the same files, so a field renamed on one side fails here or there.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GITHUB_COMMAND_TYPES, GithubCommandSchema, GithubEventSchema } from "./protocol.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "contracts", "github-protocol");
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(root, name), "utf8"));

describe("the GitHub fixtures", () => {
  it("parse as the Host's commands and events, with no field the schema does not know", () => {
    const names = readdirSync(root).filter((name) => name.endsWith(".json"));
    expect(names.length).toBeGreaterThanOrEqual(52);
    for (const name of names) {
      const data = fixture(name);
      const schema = name.endsWith(".event.json") ? GithubEventSchema : GithubCommandSchema;
      const parsed = schema.parse(data);
      expect(JSON.parse(JSON.stringify(parsed)), name).toEqual(data);
    }
  });

  // parity: P22-191
  it("take a note of 500 characters and not one more", () => {
    const takes = (note: string): boolean => GithubCommandSchema.safeParse({ id: "1", protocolVersion: "2026-08-25", type: "githubSetAutoManage", sessionId: "s", repo: "a/b", number: 1, note }).success;
    expect([takes("n".repeat(500)), takes("n".repeat(501))]).toEqual([true, false]);
  });

  it("has an event fixture for every event", () => {
    const covered = new Set(readdirSync(root).filter((name) => name.endsWith(".event.json")).map((name) => (fixture(name) as { type: string }).type));
    expect(GithubEventSchema.options.map((option) => option.shape.type.value as string).filter((type) => !covered.has(type))).toEqual([]);
  });

  it("has a command fixture for every command", () => {
    const covered = new Set(readdirSync(root).filter((name) => name.endsWith(".command.json")).map((name) => (fixture(name) as { type: string }).type));
    expect([...GITHUB_COMMAND_TYPES].filter((type) => !covered.has(type))).toEqual([]);
  });
});
