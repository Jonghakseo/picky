/**
 * The main room's activity line: a mark or the dots, the label, a query when it has one, and the elapsed time of a long
 * step (`policy/main-activity.ts`). Loaded on first use by `MessageList.tsx`, with its marks and wording.
 */
import type { JSX } from "preact";
import { useRef } from "preact/hooks";

import type { PickyMainActivity } from "../../../src/protocol";
import { MainActivityMarkIcon } from "./MainActivityMark";
import { mainActivityLine } from "./policy/main-activity";

/** A running step shows its elapsed time once it has run this long; short steps would only flash a number. */
const ELAPSED_AFTER_MS = 10_000;

/** The phone sees a tool call start, not its start time, so the time counts from when this page first saw the call. */
export function MainActivityRow({ activity, busy, now }: { activity: PickyMainActivity | undefined; busy: boolean; now: number }): JSX.Element | null {
  const seen = useRef<{ id: string; at: number } | null>(null);
  const line = mainActivityLine(activity, busy);
  if (!line?.toolCallId) seen.current = null;
  // The clock, not `now`: the room's ticking `now` lags a second after an idle room wakes, and a turn the Mac started
  // can open with this very call, so `now` could be from before the room went quiet.
  else if (seen.current?.id !== line.toolCallId) seen.current = { id: line.toolCallId, at: Date.now() };
  if (!line) return null;
  const runFor = seen.current ? now - seen.current.at : 0;
  return (
    <div class="main-activity">
      {line.mark ? (
        <MainActivityMarkIcon mark={line.mark} />
      ) : (
        <span class="presence-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      )}
      <span class="main-activity-text">{line.label}</span>
      {line.detail ? <span class="main-activity-detail">{line.detail}</span> : null}
      {runFor >= ELAPSED_AFTER_MS ? <span class="main-activity-elapsed">{elapsedClock(runFor)}</span> : null}
    </div>
  );
}

function elapsedClock(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
