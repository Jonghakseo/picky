import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

  // On Windows the folder's ACL protects it; the mode says nothing there.
  it.skipIf(process.platform === "win32")("is readable by the user only", () => {
    readOrCreateControlKey(dir);
    expect(statSync(controlKeyPath(dir)).mode & 0o777).toBe(0o600);
  });

  it("replaces a file a crash left without a key", () => {
    mkdirSync(join(dir, "Host"));
    writeFileSync(controlKeyPath(dir), "");
    const key = readOrCreateControlKey(dir);
    expect(readFileSync(controlKeyPath(dir), "utf8").trim()).toBe(key);
  });
});
