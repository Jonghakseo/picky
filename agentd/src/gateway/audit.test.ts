/**
 * The audit log is read by the Mac's activity list (Hub > Remote access), straight from the file: the examples in
 * `contracts/remote/audit/activity.jsonl` must cover every kind of line the gateway writes, and nothing else.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS } from "./audit.js";

const examples = readFileSync(fileURLToPath(new URL("../../../contracts/remote/audit/activity.jsonl", import.meta.url)), "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line) as { at: string; action: string });

describe("audit examples the Mac reads", () => {
  it("cover every kind of line, and only those", () => {
    expect([...new Set(examples.map((line) => line.action))].sort()).toEqual([...AUDIT_ACTIONS].sort());
  });

  it("each carry the time first, as the gateway writes it", () => {
    for (const line of examples) {
      expect(Object.keys(line)[0]).toBe("at");
      expect(Number.isNaN(Date.parse(line.at))).toBe(false);
    }
  });
});
