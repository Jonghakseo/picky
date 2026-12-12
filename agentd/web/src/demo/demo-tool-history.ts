/**
 * The demo Mac's tool calls, for the tool history sheet: what the gateway answers to `session.toolHistory` (the calls of
 * a range, from the projection it holds) and to `session.toolDetail` (one part of one call, from the session file).
 *
 * Made-up calls on the demo folders. One output holds HTML and a `<script>`, which the sheet must show as text, and one
 * is longer than the phone takes, so the cut and its notice show.
 */
import type { RemoteQuery, RemoteToolDetail, RemoteToolHistory, RemoteToolHistoryEntry } from "../../../src/remote/protocol";
import { DEMO_NOW } from "./fixtures";

function at(minutesAgo: number, seconds = 0): string {
  return new Date(DEMO_NOW.getTime() - minutesAgo * 60_000 + seconds * 1000).toISOString();
}

interface DemoCall {
  entry: RemoteToolHistoryEntry;
  input: string;
  output?: string;
  /** The daemon has more of the output than the phone takes. */
  truncated?: boolean;
}

const HTML_OUTPUT = `<!doctype html>
<html>
  <head><title>릴리즈 노트 미리보기</title></head>
  <body>
    <h1>0.9.3-beta.2</h1>
    <script>alert("이 글은 실행되지 않고 글자로만 보여요")</script>
    <b>굵게 보이면 안 되는 글자</b>
  </body>
</html>`;

const LONG_OUTPUT = Array.from({ length: 400 }, (_, index) => `Test Case '-[PickyReleaseNotesTests testSection${String(index + 1).padStart(3, "0")}]' passed (0.0${index % 9}1 seconds).`).join("\n");

function call(entry: RemoteToolHistoryEntry, input: unknown, output?: string, truncated = false): DemoCall {
  return { entry, input: typeof input === "string" ? input : JSON.stringify(input, null, 2), ...(output !== undefined ? { output } : {}), ...(truncated ? { truncated } : {}) };
}

function bash(id: string, minutesAgo: number, command: string, output: string, options: { status?: "succeeded" | "failed" | "running"; durationMs?: number; truncated?: boolean } = {}): DemoCall {
  const status = options.status ?? "succeeded";
  return call(
    {
      toolCallId: id,
      name: "bash",
      status,
      argsPreview: JSON.stringify({ command }),
      ...(status !== "running" ? { resultPreview: output.slice(0, 500) } : {}),
      ...(options.truncated || output.length > 500 ? { previewTruncated: true as const } : {}),
      startedAt: at(minutesAgo),
      ...(options.durationMs !== undefined ? { durationMs: options.durationMs } : {}),
    },
    { command },
    status === "running" ? undefined : output,
    options.truncated,
  );
}

function file(id: string, name: "read" | "edit" | "write", minutesAgo: number, path: string, args: Record<string, unknown>, output: string, durationMs: number): DemoCall {
  return call(
    { toolCallId: id, name, status: "succeeded", argsPreview: JSON.stringify({ path, ...args }).slice(0, 500), resultPreview: output.slice(0, 500), startedAt: at(minutesAgo), durationMs },
    { path, ...args },
    output,
  );
}

const ROOT = "/Users/you/Pickles/picky";

