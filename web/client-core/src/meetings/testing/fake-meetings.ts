/** The helper's side of meetings, answered by hand, with the rest of the computer from the voice's tests. */
import type { HostFrame } from "../../host/host-client";
import type { NativePort } from "../../native/port";
import { FakeClock, settle } from "../../voice/testing/fake-clock";
import { FakeContext, FakeKeys, FakeMicrophone, FakePlayback, FakeRecognizer, FakeSecrets, FakeSystemVoice } from "../../voice/testing/fake-ports";
import { runtimeSettings } from "../../voice/testing/settings";
import type { VoiceSettings } from "../../voice/voice-settings";
import { MeetingsSide, type MeetingsSideOptions } from "../side";
import type { CaptureResult, ConversationAudioListener, DetectedCall, HandsFreeListener, MeetingPorts, RecorderEvent, SavedRecordingListener, Transcript, TranscriptionJob } from "../ports";

export const captured = (durationMs = 60_000, role: "mic" | "system" = "mic"): CaptureResult => ({ files: [{ role, path: `/m/audio/${role}.m4a`, bytes: 10, durationMs }], startedAt: "2026-12-01T00:00:00.000Z", endedAt: "2026-12-01T00:01:00.000Z", durationMs, interrupted: false });

/** Records what was asked, in order, and can be told to fail or to wait. */
export class FakeMeetingPorts {
  readonly calls: string[] = [];
  /** The next call of this name rejects with it. */
  readonly problems = new Map<string, Error>();
  /** Calls of this name wait until it is called. */
  readonly gates = new Map<string, Promise<void>>();
  recovered: CaptureResult | null = null;
  positionMs = 0;
  readonly playback = new FakePlayback();
  recorderListener?: (event: RecorderEvent) => void;
  audio?: ConversationAudioListener;
  handsFree?: HandsFreeListener;
  player?: SavedRecordingListener;
  readonly jobs: { job: TranscriptionJob; signal: AbortSignal; done: (transcript: Transcript) => void; failed: (error: Error) => void }[] = [];
  lengths: Record<string, number> = {};
  recordedAt?: string;
  /** Set while somebody watches for calls. */
  callSeen?: (call: DetectedCall | null) => void;
  readonly callPort: MeetingPorts["calls"] = { watch: (listener) => { this.callSeen = listener; return () => { this.callSeen = undefined; }; } };

  hold(name: string): () => void {
    let release!: () => void;
    this.gates.set(name, new Promise((resolve) => { release = resolve; }));
    return () => {
      this.gates.delete(name);
      release();
    };
  }

  private async call(name: string, detail = ""): Promise<void> {
    this.calls.push(`${name}${detail}`);
    await this.gates.get(name);
    const problem = this.problems.get(name);
    this.problems.delete(name);
    if (problem) throw problem;
  }

  readonly recorder: MeetingPorts["recorder"] = {
    start: async ({ folder }, listener) => {
      this.recorderListener = listener;
      await this.call("record", ` ${folder}`);
      return { pause: () => this.call("pause"), resume: () => this.call("resume"), stop: async () => { await this.call("stop", ` ${folder}`); return captured(); } };
    },
    recover: async (folder) => {
      await this.call("recover", ` ${folder}`);
      return this.recovered;
    },
  };

  readonly conversation: MeetingPorts["conversation"] = {
    prepareHandsFree: () => this.call("prepare"),
    open: async ({ offsetMs }, listener) => {
      await this.call("open");
      this.audio = listener;
      this.positionMs = Math.max(this.positionMs, offsetMs);
      return {
        playback: this.playback,
        positionMs: () => this.positionMs,
        openMicrophone: () => this.call("mic on"),
        closeMicrophone: () => this.call("mic off"),
        listen: (_language, heard) => {
          this.calls.push("listen");
          this.handsFree = heard;
          return () => {
            this.calls.push("deaf");
            this.handsFree = undefined;
          };
        },
        pause: () => this.call("audio pause"),
        resume: () => this.call("audio resume"),
        stop: async () => { await this.call("audio stop"); return captured(this.positionMs); },
      };
    },
  };

  readonly saved: MeetingPorts["saved"] = {
    open: async (paths, listener) => {
      await this.call("open files", ` ${paths.join()}`);
      this.player = listener;
      const durationMs = Math.max(0, ...paths.map((path) => this.lengths[path] ?? 0));
      return durationMs === 0 ? null : { durationMs, play: (from) => void this.calls.push(`play ${from}`), pause: async () => { this.calls.push("halt"); return this.positionMs; }, close: () => void this.calls.push("close files") };
    },
    inspect: async (path) => (this.lengths[path] === undefined ? null : { durationMs: this.lengths[path], ...(this.recordedAt === undefined ? {} : { recordedAt: this.recordedAt }) }),
  };

  readonly transcription: MeetingPorts["transcription"] = {
    transcribe: (job, signal) => new Promise((done, failed) => { this.jobs.push({ job, signal, done, failed }); }),
  };
}

