/**
 * A meeting's materials (docs/meeting-mode-plan.md 4.1.2), through the Host's command surface on a real `picky.db`: links written in
 * the memo and the context become materials and are read, the user adds and writes others, and the briefing and the notes get them.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MeetingBriefer, MeetingBriefingRequest, MeetingBriefingResult, MeetingDetail, MeetingSummarizer, MeetingSummaryRequest, MeetingSummaryResult } from "../domain/meeting.js";
import type { MeetingMaterial, MeetingMaterialReader, MeetingMaterialReadRequest, MeetingMaterialReadResult } from "../domain/meeting-material.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import { InboxService } from "./inbox-service.js";
import { InboxStore } from "./inbox-store.js";
import { MeetingCommandSchema } from "./meeting-protocol.js";
import { MeetingError, MeetingService, type MeetingCommandResult } from "./meeting-service.js";
import { MeetingStore } from "./meeting-store.js";
import { PickyDatabase } from "./picky-db.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse("2026-11-13T01:00:00.000Z");
const at = (offsetMs: number): string => new Date(NOW + offsetMs).toISOString();

const NOTION = "https://www.notion.so/team/2026-pricing-v3-1a2b3c4d";
const SLACK = "https://example.slack.com/archives/C04PRICING/p1794300000123456";
const JIRA = "https://example.atlassian.net/browse/PAY-481";

/** Answers when the test says so, as a Task that takes minutes would. A link with no answer waiting stays `reading`. */
class FakeReader implements MeetingMaterialReader {
  readonly requests: MeetingMaterialReadRequest[] = [];
  private readonly waiting = new Map<string, Array<{ resolve: (result: MeetingMaterialReadResult) => void; reject: (error: Error) => void }>>();
  read(request: MeetingMaterialReadRequest, signal?: AbortSignal): Promise<MeetingMaterialReadResult> {
    this.requests.push(request);
    return new Promise((resolve, reject) => {
      this.waiting.set(request.url, [...(this.waiting.get(request.url) ?? []), { resolve, reject }]);
      signal?.addEventListener("abort", () => reject(new Error("cancelled")));
    });
  }
  private async next(url: string) {
    await expect.poll(() => this.waiting.get(url)?.length ?? 0).toBeGreaterThan(0);
    return this.waiting.get(url)!.shift()!;
  }
  async answer(url: string, result: MeetingMaterialReadResult): Promise<void> {
    (await this.next(url)).resolve(result);
  }
  async fail(url: string, message: string): Promise<void> {
    (await this.next(url)).reject(new Error(message));
  }
  urls(): string[] {
    return this.requests.map((request) => request.url);
  }
}

class FakeBriefer implements MeetingBriefer {
  readonly requests: MeetingBriefingRequest[] = [];
  sources: MeetingBriefingResult["sources"];
  async brief(request: MeetingBriefingRequest): Promise<MeetingBriefingResult> {
    this.requests.push(request);
    return { body: `${request.title} 브리핑 ${this.requests.length}`, ...(this.sources ? { sources: this.sources } : {}) };
  }
}

class FakeSummarizer implements MeetingSummarizer {
  readonly requests: MeetingSummaryRequest[] = [];
  async summarize(request: MeetingSummaryRequest): Promise<MeetingSummaryResult> {
    this.requests.push(request);
    return { summary: "정리", decisions: [], actions: [] };
  }
}

let root: string;
let database: PickyDatabase;
let inbox: InboxService;
let reader: FakeReader;
let briefer: FakeBriefer;
let summarizer: FakeSummarizer;
let service: MeetingService;
let nowMs: number;
let ids: number;

function build(options: { withReader?: boolean } = {}): MeetingService {
  return new MeetingService({
    store: new MeetingStore(database),
    rootDir: path.join(root, "Host", "meetings"),
    summarizer,
    mailbox: inbox,
    pickles: { defaultCwd: () => "/Users/me/work", create: () => Promise.reject(new Error("no Pickles in these tests")) },
    briefer,
    ...(options.withReader === false ? {} : { materialReader: reader }),
    materialResumeDelayMs: 5,
    now: () => nowMs,
    checkIntervalMs: 5,
  });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-meeting-materials-"));
  nowMs = NOW;
  ids = 0;
  database = new PickyDatabase(path.join(root, "Host", "picky.db"));
  inbox = new InboxService({ store: new InboxStore(database), attachmentsDir: path.join(root, "Host", "inbox-attachments"), now: () => nowMs });
  reader = new FakeReader();
  briefer = new FakeBriefer();
  summarizer = new FakeSummarizer();
  service = build();
});