/** Per room, in the order the calls ran. `s-archive`'s last call runs now: it is the room's `t2`. */
const DEMO_CALLS: Record<string, DemoCall[]> = {
  "s-release": [
    file("rel-1", "read", 129, `${ROOT}/CHANGELOG.md`, {}, "# 변경 기록\n\n## 0.9.3-beta.1\n- HUD 렉 수정\n- 보낼 시점 메뉴", 420),
    bash("rel-2", 128, "git log --oneline v0.9.3-beta.1..HEAD", "c3f1a9e 큐 길이에 상한을 둬요\n8d2b7c4 재시도 간격을 지수형으로 바꿔요\n1a0b9c8 릴리즈 스크립트 로그 정리", { durationMs: 180 }),
    call(
      { toolCallId: "rel-3", name: "grep", status: "succeeded", argsPreview: JSON.stringify({ pattern: "TODO\\(release\\)", path: "docs" }), resultPreview: "docs/release-notes.md:12: TODO(release) 날짜 채우기", startedAt: at(126), durationMs: 640 },
      { pattern: "TODO\\(release\\)", path: "docs" },
      "docs/release-notes.md:12: TODO(release) 날짜 채우기",
    ),
    bash("rel-4", 124, "cat build/reports/preview.html", HTML_OUTPUT, { durationMs: 350 }),
    file("rel-5", "edit", 120, `${ROOT}/CHANGELOG.md`, { oldText: "## 0.9.3-beta.1", newText: "## 0.9.3-beta.2\n- 표 렌더링 지원\n\n## 0.9.3-beta.1" }, "Successfully replaced 1 block(s) in CHANGELOG.md.", 210),
    bash("rel-6", 118, "pnpm --dir agentd run lint", "agentd/src/queue/schedule.ts\n  18:3  error  'attempts' is assigned a value but never used\n\n✖ 1 problem (1 error, 0 warnings)\nCommand exited with code 1", { status: "failed", durationMs: 8_400 }),
    bash("rel-7", 116, "xcodebuild test -only-testing:PickyTests/PickyReleaseNotesTests", LONG_OUTPUT, { durationMs: 74_000, truncated: true }),
    file("rel-8", "write", 113, `${ROOT}/build/reports/release-0.9.3-beta.2.md`, { content: "# 0.9.3-beta.2\n\n## 기능\n- 표 렌더링 지원" }, "Successfully wrote 41 bytes to build/reports/release-0.9.3-beta.2.md", 120),
  ],
  "s-archive": [
    file("arc-1", "read", 5, `${ROOT}/Picky/HUD/Archive/PickyArchiveListView.swift`, { offset: 1, limit: 120 }, "struct PickyArchiveListView: View {\n    let sessions: [PickySessionCard]\n    ...", 380),
    call(
      { toolCallId: "arc-2", name: "subagent", status: "succeeded", argsPreview: JSON.stringify({ command: "subagent run searcher -- 보관 관련 테스트 커버리지 찾기" }), resultPreview: "searcher 시작함", startedAt: at(4, 10), durationMs: 900 },
      { command: "subagent run searcher -- 보관 관련 테스트 커버리지 찾기" },
      "searcher 시작함",
    ),
    file("t1", "read", 3, `${ROOT}/Picky/HUD/Archive/PickyArchiveListView.swift`, { offset: 120, limit: 80 }, "    func archive(_ sessionID: String) {\n        store.archive(sessionID, at: .now)\n    }", 270),
    bash("t2", 3, "xcodebuild test -only-testing:PickyTests/PickySessionStoreTests", "", { status: "running" }),
  ],
};

/** The running call's output so far, as its preview: the daemon has not saved it yet. */
const RUNNING_PREVIEW = "Test Suite 'PickySessionStoreTests' started\nTest Case '-[PickySessionStoreTests testArchive]' passed (0.012 seconds).";

function inRange(startedAt: string | undefined, start: string | undefined, end: string | undefined): boolean {
  if (!startedAt) return start === undefined && end === undefined;
  const time = Date.parse(startedAt);
  if (start !== undefined && time < Date.parse(start)) return false;
  if (end !== undefined && time >= Date.parse(end)) return false;
  return true;
}

export function demoToolHistory(query: Extract<RemoteQuery, { type: "session.toolHistory" }>): RemoteToolHistory {
  const calls = DEMO_CALLS[query.sessionId] ?? [];
  const entries = calls
    .filter((demo) => inRange(demo.entry.startedAt, query.start, query.end))
    .map((demo) => (demo.entry.status === "running" ? { ...demo.entry, resultPreview: RUNNING_PREVIEW } : demo.entry));
  return { entries, cwd: ROOT };
}

export function demoToolDetail(query: Extract<RemoteQuery, { type: "session.toolDetail" }>): RemoteToolDetail {
  const demo = DEMO_CALLS[query.sessionId]?.find((candidate) => candidate.entry.toolCallId === query.toolCallId);
  if (!demo) return { status: "unavailable", reason: "unknownTool" };
  if (query.part === "arguments") return { status: "ready", text: demo.input };
  if (demo.output === undefined) return { status: "pending", reason: "notPersisted" };
  return { status: "ready", text: demo.truncated ? demo.output.slice(0, 6_000) : demo.output, ...(demo.truncated ? { truncated: true as const } : {}) };
}
