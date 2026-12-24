/** Hands one sound at a time to `PlaybackPort` and hears only about that one: a late word about an older sound is dropped here. */
import { randomUUID } from "node:crypto";
import type { AudioFormat, PlaybackEvent, PlaybackPort } from "./ports";

export interface Sound {
  write(data: Uint8Array): void;
  end(): void;
  /** Silence, without a report. */
  stop(): void;
}

export interface SoundListener {
  /** The first sample was heard. */
  started?(): void;
  /** Nothing more is heard. `isHeard`: the user heard it, to its end or up to a device change. */
  over(isHeard: boolean): void;
}

export class Player {
  private current?: { readonly id: string; readonly listener: SoundListener };

  constructor(private readonly port: PlaybackPort) {
    port.onEvent((event) => this.receive(event));
  }

  get isMuted(): boolean {
    return this.port.isMuted;
  }

  /** Replaces the sound that plays. */
  play(format: AudioFormat, listener: SoundListener): Sound {
    const { port } = this;
    this.stop();
    const id = randomUUID();
    this.current = { id, listener };
    port.start(id, format);
    const isCurrent = (): boolean => this.current?.id === id;
    return {
      write: (data) => { if (isCurrent()) port.write(id, data); },
      end: () => { if (isCurrent()) port.end(id); },
      stop: () => { if (isCurrent()) this.stop(); },
    };
  }

  private stop(): void {
    const { current } = this;
    this.current = undefined;
    if (current) this.port.stop(current.id);
  }

  private receive(event: PlaybackEvent): void {
    const { current } = this;
    if (current?.id !== event.id) return;
    if (event.type === "started") return current.listener.started?.();
    if (event.type === "position") return;
    this.current = undefined;
    current.listener.over(event.type !== "failed");
  }
}
