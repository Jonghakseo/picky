import {
  briefingHasUserMaterial, MeetingActionOwnerSchema, MeetingBriefingResultSchema, MeetingCandidateResultSchema, MeetingSummaryResultSchema,
  type CalendarEvent, type MeetingActionOwner, type MeetingBriefingRequest, type MeetingBriefingResult, type MeetingCalendar, type MeetingCandidateRequest,
  type MeetingCandidateResult, type MeetingSummaryRequest, type MeetingSummaryResult,
} from "../../domain/meeting.js";
import type { MemorySnapshot } from "../memory/types.js";
import type { MeetingMaterialReadRequest, MeetingMaterialReadResult } from "../../domain/meeting-material.js";
import {
  BRIEFING_TASK_TIMEOUT_MS, buildMeetingBriefingPrompt, buildMeetingBriefingRevisionInstruction, MEETING_BRIEFING_RESEARCH_INSTRUCTION,
  MEETING_BRIEFING_SYSTEM_PROMPT, MEETING_BRIEFING_TOOL, type BriefingMemory,
} from "./briefing-prompt.js";
import {
  buildMaterialReadMaterial, MATERIAL_READ_TIMEOUT_MS, MEETING_MATERIAL_READ_INSTRUCTION, parseBriefingSources, readMaterialOutcome,
} from "./material-prompt.js";
import {
  buildMeetingCandidatesPrompt, CANDIDATE_MAX_TOKENS, MAX_CANDIDATES, MEETING_CANDIDATES_SYSTEM_PROMPT, MEETING_CANDIDATES_TOOL,
} from "./candidates-prompt.js";
import {
  asksForFeedback, buildMeetingSummaryPrompt, MAX_FEEDBACK_CHARS, MEETING_SUMMARY_TOOL, MEETING_SUMMARY_TOOL_WITH_FEEDBACK, meetingSummarySystemPrompt, type MeetingSummaryTool,
} from "./summary-prompt.js";
import { budgetTranscript, DEFAULT_TRANSCRIPT_TOKEN_BUDGET } from "./transcript-budget.js";
import { contextTerms } from "../../domain/meeting-context.js";

export interface MeetingNotesCompleter {
  /** With `tool`, resolves to that tool call's arguments as JSON text. */
  complete(input: { system: string; prompt: string; maxTokens?: number; signal?: AbortSignal; tool?: MeetingSummaryTool }): Promise<string>;
}

/**
 * Runs a Task worker for a meeting and resolves with what it reported, whatever its status (`application/meeting-tasks.ts`). Runs
 * that share a `key` are revisions of one Task. Rejects when the run ran too long (an error named `MeetingTaskTimeoutError`) or
 * was cancelled.
 */
export interface MeetingWorkerTasks {
  run(
    request: { key?: string; title: string; material: string; instruction: string; revisionInstruction?: string; timeoutMs?: number },
    signal?: AbortSignal,
  ): Promise<{ status: "success" | "failed" | "blocked"; summary: string; artifacts: string[]; blockers: string[] }>;
}

export interface MeetingNotesServiceOptions {
  completer: MeetingNotesCompleter;
  /** Absent where no Task worker runs (mock runtime): every briefing is then the one model call, and no link can be read. */
  tasks?: MeetingWorkerTasks;
  /** A cheaper completer for the live candidate finder (short replies, called often). Defaults to `completer`. */
  candidateCompleter?: MeetingNotesCompleter;
  /** The user's primary calendar. Absent when no connector runs here (mock runtime). */
  calendar?: MeetingCalendar;
  /** The user's Memory Layer, read only: what it knows about a meeting's people for its briefing and its notes. Absent when it cannot be read here. */
  memory?: { list(): Promise<Pick<MemorySnapshot, "entries">> };
  /** Defaults to `DEFAULT_TRANSCRIPT_TOKEN_BUDGET`. */
  transcriptTokenBudget?: number;
  /** One line for the daemon's log; event and scalar fields only (never transcript text). */
  log?: (event: string, fields?: Record<string, string | number | boolean>) => void;
}

