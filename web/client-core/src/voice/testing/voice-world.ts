/** A whole voice runtime on fake ports, a fake Host and a clock of its own. */
import type { RuntimeSettings, VoiceRuntimeOptions } from "../turn-runtime";
import { VoiceRuntime } from "../turn-runtime";
import { FakeClock, settle } from "./fake-clock";
import { FakeContext, FakeKeys, FakeMicrophone, FakePlayback, FakePointer, FakeRecognizer, FakeSecrets, FakeSystemVoice, tone } from "./fake-ports";
import { FakeVoice } from "./fake-voice";
import { FakeVoiceHost } from "./fake-voice-host";
import { runtimeSettings } from "./settings";

export class VoiceWorld {
  readonly clock = new FakeClock();
  readonly keys = new FakeKeys();
  readonly microphone = new FakeMicrophone();
  readonly recognizer = new FakeRecognizer();
  readonly playback = new FakePlayback();
  readonly systemVoice = new FakeSystemVoice();
  readonly context = new FakeContext();
  readonly pointer = new FakePointer();
  readonly host = new FakeVoiceHost();
  readonly secrets = new FakeSecrets();
  readonly voice = new FakeVoice();
  readonly disarmed: { readonly sessionId: string; readonly revision?: number }[] = [];
  readonly warmed: string[] = [];
  readonly logged: { readonly event: string; readonly fields?: object }[] = [];
  settings: RuntimeSettings;
  armed: { sessionId: string; sticky: boolean; revision: number } | null = null;
  activityClears = 0;
  readonly runtime: VoiceRuntime;

  constructor(options: Partial<VoiceRuntimeOptions> = {}, settings: Partial<RuntimeSettings> = {}) {
    this.settings = runtimeSettings(settings);
    this.runtime = new VoiceRuntime({
      ports: { keys: this.keys, capture: this.microphone, recognizer: this.recognizer, playback: this.playback, systemVoice: this.systemVoice, context: this.context, pointer: this.pointer },
      clock: this.clock,
      host: this.host,
      secrets: this.secrets,
      environment: {},
      settings: () => this.settings,
      language: () => "ko",
      agentName: () => "Picky",
      pickles: {
        target: () => this.armed,
        disarm: (sessionId, revision) => {
          this.disarmed.push({ sessionId, revision });
          if (this.armed?.sessionId === sessionId && !this.armed.sticky && (revision === undefined || revision === this.armed.revision)) this.armed = null;
        },
        warm: (sessionId) => void this.warmed.push(sessionId),
      },
      log: (event, fields) => void this.logged.push({ event, fields }),
      overlayChanged: () => {},
      clearActivity: () => { this.activityClears += 1; },
      edgeEndpoint: () => Promise.reject(new Error("no daemon")),
      makeVoice: () => this.voice,
      makeContextID: (inputID) => `context-${inputID}`,
      ...options,
    });
    this.runtime.start();
  }

  get overlay() {
    const state = this.runtime.overlay("main");
    if (!state) throw new Error("the main display is gone");
    return state;
  }

  async press(): Promise<void> {
    this.keys.talk(true);
    await settle();
  }

  async release(): Promise<void> {
    this.keys.talk(false);
    await settle();
  }

  /** Holds the key, speaks, releases, and is understood. */
  async say(text: string, { seconds = 1.5 }: { readonly seconds?: number } = {}): Promise<void> {
    await this.press();
    this.microphone.hear(tone(0.5));
    await this.clock.pass(seconds);
    await this.release();
    this.recognizer.listener?.final(text);
    await settle();
  }

  /** An event of the Host's. */
  async hostSends(frame: { readonly type: string; readonly [key: string]: unknown }): Promise<void> {
    this.runtime.receive(frame);
    await settle();
  }

  async voiceEnds(isSaid = true): Promise<void> {
    this.voice.end(isSaid);
    await settle();
  }

  /** What went to the Host, one short line each. */
  get sentLines(): string[] {
    return this.host.sent.map(({ type, sessionId, text, context }) => [type, sessionId, text ?? (context as { transcript?: string } | undefined)?.transcript].filter((part) => part !== undefined).join(" "));
  }
}
