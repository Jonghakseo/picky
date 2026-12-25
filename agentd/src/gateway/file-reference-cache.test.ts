/**
 * The per-room file allowlist cache: reused while the conversation stays the same, rebuilt the moment it changes, so a
 * file whose reference left the conversation is refused at once.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FILE_REFERENCE_INDEX_TTL_MS, FileReferenceCache } from "./file-reference-cache.js";
import { indexFileReferences, type FileAccessContext, type FileReferenceIndex } from "./file-service.js";
import type { FileReferenceSource } from "./file-references.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "picky-file-cache-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function mentioning(...paths: string[]): FileReferenceSource {
  return { messages: paths.map((path) => ({ text: `[file](${path})` })) };
}

describe("FileReferenceCache", () => {
  it("reads the conversation once for several files of the same state", async () => {
    const a = join(dir, "a.png");
    const b = join(dir, "b.png");
    await writeFile(a, "a");
    await writeFile(b, "b");
    const cache = new FileReferenceCache({ home: dir });
    let reads = 0;
    const source = () => {
      reads += 1;
      return mentioning(a, b);
    };

    expect(await cache.resolve("room", "1", source, a)).toMatchObject({ ok: true });
    expect(await cache.resolve("room", "1", source, b)).toMatchObject({ ok: true });
    expect(reads).toBe(1);
    expect(cache.builds).toBe(1);
  });

  it("refuses a file as soon as a new state of the room no longer mentions it", async () => {
    const report = join(dir, "report.html");
    await writeFile(report, "<p>hi</p>");
    const cache = new FileReferenceCache({ home: dir });

    expect(await cache.resolve("room", "1", () => mentioning(report), report)).toMatchObject({ ok: true });
    // The message that linked it was removed (a rewind, `/new`): the room moved to version 2.
    expect(await cache.resolve("room", "2", () => mentioning(), report)).toEqual({ ok: false, reason: "notReferenced" });
    expect(cache.builds).toBe(2);
  });

  it("never lets one room's references open a file for another room", async () => {
    const secret = join(dir, "other.txt");
    await writeFile(secret, "x");
    const cache = new FileReferenceCache({ home: dir });

    expect(await cache.resolve("room-a", "1", () => mentioning(secret), secret)).toMatchObject({ ok: true });
    expect(await cache.resolve("room-b", "1", () => mentioning(), secret)).toEqual({ ok: false, reason: "notReferenced" });
  });

  it("opens a referenced file that appeared after the state was indexed", async () => {
    const later = join(dir, "later.md");
    const cache = new FileReferenceCache({ home: dir });

    expect(await cache.resolve("room", "1", () => mentioning(later), later)).toEqual({ ok: false, reason: "missing" });
    await writeFile(later, "# done");
    expect(await cache.resolve("room", "1", () => mentioning(later), later)).toMatchObject({ ok: true });
    expect(cache.builds).toBe(1);
  });

  it("builds again after the index expires, even if the room did not change", async () => {
    const image = join(dir, "shot.png");
    await writeFile(image, "png");
    let now = 1_000;
    const cache = new FileReferenceCache({ home: dir, now: () => now });

    await cache.resolve("room", "1", () => mentioning(image), image);
    now += FILE_REFERENCE_INDEX_TTL_MS;
    await cache.resolve("room", "1", () => mentioning(image), image);
    expect(cache.builds).toBe(2);
  });

  it("answers undefined for a room with no conversation", async () => {
    const cache = new FileReferenceCache({ home: dir });
    expect(await cache.resolve("gone", "1", () => undefined, join(dir, "a"))).toBeUndefined();
  });

  describe("a slow build", () => {
    /** An indexer whose builds finish only when the test says so, the way a stuck network share answers late. */
    function slowIndexer(): { indexer: (context: FileAccessContext) => Promise<FileReferenceIndex>; started: FileAccessContext[]; finish: () => void } {
      const started: FileAccessContext[] = [];
      const gates: Array<() => void> = [];
      return {
        started,
        indexer: async (context) => {
          started.push(context);
          await new Promise<void>((resolve) => gates.push(resolve));
          return await indexFileReferences(context);
        },
        finish: () => gates.shift()?.(),
      };
    }

    it("refuses a request that waits too long but keeps the build, which the next request uses", async () => {
      const image = join(dir, "far.png");
      await writeFile(image, "png");
      const slow = slowIndexer();
      const cache = new FileReferenceCache({ home: dir, waitMs: 10, indexer: slow.indexer });

      expect(await cache.resolve("room", "1", () => mentioning(image), image)).toEqual({ ok: false, reason: "timeout" });
      expect(await cache.resolve("room", "1", () => mentioning(image), image)).toEqual({ ok: false, reason: "timeout" });
      expect(slow.started).toHaveLength(1);

      slow.finish();
      // The build reads the disk, which takes longer than this cache waits when the machine is busy: ask until it has ended.
      await vi.waitFor(async () => expect(await cache.resolve("room", "1", () => mentioning(image), image)).toMatchObject({ ok: true }), { timeout: 4_000, interval: 5 });
      expect(slow.started).toHaveLength(1);
    });

    it("builds a newer state only after the running build ends, and only the newest one waiting", async () => {
      const a = join(dir, "a.png");
      const b = join(dir, "b.png");
      await writeFile(a, "a");
      await writeFile(b, "b");
      const slow = slowIndexer();
      const cache = new FileReferenceCache({ home: dir, waitMs: 1_000, indexer: slow.indexer });

      const first = cache.resolve("room", "1", () => mentioning(a), a);
      const second = cache.resolve("room", "2", () => mentioning(a), a);
      const third = cache.resolve("room", "3", () => mentioning(b), a);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(slow.started).toHaveLength(1);

      slow.finish();
      expect(await first).toMatchObject({ ok: true });
      await new Promise((resolve) => setTimeout(resolve, 0));
      // Version 2 was replaced by 3 before it started: one more build, of the newest state.
      expect(slow.started).toHaveLength(2);
      slow.finish();
      // Both later requests are judged against version 3, which no longer mentions `a`.
      expect(await second).toEqual({ ok: false, reason: "notReferenced" });
      expect(await third).toEqual({ ok: false, reason: "notReferenced" });
    });
  });
});
