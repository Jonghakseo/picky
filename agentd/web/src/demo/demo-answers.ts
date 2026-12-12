/**
 * Answers the demo transport gives to queries and file requests.
 *
 * Demo mode runs with no Mac behind it, so anything the gateway would fetch
 * from the daemon is produced here: runtime options for the settings sheet, a
 * small diff for the work panel, and the bytes of a tool image.
 */
import type { RemoteGatewayDiagnostics, RemoteQuery } from "../../../src/remote/protocol";
import { demoToolDetail, demoToolHistory } from "./demo-tool-history";

export const IMAGE_PATH = /\.(png|jpe?g|gif|webp)$/i;

/** Hunks as the Host's `diff` document holds them: the header line, then lines that keep their markers. */
const DEMO_SCHEDULE_HUNK = {
  header: "@@ -18,7 +18,11 @@ export function schedule(at: Date): void {",
  lines: ["-  queue.push({ at });", "+  queue.push({ at, attempts: 0 });", "+  if (queue.length > MAX_QUEUE) {", "+    queue.shift();", "+  }", "   notify();", " }"],
};

const DEMO_NOTES_HUNK = {
  header: "@@ -4,3 +4,4 @@",
  lines: [" # 변경 기록", " ", " - 재시도 간격을 지수형으로 바꿨어요", "+- 큐 길이에 상한을 뒀어요"],
};

const DEMO_RETRY_HUNKS = [
  {
    header: "@@ -3,6 +3,7 @@ import { clock } from \"./clock\";",
    lines: [" ", " export const BASE_DELAY_MS = 500;", "-export const MAX_DELAY_MS = 30_000;", "+export const MAX_DELAY_MS = 60_000;", "+export const JITTER = 0.2;", " ", " export interface RetryState {"],
  },
  {
    header: "@@ -41,5 +42,5 @@ export function nextDelay(state: RetryState): number {",
    lines: [
      "   const exponent = Math.min(state.attempts, 10);",
      "-  return Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** exponent);",
      "+  return Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** exponent * (1 + (clock.random() * 2 - 1) * JITTER)); // spread retries so a fleet that failed together does not come back together",
      " }",
      " ",
    ],
  },
];

/** A long added file: with the ones around it, past the line budget the Changes tab opens at first. */
const addedLines = (count: number, line: (index: number) => string) => ({
  header: `@@ -0,0 +1,${count} @@`,
  lines: Array.from({ length: count }, (_, index) => `+${line(index)}`),
});

const demoFile = (path: string, status: string, additions: number, deletions: number, hunk: { header: string; lines: string[] }) => ({
  path,
  status,
  isBinary: false,
  isTruncated: false,
  isUnreadable: false,
  hunks: [hunk],
  additions,
  deletions,
});

/** Made-up counters for the settings screenshot; nothing here was measured. */
const DEMO_GATEWAY_DIAGNOSTICS: RemoteGatewayDiagnostics = {
  uptimeSeconds: 5_400,
  memory: { rssBytes: 96 * 1024 * 1024, heapUsedBytes: 41 * 1024 * 1024 },
  projections: 9,
  rooms: 10,
  transactions: { total: 18_420, logOnly: 6_100, perSecondLast10s: 3.4, perSecondLast60s: 2.9, peakPerSecond: 41 },
  roomRebuilds: { count: 2_210, totalMs: 1_530.4, lastMs: 0.6, maxMs: 7.9 },
  snapshots: { count: 14, lastBytes: 182_400, maxBytes: 612_300 },
  fileReferenceIndexes: 6,
  connections: [
    {
      self: true,
      connectedSeconds: 840,
      maxBufferedBytes: 0,
      sent: {
        "rooms": { count: 2, bytes: 81_200, lastBytes: 40_600, maxBytes: 40_600 },
        "rooms.update": { count: 96, bytes: 92_100, lastBytes: 960, maxBytes: 2_100 },
        "session.snapshot": { count: 3, bytes: 401_000, lastBytes: 182_400, maxBytes: 196_000 },
        "session.transaction": { count: 1_420, bytes: 640_300, lastBytes: 380, maxBytes: 9_800 },
      },
    },
  ],
  sent: {
    "rooms": { count: 9, bytes: 365_400, lastBytes: 40_600, maxBytes: 40_600 },
    "session.snapshot": { count: 14, bytes: 2_310_000, lastBytes: 182_400, maxBytes: 612_300 },
    "session.transaction": { count: 7_900, bytes: 3_402_000, lastBytes: 380, maxBytes: 9_800 },
  },
};