/** The model's arguments before nulls become absent and the time becomes milliseconds. */
interface RawNotes {
  suggestedTitle?: string | null;
  feedback?: unknown;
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
    // The context's own terms find memories too ("Altos" in the context finds what the user remembers about Altos).
    const memories = await this.relevantMemories({ title: request.title, attendees: [...request.attendees, ...contextTerms(request.context)] });
    if (memories.length > 0) this.options.log?.("meeting summary reads memories", { count: memories.length });
    const reply = await this.options.completer.complete({
      system: meetingSummarySystemPrompt(request),
      prompt: buildMeetingSummaryPrompt(request, transcript, memories),
      ...(signal ? { signal } : {}),
      tool: asksForFeedback(request) ? MEETING_SUMMARY_TOOL_WITH_FEEDBACK : MEETING_SUMMARY_TOOL,
    });
    return readNotes(reply, request);
  }

  /** `connected: false` when there is no calendar to read here or none is connected. */
  async listCalendarEvents(input: { from: string; to: string }, signal?: AbortSignal): Promise<{ connected: boolean; events: CalendarEvent[] }> {
    if (!this.options.calendar) return { connected: false, events: [] };
    return await this.options.calendar.listEvents(input, signal);
  }

  /**
   * A briefing the user gave something to work from (a memo, context, instructions, or a note) is gathered by a Task worker, which can
   * open what the user linked. Any other briefing, and one whose Task failed or ran too long, is the one model call from what the Host
   * sent, so a briefing still arrives.
   */
  async writeBriefing(request: MeetingBriefingRequest, signal?: AbortSignal): Promise<MeetingBriefingResult> {
    const memories = await this.relevantMemories(request);
    const material = buildMeetingBriefingPrompt(request, memories);
    if (this.options.tasks && briefingHasUserMaterial(request)) {
      try {
        const outcome = await this.options.tasks.run({
          key: request.meetingId,
          title: request.title.trim() || "Meeting briefing",
          material,
          instruction: MEETING_BRIEFING_RESEARCH_INSTRUCTION,
          revisionInstruction: buildMeetingBriefingRevisionInstruction(request.note),
          timeoutMs: BRIEFING_TASK_TIMEOUT_MS,
        }, signal);
        if (outcome.status !== "success") throw new Error(outcome.blockers[0] ?? `The briefing's Task ended as ${outcome.status}.`);
        const sources = parseBriefingSources(outcome.artifacts);
        return { ...readBriefing(JSON.stringify({ body: outcome.summary })), ...(sources.length > 0 ? { sources } : {}) };
      } catch (error) {
        if (signal?.aborted) throw error;
        this.options.log?.("meeting briefing task failed, writing without it", { error: error instanceof Error ? error.message : String(error) });
      }
    }
    const reply = await this.options.completer.complete({
      system: MEETING_BRIEFING_SYSTEM_PROMPT,
      prompt: material,
      maxTokens: 2000,
      ...(signal ? { signal } : {}),
      tool: MEETING_BRIEFING_TOOL,
    });
    return readBriefing(reply);
  }

  /**
   * Reads one link of a meeting's materials with a Task worker. A link that could not be read is an answer with `failure`, not a
   * rejection; only a cancelled request rejects.
   */
  async readMaterial(request: MeetingMaterialReadRequest, signal?: AbortSignal): Promise<MeetingMaterialReadResult> {
    if (!this.options.tasks) return { failure: "noTool" };
    try {
      const outcome = await this.options.tasks.run({
        title: `Read ${request.url}`.slice(0, 120),
        material: buildMaterialReadMaterial(request),
        instruction: MEETING_MATERIAL_READ_INSTRUCTION,
        timeoutMs: MATERIAL_READ_TIMEOUT_MS,
      }, signal);
      return readMaterialOutcome(outcome);
    } catch (error) {
      if (signal?.aborted) throw error;
      const timedOut = error instanceof Error && error.name === "MeetingTaskTimeoutError";
      this.options.log?.("meeting material read failed", { timedOut, error: error instanceof Error ? error.message : String(error) });
      return { failure: timedOut ? "timedOut" : "failed" };
    }
  }

  async findCandidates(request: MeetingCandidateRequest, signal?: AbortSignal): Promise<MeetingCandidateResult> {
    const recent = lastLines(request.recent, MAX_RECENT_CHARS);
    if (recent.trim() === "") return { candidates: [] };
    const reply = await (this.options.candidateCompleter ?? this.options.completer).complete({
      system: MEETING_CANDIDATES_SYSTEM_PROMPT,
      prompt: buildMeetingCandidatesPrompt({ ...request, recent }),
      maxTokens: CANDIDATE_MAX_TOKENS,
      ...(signal ? { signal } : {}),
      tool: MEETING_CANDIDATES_TOOL,
    });
    return readCandidates(reply, recent, request.known);
  }

  private async relevantMemories(request: Pick<MeetingBriefingRequest, "title" | "attendees">): Promise<BriefingMemory[]> {
    return await relevantMeetingMemories(this.options.memory, request);
  }
}

