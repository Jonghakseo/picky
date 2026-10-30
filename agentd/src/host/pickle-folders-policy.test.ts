import { describe, expect, it } from "vitest";
import {
  countFolderStart,
  EMPTY_PICKLE_FOLDERS,
  forgetFolderStarts,
  FREQUENT_PICKLE_FOLDER_WINDOW_MS,
  frequentFolders,
  MAX_RECENT_PICKLE_FOLDERS,
  normalizeFolders,
  normalizePickleFolder,
  pinFolder,
  recordFolder,
  removeRecentFolder,
  reorderPinnedFolders,
  unpinFolder,
  type PickleFolders,
} from "./pickle-folders-policy.js";

const HOME = "/Users/example";
const folders = (pinned: string[], recent: string[]): PickleFolders => ({ pinned, recent });

describe("normalizing a folder", () => {
  it("trims, expands ~, resolves dots and repeated slashes, and drops a trailing slash", () => {
    expect(normalizePickleFolder("  /work//picky/./src/..  ", HOME)).toBe("/work/picky");
    expect(normalizePickleFolder("~", HOME)).toBe("/Users/example");
    expect(normalizePickleFolder("~/work/picky/", HOME)).toBe("/Users/example/work/picky");
    expect(normalizePickleFolder("/", HOME)).toBe("/");
  });

  it("rejects a blank path", () => {
    expect(normalizePickleFolder("   ", HOME)).toBeUndefined();
    expect(normalizePickleFolder("", HOME)).toBeUndefined();
  });
});

describe("normalizing both lists", () => {
  it("deduplicates pinned in order, keeps recent free of pinned folders and repeats, and caps recent", () => {
    const many = Array.from({ length: 12 }, (_, index) => `/r/${index}`);
    const result = normalizeFolders(folders(["/p/a", "~/b", "/p/a/", "  "], ["/p/a", "/r/0", "/r/0/", ...many]), HOME);
    expect(result.pinned).toEqual(["/p/a", "/Users/example/b"]);
    expect(result.recent).toHaveLength(MAX_RECENT_PICKLE_FOLDERS);
    expect(result.recent.slice(0, 3)).toEqual(["/r/0", "/r/1", "/r/2"]);
    expect(result.recent).not.toContain("/p/a");
  });
});

describe("recording", () => {
  it("puts the folder first, once, and keeps at most eight", () => {
    let current = EMPTY_PICKLE_FOLDERS;
    for (let index = 1; index <= 10; index += 1) current = recordFolder(current, `/r/${index}`, HOME);
    expect(current.recent).toEqual(["/r/10", "/r/9", "/r/8", "/r/7", "/r/6", "/r/5", "/r/4", "/r/3"]);
    expect(recordFolder(current, "/r/5/", HOME).recent.slice(0, 3)).toEqual(["/r/5", "/r/10", "/r/9"]);
  });

  it("does not make a pinned folder recent, and takes it out of the recent ones if it was there", () => {
    const result = recordFolder(folders(["/p/a"], ["/r/1", "/p/a"]), "/p/a", HOME);
    expect(result).toEqual(folders(["/p/a"], ["/r/1"]));
  });

  it("ignores a blank folder", () => {
    const before = folders(["/p"], ["/r"]);
    expect(recordFolder(before, "  ", HOME)).toBe(before);
  });
});

describe("removing a recent folder", () => {
  it("drops it from the recent ones and leaves the pinned ones", () => {
    expect(removeRecentFolder(folders(["/p"], ["/r/1", "/r/2"]), "/r/1/", HOME)).toEqual(folders(["/p"], ["/r/2"]));
    expect(removeRecentFolder(folders(["/p"], ["/r/1"]), "/p", HOME)).toEqual(folders(["/p"], ["/r/1"]));
  });
});