/** `undefined` means "the demo cannot answer this", which the transport reports as unsupported. */
export function demoQueryResult(query: RemoteQuery): unknown {
  switch (query.type) {
    case "gateway.diagnostics":
      return DEMO_GATEWAY_DIAGNOSTICS;
    case "session.toolHistory":
      return demoToolHistory(query);
    case "session.toolDetail":
      return demoToolDetail(query);
    case "session.runtimeOptions":
      return {
        models: [
          { provider: "anthropic", modelId: "claude-sonnet-4-6", displayName: "Claude Sonnet 4.6", fastModeSupported: true },
          { provider: "openai", modelId: "gpt-5-codex", displayName: "GPT-5 Codex" },
        ],
        thinkingLevels: ["off", "low", "medium", "high", "max"],
      };
    case "session.slashCommands":
      return {
        commands: [
          { name: "compact", description: "Compact the conversation context", source: "builtin" },
          { name: "skill:review", description: "Review the current changes", source: "skill" },
          { name: "reload", description: "Reload extensions and skills", source: "builtin" },
          { name: "handoff-to-picky", description: "Continue this work in Picky", source: "extension" },
        ],
      };
    case "session.autocomplete.capabilities":
      return { generation: 1, triggerCharacters: [] };
    case "session.autocomplete.query":
      return {
        generation: query.generation,
        prefix: "@",
        items: [
          { value: "@agentd/", label: "agentd/" },
          { value: "@docs/", label: "docs/" },
          { value: "@README.md ", label: "README.md" },
        ],
      };
    case "session.autocomplete.apply": {
      const line = query.lines[query.cursorLine] ?? "";
      const completed = `${line.slice(0, Math.max(0, query.cursorCol - query.prefix.length))}${query.item.value}${line.slice(query.cursorCol)}`;
      const lines = query.lines.map((entry, index) => (index === query.cursorLine ? completed : entry));
      return { generation: query.generation, lines, cursorLine: query.cursorLine, cursorCol: completed.length - line.slice(query.cursorCol).length };
    }
    case "session.gitSummary":
      return {
        kind: "summary",
        repositoryName: "picky",
        branchName: "feat/remote-git-summary",
        hasUncommittedChanges: true,
        insertions: 5,
        deletions: 1,
        branchDiff: { insertions: 6, deletions: 1 },
        aheadCount: 1,
        behindCount: 0,
      };
    case "session.commits":
      return {
        kind: "commits",
        commits: [
          { hash: "c3f1a9e07b6d4a2e9d8c5b1a0f7e6d5c4b3a2910", shortHash: "c3f1a9e", subject: "큐 길이에 상한을 둬요", author: "Jong", date: Math.floor(Date.now() / 1000) - 3_600, isInBase: false, filesChanged: 2, additions: 5, deletions: 1 },
          { hash: "8d2b7c4e1a9f6035d8b7a6c5e4f3a2b1c0d9e8f7", shortHash: "8d2b7c4", subject: "재시도 간격을 지수형으로 바꿔요", author: "Jong", date: Math.floor(Date.now() / 1000) - 86_400, isInBase: false, filesChanged: 1, additions: 12, deletions: 4 },
          { hash: "1a0b9c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a2b", shortHash: "1a0b9c8", subject: "릴리즈 스크립트 로그 정리", author: "Jong", date: Math.floor(Date.now() / 1000) - 5 * 86_400, isInBase: true, filesChanged: 3, additions: 20, deletions: 18 },
        ],
      };
    case "session.commitDiff":
      return {
        kind: "diff",
        oldSideCommit: "0000000000000000000000000000000000000000",
        files: [demoFile("agentd/src/queue/schedule.ts", "modified", 4, 1, DEMO_SCHEDULE_HUNK)],
      };
    case "session.rewindTargets":
      return {
        targets: [
          { entryId: "e1", role: "user", preview: "0.9.3-beta.2 릴리즈 노트 초안 만들어 줘", createdAt: new Date(Date.now() - 7_200_000).toISOString() },
          { entryId: "e2", role: "assistant", preview: "변경 12건을 세 묶음으로 정리했어요.", createdAt: new Date(Date.now() - 7_000_000).toISOString() },
          { entryId: "e3", role: "user", preview: "요약을 더 짧게 줄여 줘", createdAt: new Date(Date.now() - 600_000).toISOString() },
          { entryId: "e4", role: "assistant", preview: "세 줄로 줄였어요.", createdAt: new Date(Date.now() - 500_000).toISOString(), selectable: false },
        ],
      };
    case "session.diff":
      return {
        kind: "diff",
        oldSideCommit: "0000000000000000000000000000000000000000",
        files:
          query.scope === "branch"
            ? [
                demoFile("agentd/src/queue/schedule.ts", "modified", 4, 1, DEMO_SCHEDULE_HUNK),
                { ...demoFile("agentd/src/queue/retry.ts", "modified", 3, 2, DEMO_RETRY_HUNKS[0]!), hunks: DEMO_RETRY_HUNKS },
                demoFile("docs/release-notes.md", "added", 1, 0, DEMO_NOTES_HUNK),
                demoFile("pnpm-lock.yaml", "modified", 40, 12, addedLines(40, (index) => `  /pkg-${index}@1.0.${index}:`)),
                demoFile("agentd/src/queue/schedule.test.ts", "added", 600, 0, addedLines(600, (index) => `it("keeps case ${index}", () => expect(schedule(at(${index}))).toBeDefined());`)),
                demoFile("agentd/src/queue/replay.test.ts", "added", 500, 0, addedLines(500, (index) => `it("replays case ${index}", () => expect(replay(${index})).toBe(true));`)),
                demoFile("CHANGELOG.md", "modified", 1, 0, DEMO_NOTES_HUNK),
              ]
            : [demoFile("agentd/src/queue/schedule.ts", "modified", 4, 1, DEMO_SCHEDULE_HUNK), demoFile("docs/release-notes.md", "added", 1, 0, DEMO_NOTES_HUNK)],
      };
  }
}

