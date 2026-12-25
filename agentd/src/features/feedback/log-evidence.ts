/**
 * What a feedback report may say of the daemons' and the gateway's logs. The logs themselves are never attached: they can hold the user's
 * words, prompts, and what tools were given and returned. Each text here is made of the structured lines Picky writes (`local-log.ts`,
 * `gateway/log.ts`) and of the few fields named below. Ported from `Picky/Feedback/PickyAgentd*Summarizer.swift`,
 * `PickyGatewayMessengerEventSummarizer.swift`, and `PickyAgentdLifecycleEventSummarizer` in `PickyDiagnosticsBundle.swift`.
 */
import { open } from "node:fs/promises";
import path from "node:path";
import { redacted } from "../../domain/diagnostic-redaction.js";

const MAX_TOOL_EVENTS = 300;
const MAX_IDENTITY_EVENTS = 400;
const MAX_LIFECYCLE_EVENTS = 300;
const MAX_LIFECYCLE_BYTES = 64 * 1024;
const MAX_GATEWAY_LINES = 200;
/** Of the end of each log. */
const SOURCE_BYTES = { events: 5_000_000, lifecycle: 1024 * 1024, gateway: 2_000_000 };

export interface LogEvidence {
  /** The file's name in the report. */
  name: string;
  text: string;
}

export async function collectLogEvidence(logsDir: string): Promise<LogEvidence[]> {
  const daemons = path.join(logsDir, "agentd.stdout.log");
  const events = await readTail(daemons, SOURCE_BYTES.events);
  return [
    { name: "agentd.tool-events.txt", text: toolEvents(events) },
    { name: "agentd.session-identity.txt", text: sessionIdentity(events) },
    { name: "agentd.lifecycle-events.txt", text: lifecycleEvents(await readTail(daemons, SOURCE_BYTES.lifecycle)) },
    { name: "gateway.messenger-events.txt", text: gatewayEvents(await readTail(path.join(logsDir, "gateway.stdout.log"), SOURCE_BYTES.gateway)) },
  ];
}

interface Tail {
  /** Whole lines only: one that was cut, or is still being written, is left out. */
  lines: string[];
  truncated: boolean;
}

