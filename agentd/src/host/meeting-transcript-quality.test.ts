/**
 * The unclear-text policy on the shapes a real 77-minute Korean interview produced with Groq's whisper-large-v3 (docs: meeting mode,
 * Whisper repeating its prompt): the title said back, "면담을 통해" looping, "감사합니다" in silence.
 */
import { describe, expect, it } from "vitest";
import type { MeetingSegment } from "../domain/meeting.js";
import { flagUnclearSegments, readableSegments } from "./meeting-transcript-quality.js";

const TITLE = "DX 조직 리더 포지션 세 번째 면담";
const context = { vocabulary: ["김지원"], titles: [TITLE] };
const seg = (startMs: number, endMs: number, text: string, extra: Partial<MeetingSegment> = {}): MeetingSegment => ({ startMs, endMs, text, ...extra });
const suspects = (segments: MeetingSegment[]): boolean[] => segments.map((segment) => segment.suspect === true);

describe("prompt echo", () => {
  it("marks a segment that is the title, or a piece of it, however it is spaced or punctuated", () => {
    const out = flagUnclearSegments([
      seg(0, 3_000, "세 번째 면담"),
      seg(4_000, 6_000, "DX 조직 리더 포지션 세 번째 면담."),
      seg(7_000, 9_000, "리더포지션"),
      seg(10_000, 14_000, "세 번째 면담에서 연봉 이야기를 했어요"),
    ], context);
    expect(suspects(out)).toEqual([true, true, true, false]);
  });

  it("marks an attendee name said back alone, but not a short word that sits inside a longer name", () => {
    const out = flagUnclearSegments([seg(0, 2_000, "김지원"), seg(3_000, 4_000, "지원")], { vocabulary: ["김지원"], titles: [] });
    expect(suspects(out)).toEqual([true, false]);
  });
});

describe("loops", () => {
  it("collapses one phrase repeated to a single copy and marks it", () => {
    const out = flagUnclearSegments([
      seg(0, 5_000, "면담을 통해 면담을 통해 면담을 통해 면담을 통해 면담을 통해 면담을 통해 면담을 통해 면담을 통해"),
      seg(6_000, 9_000, "면담을 통해, 면담을 통해 면담을"),
    ], context);
    expect(out.map((segment) => segment.text)).toEqual(["면담을 통해", "면담을 통해"]);
    expect(suspects(out)).toEqual([true, true]);
  });

  it("leaves ordinary repetition in speech alone", () => {
    const out = flagUnclearSegments([seg(0, 2_000, "아니 아니 그게 아니라"), seg(3_000, 4_000, "네 네"), seg(5_000, 8_000, "그래서 그래서 말씀드린 대로")], context);
    expect(suspects(out)).toEqual([false, false, false]);
    expect(out[1]!.text).toBe("네 네");
  });
});

describe("the same short text in a row", () => {
  it("marks every copy after the first, however far apart they are", () => {
    const out = flagUnclearSegments([
      seg(0, 2_000, "그렇군요"),
      seg(30_000, 31_000, "그렇군요"),
      seg(90_000, 91_000, "그렇군요."),
      seg(120_000, 125_000, "다음 질문으로 넘어갈게요"),
    ], context);
    expect(suspects(out)).toEqual([false, true, true, false]);
  });

  it("does not mark two copies, copies another speaker interrupts, or long sentences", () => {
    const long = "오늘 논의한 내용을 정리해서 다음 주까지 공유드리겠습니다";
    const out = flagUnclearSegments([
      seg(0, 1_000, "네", { speaker: "me" }), seg(1_000, 2_000, "네", { speaker: "me" }),
      seg(3_000, 4_000, "알겠습니다", { speaker: "me" }), seg(4_500, 5_000, "다른 말", { speaker: "them" }), seg(5_500, 6_000, "알겠습니다", { speaker: "me" }),
      seg(7_000, 9_000, long), seg(10_000, 12_000, long), seg(13_000, 15_000, long),
    ], context);
    expect(suspects(out).slice(0, 5)).toEqual([false, false, false, false, false]);
    expect(suspects(out).slice(5)).toEqual([false, false, false]);
  });
});

describe("generic closers", () => {
  it("marks a closer that opens or closes a long silence, not one inside the conversation", () => {
    const out = flagUnclearSegments([
      seg(0, 4_000, "이 포지션에서 가장 기대하시는 부분이 뭔가요"),
      seg(4_500, 5_000, "감사합니다"),
      seg(5_800, 9_000, "저는 팀을 키우는 일이 좋아요"),
      seg(20_000, 21_000, "시청해주셔서 감사합니다"),
      seg(40_000, 44_000, "그럼 마무리하겠습니다"),
      seg(60_000, 61_000, "구독과 좋아요"),
    ], context);
    expect(suspects(out)).toEqual([false, false, false, true, false, true]);
  });

  it("does not take a closer for speech when nothing around it is silent", () => {
    const out = flagUnclearSegments([seg(0, 4_000, "오늘 시간 내주셔서"), seg(4_200, 5_000, "감사합니다")], context);
    expect(suspects(out)).toEqual([false, false]);
  });
});

describe("as a whole", () => {
  it("keeps every segment, orders them, keeps an earlier suspect mark, and gives the same answer when applied again", () => {
    const input = [
      seg(10_000, 12_000, "세 번째 면담"),
      seg(0, 3_000, "안녕하세요", { suspect: true }),
      seg(4_000, 8_000, "면담을 통해 면담을 통해"),
    ];
    const once = flagUnclearSegments(input, context);
    expect(once.map((segment) => segment.startMs)).toEqual([0, 4_000, 10_000]);
    expect(suspects(once)).toEqual([true, true, true]);
    expect(flagUnclearSegments(once, context)).toEqual(once);
    expect(input[2]!.text).toBe("면담을 통해 면담을 통해");
  });

  it("gives a reader only the segments that are not suspect", () => {
    expect(readableSegments([seg(0, 1, "a"), seg(1, 2, "b", { suspect: true })]).map((segment) => segment.text)).toEqual(["a"]);
  });
});