/**
 * A placeholder picture for a tool image or a file preview. Drawn on a canvas
 * so the demo ships no binary assets; the caller caches the result per path.
 */
export function drawDemoImage(path: string): string {
  const width = 1200;
  const height = 750;
  const canvas = typeof document === "undefined" ? null : document.createElement("canvas");
  const context = canvas?.getContext("2d") ?? null;
  if (!canvas || !context) return `/api/files/raw?path=${encodeURIComponent(path)}`;
  canvas.width = width;
  canvas.height = height;

  const sky = context.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, "#1d2a44");
  sky.addColorStop(1, "#4a6fa5");
  context.fillStyle = sky;
  context.fillRect(0, 0, width, height);

  context.fillStyle = "rgba(255, 255, 255, 0.85)";
  context.beginPath();
  context.arc(width * 0.78, height * 0.24, 54, 0, Math.PI * 2);
  context.fill();

  context.fillStyle = "#24364f";
  context.beginPath();
  context.moveTo(0, height * 0.72);
  context.lineTo(width * 0.28, height * 0.38);
  context.lineTo(width * 0.52, height * 0.72);
  context.closePath();
  context.fill();

  context.fillStyle = "#172536";
  context.beginPath();
  context.moveTo(width * 0.34, height * 0.74);
  context.lineTo(width * 0.64, height * 0.3);
  context.lineTo(width, height * 0.74);
  context.closePath();
  context.fill();

  context.fillStyle = "#0f1a27";
  context.fillRect(0, height * 0.72, width, height * 0.28);

  context.fillStyle = "rgba(255, 255, 255, 0.72)";
  context.font = "28px -apple-system, system-ui, sans-serif";
  context.fillText(path.split("/").pop() ?? path, 32, height - 36);

  return canvas.toDataURL("image/png");
}