/**
 * Memories that name an attendee (or a context term) in full or the meeting's title; a memory that cannot be read is no reason to skip.
 * The virtual meeting's conversation reads the user's memory the same way (`features/virtual-meeting`).
 */
export async function relevantMeetingMemories(
  memory: { list(): Promise<Pick<MemorySnapshot, "entries">> } | undefined,
  request: Pick<MeetingBriefingRequest, "title" | "attendees">,
): Promise<BriefingMemory[]> {
  if (!memory) return [];
  // Whole names and the whole title only: a first name or a common word would pull in every memory that happens to share it.
  const needles = [...request.attendees, request.title].map((text) => normalize(text)).filter((text) => text.length >= 3);
  if (needles.length === 0) return [];
  const matchers = needles.map(wholeTextMatcher);
  try {
    const { entries } = await memory.list();
    return entries
      .filter((entry) => {
        const haystack = normalize(`${entry.title}\n${entry.content}`);
        return matchers.some((matches) => matches(haystack));
      })
      .slice(0, 6)
      .map((entry) => ({ title: entry.title, content: entry.content }));
  } catch {
    return [];
  }
}

/**
 * Finds `needle` as whole words: no letter or digit right before it, and none right after it. Korean may follow a name with a particle
 * ("Jonghak Seo님은", "김지원님과"), so a Hangul letter after the needle is allowed, and for a needle that ends in Hangul only the start is checked.
 */
