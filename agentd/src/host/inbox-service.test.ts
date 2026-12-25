import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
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
let store: InboxStore;
let service: InboxService;
let ids: number;

class RecordingClient implements InboxClient {
  snapshots: InboxSnapshot[] = [];
  arrivals: InboxItemSummary[] = [];
  sendInboxSnapshot(snapshot: InboxSnapshot): void { this.snapshots.push(snapshot); }
  sendInboxArrival(item: InboxItemSummary): void { this.arrivals.push(item); }
  get latest(): InboxSnapshot { return this.snapshots.at(-1)!; }
}

function open(moveFolder?: (from: string, to: string) => Promise<void>): InboxService {
  database = new PickyDatabase(path.join(root, "Host", "picky.db"));
  store = new InboxStore(database);
  return new InboxService({
    store,
    attachmentsDir: path.join(root, "Host", "inbox-attachments"),
    idFactory: () => `item-${(ids += 1)}`,
    checkIntervalMs: 15_000,
    ...(moveFolder ? { moveFolder } : {}),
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
  // parity: P23-249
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
    // The production order: the Host delivers first, and the app attaches when it connects.
    service.start();
    await vi.advanceTimersByTimeAsync(0);
    const client = new RecordingClient();
    service.attach(client);

    expect(await service.get(item.id)).toMatchObject({ state: "new", body: "본문", deliverAt: new Date(deliverAt).toISOString(), deliveredAt: new Date(START + 5 * HOUR).toISOString() });
    expect(client.snapshots).toHaveLength(1);
    expect(client.arrivals.map((arrival) => arrival.id)).toEqual([item.id]);
  });

  it("announces arrivals that happened with no client attached once, to the next client, and skips what was handled or deleted since", async () => {
    service.start();
    const kept = (await service.post({ title: "남겨 둔 것", source: pickle })).item;
    const opened = (await service.post({ title: "이미 연 것", source: pickle })).item;
    const removed = (await service.post({ title: "지운 것", source: pickle })).item;
    const scheduled = (await service.post({ title: "예약", deliverAt: START + HOUR, source: pickle })).item;
    await service.markOpened(opened.id);
    await service.remove(removed.id);
    await vi.advanceTimersByTimeAsync(HOUR);

    const first = new RecordingClient();
    service.attach(first);
    expect(first.arrivals.map((arrival) => arrival.id)).toEqual([kept.id, scheduled.id]);
    service.detach(first);

    const second = new RecordingClient();
    service.attach(second);
    expect(second.arrivals).toEqual([]);
  });

  it("tells an arrivals observer only what arrives while it listens, and keeps arrivals for the app while only an observer listens", async () => {
    service.start();
    const before = (await service.post({ title: "게이트웨이가 오기 전", source: pickle })).item;
    const gateway: InboxItemSummary[] = [];
    const observer = { sendInboxArrival: (item: InboxItemSummary) => { gateway.push(item); } };
    service.observe(observer);
    const during = (await service.post({ title: "게이트웨이가 듣는 동안", source: pickle })).item;
    // The observer gets no replay of what arrived before it came, and nothing is taken from the app's replay.
    expect(gateway.map((item) => item.id)).toEqual([during.id]);
    expect(gateway[0]).not.toHaveProperty("body");

    const app = new RecordingClient();
    service.attach(app);
    expect(app.arrivals.map((arrival) => arrival.id)).toEqual([before.id, during.id]);
    expect(gateway.map((item) => item.id)).toEqual([during.id]);

    service.unobserve(observer);
    const after = (await service.post({ title: "게이트웨이가 떠난 뒤", source: pickle })).item;
    expect(gateway.map((item) => item.id)).toEqual([during.id]);
    expect(app.arrivals.at(-1)?.id).toBe(after.id);
  });

  it("keeps only the twenty latest unannounced arrivals", async () => {
    service.start();
    const posted: string[] = [];
    for (let n = 0; n < 25; n += 1) posted.push((await service.post({ title: `메일 ${n}`, source: { kind: "cli", label: `source-${n}` } })).item.id);

    const client = new RecordingClient();
    service.attach(client);
    expect(client.arrivals.map((arrival) => arrival.id)).toEqual(posted.slice(-20));
  });

  it("keeps delivering the other due items, and tries the failed one again, when one save fails", async () => {
    service.start();
    const first = (await service.post({ title: "먼저", deliverAt: START + HOUR, source: pickle })).item;
    const second = (await service.post({ title: "함께", deliverAt: START + HOUR, source: { kind: "cli", label: "other" } })).item;
    const save = store.save.bind(store);
    let failed = false;
    vi.spyOn(store, "save").mockImplementation((record, options) => {
      if (record.id === first.id && !failed) { failed = true; throw new Error("disk is busy"); }
      return save(record, options);
    });

    await vi.advanceTimersByTimeAsync(HOUR);
    expect(failed).toBe(true);
    expect((await service.get(first.id)).state).toBe("scheduled");
    expect((await service.get(second.id)).state).toBe("new");

    await vi.advanceTimersByTimeAsync(15_000);
    expect((await service.get(first.id)).state).toBe("new");
  });

  it("keeps the clock running after the check itself fails", async () => {
    service.start();
    const { item } = await service.post({ title: "한 번 실패해도", deliverAt: START + HOUR, source: pickle });
    const due = store.due.bind(store);
    let failed = false;
    vi.spyOn(store, "due").mockImplementation((now) => {
      if (now >= START + HOUR && !failed) { failed = true; throw new Error("db locked"); }
      return due(now);
    });

    await vi.advanceTimersByTimeAsync(HOUR);
    expect(failed).toBe(true);
    expect((await service.get(item.id)).state).toBe("scheduled");
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await service.get(item.id)).state).toBe("new");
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
  // parity: P23-248
  it("goes new, pending when opened, done when handled, and back to pending when undone", async () => {
    const { item } = await service.post({ title: "설계 결정 정리", source: pickle });

    expect((await service.markOpened(item.id)).state).toBe("pending");
    expect((await service.setDone(item.id, true)).state).toBe("done");
    expect((await service.setDone(item.id, false)).state).toBe("pending");
    await expect(service.markOpened("missing")).rejects.toMatchObject({ code: "inboxNotFound" });
  });

  it("handles a scheduled item before its time without announcing it, so it does not arrive later", async () => {
    const client = new RecordingClient();
    service.attach(client);
    service.start();
    const { item } = await service.post({ title: "later", deliverAt: START + HOUR, source: pickle });
    await expect(service.setDone(item.id, false)).rejects.toBeInstanceOf(InboxError);

    const handled = await service.setDone(item.id, true);
    expect(handled).toMatchObject({ state: "done", deliveredAt: new Date(START).toISOString() });
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect((await service.get(item.id)).state).toBe("done");
    expect(client.arrivals).toEqual([]);
    expect(client.latest.items.map((summary) => [summary.id, summary.state])).toEqual([[item.id, "done"]]);
  });
});

