import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isExistingFolder, readStoredSessionCwd } from "./session-cwd.js";

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), "picky-host-session-cwd-")); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

function writeSessionFile(sessionId: string, contents: string): void {
  mkdirSync(path.join(root, "sessions", sessionId), { recursive: true });
  writeFileSync(path.join(root, "sessions", sessionId, `${sessionId}.json`), contents);
}

describe("the folder stored in a Pickle's session file", () => {
  it("reads the folder the child's own file names", async () => {
    writeSessionFile("s1", JSON.stringify({ id: "s1", cwd: "/work/moved", messages: [] }));
    await expect(readStoredSessionCwd(root, "s1")).resolves.toBe("/work/moved");
  });

  it("answers nothing for a missing, corrupt, or folderless file, and for an id that cannot name a file", async () => {
    await expect(readStoredSessionCwd(root, "missing")).resolves.toBeUndefined();
    writeSessionFile("corrupt", "{ not json");
    await expect(readStoredSessionCwd(root, "corrupt")).resolves.toBeUndefined();
    writeSessionFile("no-cwd", JSON.stringify({ id: "no-cwd" }));
    await expect(readStoredSessionCwd(root, "no-cwd")).resolves.toBeUndefined();
    writeSessionFile("blank", JSON.stringify({ id: "blank", cwd: "  " }));
    await expect(readStoredSessionCwd(root, "blank")).resolves.toBeUndefined();
    writeSessionFile("not-text", JSON.stringify({ id: "not-text", cwd: 7 }));
    await expect(readStoredSessionCwd(root, "not-text")).resolves.toBeUndefined();
    for (const id of ["", ".", "..", "../x", "a/b"]) await expect(readStoredSessionCwd(root, id)).resolves.toBeUndefined();
  });
});

describe("the folder a duplicate's source names", () => {
  it("exists only as a directory: a missing path and a regular file are not working folders", () => {
    const file = path.join(root, "a-file");
    writeFileSync(file, "");
    expect(isExistingFolder(root)).toBe(true);
    expect(isExistingFolder(path.join(root, "missing"))).toBe(false);
    expect(isExistingFolder(file)).toBe(false);
  });
});