/** Undefined for a log that is not there; "unreadable" for one that cannot be read. */
async function readTail(file: string, maxBytes: number): Promise<Tail | "unreadable" | undefined> {
  try {
    const handle = await open(file, "r");
    try {
      const { size } = await handle.stat();
      const start = Math.max(0, size - maxBytes);
      const buffer = Buffer.alloc(size - start);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
      const lines = buffer.subarray(0, bytesRead).toString("utf8").split("\n");
      const unfinished = lines.pop();
      if (start > 0) lines.shift();
      return { lines: lines.map((line) => line.replace(/\r$/, "")), truncated: start > 0 || unfinished !== "" };
    } finally {
      await handle.close();
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : "unreadable";
  }
}

/** `name="value"` or `name=value`, as `formatValue` writes it. */
function field(name: string, line: string): string | undefined {
  const match = new RegExp(`\\b${name}=(?:"([^"]*)"|([^\\s]+))`).exec(line);
  return match?.[1] || match?.[2] || undefined;
}

const timestampOf = (line: string): string => line.split(" ").find((part) => part !== "") ?? "";

// MARK: Tools

const TOOL_HEADER = "# Tool activity summary (privacy-preserving)\n# Raw stdout is NOT attached. User chat, tool arguments, and tool results are excluded.";

function toolEvents(tail: Tail | "unreadable" | undefined): string {
  if (!tail) return `${TOOL_HEADER}\n(no agentd stdout log present)`;
  if (tail === "unreadable") return `${TOOL_HEADER}\n(agentd stdout log could not be read)`;
  const events = tail.lines.flatMap((line) => {
    if (!line.includes(" picky-agentd tool activity")) return [];
    const [tool, status] = [field("tool", line), field("status", line)];
    return tool && status ? [{ tool, line: `${timestampOf(line)} tool=${tool} status=${status}` }] : [];
  }).slice(-MAX_TOOL_EVENTS);
  if (events.length === 0) return `${TOOL_HEADER}\n(no tool activity lines found in the recent agentd stdout tail)`;
  const counts = new Map<string, number>();
  for (const { tool } of events) counts.set(tool, (counts.get(tool) ?? 0) + 1);
  return [
    TOOL_HEADER, "", ...events.map(({ line }) => line),
    "", "Counts by tool:", ...[...counts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([tool, count]) => `${tool}: ${count}`),
  ].join("\n");
}

// MARK: Sessions

const IDENTITY_HEADER = `# Session identity & title timeline (privacy-preserving)
# Raw stdout is NOT attached. Only session lifecycle fields are extracted:
# session id, cwd, Pickle title changes, and the Pi session file basename.
# User chat, tool arguments, and tool results are excluded. Home paths and
# token-shaped values are redacted.`;
const FILE_FIELDS = ["sessionFilePath", "piSessionFilePath", "sourceSessionFilePath", "newFilePath"];

interface IdentityEvent {
  timestamp: string;
  sessionId: string;
  event: string;
  cwd: string | undefined;
  title: string | undefined;
  previousTitle: string | undefined;
  name: string | undefined;
  /** Names only: the folder of a Pi session file holds the user's name. */
  files: string[];
}

function identityEvent(line: string): IdentityEvent | undefined {
  const marker = " picky-agentd ";
  const start = line.indexOf(marker);
  const sessionId = start < 0 ? undefined : field("sessionId", line);
  if (!sessionId) return undefined;
  const files = FILE_FIELDS.flatMap((name) => field(name, line)?.split(/[/\\]/).filter((part) => part !== "").at(-1) ?? []);
  const found = { cwd: field("cwd", line), title: field("title", line), previousTitle: field("previousTitle", line), name: field("name", line) };
  if (files.length === 0 && Object.values(found).every((value) => value === undefined)) return undefined;
  const [event = ""] = line.slice(start + marker.length).split(/\s[A-Za-z][A-Za-z0-9_]*=/, 1);
  return { timestamp: timestampOf(line), sessionId, event: event.trim(), ...found, files };
}

function sessionIdentity(tail: Tail | "unreadable" | undefined): string {
  if (!tail) return `${IDENTITY_HEADER}\n(no agentd stdout log present)`;
  if (tail === "unreadable") return `${IDENTITY_HEADER}\n(agentd stdout log could not be read)`;
  const events = tail.lines.flatMap((line) => identityEvent(line) ?? []).slice(-MAX_IDENTITY_EVENTS);
  if (events.length === 0) return `${IDENTITY_HEADER}\n(no session identity lines found in the recent agentd stdout tail)`;
  const sessions = new Map<string, IdentityEvent[]>();
  for (const event of events) sessions.set(event.sessionId, [...(sessions.get(event.sessionId) ?? []), event]);
  const sessionsOfFile = new Map<string, Set<string>>();
  for (const { sessionId, files } of events) for (const file of files) sessionsOfFile.set(file, (sessionsOfFile.get(file) ?? new Set()).add(sessionId));
  const shared = [...sessionsOfFile].filter(([, ids]) => ids.size > 1).sort(([a], [b]) => (a < b ? -1 : 1));
  return redacted([
    IDENTITY_HEADER, "", "## Timeline", ...events.map(timelineLine),
    "", "## Per-session summary", ...[...sessions].flatMap(([sessionId, own]) => sessionLines(sessionId, own)),
    "", "## Shared Pi session files (possible cross-load)",
    ...(shared.length === 0
      ? ["(none detected \u2014 each Pi session file basename maps to a single session)"]
      : shared.map(([file, ids]) => `${file} <- ${[...ids].sort().map((id) => `session=${id}`).join(", ")}`)),
  ].join("\n"));
}

function timelineLine({ timestamp, sessionId, event, cwd, title, previousTitle, name, files }: IdentityEvent): string {
  const renamed = [...(previousTitle ? [`previousTitle="${previousTitle}"`] : []), ...(name ? [`name="${name}"`] : [])].join(" -> ");
  return [
    `${timestamp} session=${sessionId} event="${event}"`,
    ...(cwd ? [`cwd=${cwd}`] : []), ...(title ? [`title="${title}"`] : []), ...(renamed ? [renamed] : []), ...(files.length > 0 ? [`sessionFile=${files.join(",")}`] : []),
  ].join(" ");
}

function sessionLines(sessionId: string, events: IdentityEvent[]): string[] {
  const cwd = events.filter((event) => event.cwd).at(-1)?.cwd;
  const titles = events.flatMap(({ previousTitle, name, title }) => [previousTitle, name, title]).filter((title) => title !== undefined);
  const timeline = titles.filter((title, index) => title !== titles[index - 1]);
  const files = [...new Set(events.flatMap((event) => event.files))];
  return [
    `session=${sessionId}${cwd ? ` cwd=${cwd}` : ""}`,
    ...(timeline.length > 0 ? [`  titleTimeline: ${timeline.map((title) => `"${title}"`).join(" -> ")}`] : []),
    ...(files.length > 0 ? [`  sessionFiles: ${files.join(", ")}`] : []),
  ];
}

// MARK: Lifecycle

const LIFECYCLE_HEADER = "# agentd lifecycle evidence\n# Privacy: allowlisted scalar fields only; raw stdout, identifiers, user text, prompts, paths, tool data, and errors are excluded.\n";
const LIFECYCLE_EVENTS: ReadonlySet<string> = new Set([
  "manualCompactStarted", "manualCompactFinished", "manualCompactSettled", "followUpRequested", "followUpTerminalRuntimeMismatch", "followUpAccepted",
  "followUpQueued", "followUpDelivered", "followUpRejected", "followUpQueueStalled", "queueUpdateReconciled", "runtimeInputDelivery", "piPromptPreflight",
  "piPromptPreflightRejected", "piPromptPreflightAccepted", "piPromptResolved", "piPromptRejected", "piPromptAccepted", "piRuntimeEvent",
]);
const LIFECYCLE_WORDS: ReadonlySet<string> = new Set([
  "queued", "running", "waiting_for_input", "blocked", "completed", "failed", "cancelled", "none", "text", "voice", "voice-follow-up", "text-follow-up",
  "system", "cli", "main_agent", "user", "internal", "pi_extension", "steer", "steering", "followUp", "resolved", "rejected", "settled", "agent_start",
  "agent_end", "agent_settled", "compaction_start", "compaction_end", "queue_update",
]);
const isWord = (value: string): boolean => LIFECYCLE_WORDS.has(value);
const isFlag = (value: string): boolean => value === "true" || value === "false";
const isCount = (value: string): boolean => /^\d+$/.test(value);
/** In the order they are written. */
const LIFECYCLE_FIELDS: ReadonlyArray<readonly [string, (value: string) => boolean]> = [
  ["timestamp", (value) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value)],
  ["event", (value) => LIFECYCLE_EVENTS.has(value)],
  ...["sessionStatus", "statusAtRequest", "terminalStatus"].map((name) => [name, isWord] as const),
  ...["isStreaming", "isCompacting", "runtimeActiveWhileTerminal"].map((name) => [name, isFlag] as const),
  ...["queuedSteeringCount", "queuedFollowUpCount", "pendingDeliveryCount", "expectedInputDeliveryCount", "steeringCount", "followUpCount", "removedCount", "textChars", "instructionChars", "imageCount", "elapsedMs", "ageMs"]
    .map((name) => [name, isCount] as const),
  ...["wasStreaming", "accepted", "promptResolved", "handledSynchronously"].map((name) => [name, isFlag] as const),
  ...["source", "queueKind", "originatedBy", "streamingBehavior", "outcome", "piEvent"].map((name) => [name, isWord] as const),
];

