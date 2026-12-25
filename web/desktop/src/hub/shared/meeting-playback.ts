/** The player of a meeting's page, on the recording client-core has open. */
import { signal } from "@preact/signals";
import type { PlaybackPort, PlaybackState } from "@ui/hub/meetings/types";
import type { CommandArgs, CommandName } from "../../../../client-core/src/page/protocol";
import type { PageSource } from "../../page/source";

const NOT_OPEN: PlaybackState = { isReady: false, isPlaying: false, positionMs: 0, durationMs: 0 };

/** The native helper plays. Its position moves ten times a second, so only the player and the lines follow it, by the signal. */
export function meetingPlayback(source: PageSource, selected: () => string | undefined): { port: PlaybackPort; follow: () => () => void } {
  const state = signal(NOT_OPEN);
  const send = <N extends CommandName>(name: N, args: CommandArgs<N>): void => void source.command(name, args);
  const port: PlaybackPort = {
    state,
    load: () => { const meetingId = selected(); if (meetingId !== undefined) send("meetingPlayback.load", { meetingId }); },
    play: () => send("meetingPlayback.play", {}), pause: () => send("meetingPlayback.pause", {}), stop: () => send("meetingPlayback.pause", {}),
    seek: (ms) => send("meetingPlayback.seek", { ms }),
  };
  return { port, follow: () => source.subscribe("meetingPlayback", ({ meetingId, ...held }) => { state.value = meetingId !== null && meetingId === selected() ? held : NOT_OPEN; }) };
}
