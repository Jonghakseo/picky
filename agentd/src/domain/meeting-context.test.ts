import { describe, expect, it } from "vitest";
import { contextTerms, meetingContext } from "./meeting-context.js";

describe("contextTerms", () => {
  it("splits at line breaks, commas, and semicolons, and drops pieces too long to be a name", () => {
    expect(contextTerms("마야(PM), 하르샤; Altos 결제 연동\n- 디자인 리뷰")).toEqual(["마야(PM)", "하르샤", "Altos 결제 연동", "디자인 리뷰"]);
    expect(contextTerms(`${"가".repeat(41)}, 짧은 말`)).toEqual(["짧은 말"]);
    expect(contextTerms(undefined)).toEqual([]);
  });

  it("keeps Markdown syntax out of the vocabulary", () => {
    const markdown = [
      "# 회의 배경",
      "## 참석자",
      "- **마야**(PM), __하르샤__",
      "* `Altos` 고객사",
      "+ 결제 연동",
      "• 디자인 리뷰",
      "1. 가격표",
      "2) 계약서",
      "- [ ] 견적서",
      "- [x] 발표자료",
      "> 인용된 이름",
      "  > - 중첩 인용",
    ].join("\n");
    expect(contextTerms(markdown)).toEqual([
      "마야(PM)", "하르샤", "Altos 고객사", "결제 연동", "디자인 리뷰", "가격표", "계약서", "견적서", "발표자료", "인용된 이름", "중첩 인용",
    ]);
  });

  it("handles CRLF line breaks", () => {
    expect(contextTerms("# 제목\r\n- 마야\r\n- 하르샤")).toEqual(["마야", "하르샤"]);
  });
});

describe("meetingContext", () => {
  it("makes line breaks plain, trims, and clears on empty text", () => {
    expect(meetingContext(" a\r\nb ")).toBe("a\nb");
    expect(meetingContext("  ")).toBeNull();
  });
});
