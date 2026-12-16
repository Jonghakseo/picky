import type { EventEnvelope } from "../protocol.js";

type TraceRecord = Extract<EventEnvelope, { type: "debugTrace" }>["records"][number];

/**
 * One turn's stages on a single timeline, for `picky-debug latency`.
 *
 * The app and the daemon each measure their own stages on their own monotonic clock; those two clocks
 * are never subtracted from each other. The app's stages count from the turn's anchor (PTT release, or
 * text submit). The daemon's stages count from its `main.input.accepted`, and only that one point is
 * placed on the app's timeline: by the Mac's wall clock, which both processes stamp on every record,
 * checked against a round trip. The daemon cannot accept the input before the app sent it, and it
 * cannot emit its first reply later than the app received that reply, so its acceptance lies in
 * [packetSent, firstQuickReply - (replyEmitted - inputAccepted)]. A wall-clock estimate outside that
 * window (the clock stepped mid-turn) is clamped into it and the disagreement is reported. Durations
 * inside one process stay exact; only the hop between the processes carries the window's width.
 */

export type LatencyAlignmentMethod = "wallClock" | "wallClockClamped" | "appOnly" | "daemonOnly" | "noRecords";

export interface LatencyStage {
  stage: string;
  source: "app" | "daemon";
  /** Milliseconds from the turn anchor. */
  atMs: number;
  /** A model request or tool run: how long it took, from `atMs`. */
  durationMs?: number;
  /** A model request: when its first provider event arrived, from `atMs`. */
  firstEventMs?: number;
  label?: string;
  outcome?: string;
}

export interface TurnLatencyReport {
  contextId: string;
  modality?: "audio" | "text";
  anchor: string;
  alignment: {
    method: LatencyAlignmentMethod;
    /** Where the daemon's `inputAccepted` sits on this timeline. */
    daemonOffsetMs?: number;
    /** Causal bounds on `daemonOffsetMs`; a missing side had no record to bound it. */
    earliestMs?: number;
    latestMs?: number;
    /** How far outside the bounds the wall-clock estimate fell, when it was clamped. */
    wallClockDisagreementMs?: number;
  };
  stages: LatencyStage[];
  summary: Record<string, number | undefined>;
}

/** First record with one of these names marks the stage. Order is display order for equal times. */
const APP_STAGES: Array<[stage: string, names: string[]]> = [
  ["pttReleased", ["interaction.voiceReleased"]],
  ["textSubmitted", ["interaction.textSubmitted"]],
  ["transcriptFinal", ["interaction.transcriptFinal"]],
  ["contextCaptured", ["interaction.voiceContextCaptured", "interaction.textContextCaptured", "interaction.externalContextCaptured"]],
  ["packetSent", ["agent.submit.sent"]],
  ["firstQuickReply", ["interaction.quickReply", "interaction.streamedQuickReplyFinal"]],
  ["firstNarrationChunk", ["interaction.narrationChunk"]],
  ["speechRequested", ["interaction.speechStarted"]],
  ["ttsSynthFinished", ["speech.synthesisFinished"]],
  ["firstSound", ["speech.audioStarted"]],
];
const DAEMON_STAGES: Array<[stage: string, names: string[]]> = [
  ["inputAccepted", ["main.input.accepted"]],
  ["promptDelivered", ["main.prompt.delivered"]],
  ["firstDelta", ["main.response.firstDelta"]],
  ["replyEmitted", ["main.reply.emitted"]],
  ["turnSettled", ["main.turn.settled"]],
];
const CAPTURE_NAMES = new Set(APP_STAGES.find(([stage]) => stage === "contextCaptured")![1]);

/** Context ids of recent turns, oldest first, by when the daemon received their first record. */
export function recentTurnContextIds(records: TraceRecord[], last: number): string[] {
  const firstSeen = new Map<string, number>();
  for (const record of records) {
    if (!record.contextId) continue;
    if (record.name !== "main.input.accepted" && !CAPTURE_NAMES.has(record.name)) continue;
    if (!firstSeen.has(record.contextId)) firstSeen.set(record.contextId, record.sequence);
  }
  return [...firstSeen.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id).slice(-last);
}

/**
 * A turn's records: those carrying its context id, plus records without a context id whose input id the
 * turn owns (the app's voice input, linked by its capture record; the daemon's runtime turn, linked by
 * `main.turn.started`). A record naming another context never joins, so a reply that lands while the
 * next PTT is held does not pull the next turn in.
 */
export function turnRecords(records: TraceRecord[], contextId: string): TraceRecord[] {
  const inputIds = new Set<string>();
  for (const record of records) {
    if (record.contextId !== contextId || !record.inputId) continue;
    if (CAPTURE_NAMES.has(record.name) || record.name === "main.turn.started") inputIds.add(record.inputId);
  }
  return records.filter((record) => record.contextId === contextId || (!record.contextId && record.inputId !== undefined && inputIds.has(record.inputId)));
}

