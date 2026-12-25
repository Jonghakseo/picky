import { describe, expect, it } from "vitest";
import type { TrackSpeaker, TranscribedLine } from "./types";
import { attributeVoices } from "./voice-attribution";

type Piece = [startMs: number, endMs: number, text: string];
const line = (speaker: TrackSpeaker | undefined, ...pieces: Piece[]): TranscribedLine => ({
  startMs: pieces[0]![0], endMs: pieces.at(-1)![1], ...(speaker ? { speaker } : {}), suspect: false,
  text: pieces.map(([, , text]) => text).join(""), words: pieces.map(([startMs, endMs, text]) => ({ startMs, endMs, text })),
});
const turn = (startMs: number, endMs: number, voice: number) => ({ startMs, endMs, voice });
const read = (lines: readonly TranscribedLine[]) => lines.map(({ startMs, speaker, voice, text }) => `${startMs} ${speaker ?? "-"} ${voice ?? "-"} ${text}`);

// `PickyMeetingDiarizationTests`, and the rules it leaves to the comparison with Swift.
describe("voices on a transcript", () => {
  // parity: P18-038, P18-042, P18-043
  it("split a line where they change and are numbered as first heard, in a room without a user", () => {
    const lines = [
      line("me", [0, 1_500, "오늘"], [1_500, 3_000, " 안건은"], [3_000, 5_000, " 두 가지예요."], [5_200, 6_000, " 질문"], [6_000, 7_500, " 있어요?"]),
      line("me", [8_000, 11_000, "네 있어요."]),
    ];
    expect(read(attributeVoices([turn(0, 5_100, 17), turn(5_100, 7_600, 4), turn(7_900, 11_000, 9)], lines))).toEqual(["0 me 1 오늘 안건은 두 가지예요.", "5200 me 2 질문 있어요?", "8000 me 3 네 있어요."]);
  });

  // parity: P18-038
  it("do not cut a sentence for a word of crosstalk", () => {
    const lines = [line("me", [0, 2_000, "그래서"], [2_000, 2_400, " 네"], [2_400, 6_000, " 다음 주에 해요."])];
    expect(read(attributeVoices([turn(0, 2_000, 1), turn(2_000, 2_400, 2), turn(2_400, 6_000, 1)], lines))).toEqual(["0 me 1 그래서 네 다음 주에 해요."]);
  });

  // parity: P18-041
  it("tell the user on a call, who has no number", () => {
    const lines = [line("them", [0, 3_000, "안녕하세요."]), line("me", [4_000, 7_000, "네 좋아요."]), line("them", [8_000, 11_000, "저도 들려요."])];
    expect(read(attributeVoices([turn(0, 3_000, 5), turn(4_000, 7_000, 2), turn(8_000, 11_000, 0)], lines))).toEqual(["0 them 1 안녕하세요.", "4000 me - 네 좋아요.", "8000 them 2 저도 들려요."]);
  });

  // parity: P18-039
  it("go to a line without words by the longest overlap, a tie to the lower id", () => {
    const whole = (startMs: number, endMs: number): TranscribedLine => ({ startMs, endMs, text: `${startMs}`, suspect: false });
    const turns = [turn(0, 3_000, 8), turn(3_000, 10_000, 6), turn(20_000, 22_000, 8), turn(22_000, 24_000, 6)];
    expect(attributeVoices(turns, [whole(0, 10_000), whole(0, 2_000), whole(20_000, 24_000)]).map(({ voice }) => voice)).toEqual([1, 2, 1]);
  });

  // parity: P18-040
  it("reach a word outside every turn within a second, and beyond that it follows the word before", () => {
    const turns = [turn(0, 2_000, 1), turn(9_000, 12_000, 2)];
    const heard = (...pieces: Piece[]) => read(attributeVoices(turns, [line(undefined, ...pieces)]));
    expect(heard([0, 2_000, "a"], [8_200, 8_400, " b"], [9_000, 12_000, " c"])).toEqual(["0 - 1 a", "8200 - 2 b c"]);
    expect(heard([0, 2_000, "a"], [5_000, 6_000, " b"], [9_000, 12_000, " c"])).toEqual(["0 - 1 a b", "9000 - 2 c"]);
  });
});