afterEach(async () => {
  service.stop();
  inbox.stop();
  database.close();
  await rm(root, { recursive: true, force: true });
});

const call = (type: string, fields: object = {}): Promise<MeetingCommandResult> => {
  ids += 1;
  return service.handle(MeetingCommandSchema.parse({ id: `c${ids}`, protocolVersion: PROTOCOL_VERSION, type, ...fields }), {});
};
async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof MeetingError) return error.code;
    throw error;
  }
  return "no error";
}
const detail = async (meetingId: string): Promise<MeetingDetail> => (await call("getMeeting", { meetingId })).meeting!;
const materials = async (meetingId: string): Promise<MeetingMaterial[]> => (await detail(meetingId)).materials;
const byUrl = async (meetingId: string, url: string): Promise<MeetingMaterial> => (await materials(meetingId)).find((material) => material.url === url)!;

/** An upcoming meeting with one guest, an hour away. */
async function planned(title = "가격 정책 회의"): Promise<MeetingDetail> {
  const event = { title, start: at(HOUR), end: at(2 * HOUR), attendees: [{ name: "나", self: true }, { name: "마야" }], origin: "google", ref: `google:event-${(ids += 1)}` };
  return (await call("planMeeting", { event })).meeting!;
}

describe("links in the memo and the context", () => {
  // parity: P11-098
  it("become materials by themselves, are read with the meeting named, and keep the title and text the reader gave", async () => {
    const meeting = await planned();
    const saved = (await call("setMeetingMemo", { meetingId: meeting.id, text: `- 인상안 ${NOTION}\n- 지난주 논의 ${SLACK}` })).meeting!;

    // The command answers at once, with the links waiting to be read under a name made from the link.
    expect(saved.materials).toMatchObject([
      { origin: "memo", url: NOTION, title: "notion.so/team/2026-pricing-v3-1a2b3c4d", state: "reading" },
      { origin: "memo", url: SLACK, state: "reading" },
    ]);
    await expect.poll(() => reader.urls()).toEqual([NOTION, SLACK]);
    expect(reader.requests[0]).toEqual({ meetingId: meeting.id, url: NOTION, title: "가격 정책 회의", attendees: ["마야"] });

    nowMs += 2 * MINUTE;
    await reader.answer(NOTION, { title: "2026 가격 인상안 v3", text: "- 연간 요금제 12% 인상" });
    await expect.poll(async () => (await byUrl(meeting.id, NOTION)).state).toBe("read");
    expect(await byUrl(meeting.id, NOTION)).toMatchObject({ title: "2026 가격 인상안 v3", text: "- 연간 요금제 12% 인상", textBy: "picky", readAt: at(2 * MINUTE) });
    expect(await byUrl(meeting.id, SLACK)).toMatchObject({ state: "reading" });
  });

  // parity: P23-273
  it("say why when a link could not be read, whatever its source, and when the primary could not be asked", async () => {
    const meeting = await planned();
    await call("setMeetingContext", { meetingId: meeting.id, text: `이슈 ${JIRA}, 스레드 ${SLACK}` });
    await reader.answer(JIRA, { failure: "noTool" });
    await reader.fail(SLACK, "The primary is not reachable, so the link cannot be read now.");
    await expect.poll(async () => (await materials(meeting.id)).map((material) => [material.origin, material.state, material.failure])).toEqual([
      ["context", "failed", "noTool"],
      ["context", "failed", "failed"],
    ]);

    // A Host with no reader at all says the same instead of leaving the link reading forever.
    service.stop();
    service = build({ withReader: false });
    await call("addMeetingMaterial", { meetingId: meeting.id, content: NOTION });
    await expect.poll(async () => (await byUrl(meeting.id, NOTION)).failure).toBe("failed");
  });

  // parity: P11-098
  it("leave when the link is deleted from its document, move with it to the other one, and are not read twice", async () => {
    const meeting = await planned();
    await call("setMeetingMemo", { meetingId: meeting.id, text: `${NOTION}\n${SLACK}` });
    await reader.answer(NOTION, { title: "인상안", text: "12%" });
    await expect.poll(async () => (await byUrl(meeting.id, NOTION)).state).toBe("read");

    // The Slack link moves to the context, the Notion link stays, and a line is added: nothing is read again.
    await call("setMeetingContext", { meetingId: meeting.id, text: SLACK });
    await call("setMeetingMemo", { meetingId: meeting.id, text: `${NOTION}\n- 할인율 물어보기` });
    expect((await materials(meeting.id)).map((material) => [material.url, material.origin, material.state])).toEqual([[NOTION, "memo", "read"], [SLACK, "context", "reading"]]);
    expect(reader.urls()).toEqual([NOTION, SLACK]);

    // Deleted from the memo: the material is gone, and so is what Picky kept of it.
    await call("setMeetingMemo", { meetingId: meeting.id, text: "- 할인율 물어보기" });
    expect((await materials(meeting.id)).map((material) => material.url)).toEqual([SLACK]);
    // The read that was still under way for a link is dropped when its answer comes after the link left.
    await call("setMeetingContext", { meetingId: meeting.id, text: "" });
    await reader.answer(SLACK, { title: "늦은 답", text: "버려져야 함" }).catch(() => {});
    expect(await materials(meeting.id)).toEqual([]);
  });

  // parity: P23-273
  it("cannot be removed from the materials, only from the document", async () => {
    const meeting = await planned();
    await call("setMeetingMemo", { meetingId: meeting.id, text: NOTION });
    const [material] = await materials(meeting.id);
    expect(await code(call("removeMeetingMaterial", { meetingId: meeting.id, materialId: material!.id }))).toBe("meetingWrongState");
    expect(await materials(meeting.id)).toHaveLength(1);
  });

  it("are read again after a Host that stopped in between starts, and an upcoming meeting's memo links are picked up then", async () => {
    const meeting = await planned();
    await call("setMeetingMemo", { meetingId: meeting.id, text: NOTION });
    await expect.poll(() => reader.urls()).toEqual([NOTION]);
    // A memo saved by a Host from before materials existed: the link is in the text and no material stands for it.
    const other = await planned("주간 싱크");
    new MeetingStore(database).updateMeeting(other.id, { memo: `- ${JIRA}` });

    service.stop();
    reader = new FakeReader();
    service = build();
    service.start();

    await expect.poll(() => reader.urls().sort()).toEqual([JIRA, NOTION].sort());
    await reader.answer(NOTION, { title: "인상안", text: "12%" });
    await expect.poll(async () => (await byUrl(meeting.id, NOTION)).state).toBe("read");
    expect(await byUrl(other.id, JIRA)).toMatchObject({ origin: "memo", state: "reading" });
  });
});

