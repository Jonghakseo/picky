/** The player above the lines: play, a scrubber with a mark where the find words are said, and the position. */
import type { JSX } from "preact";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { SCRUB_STEP_MS } from "../constants";
import { playerLabel } from "../model/transcript";
import type { PlaybackPort } from "../types";

export function PlayerBar({ playback, marks }: { playback: PlaybackPort; marks: readonly number[] }): JSX.Element | null {
  const { isReady, isPlaying, positionMs, durationMs } = playback.state.value;
  if (!isReady) return null;
  const share = (part: number): string => `${Math.min(1, Math.max(0, part)) * 100}%`;
  const label = playerLabel(positionMs, durationMs);
  const seekTo = (event: PointerEvent): void => {
    const { left, width } = (event.currentTarget as HTMLElement).getBoundingClientRect();
    if (width > 0) playback.seek(Math.round(Math.min(1, Math.max(0, (event.clientX - left) / width)) * durationMs));
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    const by = ["ArrowRight", "ArrowUp"].includes(event.key) ? SCRUB_STEP_MS : ["ArrowLeft", "ArrowDown"].includes(event.key) ? -SCRUB_STEP_MS : 0;
    if (by === 0) return;
    event.preventDefault();
    playback.seek(Math.min(durationMs, Math.max(0, positionMs + by)));
  };
  return (
    <div class="hm-player">
      <button type="button" class="hm-play hb-focus" aria-label={t(isPlaying ? "hub.meetings.player.pause" : "hub.meetings.player.play")} onClick={isPlaying ? playback.pause : playback.play}><Icon name={isPlaying ? "pause.fill" : "play.fill"} size={11} /></button>
      <div
        class="hm-scrubber hb-focus" role="slider" tabIndex={0} aria-label={t("hub.meetings.player.position")} aria-valuemin={0} aria-valuemax={durationMs} aria-valuenow={positionMs} aria-valuetext={label} onKeyDown={onKeyDown}
        onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); seekTo(event); }} onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) seekTo(event); }}
      >
        <i style={{ width: share(durationMs > 0 ? positionMs / durationMs : 0) }} />
        {marks.map((mark) => <b key={mark} style={{ left: share(mark) }} />)}
      </div>
      <time>{label}</time>
    </div>
  );
}