export class MeetingWorld {
  readonly clock = new FakeClock();
  readonly ports = new FakeMeetingPorts();
  readonly recognizer = new FakeRecognizer();
  readonly systemVoice = new FakeSystemVoice();
  readonly sent: HostFrame[] = [];
  /** Nothing reaches the Host. */
  isOffline = false;
  /** The next report of this state does not either. */
  lostState?: string;
  settings: VoiceSettings = runtimeSettings({ sttProvider: "local", ttsProvider: "local", ttsEnabled: true });
  liveCandidates = true;
  detectCalls = true;
  readonly told: string[] = [];
  silenced = 0;
  readonly side: MeetingsSide;
  readonly native: NativePort;
  detach: () => void;

  constructor(more: Partial<MeetingsSideOptions> = {}) {
    const { clock, ports, recognizer, systemVoice } = this;
    this.side = new MeetingsSide({
      clock, secrets: new FakeSecrets(), environment: {}, log: () => {},
      edgeEndpoint: async () => { throw new Error("no Edge here"); },
      send: async (command) => {
        if (this.isOffline || (command.state !== undefined && command.state === this.lostState)) {
          this.lostState = undefined;
          throw new Error("the connection is gone");
        }
        this.sent.push(command);
      },
      transcript: async () => [],
      voiceSettings: () => this.settings,
      meetingSettings: () => ({ transcriber: "apple", calendarSync: true, briefings: true, briefingAuto: false, briefingLeadMinutes: 10, briefingInstructions: "", detectCalls: this.detectCalls, liveCandidates: this.liveCandidates }),
      language: () => "en",
      agentName: () => "Picky",
      silencePicky: () => { this.silenced += 1; },
      changed: () => {},
      notesReady: ({ id }) => void this.told.push(`notes ${id}`),
      talkFailed: (_id, failure) => void this.told.push(failure),
      ...more,
    });
    this.native = { keys: new FakeKeys(), capture: new FakeMicrophone(), recognizer, playback: new FakePlayback(), systemVoice, context: new FakeContext(), meetings: { recorder: ports.recorder, conversation: ports.conversation, saved: ports.saved, transcription: ports.transcription, calls: ports.callPort } };
    this.side.setPresenting(true, undefined);
    this.detach = this.side.attach(this.native);
  }

  get live() {
    return this.side.read("meetingLive") as ReturnType<MeetingsSide["read"]> & { live: { floor?: string; lines: { text: string; speaker?: string; isFinal: boolean }[]; failure?: string; health: string; elapsed: number } | null; groqFinishedMs: Record<string, number> };
  }
  get floor(): string | undefined {
    return this.live.live?.floor;
  }
  get words(): string[] {
    return this.live.live?.lines.map(({ text }) => text) ?? [];
  }
  /** What reached the Host, each in a few words. */
  get report(): string[] {
    return this.sent.map((command) => {
      const { type, state, text, turn, interrupted } = command as HostFrame & { state?: string; text?: string; turn?: number; interrupted?: boolean };
      if (type === "reportMeetingCapture") return `${state}${interrupted ? " early" : ""}`;
      if (type === "submitMeetingUtterance") return `said ${turn}: ${text}`;
      if (type === "reportMeetingSpoken") return `heard ${turn}${interrupted ? " cut" : ""}: ${text}`;
      return type === "cancelMeetingReply" ? `cancel ${turn}` : type;
    });
  }

  async host(frame: HostFrame): Promise<void> {
    this.side.receive(frame);
    await settle();
  }
  talk(action: string, more: { mode?: string; turn?: number; replyPending?: boolean; offsetMs?: number; meetingId?: string } = {}): Promise<void> {
    const { meetingId = "v", mode = "pushToTalk", turn = 0, replyPending = false, offsetMs = 0 } = more;
    return this.host({ type: "meetingCaptureRequested", meetingId, generation: 2, action, folder: `/m/${meetingId}`, title: "Price", conversation: { mode, personaName: "Devil", turn, replyPending, offsetMs } });
  }
  record(action: string, meetingId = "r"): Promise<void> {
    return this.host({ type: "meetingCaptureRequested", meetingId, generation: 1, action, folder: `/m/${meetingId}`, title: "Sync" });
  }
  reply(turn: number, index: number, text?: string, kind = text === undefined ? "done" : "text"): Promise<void> {
    return this.host({ type: "meetingReplyChunk", meetingId: "v", generation: 2, turn, index, kind, ...(text === undefined ? {} : { text }) });
  }
  recover(meetingId: string, generation: number): Promise<void> {
    return this.host({ type: "meetingRecoveryRequested", meetings: [{ meetingId, generation, folder: `/m/${meetingId}` }] });
  }
  /** A press of the talk key with these words in it. */
  async press(words: string, seconds = 1): Promise<void> {
    this.side.talkKey.talkKey(true);
    await settle();
    this.ports.positionMs += seconds * 1_000;
    await this.clock.pass(seconds);
    if (words !== "") this.recognizer.listener?.partial(words);
    this.side.talkKey.talkKey(false);
    await settle();
    if (this.recognizer.isFinishing) this.recognizer.listener?.final(words);
    await settle();
  }
}