describe("materials the user adds", () => {
  // parity: P23-273
  it("are a link to read when the content is one link, and otherwise a text kept as written under its first line or a given name", async () => {
    const meeting = await planned();
    const linked = (await call("addMeetingMaterial", { meetingId: meeting.id, content: `  ${JIRA}  ` })).meeting!;
    expect(linked.materials).toMatchObject([{ origin: "added", url: JIRA, state: "reading" }]);

    await call("addMeetingMaterial", { meetingId: meeting.id, content: "## Altos 계약 조건\n- 갱신일 2027-01-15\n- 참고 https://example.com/terms" });
    const named = (await call("addMeetingMaterial", { meetingId: meeting.id, content: "약정 기간 중 인상은 연 5% 이내", title: "인상 제한" })).meeting!;
    expect(named.materials.slice(1)).toMatchObject([
      { origin: "added", title: "Altos 계약 조건", state: "read", text: "## Altos 계약 조건\n- 갱신일 2027-01-15\n- 참고 https://example.com/terms", textBy: "user" },
      { origin: "added", title: "인상 제한", state: "read", text: "약정 기간 중 인상은 연 5% 이내", textBy: "user" },
    ]);
    expect(named.materials[1]).not.toHaveProperty("url");

    // The same link again is the material that is already there, and it is read once.
    expect((await call("addMeetingMaterial", { meetingId: meeting.id, content: JIRA })).meeting!.materials).toHaveLength(3);
    expect(reader.urls()).toEqual([JIRA]);
  });

  // parity: P17-174, P23-273
  it("can be removed, read again, and given a text of the user's own in place of a link that could not be read", async () => {
    const meeting = await planned();
    await call("addMeetingMaterial", { meetingId: meeting.id, content: JIRA });
    const material = (await materials(meeting.id))[0]!;
    await reader.answer(JIRA, { failure: "noAccess" });
    await expect.poll(async () => (await byUrl(meeting.id, JIRA)).state).toBe("failed");

    // Reading again asks once more and clears the reason while it reads.
    const rereading = (await call("rereadMeetingMaterial", { meetingId: meeting.id, materialId: material.id })).meeting!.materials[0]!;
    expect(rereading).toMatchObject({ state: "reading" });
    expect(rereading).not.toHaveProperty("failure");
    await expect.poll(() => reader.urls()).toEqual([JIRA, JIRA]);

    // The user pastes the content instead: the link is kept, the text is theirs, and the read under way no longer counts.
    const pasted = (await call("setMeetingMaterialText", { meetingId: meeting.id, materialId: material.id, text: "할인율 15% → 10%", title: "PAY-481" })).meeting!.materials[0]!;
    expect(pasted).toMatchObject({ url: JIRA, title: "PAY-481", state: "read", text: "할인율 15% → 10%", textBy: "user" });
    await reader.answer(JIRA, { title: "늦은 답", text: "버려져야 함" }).catch(() => {});
    expect(await byUrl(meeting.id, JIRA)).toMatchObject({ title: "PAY-481", text: "할인율 15% → 10%" });
    // A text the user wrote is not read over.
    expect(await code(call("rereadMeetingMaterial", { meetingId: meeting.id, materialId: material.id }))).toBe("meetingWrongState");

    await call("removeMeetingMaterial", { meetingId: meeting.id, materialId: material.id });
    expect(await materials(meeting.id)).toEqual([]);
    expect(await code(call("removeMeetingMaterial", { meetingId: meeting.id, materialId: material.id }))).toBe("meetingNotFound");
  });

  it("are refused past twenty, and a material of another meeting is not found", async () => {
    const meeting = await planned();
    const other = await planned("주간 싱크");
    for (let index = 0; index < 20; index += 1) await call("addMeetingMaterial", { meetingId: meeting.id, content: `자료 ${index}` });
    expect(await code(call("addMeetingMaterial", { meetingId: meeting.id, content: "하나 더" }))).toBe("meetingInvalid");
    // Links in the memo past the limit stay plain text.
    await call("setMeetingMemo", { meetingId: meeting.id, text: NOTION });
    expect(await materials(meeting.id)).toHaveLength(20);

    const foreign = (await materials(meeting.id))[0]!;
    expect(await code(call("setMeetingMaterialText", { meetingId: other.id, materialId: foreign.id, text: "x" }))).toBe("meetingNotFound");
  });

  it("go with their meeting when it is deleted", async () => {
    const meeting = await planned();
    await call("addMeetingMaterial", { meetingId: meeting.id, content: "계약 조건" });
    await call("cancelPlannedMeeting", { meetingId: meeting.id });
    expect(database.db.prepare("SELECT COUNT(*) AS n FROM meeting_materials").get()).toEqual({ n: 0 });
  });
});

