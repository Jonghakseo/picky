/**
 * The other side's voice (PickyConversationVoice.swift): the service of the settings through the meeting's own output. A spoken conversation
 * is heard also when "read replies aloud" is off or the output is muted: then the system's voice speaks. One that fails is replaced by the
 * system's for the rest of its reply.
 */
import { Player, type Sound } from "../voice/player";
import type { PlaybackPort, SystemVoicePort } from "../voice/ports";
import { makeSpeechVoice, type SpeechServiceOptions } from "../voice/speech-services";
import { FallbackVoice, type SpeechListener, type SpeechVoice } from "../voice/speech-voice";
import type { VoiceSettings } from "../voice/voice-settings";

export interface SentenceListener {
  started(): void;
  /** False: no voice could say it. */
  ended(isPlayed: boolean): void;
  /** Its sound was dropped before the end, by a device change. */
  cut(): void;
}

const MAX_PREFETCHES = 3;

interface Synthesis { readonly sound: ReturnType<SystemVoicePort["synthesize"]>; readonly control: AbortController }

/** The system's voice, with up to three coming sentences made ahead. */
export class SystemClips implements SpeechVoice {
  readonly isIncremental = true;
  private active?: { readonly control: AbortController; sound?: Sound };
  private readonly prefetched = new Map<string, Synthesis>();

  constructor(private readonly port: SystemVoicePort, private readonly player: Player) {}

  speak(text: string, listener: SpeechListener): boolean {
    const words = text.trim();
    const made = this.prefetched.get(words) ?? (words === "" ? undefined : this.make(words));
    this.prefetched.delete(words);
    this.stopActive();
    if (!made) return false;
    const active: NonNullable<SystemClips["active"]> = { control: made.control };
    this.active = active;
    const finish = (isSaid: boolean): void => {
      if (this.active !== active) return;
      this.active = undefined;
      listener.over(isSaid);
    };
    made.sound.then(({ pcm, sampleRate }) => {
      if (this.active !== active) return;
      active.sound = this.player.play({ encoding: "pcm16", sampleRate }, { started: () => listener.started?.("system"), over: finish });
      active.sound.write(pcm);
      active.sound.end();
    }, () => finish(false));
    return true;
  }

  prefetch(text: string): void {
    const words = text.trim();
    if (words === "" || this.prefetched.has(words)) return;
    const [oldest] = this.prefetched;
    if (this.prefetched.size >= MAX_PREFETCHES && oldest) {
      oldest[1].control.abort();
      this.prefetched.delete(oldest[0]);
    }
    this.prefetched.set(words, this.make(words));
  }

  stop(): void {
    this.stopActive();
    for (const { control } of this.prefetched.values()) control.abort();
    this.prefetched.clear();
  }

  warm(): void {}
  setReply(): void {}

  private stopActive(): void {
    const { active } = this;
    this.active = undefined;
    active?.control.abort();
    active?.sound?.stop();
  }

  private make(text: string): Synthesis {
    const control = new AbortController();
    const sound = this.port.synthesize(text, control.signal);
    // Its reader may come later or never.
    sound.catch(() => {});
    return { sound, control };
  }
}

export type SpeakerOptions = Omit<SpeechServiceOptions, "player"> & { readonly settings: VoiceSettings; readonly playback: PlaybackPort };

function voiceOf({ settings, playback, ...options }: SpeakerOptions): SpeechVoice {
  const player = new Player(playback);
  const system = new SystemClips(options.systemVoice, player);
  if (!settings.ttsEnabled) return system;
  const chosen = makeSpeechVoice({ ...settings, ttsSkipWhileMuted: false }, { ...options, player });
  return chosen instanceof FallbackVoice ? new FallbackVoice(chosen.primary, system) : system;
}

export interface ConversationSpeaker {
  speak(text: string, turn: number, listener: SentenceListener): void;
  prefetch(text: string): void;
  stop(): void;
}

export class MeetingSpeaker implements ConversationSpeaker {
  private readonly voice: SpeechVoice;
  private active?: { readonly listener: SentenceListener; isHeard: boolean };

  constructor(options: SpeakerOptions) {
    // Before the voice's own player: a dropped sound is the end of the sentence there.
    options.playback.onEvent(({ type }) => { if (type === "cut") this.dropped(); });
    this.voice = voiceOf(options);
    options.playback.onEvent(({ type }) => { if (type === "started") this.heard(); });
  }

  speak(text: string, turn: number, listener: SentenceListener): void {
    const active: NonNullable<MeetingSpeaker["active"]> = { listener, isHeard: false };
    this.active = active;
    const ended = (isPlayed: boolean): void => {
      if (this.active !== active) return;
      this.active = undefined;
      listener.ended(isPlayed);
    };
    // One reply keeps one voice.
    this.voice.setReply(`meeting-turn-${turn}`);
    if (!this.voice.speak(text, { over: ended })) ended(false);
  }

  prefetch(text: string): void {
    this.voice.prefetch(text);
  }

  stop(): void {
    this.active = undefined;
    this.voice.stop();
  }

  private heard(): void {
    if (!this.active || this.active.isHeard) return;
    this.active.isHeard = true;
    this.active.listener.started();
  }

  private dropped(): void {
    const { active } = this;
    if (!active?.isHeard) return;
    this.stop();
    active.listener.cut();
  }
}

