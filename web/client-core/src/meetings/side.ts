/**
 * Meetings as a part of client-core. While a native helper that records is attached and this client shows things to the user, it is the
 * Host's meeting worker; without one the Host refuses to record and says why. The desk and a saved recording's player belong here too.
 */
import { stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import type { MeetingSegment, MeetingSettings, MeetingSummary } from "@src/domain/meeting";
import { errorMessage, type Log } from "../log";
import type { HostFrame } from "../host/host-client";
import type { NativePort } from "../native/port";
import type { InspectedFile, LiveMeeting, MeetingLiveState, MeetingSideTopicStates } from "../page/protocol";
import type { Clock } from "../voice/ports";
import { systemClock } from "../voice/ports";
import { VoiceProblem } from "../voice/provider-errors";
import type { SpeechServiceOptions } from "../voice/speech-services";
import { OnDeviceTranscriber, type Transcriber } from "../voice/transcription";
import { makeTranscriber } from "../voice/transcription-services";
import type { MeetingSide as TalkKeySide } from "../voice/turn-runtime";
import type { VoiceSettings } from "../voice/voice-settings";
import type { ConversationParts, ConversationStart, TalkFailure } from "./conversation";
import { MeetingDesk } from "./desk";
import { HandsFree, PushToTalk } from "./listeners";
import type { DetectedCall, MeetingPorts, SpeechLanguage } from "./ports";
import { SavedPlayback } from "./saved-playback";
import { MeetingSpeaker } from "./speaker";
import { isWorkerFrame, MeetingWorker } from "./worker";

const isText = (path: string): boolean => [".txt", ".md", ".srt", ".vtt"].includes(extname(path).toLowerCase());

export type MeetingSideTopic = keyof MeetingSideTopicStates;

export interface MeetingsSideOptions extends Pick<SpeechServiceOptions, "secrets" | "edgeEndpoint"> {
  /** Resolves on the Host's acknowledgement. */
  readonly send: (command: HostFrame) => Promise<void>;
  /** What was said before a continued conversation went on. */
  readonly transcript: (meetingId: string, toMs: number) => Promise<readonly MeetingSegment[]>;
  readonly voiceSettings: () => VoiceSettings;
  readonly meetingSettings: () => MeetingSettings | null;
  readonly language: () => SpeechLanguage;
  readonly agentName: () => string;
  /** Picky stops speaking: the other side of a conversation is about to. */
  readonly silencePicky: () => void;
  readonly changed: (topic: MeetingSideTopic) => void;
  readonly notesReady: (meeting: MeetingSummary) => void;
  /** Listening or the sound device failed: said once, outside the card. */
  readonly talkFailed: (meetingId: string, failure: "listening" | "audio") => void;
  readonly clock?: Clock;
  readonly environment?: SpeechServiceOptions["environment"];
  readonly log: Log;
}

export class MeetingsSide {
  readonly desk: MeetingDesk;
  readonly playback: SavedPlayback;
  /** What the voice asks when the talk key moves. */
  readonly talkKey: TalkKeySide;
  private ports?: MeetingPorts;
  private worker?: MeetingWorker;
  private isPresenting = false;
  private toldFailure?: TalkFailure;
  /** The transcript before the run that goes on now. */
  private earlier: LiveMeeting["lines"] = [];
  private call: DetectedCall | null = null;
  private stopWatching?: () => void;

  constructor(private readonly options: MeetingsSideOptions) {
    const { changed, notesReady } = options;
    this.desk = new MeetingDesk({ changed: () => changed("meetingDesk"), notesReady });
    this.playback = new SavedPlayback(() => this.ports?.saved, () => changed("meetingPlayback"));
    const conversation = () => this.worker?.shortcut ?? "none";
    this.talkKey = {
      get conversation() { return conversation(); },
      talkKey: (isDown) => this.worker?.conversation.pushToTalk(isDown),
      holdListening: (isHeld) => this.worker?.conversation.holdListening(isHeld),
    };
  }

  static owns(topic: string): topic is MeetingSideTopic {
    return topic === "meetingLive" || topic === "meetingDesk" || topic === "meetingPlayback";
  }

  /** It registers as the Host's worker. */
  get canRecord(): boolean {
    return this.worker !== undefined;
  }

  read(topic: MeetingSideTopic): MeetingSideTopicStates[MeetingSideTopic] {
    if (topic === "meetingDesk") return this.desk.state;
    return topic === "meetingPlayback" ? this.playback.view : this.liveState();
  }

  attach(native: NativePort): () => void {
    this.ports = native.meetings;
    this.restart(native);
    return () => {
      if (this.ports !== native.meetings) return;
      this.ports = undefined;
      this.restart(undefined);
    };
  }

  setPresenting(isPresenting: boolean, native: NativePort | undefined): void {
    if (this.isPresenting === isPresenting) return;
    this.isPresenting = isPresenting;
    this.restart(native);
  }

  receive(frame: HostFrame): void {
    if (isWorkerFrame(frame)) this.worker?.receive(frame);
  }

  /** One more look at the Host's list and settings. */
  listed(meetings: readonly MeetingSummary[]): void {
    this.desk.listed(meetings);
    this.watchCalls();
  }

  /** The user said no to a meeting's row or to a call. */
  note(as: Parameters<MeetingDesk["note"]>[0], meetingId: string): void {
    this.desk.note(as, meetingId);
    this.desk.callChanged(this.call?.id);
  }

  /** Nobody listens for calls before the Host's settings say that the user wants it, and what was seen is then forgotten. */
  private watchCalls(): void {
    const isWanted = this.worker !== undefined && this.options.meetingSettings()?.detectCalls === true;
    if (isWanted === (this.stopWatching !== undefined)) return;
    if (isWanted) this.stopWatching = this.ports!.calls.watch((call) => this.callChanged(call));
    else {
      this.stopWatching?.();
      this.stopWatching = undefined;
      this.callChanged(null);
    }
  }

  private callChanged(call: DetectedCall | null): void {
    this.call = call;
    this.desk.callChanged(call?.id);
    this.options.changed("meetingLive");
  }

  disconnected(): void {
    this.worker?.disconnected();
  }

  stop(): void {
    this.ports = undefined;
    this.restart(undefined);
  }

  say(meetingId: string, text: string): boolean {
    const conversation = this.worker?.conversation;
    return conversation?.activeId === meetingId && conversation.say(text);
  }

  /**
   * What the import sheet says about a file: its own time, else the earlier of the file's dates (Windows gives a copy a new creation
   * date). A recording nobody could open keeps that date too, so its event is still offered; a text has none.
   */
  async inspect(path: string): Promise<InspectedFile> {
    const { size, birthtimeMs, mtimeMs } = await stat(path);
    const media = await this.ports?.saved.inspect(path).catch(() => null) ?? null;
    const written = new Date(Math.min(birthtimeMs || mtimeMs, mtimeMs)).toISOString();
    return { path, name: basename(path), bytes: size, ...(media ? { durationMs: media.durationMs } : {}), ...(isText(path) ? {} : { recordedAt: media?.recordedAt ?? written }) };
  }

  /** Everything the Host asked for so far is done. For tests. */
  async settled(): Promise<void> {
    await this.worker?.settled();
  }

  private restart(native: NativePort | undefined): void {
    this.playback.close();
    this.worker?.stop();
    this.worker = native?.meetings && this.isPresenting ? this.start(native, native.meetings) : undefined;
    this.watchCalls();
    this.options.changed("meetingLive");
  }

  private start(native: NativePort, ports: MeetingPorts): MeetingWorker {
    const { send, meetingSettings, language, silencePicky, log, clock = systemClock } = this.options;
    const worker: MeetingWorker = new MeetingWorker({
      ports, clock, send, language, log,
      settings: meetingSettings,
      conversationStarts: silencePicky,
      parts: (start) => this.parts(start, native, ports, clock),
      changed: () => { if (this.worker === worker) this.liveChanged(worker); },
    });
    return worker;
  }

  private liveChanged({ conversation }: MeetingWorker): void {
    const { failure, activeId } = conversation;
    if (failure !== this.toldFailure) {
      this.toldFailure = failure;
      if (activeId !== undefined && (failure === "listening" || failure === "audio")) this.options.talkFailed(activeId, failure);
    }
    this.options.changed("meetingLive");
  }

  private liveState(): MeetingLiveState {
    const { worker } = this;
    return { canRecord: worker !== undefined, live: worker ? this.live(worker) : null, groqFinishedMs: Object.fromEntries(worker?.groqFinishedMs ?? []), call: this.call };
  }

  private live({ conversation, recording }: MeetingWorker): LiveMeeting | null {
    if (conversation.activeId !== undefined) {
      const { activeId: meetingId, floor, failure, elapsedMs } = conversation;
      const elapsed = Math.floor(elapsedMs / 1_000);
      if (floor === "off") return { meetingId, elapsed, lines: [], health: "listening", floor: "preparing" };
      const lines = [...this.earlier, ...conversation.lines.map(({ id, speaker, text, isFinal }) => ({ id: `live-${id}`, speaker, text, isFinal }))];
      return { meetingId, elapsed, lines, health: "listening", ...(floor === "paused" ? {} : { floor }), ...(failure === "reply" || failure === "voice" ? { failure } : {}) };
    }
    if (!recording) return null;
    const { meetingId, live } = recording;
    return { meetingId, elapsed: Math.floor(live.elapsedMs / 1_000), lines: live.lines.map(({ id, ...line }) => ({ id: String(id), ...line })), health: live.health };
  }

  // MARK: The parts of a conversation

  private parts(start: ConversationStart, native: NativePort, ports: MeetingPorts, clock: Clock): ConversationParts {
    const { language, agentName, voiceSettings, secrets, edgeEndpoint, log, environment = process.env } = this.options;
    const { mode, folder, offsetMs } = start;
    void this.readEarlier(start);
    return {
      prepare: async (signal) => { if (mode === "handsFree") await ports.conversation.prepareHandsFree(language(), signal); },
      open: async (events, stopped) => {
        let pushToTalk: PushToTalk | undefined;
        const audio = await ports.conversation.open({ folder, offsetMs, mode }, { frames: (pcm) => pushToTalk?.frames(pcm), stopped });
        if (mode === "pushToTalk") pushToTalk = new PushToTalk({ audio, transcriber: this.transcriber(native, clock), agentName: agentName(), clock }, events);
        const speaker = new MeetingSpeaker({ settings: voiceSettings(), playback: audio.playback, systemVoice: native.systemVoice, secrets, environment, edgeEndpoint, clock, log });
        return { audio, speaker, listener: pushToTalk ?? new HandsFree(audio, language(), clock, events) };
      },
    };
  }

  /** The service of the settings, or the recognizer of this computer where that one is not set up. */
  private transcriber(native: NativePort, clock: Clock): Transcriber {
    const { secrets, environment = process.env, language, log, voiceSettings } = this.options;
    const chosen = makeTranscriber(voiceSettings(), native.recognizer, { secrets, environment, clock, log, language });
    const own = new OnDeviceTranscriber(native.recognizer);
    return {
      start: (hints, listener) => chosen.start(hints, listener).catch((error: unknown) => {
        if (error instanceof VoiceProblem && error.code === "notConfigured") return own.start(hints, listener);
        throw error;
      }),
    };
  }

  private async readEarlier({ meetingId, offsetMs }: ConversationStart): Promise<void> {
    this.earlier = [];
    if (offsetMs <= 0) return;
    try {
      const segments = await this.options.transcript(meetingId, offsetMs);
      if (this.worker?.conversation.activeId !== meetingId) return;
      this.earlier = segments.filter(({ startMs }) => startMs < offsetMs).slice(-MAX_EARLIER_LINES)
        .map(({ startMs, speaker, text }, index) => ({ id: `earlier-${index}-${startMs}`, speaker: speaker === "me" ? "me" : "them", text, isFinal: true }));
      this.options.changed("meetingLive");
    } catch (error) {
      this.options.log("the earlier part of a conversation was not read", { meetingId, error: errorMessage(error) });
    }
  }
}

const MAX_EARLIER_LINES = 80;
