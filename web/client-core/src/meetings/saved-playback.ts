/** Plays a meeting's saved sound for its transcript (PickyMeetingPlayback.swift). */
import type { SavedRecording, SavedRecordingPort } from "./ports";

export interface PlaybackView {
  /** The meeting whose files are open or being opened. */
  readonly meetingId: string | null;
  readonly isReady: boolean;
  readonly isPlaying: boolean;
  readonly positionMs: number;
  readonly durationMs: number;
}
const CLOSED: PlaybackView = { meetingId: null, isReady: false, isPlaying: false, positionMs: 0, durationMs: 0 };
/** Playing this close to the end starts over. */
const END_SLACK_MS = 50;

export class SavedPlayback {
  view: PlaybackView = CLOSED;
  private paths = "";
  private recording?: SavedRecording;
  private opening = 0;

  constructor(private readonly port: () => SavedRecordingPort | undefined, private readonly changed: () => void) {}

  /** The same files again keep their position. */
  async load(meetingId: string, paths: readonly string[]): Promise<void> {
    const next = paths.join("\n");
    if (next === this.paths && this.view.meetingId === meetingId) return;
    this.close();
    const port = this.port();
    if (!port || paths.length === 0) return;
    this.paths = next;
    const opening = this.opening;
    const isCurrent = (): boolean => this.opening === opening;
    this.show({ ...CLOSED, meetingId });
    const recording = await port.open(paths, {
      position: (ms) => { if (isCurrent() && this.view.isPlaying) this.show({ positionMs: this.inside(ms) }); },
      ended: () => { if (isCurrent()) this.show({ isPlaying: false, positionMs: this.view.durationMs }); },
    }).catch(() => null);
    if (!isCurrent()) return recording?.close();
    if (!recording || recording.durationMs <= 0) return;
    this.recording = recording;
    this.show({ isReady: true, durationMs: recording.durationMs });
  }

  play(): void {
    const { recording, view } = this;
    if (!recording || view.isPlaying) return;
    const positionMs = view.positionMs >= view.durationMs - END_SLACK_MS ? 0 : view.positionMs;
    recording.play(positionMs);
    this.show({ isPlaying: true, positionMs });
  }

  async pause(): Promise<void> {
    const { recording, opening } = this;
    if (!recording || !this.view.isPlaying) return;
    this.show({ isPlaying: false });
    const ms = await recording.pause();
    if (this.opening === opening && !this.view.isPlaying) this.show({ positionMs: this.inside(ms) });
  }

  seek(ms: number): void {
    const { recording, view } = this;
    if (!recording) return;
    const positionMs = this.inside(ms);
    if (view.isPlaying) recording.play(positionMs);
    this.show({ positionMs });
  }

  /** Also when the helper that had the files open is gone. */
  close(): void {
    this.opening += 1;
    this.recording?.close();
    this.recording = undefined;
    this.paths = "";
    this.show(CLOSED);
  }

  private inside(ms: number): number {
    return Math.min(Math.max(0, Math.round(ms)), this.view.durationMs);
  }

  private show(part: Partial<PlaybackView>): void {
    this.view = { ...this.view, ...part };
    this.changed();
  }
}
