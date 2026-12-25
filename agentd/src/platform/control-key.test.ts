import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectPrivateToUser } from "../__tests__/private-path.js";
import { controlKeyPath, readControlKey, readOrCreateControlKey } from "./control-key.js";

describe("the control key of a support folder", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "picky-key-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it("is made once, and every later Host and daemon of the folder reads the same one", () => {
    expect(readControlKey(dir)).toBeUndefined();
    const key = readOrCreateControlKey(dir);
    expect(Buffer.from(key, "base64url")).toHaveLength(32);
    expect(readOrCreateControlKey(dir)).toBe(key);
    expect(readControlKey(dir)).toBe(key);
  });

  it("is readable by the user only", () => {
    readOrCreateControlKey(dir);
    expectPrivateToUser(controlKeyPath(dir));
  });

  it("replaces a file a crash left without a key", () => {
    mkdirSync(join(dir, "Host"));
    writeFileSync(controlKeyPath(dir), "");
    const key = readOrCreateControlKey(dir);
    expect(readFileSync(controlKeyPath(dir), "utf8").trim()).toBe(key);
  });
});
