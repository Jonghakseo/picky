/** The list of recent activity as a window pages through it (`PickyRemoteActivityModel`). The pages themselves are compared with Swift in `swift-answers.test.ts`. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ActivityListModel, ActivityReader } from "./activity-log.js";

let directory: string;
let model: ActivityListModel;
let loading: boolean[];
const line = (index: number): string => JSON.stringify({ at: new Date(1_797_000_000_000 + index * 1_000).toISOString(), action: "upload", deviceId: index % 2 === 0 ? "a" : "b" });
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "picky-activity-"));
  writeFileSync(join(directory, "audit.jsonl"), Array.from({ length: 100 }, (_, index) => `${line(index)}\n`).join(""));
  loading = [];
  model = new ActivityListModel(new ActivityReader(directory), () => loading.push(model.list().isLoading));
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));
const times = (): number[] => model.list().entries.map(({ at }) => (at - 1_797_000_000_000) / 1_000);

// parity: P24-085
it("shows 40 lines at a time, newest first, and starts over on a reload", async () => {
  expect(model.isOpen).toBe(false);
  await model.reload();
  expect(loading).toEqual([true, false]);
  expect(times()).toEqual(Array.from({ length: 40 }, (_, index) => 99 - index));
  await model.loadMore();
  await model.loadMore();
  expect(times()).toHaveLength(100);
  expect(model.list().hasMore).toBe(false);
  await model.loadMore();
  expect(times()).toHaveLength(100);
  await model.reload();
  expect(times()).toHaveLength(40);
});

it("drops the page of an older request, and shows every device again once the chosen one is gone", async () => {
  const stale = model.reload();
  const filtered = model.setFilter("b");
  await Promise.all([stale, filtered]);
  expect(model.list()).toMatchObject({ deviceFilter: "b", isLoading: false });
  expect(times()).toHaveLength(40);
  expect(times().every((time) => time % 2 === 1)).toBe(true);
  model.noteDevices(["a", "b"]);
  expect(model.list().deviceFilter).toBe("b");
  model.noteDevices(["a"]);
  expect(model.list().deviceFilter).toBeUndefined();
  await expect.poll(() => times()[1]).toBe(98);
});
