/**
 * The New Pickle sheet's worktree button follows the folders that are git checkouts. Finding out must never hold up the room
 * list, never take more than one of Node's file threads (a folder on a network share can hold one for tens of seconds), and never
 * touch the disk while nobody is looking.
 */
import path from "node:path";
import { describe, expect, it } from "vitest";
import { RepositoryFolders } from "./repository-folders.js";

/** What the disk is asked about for a folder. */
const gitEntry = (folder: string): string => path.join(folder, ".git");

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

/** A disk whose answers the test releases one by one. */
function slowDisk() {
  const checks: string[] = [];
  const pending: Array<(value: boolean) => void> = [];
  return {
    checks,
    hasGitEntry: (path: string) => {
      checks.push(path);
      return new Promise<boolean>((done) => pending.push(done));
    },
    release: (value: boolean) => pending.shift()?.(value),
  };
}

describe("repository folders", () => {
  it("answers at once while the disk is slow, and asks for a new list once the answer is in", async () => {
    const disk = slowDisk();
    let changes = 0;
    const folders = new RepositoryFolders({ onChange: () => (changes += 1), active: () => true, hasGitEntry: disk.hasGitEntry });

    expect(folders.isRepository("/work/repo")).toBe(false);
    expect(folders.isRepository("/work/repo")).toBe(false);
    expect(disk.checks).toEqual([gitEntry("/work/repo")]);

    disk.release(true);
    await tick();
    expect(changes).toBe(1);
    expect(folders.isRepository("/work/repo")).toBe(true);
  });

  it("checks one folder at a time: a slow one holds the others back instead of taking more file threads", async () => {
    const disk = slowDisk();
    const folders = new RepositoryFolders({ onChange: () => {}, active: () => true, hasGitEntry: disk.hasGitEntry });
    folders.isRepository("/Volumes/share/a");
    folders.isRepository("/Volumes/share/b");
    folders.isRepository("/work/c");
    folders.isRepository("/Volumes/share/b");
    await tick();
    expect(disk.checks).toEqual([gitEntry("/Volumes/share/a")]);

    disk.release(false);
    await tick();
    expect(disk.checks).toEqual([gitEntry("/Volumes/share/a"), gitEntry("/Volumes/share/b")]);
    disk.release(false);
    await tick();
    disk.release(true);
    await tick();
    expect(disk.checks).toEqual([gitEntry("/Volumes/share/a"), gitEntry("/Volumes/share/b"), gitEntry("/work/c")]);
    expect(folders.isRepository("/work/c")).toBe(true);
  });

  it("starts no check while no phone or browser is on screen, and stops the queue when that ends", async () => {
    const disk = slowDisk();
    let active = false;
    const folders = new RepositoryFolders({ onChange: () => {}, active: () => active, hasGitEntry: disk.hasGitEntry });
    expect(folders.isRepository("/work/repo")).toBe(false);
    await tick();
    expect(disk.checks).toEqual([]);

    active = true;
    folders.isRepository("/work/a");
    folders.isRepository("/work/b");
    active = false;
    disk.release(true);
    await tick();
    expect(disk.checks).toEqual([gitEntry("/work/a")]);
  });

  it("checks again once the answer is old, and asks for a new list only when it changed", async () => {
    let now = 0;
    let repository = false;
    let changes = 0;
    const folders = new RepositoryFolders({ onChange: () => (changes += 1), active: () => true, hasGitEntry: async () => repository, now: () => now });
    folders.isRepository("/work/plain");
    await tick();
    expect(changes).toBe(0);

    repository = true;
    now = 31_000;
    expect(folders.isRepository("/work/plain")).toBe(false);
    await tick();
    expect(changes).toBe(1);
    expect(folders.isRepository("/work/plain")).toBe(true);
  });

  it("drops what waits when the gateway stops", async () => {
    const disk = slowDisk();
    let changes = 0;
    const folders = new RepositoryFolders({ onChange: () => (changes += 1), active: () => true, hasGitEntry: disk.hasGitEntry });
    folders.isRepository("/work/a");
    folders.isRepository("/work/b");
    folders.stop();
    disk.release(true);
    await tick();
    expect(disk.checks).toEqual([gitEntry("/work/a")]);
    expect(changes).toBe(0);
    expect(folders.isRepository("/work/c")).toBe(false);
    expect(disk.checks).toEqual([gitEntry("/work/a")]);
  });

  it("never checks a relative path", () => {
    const folders = new RepositoryFolders({ onChange: () => {}, active: () => true, hasGitEntry: async () => { throw new Error("no disk access expected"); } });
    expect(folders.isRepository("work/repo")).toBe(false);
  });
});
