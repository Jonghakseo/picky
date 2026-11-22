import { MEETING_NO_PERSONA_NAME, type MeetingReplyRequest } from "../../domain/meeting.js";
import { contextTerms } from "../../domain/meeting-context.js";
import type { RuntimeTextStreamer } from "../../runtime/types.js";
import type { MemorySnapshot } from "../memory/types.js";
import { relevantMeetingMemories } from "../meeting-notes/summary-service.js";
import { backgroundOf, buildConversationMessages, newConversationFrame, noteChanges, type ConversationFrame } from "./prompt.js";
import { SentenceSplitter } from "./sentences.js";

/** Two or three spoken sentences need far less; the cap only stops a model that will not stop. */
export const REPLY_MAX_TOKENS = 800;
/** Meetings whose system prompt is kept. A virtual meeting is talked one at a time; a few cover going back to an earlier one. */
const KEPT_FRAMES = 8;

export interface VirtualMeetingReplyServiceOptions {
  streamer: RuntimeTextStreamer;
  /** The user's Memory Layer, read only, as meeting notes read it. */
  memory?: { list(): Promise<Pick<MemorySnapshot, "entries">> };
  log?: (event: string, fields?: Record<string, string | number | boolean>) => void;
}

function abortError(): Error {
  const error = new Error("The reply was cancelled.");
  error.name = "AbortError";
  return error;
}

/**
 * Writes the persona's next words in a virtual meeting (`replyVirtualMeeting`), a sentence at a time as the model writes them.
 * Each meeting keeps the system prompt of its first reply in this process (`prompt.ts`), so the model's prompt cache holds for the
 * whole conversation; a primary that restarts writes it again from what the Host sends.
 */
export class VirtualMeetingReplyService {
  private readonly frames = new Map<string, ConversationFrame>();

  constructor(private readonly options: VirtualMeetingReplyServiceOptions) {}

  /**
   * Resolves after the last sentence; rejects when the model fails, writes nothing, or `signal` aborts. Once `signal` aborts no
   * sentence is delivered.
   */
  async reply(request: MeetingReplyRequest, onSentence: (text: string) => void, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw abortError();
    const frame = await this.frameFor(request);
    const messages = buildConversationMessages(frame, request);
    const splitter = new SentenceSplitter();
    let delivered = 0;
    const deliver = (sentences: string[]): void => {
      for (const sentence of sentences) {
        if (signal?.aborted) return;
        delivered += 1;
        onSentence(sentence);
      }
    };
    await this.options.streamer.stream({
      system: frame.system,
      messages,
      maxTokens: REPLY_MAX_TOKENS,
      ...(signal ? { signal } : {}),
      cacheKey: `picky-virtual-meeting-${request.meetingId}`,
    }, (text) => deliver(splitter.push(text)));
    if (signal?.aborted) throw abortError();
    deliver(splitter.finish());
    if (delivered === 0) throw new Error("The model's reply was empty.");
  }

  /** The meeting's kept frame with any change noted (agenda, talk mode, background), or a new frame from this request. */
  private async frameFor(request: MeetingReplyRequest): Promise<ConversationFrame> {
    const kept = this.frames.get(request.meetingId);
    if (kept) {
      // Most recently used last, so the oldest is the one let go.
      this.frames.delete(request.meetingId);
      this.frames.set(request.meetingId, kept);
      noteChanges(kept, request);
      return kept;
    }
    // A meeting without a persona is named Picky: as a search word it would bring in every memory that mentions Picky.
    const persona = request.persona.name === MEETING_NO_PERSONA_NAME ? [] : [request.persona.name];
    const memories = await relevantMeetingMemories(this.options.memory, {
      title: request.title,
      attendees: [...persona, ...contextTerms(request.context)],
    });
    if (memories.length > 0) this.options.log?.("virtual meeting reads memories", { count: memories.length });
    const background = backgroundOf(request);
    const frame = newConversationFrame(request, background, memories);
    this.frames.set(request.meetingId, frame);
    while (this.frames.size > KEPT_FRAMES) this.frames.delete(this.frames.keys().next().value as string);
    return frame;
  }
}