export function turnLatency(records: TraceRecord[], contextId: string): TurnLatencyReport {
  const mine = turnRecords(records, contextId);
  const app = mine.filter((record) => record.source === "app");
  const daemon = mine.filter((record) => record.source === "daemon");
  const first = (pool: TraceRecord[], names: string[]) => pool.find((record) => names.includes(record.name));

  const appAnchor = first(app, ["interaction.voiceReleased"]) ?? first(app, ["interaction.textSubmitted"]) ?? app[0];
  const daemonAnchor = first(daemon, ["main.input.accepted"]);
  const appAt = (record: TraceRecord) => record.monotonicMs - appAnchor!.monotonicMs;
  const alignment = align(app, daemon, appAnchor, daemonAnchor, appAt);
  const daemonAt = (record: TraceRecord) => (alignment.daemonOffsetMs ?? 0) + record.monotonicMs - daemonAnchor!.monotonicMs;

  const stages: LatencyStage[] = [];
  if (appAnchor) {
    for (const [stage, names] of APP_STAGES) {
      const record = first(app, names);
      if (record) stages.push({ stage, source: "app", atMs: round(appAt(record)) });
    }
  }
  if (daemonAnchor) {
    for (const [stage, names] of DAEMON_STAGES) {
      const record = first(daemon, names);
      if (record) stages.push({ stage, source: "daemon", atMs: round(daemonAt(record)), ...(record.outcome && stage === "turnSettled" ? { outcome: record.outcome } : {}) });
    }
    stages.push(...modelStages(daemon, daemonAt), ...toolStages(daemon, daemonAt));
  }
  const order = new Map([...APP_STAGES, ...DAEMON_STAGES].map(([stage], index) => [stage, index]));
  stages.sort((a, b) => a.atMs - b.atMs || (order.get(a.stage) ?? 99) - (order.get(b.stage) ?? 99));

  const at = (stage: string) => stages.find((entry) => entry.stage === stage)?.atMs;
  const between = (from: string, to: string) => { const start = at(from); const end = at(to); return start === undefined || end === undefined ? undefined : round(end - start); };
  const models = stages.filter((entry) => entry.stage === "model" && entry.durationMs !== undefined);
  const tools = stages.filter((entry) => entry.stage === "tool" && entry.durationMs !== undefined);
  const modality = mine.find((record) => record.modality)?.modality;
  const firstReply = [at("firstQuickReply"), at("firstNarrationChunk")].filter((value): value is number => value !== undefined);
  return {
    contextId,
    ...(modality ? { modality } : {}),
    anchor: appAnchor ? stageName(appAnchor) : daemonAnchor ? "inputAccepted" : "none",
    alignment,
    stages,
    summary: {
      sttMs: between("pttReleased", "transcriptFinal"),
      packetSentMs: at("packetSent"),
      promptDeliveredMs: at("promptDelivered"),
      promptToFirstDeltaMs: between("promptDelivered", "firstDelta"),
      modelCalls: models.length,
      modelMs: round(models.reduce((sum, entry) => sum + entry.durationMs!, 0)),
      toolCalls: tools.length,
      toolMs: round(tools.reduce((sum, entry) => sum + entry.durationMs!, 0)),
      firstReplyMs: firstReply.length ? Math.min(...firstReply) : undefined,
      firstSoundMs: at("firstSound"),
      turnSettledMs: at("turnSettled"),
    },
  };
}

function align(
  app: TraceRecord[],
  daemon: TraceRecord[],
  appAnchor: TraceRecord | undefined,
  daemonAnchor: TraceRecord | undefined,
  appAt: (record: TraceRecord) => number,
): TurnLatencyReport["alignment"] {
  if (!daemonAnchor) return { method: appAnchor ? "appOnly" : "noRecords" };
  if (!appAnchor) return { method: "daemonOnly", daemonOffsetMs: 0 };
  const sent = app.find((record) => record.name === "agent.submit.sent");
  const received = app.find((record) => record.name === "interaction.quickReply" || record.name === "interaction.streamedQuickReplyFinal");
  const emitted = daemon.find((record) => record.name === "main.reply.emitted");
  const earliest = sent ? appAt(sent) : undefined;
  const latest = received && emitted ? appAt(received) - (emitted.monotonicMs - daemonAnchor.monotonicMs) : undefined;
  const bounds = { ...(earliest === undefined ? {} : { earliestMs: round(earliest) }), ...(latest === undefined ? {} : { latestMs: round(latest) }) };
  const parsedWallMs = Date.parse(daemonAnchor.timestamp) - Date.parse(appAnchor.timestamp);
  // Without a usable wall clock, the earliest causal point is the best estimate left.
  const wallMs = Number.isFinite(parsedWallMs) ? parsedWallMs : earliest ?? 0;
  let placed = wallMs;
  if (latest !== undefined) placed = Math.min(placed, latest);
  // The lower bound wins a crossed window: sending is observed directly, the upper bound is derived.
  if (earliest !== undefined) placed = Math.max(placed, earliest);
  if (placed === wallMs) return { method: "wallClock", daemonOffsetMs: round(wallMs), ...bounds };
  return { method: "wallClockClamped", daemonOffsetMs: round(placed), ...bounds, wallClockDisagreementMs: round(wallMs - placed) };
}

