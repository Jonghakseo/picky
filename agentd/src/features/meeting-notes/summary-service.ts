import { MeetingSummaryResultSchema, type MeetingSummaryRequest, type MeetingSummaryResult } from "../../domain/meeting.js";
import { buildMeetingSummaryPrompt, MEETING_SUMMARY_SYSTEM_PROMPT, MEETING_SUMMARY_TOOL, type MeetingSummaryTool } from "./summary-prompt.js";
import { budgetTranscript, DEFAULT_TRANSCRIPT_TOKEN_BUDGET } from "./transcript-budget.js";

export interface MeetingNotesCompleter {
  /** With `tool`, resolves to that tool call's arguments as JSON text. */
  complete(input: { system: string; prompt: string; maxTokens?: number; signal?: AbortSignal; tool?: MeetingSummaryTool }): Promise<string>;
}

export interface MeetingNotesServiceOptions {
  completer: MeetingNotesCompleter;
  /** Defaults to `DEFAULT_TRANSCRIPT_TOKEN_BUDGET`. */
  transcriptTokenBudget?: number;
  /** One line for the daemon's log; event and scalar fields only (never transcript text). */
  log?: (event: string, fields?: Record<string, string | number | boolean>) => void;
}

/** The model's arguments before nulls become absent and the time becomes milliseconds. */
interface RawNotes {
  suggestedTitle?: string | null;
  summary?: unknown;
  decisions?: unknown;
  actions?: unknown;
}

export class MeetingNotesService {
  constructor(private readonly options: MeetingNotesServiceOptions) {}

  async summarize(request: MeetingSummaryRequest, signal?: AbortSignal): Promise<MeetingSummaryResult> {
    if (request.transcript.trim() === "") return { summary: "", decisions: [], actions: [] };
    const transcript = budgetTranscript(request.transcript, this.options.transcriptTokenBudget ?? DEFAULT_TRANSCRIPT_TOKEN_BUDGET);
    if (transcript.cut) this.options.log?.("meeting transcript cut to budget", { totalLines: transcript.totalLines, keptLines: transcript.keptLines });
    const reply = await this.options.completer.complete({
      system: MEETING_SUMMARY_SYSTEM_PROMPT,
      prompt: buildMeetingSummaryPrompt(request, transcript),
      ...(signal ? { signal } : {}),
      tool: MEETING_SUMMARY_TOOL,
    });
    return readNotes(reply, request);
  }
}

/** Throws when the reply is not a valid notes object; a model's loose habits (null, a made-up quote) are repaired first. */
function readNotes(reply: string, request: MeetingSummaryRequest): MeetingSummaryResult {
  let raw: RawNotes;
  try {
    raw = JSON.parse(reply) as RawNotes;
  } catch {
    throw new Error("The model's meeting notes were not valid JSON.");
  }
  if (typeof raw !== "object" || raw === null || !Array.isArray(raw.actions)) throw new Error("The model's meeting notes had no action list.");
  const kept = new Set(request.keptActions.map(normalize));
  const lines = timedLines(request.transcript);
  const actions: unknown[] = [];
  for (const entry of raw.actions as unknown[]) {
    const action = readAction(entry, lines);
    if (!action) continue;
    const key = normalize(action.title);
    // Handled actions are not repeated, and the model listing one twice counts once.
    if (kept.has(key)) continue;
    kept.add(key);
    actions.push(action);
  }
  const title = typeof raw.suggestedTitle === "string" ? raw.suggestedTitle.trim() : "";
  const parsed = MeetingSummaryResultSchema.safeParse({
    ...(title !== "" ? { suggestedTitle: title.slice(0, 200) } : {}),
    summary: raw.summary,
    decisions: raw.decisions,
    actions,
  });
  if (!parsed.success) throw new Error(`The model's meeting notes did not match the expected shape: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  return parsed.data;
}

/** One action as the model wrote it, with its quote checked against the transcript and its evidence time settled. */
function readAction(entry: unknown, lines: readonly TimedLine[]): { title: string; kind: unknown; evidenceMs?: number; quote?: string } | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const item = entry as { title?: unknown; kind?: unknown; time?: unknown; quote?: unknown };
  const title = typeof item.title === "string" ? item.title.trim() : "";
  if (title === "") return undefined;
  const located = locateQuote(item.quote, lines);
  const evidenceMs = located?.ms ?? parseTimestamp(item.time);
  return { title, kind: item.kind, ...(evidenceMs !== undefined ? { evidenceMs } : {}), ...(located ? { quote: located.quote } : {}) };
}

function normalize(text: string): string {
  return text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

interface TimedLine {
  ms: number | undefined;
  /** The line without its `[mm:ss]` and speaker prefix, whitespace-collapsed. */
  body: string;
}

const LINE_PREFIX = /^\[(\d+:\d{2}(?::\d{2})?)\]\s*(?:[^\s:]{1,20}:\s*)?/;

function timedLines(transcript: string): TimedLine[] {
  return transcript.split("\n").map((line) => {
    const match = LINE_PREFIX.exec(line);
    return { ms: match ? parseTimestamp(match[1]) : undefined, body: normalize(match ? line.slice(match[0].length) : line) };
  });
}

/** `12:34` is minutes and seconds, `1:02:03` hours, minutes, seconds. */
export function parseTimestamp(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^\[?(\d+):(\d{2})(?::(\d{2}))?\]?$/.exec(value.trim());
  if (!match) return undefined;
  const [, a, b, c] = match;
  const seconds = c === undefined ? Number(a) * 60 + Number(b) : Number(a) * 3600 + Number(b) * 60 + Number(c);
  return Number.isSafeInteger(seconds) ? seconds * 1000 : undefined;
}

/** The quote counts only when it really appears in one transcript line; that line's time then wins over the model's. */
function locateQuote(quote: unknown, lines: readonly TimedLine[]): { quote: string; ms: number | undefined } | undefined {
  if (typeof quote !== "string") return undefined;
  const needle = normalize(quote);
  if (needle === "") return undefined;
  const line = lines.find((candidate) => candidate.body.includes(needle));
  if (!line) return undefined;
  return { quote: quote.trim().slice(0, 500), ms: line.ms };
}
