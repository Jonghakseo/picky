import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InboxError, InboxService, type InboxClient, type InboxSnapshot } from "./inbox-service.js";
import { InboxStore } from "./inbox-store.js";
import type { InboxItemSummary, InboxSource } from "./inbox-protocol.js";
import { PickyDatabase } from "./picky-db.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse("2026-11-02T06:00:00.000Z");
const pickle: InboxSource = { kind: "pickle", sessionId: "s-pay", label: "결제 모듈 리팩터" };

let root: string;
let database: PickyDatabase;
let service: InboxService;
let ids: number;

class RecordingClient implements InboxClient {
  snapshots: InboxSnapshot[] = [];
  arrivals: InboxItemSummary[] = [];
  sendInboxSnapshot(snapshot: InboxSnapshot): void { this.snapshots.push(snapshot); }
  sendInboxArrival(item: InboxItemSummary): void { this.arrivals.push(item); }
  get latest(): InboxSnapshot { return this.snapshots.at(-1)!; }
}

function open(): InboxService {
  database = new PickyDatabase(path.join(root, "Host", "picky.db"));
  return new InboxService({
    store: new InboxStore(database),
    attachmentsDir: path.join(root, "Host", "inbox-attachments"),
    idFactory: () => `item-${(ids += 1)}`,
    checkIntervalMs: 15_000,
  });
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(START);
  root = await mkdtemp(path.join(tmpdir(), "picky-inbox-"));
  ids = 0;
  service = open();
});
afterEach(async () => {
  service.stop();
  database.close();
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

describe("posting", () => {
  it("delivers an unscheduled item at once as new, announces it, and publishes it", async () => {
    const client = new RecordingClient();
    service.attach(client);

    const { item, replaced } = await service.post({ title: "  경쟁사 5곳\n요금제 비교 ", body: "표는 첨부에 있어요.", source: { kind: "main", sessionId: "picky" } });

    expect(replaced).toBe(false);
    expect(item).toMatchObject({ title: "경쟁사 5곳 요금제 비교", state: "new", body: "표는 첨부에 있어요." });
    expect(client.arrivals.map((arrival) => arrival.id)).toEqual([item.id]);
    expect(client.latest.items.map((summary) => [summary.id, summary.state])).toEqual([[item.id, "new"]]);
    expect(client.latest.items[0]).not.toHaveProperty("body");
  });

  it("refuses an empty title, a past time, and a schedule beyond 90 days", async () => {
    await expect(service.post({ title: "  ", source: pickle })).rejects.toMatchObject({ code: "inboxInvalid" });
    await expect(service.post({ title: "late", deliverAt: START - 1, source: pickle })).rejects.toMatchObject({ code: "inboxInvalid" });
    await expect(service.post({ title: "far", deliverAt: START + 91 * 24 * HOUR, source: pickle })).rejects.toMatchObject({ code: "inboxInvalid" });
    expect(await service.list()).toEqual([]);
  });
});

describe("scheduled items", () => {
  it("waits as scheduled, then arrives on the Host's clock with no other trigger", async () => {
    service.start();
    const client = new RecordingClient();
    service.attach(client);
    const deliverAt = START + 2 * HOUR;
    const { item } = await service.post({ title: "PR #812 배포 후 팔로업", deliverAt, source: pickle });

    expect(item.state).toBe("scheduled");
    expect(client.arrivals).toEqual([]);

    await vi.advanceTimersByTimeAsync(2 * HOUR - MINUTE);
    expect((await service.get(item.id)).state).toBe("scheduled");

    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(await service.get(item.id)).toMatchObject({ state: "new", deliverAt: new Date(deliverAt).toISOString(), deliveredAt: new Date(deliverAt).toISOString() });
    expect(client.arrivals.map((arrival) => arrival.id)).toEqual([item.id]);
  });

  it("delivers an item that came due while the Host was not running as soon as it starts again, keeping its planned time", async () => {
    const deliverAt = START + HOUR;
    const { item } = await service.post({ title: "장애 회고 초안 다시 보기", body: "본문", deliverAt, source: pickle });
    service.stop();
    database.close();

    vi.setSystemTime(START + 5 * HOUR);
    service = open();
    const client = new RecordingClient();
    service.attach(client);
    service.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(await service.get(item.id)).toMatchObject({ state: "new", body: "본문", deliverAt: new Date(deliverAt).toISOString(), deliveredAt: new Date(START + 5 * HOUR).toISOString() });
    expect(client.arrivals.map((arrival) => arrival.id)).toEqual([item.id]);
  });

  it("brings a scheduled item in now, and puts a delivered one back on the schedule as if never opened", async () => {
    service.start();
    const { item } = await service.post({ title: "follow-up", deliverAt: START + 3 * HOUR, source: pickle });

    expect((await service.reschedule(item.id, { now: true })).state).toBe("new");
    await service.markOpened(item.id);
    expect((await service.get(item.id)).state).toBe("pending");

    const later = START + 7 * 24 * HOUR;
    const moved = await service.reschedule(item.id, { deliverAt: later });
    expect(moved).toMatchObject({ state: "scheduled", deliverAt: new Date(later).toISOString() });
    expect(moved).not.toHaveProperty("openedAt");
  });
});

describe("states", () => {
  it("goes new, pending when opened, done when handled, and back to pending when undone", async () => {
    const { item } = await service.post({ title: "설계 결정 정리", source: pickle });

    expect((await service.markOpened(item.id)).state).toBe("pending");
    expect((await service.setDone(item.id, true)).state).toBe("done");
    expect((await service.setDone(item.id, false)).state).toBe("pending");
    await expect(service.markOpened("missing")).rejects.toMatchObject({ code: "inboxNotFound" });
  });

  it("does not let a scheduled item be handled before it arrives", async () => {
    const { item } = await service.post({ title: "later", deliverAt: START + HOUR, source: pickle });
    await expect(service.setDone(item.id, true)).rejects.toBeInstanceOf(InboxError);
  });
});

describe("keys and limits", () => {
  it("replaces the item a source posted with the same key, as new again, without counting another post", async () => {
    const first = await service.post({ title: "주간 리포트", body: "v1", key: "weekly", source: { kind: "cron", cronJobId: "weekly-deps" } });
    await service.markOpened(first.item.id);
    const second = await service.post({ title: "주간 리포트", body: "v2", key: "weekly", source: { kind: "cron", cronJobId: "weekly-deps" } });

    expect(second.replaced).toBe(true);
    expect(second.item).toMatchObject({ id: first.item.id, body: "v2", state: "new", updates: 1 });
    expect(await service.list()).toHaveLength(1);

    const other = await service.post({ title: "주간 리포트", body: "x", key: "weekly", source: { kind: "cron", cronJobId: "other-job" } });
    expect(other.replaced).toBe(false);
  });

  it("allows five new items per source an hour, then only replacements, and frees the source after the hour", async () => {
    for (let n = 0; n < 5; n += 1) await service.post({ title: `item ${n}`, key: `k${n}`, source: pickle });
    await expect(service.post({ title: "sixth", source: pickle })).rejects.toMatchObject({ code: "inboxRateLimited" });
    await expect(service.post({ title: "item 0 updated", key: "k0", source: pickle })).resolves.toMatchObject({ replaced: true });
    await expect(service.post({ title: "another source", source: { kind: "pickle", sessionId: "s-other" } })).resolves.toMatchObject({ replaced: false });

    vi.setSystemTime(START + HOUR + 1);
    await expect(service.post({ title: "next hour", source: pickle })).resolves.toMatchObject({ replaced: false });
  });

  it("keeps a source to twenty scheduled items", async () => {
    for (let n = 0; n < 20; n += 1) {
      vi.setSystemTime(START + n * HOUR);
      await service.post({ title: `scheduled ${n}`, deliverAt: START + 60 * 24 * HOUR, source: pickle });
    }
    vi.setSystemTime(START + 21 * HOUR);
    await expect(service.post({ title: "one more", deliverAt: START + 60 * 24 * HOUR, source: pickle })).rejects.toMatchObject({ code: "inboxRateLimited" });
  });
});

describe("attachments", () => {
  it("keeps its own copy of each file, which survives the original and goes with the item", async () => {
    const original = path.join(root, "pricing.xlsx");
    await writeFile(original, "table");
    const { item } = await service.post({ title: "요금제 비교", attachments: [original], source: pickle });
    await rm(original);

    expect(item.attachments).toMatchObject([{ name: "pricing.xlsx", size: 5 }]);
    expect(await readFile(item.attachments[0]!.path, "utf8")).toBe("table");

    await service.remove(item.id);
    await expect(readFile(item.attachments[0]!.path)).rejects.toThrow();
    expect(await service.list()).toEqual([]);
  });

  it("refuses a relative path or a missing file before writing anything", async () => {
    await expect(service.post({ title: "a", attachments: ["relative.txt"], source: pickle })).rejects.toMatchObject({ code: "inboxAttachmentInvalid" });
    await expect(service.post({ title: "b", attachments: [path.join(root, "nope.txt")], source: pickle })).rejects.toMatchObject({ code: "inboxAttachmentInvalid" });
    expect(await service.list()).toEqual([]);
  });
});

describe("persistence", () => {
  it("keeps items and their states in picky.db across a restart, and the revision keeps growing", async () => {
    const { item } = await service.post({ title: "남은 것", source: pickle });
    await service.markOpened(item.id);
    const revision = service.snapshot().revision;
    service.stop();
    database.close();

    service = open();
    expect(await service.get(item.id)).toMatchObject({ title: "남은 것", state: "pending", source: pickle });
    await service.setDone(item.id, true);
    expect(service.snapshot().revision).toBeGreaterThan(revision);
  });
});