function modelStages(daemon: TraceRecord[], daemonAt: (record: TraceRecord) => number): LatencyStage[] {
  const byRequest = new Map<string, { started?: TraceRecord; firstEvent?: TraceRecord; settled?: TraceRecord }>();
  for (const record of daemon) {
    const phase = record.name.startsWith("main.model.") ? record.name.slice("main.model.".length) : undefined;
    if (!record.target || (phase !== "started" && phase !== "firstEvent" && phase !== "settled")) continue;
    const entry = byRequest.get(record.target) ?? {};
    entry[phase] ??= record;
    byRequest.set(record.target, entry);
  }
  return [...byRequest.entries()].flatMap(([label, entry]) => {
    const start = entry.started ? daemonAt(entry.started)
      : entry.settled?.durationMs !== undefined ? daemonAt(entry.settled) - entry.settled.durationMs
        : undefined;
    if (start === undefined) return [];
    return [{
      stage: "model", source: "daemon" as const, atMs: round(start), label,
      ...(entry.firstEvent?.durationMs !== undefined ? { firstEventMs: round(entry.firstEvent.durationMs) } : {}),
      ...(entry.settled?.durationMs !== undefined ? { durationMs: round(entry.settled.durationMs) } : {}),
      outcome: entry.settled?.outcome ?? (entry.settled ? "settled" : "unfinished"),
    }];
  });
}

function toolStages(daemon: TraceRecord[], daemonAt: (record: TraceRecord) => number): LatencyStage[] {
  // A finish carries its duration, so its start is known without pairing; a start with no later
  // finish of the same tool name is a run that never reported back.
  const finished = daemon.filter((record) => record.name === "main.tool.finished" && record.durationMs !== undefined);
  const stages: LatencyStage[] = finished.map((record) => ({
    stage: "tool", source: "daemon", atMs: round(daemonAt(record) - record.durationMs!), durationMs: round(record.durationMs!),
    ...(record.target ? { label: record.target } : {}), ...(record.outcome ? { outcome: record.outcome } : {}),
  }));
  const finishesLeft = new Map<string, number>();
  for (const record of finished) finishesLeft.set(record.target ?? "", (finishesLeft.get(record.target ?? "") ?? 0) + 1);
  for (const record of daemon.filter((candidate) => candidate.name === "main.tool.started")) {
    const left = finishesLeft.get(record.target ?? "") ?? 0;
    if (left > 0) { finishesLeft.set(record.target ?? "", left - 1); continue; }
    stages.push({ stage: "tool", source: "daemon", atMs: round(daemonAt(record)), ...(record.target ? { label: record.target } : {}), outcome: "unfinished" });
  }
  return stages;
}

function stageName(record: TraceRecord): string {
  return [...APP_STAGES, ...DAEMON_STAGES].find(([, names]) => names.includes(record.name))?.[0] ?? record.name;
}

function round(value: number): number {
  return Math.round(value);
}

const ALIGNMENT_TEXT: Record<LatencyAlignmentMethod, string> = {
  wallClock: "daemon placed by wall clock",
  wallClockClamped: "wall clock fell outside the round trip; daemon clamped into it",
  appOnly: "app stages only (no daemon records for this context)",
  daemonOnly: "daemon stages only (no app records for this context)",
  noRecords: "no records for this context in the retained trace",
};

/** Human-readable table, one block per turn. JSON stays the default output. */
export function formatLatencyTable(turns: TurnLatencyReport[]): string {
  const blocks = turns.map((turn) => {
    const { alignment } = turn;
    const bounds = alignment.earliestMs === undefined && alignment.latestMs === undefined ? ""
      : ` (bounds ${alignment.earliestMs ?? "?"}..${alignment.latestMs ?? "?"} ms`
        + (alignment.wallClockDisagreementMs ? `, wall clock off by ${alignment.wallClockDisagreementMs} ms)` : ")");
    const header = `context ${turn.contextId}${turn.modality ? ` · ${turn.modality}` : ""} · from ${turn.anchor} · ${ALIGNMENT_TEXT[alignment.method]}${bounds}`;
    const rows = [["stage", "at ms", "+ms", "src", "detail"]];
    let previous: number | undefined;
    for (const stage of turn.stages) {
      const name = stage.stage === "model" ? stage.label ?? "model" : stage.label ? `${stage.stage} ${stage.label}` : stage.stage;
      const detail = [
        stage.firstEventMs === undefined ? undefined : `first event ${stage.firstEventMs} ms`,
        stage.durationMs === undefined ? undefined : `took ${stage.durationMs} ms`,
        stage.outcome,
      ].filter(Boolean).join(", ");
      rows.push([name, String(stage.atMs), previous === undefined ? "" : String(stage.atMs - previous), stage.source, detail]);
      previous = stage.atMs;
    }
    const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
    const lines = rows.map((row) => row.map((cell, column) => (column === 1 || column === 2 ? cell.padStart(widths[column]!) : cell.padEnd(widths[column]!))).join("  ").trimEnd());
    const summary = Object.entries(turn.summary).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}=${value}`).join(" ");
    return [header, ...lines, `summary ${summary}`].join("\n");
  });
  return `${blocks.join("\n\n")}\n`;
}