describe("what reads the materials", () => {
  it("gives the briefing the read materials with their text and the unread links without, and keeps the documents the briefing found", async () => {
    const meeting = await planned();
    await call("setMeetingMemo", { meetingId: meeting.id, text: `${NOTION}\n${SLACK}` });
    await reader.answer(NOTION, { title: "2026 가격 인상안 v3", text: "- 연간 요금제 12% 인상" });
    await expect.poll(async () => (await byUrl(meeting.id, NOTION)).state).toBe("read");
    briefer.sources = [
      { url: "https://www.notion.so/team/pricing-faq", title: "가격 정책 FAQ", text: "인상 공지는 30일 전에 메일로 보냄" },
      // One the meeting already has is not added a second time.
      { url: NOTION, title: "같은 문서", text: "다시" },
    ];

    await call("writeMeetingBriefing", { meetingId: meeting.id, wait: true });

    expect(briefer.requests[0]!.materials).toEqual([
      { title: "2026 가격 인상안 v3", url: NOTION, text: "- 연간 요금제 12% 인상" },
      { title: "example.slack.com/archives/C04PRICING/p1794300000123456", url: SLACK },
    ]);
    expect((await materials(meeting.id)).map((material) => [material.origin, material.title, material.state])).toEqual([
      ["memo", "2026 가격 인상안 v3", "read"],
      ["memo", "example.slack.com/archives/C04PRICING/p1794300000123456", "reading"],
      ["briefing", "가격 정책 FAQ", "read"],
    ]);
    // What the briefing found can be removed, unlike a link in the memo.
    const found = (await materials(meeting.id))[2]!;
    await call("removeMeetingMaterial", { meetingId: meeting.id, materialId: found.id });
    expect(await materials(meeting.id)).toHaveLength(2);
  });

  it("writes a briefing again a minute after a material is read or changed, and not for the documents the briefing itself found", async () => {
    const meeting = await planned();
    nowMs = NOW + 40 * MINUTE;
    await call("writeMeetingBriefing", { meetingId: meeting.id, wait: true });
    const sync = async (): Promise<void> => { await call("syncMeetingCalendar").catch(() => {}); };

    await call("addMeetingMaterial", { meetingId: meeting.id, content: JIRA });
    nowMs += 2 * MINUTE;
    await sync();
    // A link that is only waiting to be read is no reason yet.
    expect(briefer.requests).toHaveLength(1);

    await reader.answer(JIRA, { title: "PAY-481", text: "할인율 15% → 10%" });
    await expect.poll(async () => (await byUrl(meeting.id, JIRA)).state).toBe("read");
    nowMs += 61_000;
    briefer.sources = [{ url: "https://www.notion.so/team/pricing-faq", title: "가격 정책 FAQ", text: "30일 전 공지" }];
    await sync();
    expect(briefer.requests).toHaveLength(2);
    expect(briefer.requests[1]!.materials).toEqual([{ title: "PAY-481", url: JIRA, text: "할인율 15% → 10%" }]);

    // The second briefing brought a document of its own: that is not a change to answer with a third.
    expect(await materials(meeting.id)).toHaveLength(2);
    nowMs += 2 * MINUTE;
    await sync();
    expect(briefer.requests).toHaveLength(2);
  });

  it("gives the notes the materials that have a text, and leaves out a link that was not read", async () => {
    const store = new MeetingStore(database);
    store.insertMeeting({
      id: "m_done", title: "가격 정책 회의", titleSet: true, source: "recorded", status: "ready", generation: 1, startedAt: NOW - HOUR, bytes: 0, interrupted: false,
      awaitingCapture: false, nextActionNumber: 1, autoRecord: false, notesUnread: false, visibleRunId: "run-1", createdAt: NOW - HOUR, updatedAt: NOW,
    });
    store.insertRun({ id: "run-1", meetingId: "m_done", transcriber: "apple", state: "done", createdAt: NOW - HOUR, finishedAt: NOW });
    store.insertSegments("run-1", [{ startMs: 5_000, endMs: 9_000, speaker: "me", text: "연간 요금제는 인상안대로 갑시다." }]);
    await call("addMeetingMaterial", { meetingId: "m_done", content: "갱신일 2027-01-15", title: "계약 조건" });
    await call("addMeetingMaterial", { meetingId: "m_done", content: JIRA });

    await call("summarizeMeeting", { meetingId: "m_done" });

    await expect.poll(() => summarizer.requests.length).toBe(1);
    expect(summarizer.requests[0]!.materials).toEqual([{ title: "계약 조건", text: "갱신일 2027-01-15" }]);
  });
});
