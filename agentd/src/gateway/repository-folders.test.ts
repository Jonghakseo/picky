/**
 * The New Pickle sheet's worktree button follows the folders that are git checkouts, and finding out must never hold up the room
 * list: a folder on a network share can keep a file check waiting for tens of seconds.
 */
import { describe, expect, it } from "vitest";
import { RepositoryFolders } from "./repository-folders.js";

describe("repository folders", () => {
  it("answers at once while the disk is slow, and asks for a new list once the answer is in", async () => {
    let release!: (value: boolean) => void;
    const checks: string[] = [];
    let changes = 0;
    const folders = new RepositoryFolders(() => (changes += 1), (path) => {
      checks.push(path);
      return new Promise((done) => (release = done));
    });

    expect(folders.isRepository("/work/repo")).toBe(false);
    // A rebuild while the check is still out asks the disk no second time.
    expect(folders.isRepository("/work/repo")).toBe(false);
    expect(checks).toEqual(["/work/repo/.git"]);

    release(true);
    await new Promise((done) => setTimeout(done, 0));
    expect(changes).toBe(1);
    expect(folders.isRepository("/work/repo")).toBe(true);
  });

  it("checks again once the answer is old, and asks for a new list only when it changed", async () => {
    let now = 0;
    let repository = false;
    let changes = 0;
    const folders = new RepositoryFolders(() => (changes += 1), async () => repository, () => now);
    folders.isRepository("/work/plain");
    await new Promise((done) => setTimeout(done, 0));
    expect(changes).toBe(0);

    repository = true;
    now = 31_000;
    expect(folders.isRepository("/work/plain")).toBe(false);
    await new Promise((done) => setTimeout(done, 0));
    expect(changes).toBe(1);
    expect(folders.isRepository("/work/plain")).toBe(true);
  });

  it("never checks a relative path", () => {
    const folders = new RepositoryFolders(() => {}, async () => { throw new Error("no disk access expected"); });
    expect(folders.isRepository("work/repo")).toBe(false);
  });
});