describe("settling a source's kept completions", () => {
  it("handles the arrived ones and leaves one the user sent back to the schedule meanwhile", async () => {
    service.start();
    const first = await service.post({ title: "done 1", key: "pickle-completion:1", source: pickle });
    const second = await service.post({ title: "done 2", key: "pickle-completion:2", source: pickle });

    // Queued before the ids are read; the user's change is queued before the settling changes.
    const settling = service.settleKeyPrefix(pickle, "pickle-completion:");
    const later = START + 24 * HOUR;
    const moved = service.reschedule(second.item.id, { deliverAt: later });

    expect(await settling).toBe(1);
    expect((await moved).state).toBe("scheduled");
    expect((await service.get(first.item.id)).state).toBe("done");
    expect(await service.get(second.item.id)).toMatchObject({ state: "scheduled", deliverAt: new Date(later).toISOString() });
  });
});

describe("keys and limits", () => {
  const weeklyJob: InboxSource = { kind: "cron", cronJobId: "weekly-deps" };

  // parity: P23-252
  it("replaces the scheduled item a source posted with the same key, without counting another post", async () => {
    const first = await service.post({ title: "주간 리포트", body: "v1", key: "weekly", deliverAt: START + HOUR, source: weeklyJob });
    const second = await service.post({ title: "주간 리포트", body: "v2", key: "weekly", deliverAt: START + 2 * HOUR, source: weeklyJob });

    expect(second.replaced).toBe(true);
    expect(second.item).toMatchObject({ id: first.item.id, body: "v2", state: "scheduled", updates: 1, topic: first.item.topic });
    expect(await service.list()).toHaveLength(1);
  });

  // parity: P23-252
  it("keeps an item that arrived as it was and adds the next post with its key as a new item on the same topic", async () => {
    const first = await service.post({ title: "주간 리포트", body: "v1", key: "weekly", source: weeklyJob });
    await service.setDone(first.item.id, true);
    const second = await service.post({ title: "주간 리포트", body: "v2", key: "weekly", source: weeklyJob });

    expect(second.replaced).toBe(false);
    expect(second.item).toMatchObject({ state: "new", body: "v2", updates: 0 });
    expect(second.item.id).not.toBe(first.item.id);
    expect(await service.get(first.item.id)).toMatchObject({ body: "v1", state: "done" });
    expect(second.item.topic).toBeDefined();
    expect(second.item.topic).toBe(first.item.topic);

    const otherSource = await service.post({ title: "주간 리포트", key: "weekly", source: { kind: "cron", cronJobId: "other-job" } });
    const noKey = await service.post({ title: "주간 리포트", source: weeklyJob });
    expect(otherSource.item.topic).not.toBe(first.item.topic);
    expect(noKey.item.topic).toBeUndefined();
  });

  it("does not replace an item that arrived and was sent back to the schedule", async () => {
    const first = await service.post({ title: "배포 후 팔로업", body: "v1", key: "followup", source: pickle });
    await service.reschedule(first.item.id, { deliverAt: START + HOUR });

    const second = await service.post({ title: "배포 후 팔로업", body: "v2", key: "followup", deliverAt: START + 2 * HOUR, source: pickle });

    expect(second.replaced).toBe(false);
    expect(await service.get(first.item.id)).toMatchObject({ body: "v1", state: "scheduled" });
    expect(second.item.topic).toBe(first.item.topic);
  });

  it("posts one item per key with postOnce, in any state, and does not count it toward the source's own limit", async () => {
    for (let n = 0; n < 60; n += 1) await service.post({ title: `item ${n}`, source: pickle });

    const first = await service.postOnce({ title: "결제 모듈 리팩터 끝났어요", key: "pickle-completion:s-pay:4", source: pickle });
    await service.setDone(first!.item.id, true);
    const again = await service.postOnce({ title: "결제 모듈 리팩터 끝났어요", key: "pickle-completion:s-pay:4", source: pickle });

    expect(first?.item).toMatchObject({ title: "결제 모듈 리팩터 끝났어요", state: "new" });
    expect(again).toBeUndefined();
    // The Pickle's own sixty were not joined by Picky's post: the hour's window still refuses only the Pickle's sixty-first.
    await expect(service.post({ title: "sixty-first", source: pickle })).rejects.toMatchObject({ code: "inboxRateLimited" });
  });

  it("allows sixty new items per source an hour, then only replacements, and frees the source after the hour", async () => {
    for (let n = 0; n < 60; n += 1) await service.post({ title: `item ${n}`, key: `k${n}`, ...(n === 0 ? { deliverAt: START + HOUR } : {}), source: pickle });
    await expect(service.post({ title: "sixty-first", source: pickle })).rejects.toMatchObject({ code: "inboxRateLimited" });
    await expect(service.post({ title: "item 0 updated", key: "k0", deliverAt: START + HOUR, source: pickle })).resolves.toMatchObject({ replaced: true });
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

describe("a post sent again after its answer was lost (requestKey)", () => {
  const phone: InboxSource = { kind: "remote", label: "Galaxy Fold" };

  it("adds one item and answers the repeat with the first post's item, its files and time included, even while the first is still copying", async () => {
    const photo = path.join(root, "receipt.png");
    await writeFile(photo, "png");
    const first = service.post({ title: "Pay the invoice", deliverAt: START + HOUR, attachments: [photo], requestKey: "phone-1/k1", source: phone });
    // The retry left before the first answer: "in an hour" was worked out again a minute later.
    const repeat = service.post({ title: "Pay the invoice", deliverAt: START + HOUR + MINUTE, attachments: [photo], requestKey: "phone-1/k1", source: phone });
    const [a, b] = await Promise.all([first, repeat]);
    const later = await service.post({ title: "Pay the invoice", deliverAt: START + HOUR + 2 * MINUTE, attachments: [photo], requestKey: "phone-1/k1", source: phone });

    expect(a.repeated).toBeUndefined();
    expect(b).toEqual({ ...a, repeated: true });
    expect(later).toEqual({ ...a, repeated: true });
    expect(a.item).toMatchObject({ deliverAt: new Date(START + HOUR).toISOString(), attachments: [{ name: "receipt.png" }] });
    expect((await service.list()).map((item) => item.id)).toEqual([a.item.id]);
  });

  it("keeps 500 answers and evicts the oldest on the next distinct key, not on a retry", async () => {
    // Spread posts across phones to stay below the per-source hourly limit.
    const post = (n: number) => service.post({ title: `Note ${n}`, requestKey: `key-${n}`, source: { kind: "remote", label: `phone-${n % 20}` } });
    const first = await post(0);
    const second = await post(1);
    for (let n = 2; n < 500; n++) await post(n);
    expect((await post(0)).item.id).toBe(first.item.id);
    const newest = await post(500);
    expect((await post(1)).item.id).toBe(second.item.id);
    expect((await post(500)).item.id).toBe(newest.item.id);
    expect((await post(0)).item.id).not.toBe(first.item.id);
  });

  it("expires one hour from the first post, even after a last-minute retry", async () => {
    const request = { title: "Reminder", requestKey: "phone-1/expiry", source: phone };
    const first = await service.post(request);
    vi.setSystemTime(START + HOUR - 1);
    expect((await service.post(request)).item.id).toBe(first.item.id);
    vi.setSystemTime(START + HOUR);
    expect((await service.post(request)).item.id).not.toBe(first.item.id);
  });

  it("treats a key as new after a failed post, from another source, and treats a post without a key as always new", async () => {
    await expect(service.post({ title: "  ", requestKey: "phone-1/k2", source: phone })).rejects.toMatchObject({ code: "inboxInvalid" });
    const fixed = await service.post({ title: "Fixed title", requestKey: "phone-1/k2", source: phone });
    const otherSource = await service.post({ title: "Fixed title", requestKey: "phone-1/k2", source: { kind: "remote", label: "iPad" } });
    const noKey = [await service.post({ title: "No key", source: phone }), await service.post({ title: "No key", source: phone })];
    const ids = new Set([fixed, otherSource, ...noKey].map((result) => result.item.id));
    expect(ids.size).toBe(4);
    expect(await service.list()).toHaveLength(4);
  });
});

describe("attachments", () => {
  // parity: P23-254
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

  it("keeps the files of the scheduled item a same-key post replaces when the new post cannot be saved, and swaps them when it can", async () => {
    const first = path.join(root, "first.txt");
    const second = path.join(root, "second.txt");
    await writeFile(first, "one");
    await writeFile(second, "two");
    const attachmentsDir = path.join(root, "Host", "inbox-attachments");
    const { item } = await service.post({ title: "보고서", key: "report", attachments: [first], deliverAt: START + HOUR, source: pickle });
    vi.spyOn(store, "save").mockImplementationOnce(() => { throw new Error("disk is full"); });

    await expect(service.post({ title: "보고서", key: "report", attachments: [second], deliverAt: START + HOUR, source: pickle })).rejects.toMatchObject({ code: "inboxWriteFailed" });
    expect(await readFile(item.attachments[0]!.path, "utf8")).toBe("one");
    expect(await readdir(attachmentsDir)).toEqual([item.id]);

    const { item: replaced } = await service.post({ title: "보고서", key: "report", attachments: [second], deliverAt: START + HOUR, source: pickle });
    expect(replaced.id).toBe(item.id);
    expect(replaced.attachments).toMatchObject([{ name: "second.txt" }]);
    expect(await readFile(replaced.attachments[0]!.path, "utf8")).toBe("two");
    expect(await readdir(path.join(attachmentsDir, item.id))).toEqual(["second.txt"]);
    expect(await readdir(attachmentsDir)).toEqual([item.id]);

    await service.post({ title: "보고서", key: "report", deliverAt: START + HOUR, source: pickle });
    expect(await readdir(attachmentsDir)).toEqual([]);
  });

  it("keeps the earlier record and files when the new files cannot be moved in place, and the post fails", async () => {
    const first = path.join(root, "first.txt");
    const second = path.join(root, "second.txt");
    await writeFile(first, "one");
    await writeFile(second, "two");
    const attachmentsDir = path.join(root, "Host", "inbox-attachments");
    const { item } = await service.post({ title: "보고서", key: "report", attachments: [first], deliverAt: START + HOUR, source: pickle });
    // The earlier folder is set aside first (move 1); the move of the new files into its place (move 2) is the one that fails.
    let moves = 0;
    service.stop();
    database.close();
    service = open(async (from, to) => {
      moves += 1;
      if (moves === 2) throw new Error("disk went away");
      await rename(from, to);
    });

    await expect(service.post({ title: "새 제목", key: "report", attachments: [second], deliverAt: START + HOUR, source: pickle })).rejects.toMatchObject({ code: "inboxAttachmentInvalid" });
    expect((await service.get(item.id)).title).toBe("보고서");
    expect(await readFile(item.attachments[0]!.path, "utf8")).toBe("one");
    expect(await readdir(attachmentsDir)).toEqual([item.id]);
  });

  it("clears folders a crashed post left behind when it starts, and leaves the items' own folders", async () => {
    const original = path.join(root, "keep.txt");
    await writeFile(original, "keep");
    const { item } = await service.post({ title: "남길 것", attachments: [original], source: pickle });
    const attachmentsDir = path.join(root, "Host", "inbox-attachments");
    await mkdir(path.join(attachmentsDir, `${item.id}.tmp-1a2b3c4d`), { recursive: true });
    await mkdir(path.join(attachmentsDir, `${item.id}.old-0f0f0f0f`), { recursive: true });

    service.start();
    await service.list();

    expect(await readdir(attachmentsDir)).toEqual([item.id]);
    expect(await readFile(item.attachments[0]!.path, "utf8")).toBe("keep");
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