function lifecycleLine(line: string): string | undefined {
  const marker = "picky-agentd lifecycle ";
  const start = line.indexOf(marker);
  if (start < 0) return undefined;
  const values = new Map([["timestamp", timestampOf(line)]]);
  for (const token of line.slice(start + marker.length).split(" ")) {
    const equals = token.indexOf("=");
    if (equals > 0) values.set(token.slice(0, equals), token.slice(equals + 1).replace(/^"+|"+$/g, ""));
  }
  if (!LIFECYCLE_EVENTS.has(values.get("event") ?? "")) return undefined;
  return LIFECYCLE_FIELDS.flatMap(([name, isAllowed]) => {
    const value = values.get(name);
    return value !== undefined && isAllowed(value) ? [`${name}=${value}`] : [];
  }).join(" ");
}

function lifecycleEvents(tail: Tail | "unreadable" | undefined): string {
  if (!tail || tail === "unreadable") return `${LIFECYCLE_HEADER}(absent \u2014 agentd stdout was not available when diagnostics were built)\n`;
  const all = tail.lines.flatMap((line) => lifecycleLine(line) ?? []);
  const events = all.slice(-MAX_LIFECYCLE_EVENTS);
  const header = (outputTruncated: boolean): string => `${LIFECYCLE_HEADER}# Events: ${events.length} (latest ${MAX_LIFECYCLE_EVENTS} maximum)
sourceTailTruncated=${tail.truncated}
eventLimitTruncated=${all.length > events.length}
outputTruncated=${outputTruncated}
`;
  const lines = events.length === 0 ? ["(no allowlisted lifecycle events found)"] : events;
  // Every line is ASCII. The newest ones stay.
  let room = MAX_LIFECYCLE_BYTES - header(false).length;
  let first = lines.length;
  while (first > 0 && lines[first - 1]!.length + 1 <= room) {
    first -= 1;
    room -= lines[first]!.length + 1;
  }
  return header(first > 0) + lines.slice(first).map((line) => `${line}\n`).join("");
}

// MARK: Remote gateway

const GATEWAY_HEADER = "# Remote gateway messenger events\n# Raw gateway stdout is NOT attached. Only startup and telegram lines are kept.";

/** `messenger ... failed` lines are left out: their error can quote an answer to a reply that was sent. */
function gatewayEvents(tail: Tail | "unreadable" | undefined): string {
  if (!tail) return `${GATEWAY_HEADER}\n(no gateway stdout log present: remote access may never have run on this computer)`;
  if (tail === "unreadable") return `${GATEWAY_HEADER}\n(gateway stdout log could not be read)`;
  const kept = tail.lines.filter((line) => /^.*? picky-gateway (?:startup|telegram) /.test(line)).slice(-MAX_GATEWAY_LINES);
  if (kept.length === 0) return `${GATEWAY_HEADER}\n(no telegram lines in the recent gateway log)`;
  return [GATEWAY_HEADER, "", ...kept.map(redacted)].join("\n");
}