function wholeTextMatcher(needle: string): (haystack: string) => boolean {
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tail = /\p{Script=Hangul}$/u.test(needle) ? "" : "(?!(?:(?!\\p{Script=Hangul})\\p{L}|\\p{N}))";
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}${tail}`, "u");
  return (haystack) => pattern.test(haystack);
}

/** Live lines since the last call are short; this only stops a runaway request from filling the context. */
const MAX_RECENT_CHARS = 12_000;

function lastLines(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const tail = text.slice(text.length - maxChars);
  const newline = tail.indexOf("\n");
  return newline === -1 ? tail : tail.slice(newline + 1);
}

function readBriefing(reply: string): MeetingBriefingResult {
  let raw: { body?: unknown };
  try {
    raw = JSON.parse(reply) as typeof raw;
  } catch {
    throw new Error("The model's briefing was not valid JSON.");
  }
  const body = typeof raw?.body === "string" ? raw.body.trim().slice(0, 8000) : "";
  const parsed = MeetingBriefingResultSchema.safeParse({ body });
  if (!parsed.success) throw new Error("The model's briefing was empty.");
  return parsed.data;
}

/** Candidates whose time is not a line of the new transcript, repeats of `known`, and empty titles are dropped. */
function readCandidates(reply: string, recent: string, known: readonly string[]): MeetingCandidateResult {
  let raw: { candidates?: unknown };
  try {
    raw = JSON.parse(reply) as typeof raw;
  } catch {
    throw new Error("The model's action candidates were not valid JSON.");
  }
  if (typeof raw !== "object" || raw === null || !Array.isArray(raw.candidates)) throw new Error("The model's answer had no candidate list.");
  const lineTimes = new Set(timedLines(recent).flatMap((line) => (line.ms === undefined ? [] : [line.ms])));
  const seen = new Set(known.map(normalize));
  const candidates: Array<{ atMs: number; title: string }> = [];
  for (const entry of raw.candidates as unknown[]) {
    if (candidates.length >= MAX_CANDIDATES) break;
    if (typeof entry !== "object" || entry === null) continue;
    const item = entry as { time?: unknown; title?: unknown };
    const title = typeof item.title === "string" ? item.title.trim().slice(0, 300) : "";
    const atMs = parseTimestamp(item.time);
    if (title === "" || atMs === undefined || !lineTimes.has(atMs)) continue;
    const key = normalize(title);
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({ atMs, title });
  }
  return MeetingCandidateResultSchema.parse({ candidates });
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
  // Feedback is read only when it was asked for; a model that adds it to other notes is not listened to.
  const feedback = asksForFeedback(request) && typeof raw.feedback === "string" ? withoutFieldTags(raw.feedback, "feedback").slice(0, MAX_FEEDBACK_CHARS) : "";
  const parsed = MeetingSummaryResultSchema.safeParse({
    ...(title !== "" ? { suggestedTitle: title.slice(0, 200) } : {}),
    ...(feedback !== "" ? { feedback } : {}),
    summary: raw.summary,
    decisions: raw.decisions,
    actions,
  });
  if (!parsed.success) throw new Error(`The model's meeting notes did not match the expected shape: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  return parsed.data;
}

/**
 * A text field without the field's own name as a tag around it: a model that read the prompt's `<feedback_instructions>` block
 * closed its answer with `</feedback>`, and the notes showed it (2026-11-22).
 */
function withoutFieldTags(text: string, field: string): string {
  return text.trim().replace(new RegExp(`^<${field}>\\s*`, "i"), "").replace(new RegExp(`\\s*</${field}>$`, "i"), "").trim();
}

/** One action as the model wrote it, with its quote checked against the transcript and its evidence time settled. */
function readAction(entry: unknown, lines: readonly TimedLine[]): { title: string; owner: MeetingActionOwner; ownerName?: string; evidenceMs?: number; quote?: string } | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const item = entry as { title?: unknown; owner?: unknown; ownerName?: unknown; time?: unknown; quote?: unknown };
  const title = typeof item.title === "string" ? item.title.trim() : "";
  if (title === "") return undefined;
  const located = locateQuote(item.quote, lines);
  const evidenceMs = located?.ms ?? parseTimestamp(item.time);
  return { title, ...readOwner(item.owner, item.ownerName), ...(evidenceMs !== undefined ? { evidenceMs } : {}), ...(located ? { quote: located.quote } : {}) };
}

/** An owner the model got wrong counts as not known; a name stays only with `other`, cut to the schema's length. */
function readOwner(owner: unknown, ownerName: unknown): { owner: MeetingActionOwner; ownerName?: string } {
  const parsed = MeetingActionOwnerSchema.safeParse(owner);
  if (!parsed.success) return { owner: "unknown" };
  const name = parsed.data === "other" && typeof ownerName === "string" ? ownerName.trim().slice(0, 100) : "";
  return name !== "" ? { owner: parsed.data, ownerName: name } : { owner: parsed.data };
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