describe("pinning and unpinning", () => {
  it("pins at the end and takes the folder out of the recent ones", () => {
    expect(pinFolder(folders(["/p/a"], ["/r/1", "/r/2"]), "/r/1", HOME)).toEqual(folders(["/p/a", "/r/1"], ["/r/2"]));
    expect(pinFolder(folders(["/p/a"], []), "/p/a/", HOME)).toEqual(folders(["/p/a"], []));
  });

  it("makes an unpinned folder the newest recent one, and changes nothing for a folder that was not pinned", () => {
    expect(unpinFolder(folders(["/p/a", "/p/b"], ["/r/1"]), "/p/a", HOME)).toEqual(folders(["/p/b"], ["/p/a", "/r/1"]));
    const before = folders(["/p/a"], ["/r/1"]);
    expect(unpinFolder(before, "/r/1", HOME)).toEqual(before);
  });

  it("caps the recent folders when an unpin adds one", () => {
    const recent = Array.from({ length: MAX_RECENT_PICKLE_FOLDERS }, (_, index) => `/r/${index}`);
    const result = unpinFolder(folders(["/p"], recent), "/p", HOME);
    expect(result.recent).toHaveLength(MAX_RECENT_PICKLE_FOLDERS);
    expect(result.recent[0]).toBe("/p");
    expect(result.recent).not.toContain("/r/7");
  });
});

describe("reordering the pinned folders", () => {
  it("applies the new order and keeps pinned folders it leaves out at the end", () => {
    const start = folders(["/p/a", "/p/b", "/p/c"], []);
    // a is hidden in the picker: the visible subset (c, b) is reordered, a stays pinned.
    expect(reorderPinnedFolders(start, ["/p/c", "/p/b"], HOME).pinned).toEqual(["/p/c", "/p/b", "/p/a"]);
  });

  it("ignores folders that are not pinned and repeats", () => {
    const start = folders(["/p/a", "/p/b", "/p/c"], ["/r/1"]);
    const result = reorderPinnedFolders(start, ["/p/b", "/p/unknown", "/p/b", "/p/a", "/p/c"], HOME);
    expect(result).toEqual(folders(["/p/b", "/p/a", "/p/c"], ["/r/1"]));
  });
});

describe("frequent folders", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const startAll = (initial: PickleFolders, cwds: string[], at: number): PickleFolders =>
    cwds.reduce((current, cwd, index) => countFolderStart(current, cwd, at + index, HOME), initial);

  it("names folders with at least three starts in the window, most starts first, the latest start breaking ties", () => {
    const now = 100 * DAY;
    const result = startAll(EMPTY_PICKLE_FOLDERS, ["/a", "/b", "/a", "/c", "/b", "/a", "/c", "/b", "/c", "/d", "/d", "/a"], now);
    expect(frequentFolders(result, now + 100)).toEqual(["/a", "/c", "/b"]);
  });

  it("stops counting starts older than 30 days", () => {
    const old = startAll(EMPTY_PICKLE_FOLDERS, ["/a", "/a"], 0);
    const later = countFolderStart(old, "/a", FREQUENT_PICKLE_FOLDER_WINDOW_MS + 10, HOME);
    expect(frequentFolders(later, FREQUENT_PICKLE_FOLDER_WINDOW_MS + 10)).toEqual([]);
    expect(later.starts).toEqual({ "/a": [FREQUENT_PICKLE_FOLDER_WINDOW_MS + 10] });
  });

  it("leaves pinned folders out, and keeps the starts through pin, unpin, and remove", () => {
    const started = startAll(folders(["/p"], []), ["/p", "/p", "/p", "/a", "/a", "/a"], 1);
    expect(frequentFolders(started, 10)).toEqual(["/a"]);
    const unpinned = removeRecentFolder(unpinFolder(pinFolder(started, "/a", HOME), "/p", HOME), "/p", HOME);
    expect(frequentFolders(unpinned, 10)).toEqual(["/p"]);
  });

  it("forgets a folder's starts so it leaves the frequent ones", () => {
    const started = startAll(EMPTY_PICKLE_FOLDERS, ["/a", "/a", "/a"], 1);
    expect(frequentFolders(forgetFolderStarts(started, "/a/", HOME), 10)).toEqual([]);
  });
});
