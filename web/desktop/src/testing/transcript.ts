/** Conversations with one of everything the topic carries: the recordings `transcript`, `waiting` and `working`. */
import type { PickyExtensionUiRequest, PickySessionMessage } from "@src/protocol";
import type { SessionView } from "../../../client-core/src/page/protocol";

type Message = PickySessionMessage;
const HOUR = 3_600_000;

/** Two days before `now`, so the date dividers have a yesterday and a day before it. */
export function everyMessage(now: number): Message[] {
  const start = now - 48 * HOUR;
  let step = 0;
  let hours = 0;
  // The first messages are two days old, the ones from `long` on a day, the last ones an hour.
  const at = (id: string): string => {
    if (id === "long") hours = 24;
    if (id === "compacted") hours = 47;
    return new Date(start + hours * HOUR + (step += 1) * 60_000).toISOString();
  };
  const message = (id: string, kind: Message["kind"], more: Partial<Message>): Message => ({ id, kind, createdAt: at(id), ...more });
  const user = (id: string, text: string, more: Partial<Message> = {}): Message => message(id, "user_text", { text, originatedBy: "user", ...more });
  const agent = (id: string, text: string): Message => message(id, "agent_text", { text });
  const system = (id: string, more: Partial<Message>): Message => message(id, "system", more);
  return [
    user("short", "짧은 요청"),
    agent("markdown", "# 큰 제목\n\n첫 문단은 **굵게**와 `applyDiscount`, 그리고 3~5개를 말해요.\n\n## 작은 제목\n\n- 첫 항목\n- 둘째 항목은 [문서](https://example.com/guide)를 봐요\n\n1. 하나\n2. 둘\n\n> 인용한 말\n\n**굵은 말**은 조사와 붙어요."),
    agent("code", "코드예요.\n\n```ts\nconst total = items.reduce((sum, item) => sum + item.price * item.count, 0); // 한 줄이 버블보다 훨씬 길어요\nreturn total;\n```\n\n끝이에요."),
    agent("table", "| 이름 | 값 |\n|---|---:|\n| 합계 | 12,000원 |\n| 할인 | **10%** |\n\n표 다음 문장이에요."),
    agent("wide-table", "| 이름 | 상태 | 담당 | 기한 | 메모 |\n|---|---|---|---|---|\n| 결제 모듈 | 진행 중 | 민지 | 5월 12일 | 배포 전 확인이 필요해요 |\n| 검색 | 끝남 | 현우 | 5월 3일 | 문서를 봐요 |"),
    message("activity", "agent_activity", { activitySnapshot: { read: 7, bash: 3, edit: 1, write: 0, todo: 1, thinking: 4, other: 0 } }),
    user("long", Array.from({ length: 12 }, (_, index) => `${index + 1}번째 줄이에요`).join("\n")),
    user("skill", '<skill name="release" location="/skills/release/SKILL.md">\n본문\n</skill>\n\n이번 주 버전으로 준비해 줘', { originatedBy: "pi_extension" }),
    message("command", "command_receipt", { text: "/deploy staging", commandReceipt: { command: "/deploy staging", status: "submitted" } }),
    message("failed-command", "command_receipt", { text: "/deplyo", commandReceipt: { command: "/deplyo", status: "failed", detail: "unknown command" } }),
    user("from-main", "메인 에이전트가 맡긴 일이에요", { originatedBy: "main_agent" }),
    user("from-terminal", "터미널에서 쓴 말이에요", { originatedBy: "pi_extension" }),
    user("reply", "이 부분만 고쳐 줘", { replyTo: { role: "assistant", excerpt: "할인은 applyDiscount에서 계산해요" } }),
    system("notify-info", { notifyType: "info", text: "\u001b[32m색인\u001b[0m을 마쳤어요" }),
    system("notify-warning", { notifyType: "warning", text: Array.from({ length: 7 }, (_, index) => `경고 ${index + 1}번째 줄`).join("\n") }),
    system("notify-error", { notifyType: "error", text: "연결이 끊겼어요" }),
    system("custom", { customType: "deploy-status", text: "job 1 · build · done\n  12 files\n  3 warnings\n\njob 2 · verify · queued\n  waits for job 1" }),
    system("hidden-subagent", { customType: "subagent-tool", text: "[subagent:worker#1] completed" }),
    system("hidden-bash", { customType: "bash-async-completion", text: "[bash_async 1] exited 0" }),
    message("thinking", "agent_thinking", { text: "속으로 하는 생각" }),
    system("compacted", { text: "Session compacted", presentation: { code: "sessionCompacted" }, compaction: { tokensBefore: 128_000, tokensAfter: 21_400, summary: "결제 모듈을 나눴고 검증이 남았어요." } } as Partial<Message>),
    system("compact-failed", { text: "Auto-compaction failed: 429\nContext was not reduced." }),
    message("old-error", "agent_error", { text: "Runtime error", errorMessage: "fetch failed: ECONNRESET" }),
    message("error", "agent_error", { text: "Model refused", errorMessage: "529 overloaded_error", errorContext: "mock/gpt-5.5" }),
  ];
}

export function request(more: Partial<PickyExtensionUiRequest> & Pick<PickyExtensionUiRequest, "id" | "method">): PickyExtensionUiRequest {
  return { sessionId: "one", createdAt: "2026-05-04T00:00:00Z", ...more };
}

/** Two questions: options with "type your own", then text. */
export const FORM = request({
  id: "form", method: "askUserQuestion", title: "재시도 정책",
  questions: [
    { id: "interval", type: "radio", prompt: "간격을 어떻게 둘까요?", required: true, allowOther: true, options: [{ value: "exp", label: "지수 백오프", description: "최대 10분" }, { value: "fixed", label: "고정 30초" }] },
    { id: "note", type: "text", prompt: "덧붙일 조건이 있나요?", placeholder: "예: 결제만" },
  ],
});

/** The conversation that ends with `question`, waiting for its answer. */
export function asking(question: PickyExtensionUiRequest): Pick<SessionView, "question" | "messages"> {
  return {
    question,
    messages: {
      older: 0,
      items: [
        { id: "u", kind: "user_text", createdAt: "2026-05-04T00:00:00Z", text: "재시도를 설계해 줘", originatedBy: "user" },
        { id: "ask", kind: "agent_question", createdAt: "2026-05-04T00:01:00Z", question },
      ],
    },
  };
}
